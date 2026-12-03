import * as api from './firebase-service.js';
import {
  ANDROID_APK_URL,
  COMMUTE_TYPES,
  DEFAULT_ADMIN_PIN_HASH,
  DEFAULT_ROUTES,
  VOTE_CHOICES,
  WEB_APP_URL,
  buildInviteMessage,
  defaultCommuteType,
  escapeHtml,
  formatDateKorean,
  formatDateTimeShort,
  formatFullDateKorean,
  formatTimeHM,
  formatYearMonthKorean,
  generateInviteCode,
  hashAdminPin,
  isValidPinFormat,
  isWeekendISO,
  nextMonthString,
  relativeDayBadge,
  routeNameOf,
  shiftDateISO,
  shiftYearMonth,
  todayDateString,
  weekdaysOfMonth
} from './utils.js';

// --- Persistent Local Preferences ---
const STORAGE = {
  ROLE: 'cb_user_role',
  PASSENGER_ID: 'cb_current_passenger_id',
  PROFILE_LOCKED: 'cb_profile_locked',
  ADMIN_PIN: 'cb_admin_pin',
  ADMIN_PIN_HASH: 'cb_admin_pin_hash',
  ADMIN_SESSION_HASH: 'cb_admin_session_hash',
  IOS_BANNER_DISMISSED: 'cb_ios_banner_dismissed'
};

// --- App State ---
const state = {
  ready: false,
  cloudError: null,
  activeTab: 'home', // home | passengers | vote | notices
  userRole: localStorage.getItem(STORAGE.ROLE) === 'ADMIN' ? 'ADMIN' : 'PASSENGER',
  currentPassengerId: localStorage.getItem(STORAGE.PASSENGER_ID) || null,
  isProfileLocked: localStorage.getItem(STORAGE.PROFILE_LOCKED) === '1',
  cloudAdminPinHash: null,
  adminPinSyncedOnce: false,
  dataStreamsStarted: false,
  pendingInviteCode: '',

  selectedDate: todayDateString(),
  commuteType: defaultCommuteType(),
  selectedRouteId: null, // null = all routes
  homeRiderTab: 'PLANNED', // PLANNED | BOARDED | LATE | NOT_BOARDED | ALL

  passengerSearch: '',
  passengerRouteFilter: null,
  passengerPendingInviteOnly: false,

  voteTargetMonth: nextMonthString(),
  voteRouteFilter: null,
  voteSubTab: 'overview', // overview | myvote | holidays

  routes: DEFAULT_ROUTES,
  passengers: [],
  boardingRecords: [],
  lateReports: [],
  holidays: [],
  selectedDateVotes: [],
  voteSession: null,
  monthlyVotes: [],
  notices: []
};

// Active Firestore unsubscribe handles
const unsubs = {
  adminPin: null,
  routes: null,
  passengers: null,
  holidays: null,
  notices: null,
  boarding: null,
  late: null,
  selectedDateVotes: null,
  selectedDateVotesMonth: null,
  voteSession: null,
  monthlyVotes: null
};

// --- DOM Elements ---
const mainEl = document.getElementById('main-content');
const cloudErrorEl = document.getElementById('cloud-error-banner');
const modalBackdrop = document.getElementById('modal-backdrop');
const modalSheet = document.getElementById('modal-sheet');
const toastContainer = document.getElementById('toast-container');
const bottomNavEl = document.querySelector('.bottom-nav');
const navButtons = Array.from(document.querySelectorAll('.nav-item'));

function isAuthenticatedAccess() {
  return state.userRole === 'ADMIN' || Boolean(state.currentPassengerId);
}

async function resolveEffectiveAdminPinHash() {
  if (state.cloudAdminPinHash) return state.cloudAdminPinHash;
  const cachedHash = localStorage.getItem(STORAGE.ADMIN_PIN_HASH);
  if (cachedHash) return cachedHash;
  const legacyPlain = (localStorage.getItem(STORAGE.ADMIN_PIN) || '').trim();
  if (legacyPlain) return await hashAdminPin(legacyPlain);
  return DEFAULT_ADMIN_PIN_HASH;
}

// --- Toast Helper ---
function showToast(message) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  toastContainer.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, 2600);
}

// --- Modal Helper ---
function openModal(title, bodyHtml, onBind) {
  modalSheet.innerHTML = `
    <div class="modal-header">
      <h3 class="modal-title">${escapeHtml(title)}</h3>
      <button class="icon-btn" data-close-modal aria-label="닫기">✕</button>
    </div>
    <div class="modal-body">${bodyHtml}</div>
  `;
  modalBackdrop.classList.remove('hidden');
  modalSheet.querySelector('[data-close-modal]')?.addEventListener('click', closeModal);
  if (onBind) onBind(modalSheet);
}

function closeModal() {
  modalBackdrop.classList.add('hidden');
  modalSheet.innerHTML = '';
}

modalBackdrop.addEventListener('click', (e) => {
  if (e.target === modalBackdrop) closeModal();
});

// --- Derived State Helpers (exact parity with BusUiState in BusViewModel.kt) ---
function getActivePassengers() {
  return state.passengers.filter((p) => p.active);
}

function getFilteredActivePassengers() {
  const active = getActivePassengers();
  if (!state.selectedRouteId) return active;
  return active.filter((p) => p.routeId === state.selectedRouteId);
}

function getCurrentPassenger() {
  if (!state.currentPassengerId) return null;
  return state.passengers.find((p) => p.id === state.currentPassengerId) || null;
}

function isSelectedDateToday() {
  return state.selectedDate === todayDateString();
}

function isSelectedDateFuture() {
  return state.selectedDate > todayDateString();
}

function getBoardedMap() {
  const map = new Map();
  state.boardingRecords.forEach((r) => map.set(r.passengerId, r));
  return map;
}

function getLateMap() {
  const map = new Map();
  state.lateReports.forEach((r) => map.set(r.passengerId, r));
  return map;
}

function getSelectedDateVoteMap() {
  const map = new Map();
  state.selectedDateVotes.forEach((v) => {
    map.set(v.passengerId, v.dailyChoices?.[state.selectedDate] || null);
  });
  return map;
}

function isChoicePlannedForCommute(choice, commuteType) {
  if (!choice) return false;
  if (commuteType === 'MORNING') return choice === 'BOTH' || choice === 'MORNING_ONLY';
  return choice === 'BOTH' || choice === 'EVENING_ONLY';
}

function computeHomeMetrics() {
  const filteredActive = getFilteredActivePassengers();
  const boardedMap = getBoardedMap();
  const lateMap = getLateMap();
  const voteMap = getSelectedDateVoteMap();
  const isFuture = isSelectedDateFuture();

  const plannedList = filteredActive.filter((p) => {
    const choice = voteMap.get(p.id);
    if (isChoicePlannedForCommute(choice, state.commuteType)) return true;
    return !isFuture && (boardedMap.has(p.id) || lateMap.has(p.id));
  });

  const boardedList = filteredActive.filter((p) => boardedMap.has(p.id));
  const lateList = filteredActive.filter((p) => !boardedMap.has(p.id) && lateMap.has(p.id));

  const notBoardedList = isFuture
    ? filteredActive.filter((p) => !isChoicePlannedForCommute(voteMap.get(p.id), state.commuteType))
    : filteredActive.filter((p) => !boardedMap.has(p.id));

  const votedNotRidingCount = filteredActive.filter((p) => {
    const c = voteMap.get(p.id);
    return c && !isChoicePlannedForCommute(c, state.commuteType) && (isFuture || (!boardedMap.has(p.id) && !lateMap.has(p.id)));
  }).length;

  const unvotedCount = filteredActive.filter((p) => {
    return !voteMap.get(p.id) && (isFuture || (!boardedMap.has(p.id) && !lateMap.has(p.id)));
  }).length;

  return {
    filteredActive,
    boardedMap,
    lateMap,
    voteMap,
    isFuture,
    plannedList,
    boardedList,
    lateList,
    notBoardedList,
    votedNotRidingCount,
    unvotedCount
  };
}

// --- Subscription Management ---
function resubscribeDateStreams() {
  unsubs.boarding?.();
  unsubs.late?.();

  unsubs.boarding = api.observeBoardingRecords(state.selectedDate, state.commuteType, (records) => {
    state.boardingRecords = records;
    render();
  });

  unsubs.late = api.observeLateReports(state.selectedDate, state.commuteType, (reports) => {
    state.lateReports = reports;
    render();
  });

  const ym = state.selectedDate.slice(0, 7);
  if (unsubs.selectedDateVotesMonth !== ym) {
    unsubs.selectedDateVotes?.();
    unsubs.selectedDateVotesMonth = ym;
    unsubs.selectedDateVotes = api.observeMonthlyVotes(ym, (votes) => {
      state.selectedDateVotes = votes;
      render();
    });
  }
}

function resubscribeVoteMonthStreams() {
  unsubs.voteSession?.();
  unsubs.monthlyVotes?.();

  unsubs.voteSession = api.observeVoteSession(state.voteTargetMonth, (session) => {
    state.voteSession = session;
    render();
  });

  unsubs.monthlyVotes = api.observeMonthlyVotes(state.voteTargetMonth, (votes) => {
    state.monthlyVotes = votes;
    render();
  });
}

// --- State Mutators ---
function setSelectedDate(newDate) {
  state.selectedDate = newDate;
  if (isSelectedDateFuture() && (state.homeRiderTab === 'BOARDED' || state.homeRiderTab === 'LATE')) {
    state.homeRiderTab = 'PLANNED';
  }
  resubscribeDateStreams();
  render();
}

function setCommuteType(type) {
  if (state.commuteType === type) return;
  state.commuteType = type;
  resubscribeDateStreams();
  render();
}

function setVoteTargetMonth(ym) {
  state.voteTargetMonth = ym;
  resubscribeVoteMonthStreams();
  render();
}

function setRole(role, sessionHash = null) {
  state.userRole = role;
  localStorage.setItem(STORAGE.ROLE, role);
  if (role === 'ADMIN' && sessionHash) {
    localStorage.setItem(STORAGE.ADMIN_SESSION_HASH, sessionHash);
  } else if (role !== 'ADMIN') {
    localStorage.removeItem(STORAGE.ADMIN_SESSION_HASH);
  }
  syncProtectedDataStreams();
  render();
}

function setCurrentPassenger(passengerId, locked = state.isProfileLocked) {
  state.currentPassengerId = passengerId || null;
  state.isProfileLocked = Boolean(locked);
  if (passengerId) {
    localStorage.setItem(STORAGE.PASSENGER_ID, passengerId);
  } else {
    localStorage.removeItem(STORAGE.PASSENGER_ID);
  }
  localStorage.setItem(STORAGE.PROFILE_LOCKED, state.isProfileLocked ? '1' : '0');
  syncProtectedDataStreams();
  render();
}

function startProtectedDataStreams() {
  if (state.dataStreamsStarted) return;
  state.dataStreamsStarted = true;

  unsubs.routes = api.observeRoutes(
    (routes) => {
      state.routes = routes;
      state.ready = true;
      render();
    },
    (errMsg) => {
      state.cloudError = errMsg;
      state.ready = true;
      render();
    }
  );

  unsubs.passengers = api.observePassengers(
    (passengers) => {
      state.passengers = passengers;
      render();
    },
    (errMsg) => {
      state.cloudError = errMsg;
      render();
    }
  );

  unsubs.holidays = api.observeHolidays((holidays) => {
    state.holidays = holidays;
    render();
  });

  let noticesInitialized = false;
  let seenNoticeIds = new Set();
  unsubs.notices = api.observeNotices((notices) => {
    if (noticesInitialized) {
      const incoming = notices.find((n) => !seenNoticeIds.has(n.id));
      if (incoming) {
        showToast(`📢 새 공지: ${incoming.title}`);
      }
    }
    noticesInitialized = true;
    seenNoticeIds = new Set(notices.map((n) => n.id));
    state.notices = notices;
    render();
  });

  resubscribeDateStreams();
  resubscribeVoteMonthStreams();
}

function stopProtectedDataStreams() {
  if (!state.dataStreamsStarted) return;
  state.dataStreamsStarted = false;
  unsubs.routes?.();
  unsubs.passengers?.();
  unsubs.holidays?.();
  unsubs.notices?.();
  unsubs.boarding?.();
  unsubs.late?.();
  unsubs.selectedDateVotes?.();
  unsubs.voteSession?.();
  unsubs.monthlyVotes?.();
  unsubs.routes = null;
  unsubs.passengers = null;
  unsubs.holidays = null;
  unsubs.notices = null;
  unsubs.boarding = null;
  unsubs.late = null;
  unsubs.selectedDateVotes = null;
  unsubs.selectedDateVotesMonth = null;
  unsubs.voteSession = null;
  unsubs.monthlyVotes = null;
  state.passengers = [];
  state.boardingRecords = [];
  state.lateReports = [];
  state.selectedDateVotes = [];
  state.monthlyVotes = [];
  state.notices = [];
}

function syncProtectedDataStreams() {
  if (isAuthenticatedAccess()) {
    startProtectedDataStreams();
  } else {
    stopProtectedDataStreams();
  }
}

function renderAccessGate() {
  return `
    <section class="card" style="margin-top:24px;padding:22px 18px;">
      <div style="text-align:center;margin-bottom:16px;">
        <div style="font-size:40px;line-height:1;margin-bottom:10px;">🚌</div>
        <h1 class="section-title" style="font-size:20px;">탑승객 본인 인증</h1>
        <p class="sub-text" style="margin-top:6px;">
          사내 출퇴근 버스 등록 임직원 전용 서비스입니다.<br />
          관리자에게 받은 초대코드를 입력해 시작해 주세요.
        </p>
      </div>

      <div class="field">
        <label for="gate-invite-input">초대코드</label>
        <input
          id="gate-invite-input"
          class="input"
          type="text"
          value="${escapeHtml(state.pendingInviteCode)}"
          placeholder="예: BUS-XXXX-XXXX"
          style="text-transform:uppercase;"
          autocomplete="off"
        />
      </div>

      <button id="gate-redeem-btn" class="btn btn-primary btn-block" data-action="gate-redeem-invite">
        초대코드로 시작하기
      </button>

      <div class="divider"></div>

      <button class="btn btn-outline btn-block" data-action="switch-role">
        🔐 기사/관리자 PIN 로그인
      </button>

      <div style="margin-top:14px;text-align:center;">
        <a class="muted-text" href="${ANDROID_APK_URL}" target="_blank" rel="noopener" style="text-decoration:underline;">
          안드로이드 전용 앱(APK) 다운로드
        </a>
      </div>
    </section>
  `;
}

// --- Rendering ---
function render() {
  if (state.cloudError) {
    cloudErrorEl.textContent = state.cloudError;
    cloudErrorEl.classList.remove('hidden');
  } else {
    cloudErrorEl.classList.add('hidden');
  }

  const authed = isAuthenticatedAccess();
  bottomNavEl?.classList.toggle('hidden', !authed);

  navButtons.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === state.activeTab);
  });

  if (!state.ready) return;

  if (!authed) {
    const activeGateEl = document.activeElement;
    const keepGateFocus = activeGateEl && activeGateEl.id === 'gate-invite-input';
    const selStart = keepGateFocus ? activeGateEl.selectionStart : null;
    mainEl.innerHTML = renderAccessGate();
    if (keepGateFocus) {
      const nextGateInput = document.getElementById('gate-invite-input');
      if (nextGateInput) {
        nextGateInput.focus();
        if (selStart != null) nextGateInput.setSelectionRange(selStart, selStart);
      }
    }
    return;
  }

  // Preserve search focus if user is actively typing in passenger search input
  const activeEl = document.activeElement;
  const keepSearchFocus = activeEl && activeEl.id === 'passenger-search-input';
  const selStart = keepSearchFocus ? activeEl.selectionStart : null;

  if (state.activeTab === 'home') {
    mainEl.innerHTML = renderHomeTab();
  } else if (state.activeTab === 'passengers') {
    mainEl.innerHTML = renderPassengersTab();
  } else if (state.activeTab === 'vote') {
    mainEl.innerHTML = renderVoteTab();
  } else {
    mainEl.innerHTML = renderNoticesTab();
  }

  if (keepSearchFocus) {
    const newInput = document.getElementById('passenger-search-input');
    if (newInput) {
      newInput.focus();
      if (selStart != null) newInput.setSelectionRange(selStart, selStart);
    }
  }
}

// =========================================================================
// TAB 1: 현황 (HOME)
// =========================================================================
function renderHomeTab() {
  const m = computeHomeMetrics();
  const isAdmin = state.userRole === 'ADMIN';
  const me = getCurrentPassenger();
  const todayStr = todayDateString();
  const tomorrowStr = shiftDateISO(todayStr, 1);
  const relBadge = relativeDayBadge(state.selectedDate);
  const holiday = state.holidays.find((h) => h.date === state.selectedDate);
  const weekend = isWeekendISO(state.selectedDate);

  // Header Card
  const headerHtml = `
    <section class="card">
      <div class="row-between">
        <div>
          <div class="row">
            <h1 class="section-title">출퇴근 버스 현황</h1>
            <span class="badge badge-teal"><span class="live-dot"></span>실시간</span>
          </div>
          <p class="muted-text" style="margin-top:2px;">안드로이드 · 아이폰 · PC 통합 실시간 동기화</p>
        </div>
        <button class="btn btn-sm ${isAdmin ? 'btn-primary' : 'btn-outline'}" data-action="switch-role">
          ${isAdmin ? '관리자 모드' : '탑승객 모드'}
        </button>
      </div>

      <!-- Date Switcher [◀] [오늘] [내일] [▶] -->
      <div class="date-bar">
        <button class="icon-btn" data-action="shift-date" data-delta="-1" aria-label="이전 날짜">◀</button>
        <div class="date-bar-label">
          <span>${escapeHtml(formatFullDateKorean(state.selectedDate))}</span>
          ${relBadge ? `<span class="badge badge-primary">${relBadge}</span>` : ''}
        </div>
        <div class="date-quick-btns">
          <button class="date-quick-btn ${state.selectedDate === todayStr ? 'active' : ''}" data-action="select-today">오늘</button>
          <button class="date-quick-btn ${state.selectedDate === tomorrowStr ? 'active' : ''}" data-action="select-tomorrow">내일</button>
        </div>
        <button class="icon-btn" data-action="shift-date" data-delta="1" aria-label="다음 날짜">▶</button>
      </div>

      <!-- Commute Type Toggle -->
      <div class="segmented" style="margin-top:10px;">
        <button class="seg-btn ${state.commuteType === 'MORNING' ? 'active' : ''}" data-action="set-commute" data-type="MORNING">☀️ 출근 (오전)</button>
        <button class="seg-btn ${state.commuteType === 'EVENING' ? 'active' : ''}" data-action="set-commute" data-type="EVENING">🌙 퇴근 (오후)</button>
      </div>

      <!-- Route Filter Chips -->
      <div class="chips" style="margin-top:10px;">
        <button class="chip ${state.selectedRouteId === null ? 'active' : ''}" data-action="filter-home-route" data-route="">전체 노선</button>
        ${state.routes
          .map(
            (r) => `
          <button class="chip ${state.selectedRouteId === r.id ? 'active' : ''}" data-action="filter-home-route" data-route="${escapeHtml(r.id)}">
            ${escapeHtml(r.name)}
          </button>`
          )
          .join('')}
      </div>
    </section>
  `;

  // Holiday / Weekend Notice
  let dayNoticeHtml = '';
  if (holiday) {
    dayNoticeHtml = `
      <section class="card card-danger">
        <strong>🚫 운행 휴무일: ${escapeHtml(holiday.title)}</strong>
        <p class="sub-text" style="color:inherit;margin-top:3px;">선택한 날짜(${escapeHtml(state.selectedDate)})는 관리자가 지정한 미운행 휴일입니다.</p>
      </section>
    `;
  } else if (weekend) {
    dayNoticeHtml = `
      <section class="card card-warning">
        <strong>📅 주말 (${escapeHtml(formatDateKorean(state.selectedDate))})</strong>
        <p class="sub-text" style="color:inherit;margin-top:3px;">정규 출퇴근 버스는 평일(월~금)에 운행됩니다.</p>
      </section>
    `;
  }

  // KPI Card
  const totalActive = m.filteredActive.length;
  const pct = totalActive > 0 ? Math.round((m.boardedList.length / totalActive) * 100) : 0;
  const plannedPct = totalActive > 0 ? Math.round((m.plannedList.length / totalActive) * 100) : 0;

  const kpiHtml = m.isFuture
    ? `
    <section class="card card-primary">
      <div class="row-between">
        <div>
          <div style="font-size:13px;opacity:0.9;">${escapeHtml(formatDateKorean(state.selectedDate))} ${COMMUTE_TYPES[state.commuteType].shortLabel} 사전투표 현황</div>
          <div style="font-size:24px;font-weight:800;margin-top:2px;">탑승 예정 ${m.plannedList.length}명 <span style="font-size:14px;font-weight:600;opacity:0.85;">/ 전체 ${totalActive}명</span></div>
        </div>
        <span class="badge badge-white">${plannedPct}%</span>
      </div>
      <div class="progress-track"><div class="progress-fill" style="width:${plannedPct}%;"></div></div>
      <div class="kpi-grid">
        <div class="kpi-box"><div class="kpi-val">${m.plannedList.length}</div><div class="kpi-lbl">탑승예정</div></div>
        <div class="kpi-box"><div class="kpi-val">${m.votedNotRidingCount}</div><div class="kpi-lbl">미탑승응답</div></div>
        <div class="kpi-box"><div class="kpi-val">${m.unvotedCount}</div><div class="kpi-lbl">미투표</div></div>
        <div class="kpi-box"><div class="kpi-val">${totalActive}</div><div class="kpi-lbl">전체인원</div></div>
      </div>
    </section>
  `
    : `
    <section class="card card-primary">
      <div class="row-between">
        <div>
          <div style="font-size:13px;opacity:0.9;">${escapeHtml(formatDateKorean(state.selectedDate))} ${COMMUTE_TYPES[state.commuteType].shortLabel} 실시간 탑승</div>
          <div style="font-size:24px;font-weight:800;margin-top:2px;">탑승완료 ${m.boardedList.length}명 <span style="font-size:14px;font-weight:600;opacity:0.85;">/ 예정 ${m.plannedList.length}명</span></div>
        </div>
        <span class="badge badge-white">${pct}%</span>
      </div>
      <div class="progress-track"><div class="progress-fill" style="width:${pct}%;"></div></div>
      <div class="kpi-grid">
        <div class="kpi-box"><div class="kpi-val">${m.plannedList.length}</div><div class="kpi-lbl">탑승예정</div></div>
        <div class="kpi-box"><div class="kpi-val">${m.boardedList.length}</div><div class="kpi-lbl">탑승완료</div></div>
        <div class="kpi-box"><div class="kpi-val">${m.lateList.length}</div><div class="kpi-lbl">지각예정</div></div>
        <div class="kpi-box"><div class="kpi-val">${m.notBoardedList.length}</div><div class="kpi-lbl">미탑승</div></div>
      </div>
    </section>
  `;

  // Route Summary Strip
  const allActive = getActivePassengers();
  const routeCardsHtml = `
    <section>
      <div class="row-between" style="margin-bottom:6px;padding:0 2px;">
        <h2 class="section-title" style="font-size:15px;">노선별 현황</h2>
        <span class="muted-text">카드 탭: 필터 · 노선도 보기</span>
      </div>
      <div class="route-cards">
        ${state.routes
          .map((r) => {
            const routePax = allActive.filter((p) => p.routeId === r.id);
            const routePlanned = routePax.filter((p) => {
              const c = m.voteMap.get(p.id);
              return isChoicePlannedForCommute(c, state.commuteType) || (!m.isFuture && (m.boardedMap.has(p.id) || m.lateMap.has(p.id)));
            }).length;
            const routeBoarded = routePax.filter((p) => m.boardedMap.has(p.id)).length;
            const depTime = state.commuteType === 'MORNING' ? r.departureTimeMorning : r.departureTimeEvening;
            const selected = state.selectedRouteId === r.id;
            return `
            <div class="route-card ${selected ? 'selected' : ''}">
              <div class="row-between">
                <strong style="font-size:14px;cursor:pointer;" data-action="filter-home-route" data-route="${escapeHtml(selected ? '' : r.id)}">${escapeHtml(r.name)}</strong>
              </div>
              <div class="muted-text">출발 ${escapeHtml(depTime)} · 정원 ${r.capacity}명</div>
              <div class="row-between" style="margin-top:2px;">
                <span class="badge ${m.isFuture ? 'badge-primary' : 'badge-teal'}">
                  ${m.isFuture ? `예정 ${routePlanned} / ${routePax.length}명` : `탑승 ${routeBoarded} · 예정 ${routePlanned}명`}
                </span>
                <button class="btn btn-sm btn-outline" data-action="view-route-map" data-route="${escapeHtml(r.id)}">노선도</button>
              </div>
            </div>
          `;
          })
          .join('')}
      </div>
    </section>
  `;

  // My Profile Quick Action Card
  let myCardHtml = '';
  if (!me) {
    myCardHtml = `
      <section class="card">
        <div class="row-between">
          <div>
            <h2 class="section-title" style="font-size:15px;">${isAdmin ? '관리자 본인 정보 등록' : '내 프로필 연동'}</h2>
            <p class="sub-text" style="margin-top:2px;">
              ${isAdmin ? '관리자도 본인 사번·노선을 등록하면 원터치 탑승 체크와 일자별 투표를 함께 이용할 수 있습니다.' : '관리자에게 받은 초대코드를 입력하면 내 사번으로 프로필이 고정됩니다.'}
            </p>
          </div>
        </div>
        <div class="row" style="margin-top:10px;">
          <button class="btn btn-primary" style="flex:1;" data-action="open-redeem-invite">초대코드 등록</button>
          ${isAdmin
            ? `<button class="btn btn-outline" style="flex:1;" data-action="open-admin-profile">관리자 정보 등록</button>`
            : `<button class="btn btn-outline" data-action="open-select-profile">명단 선택</button>`}
        </div>
      </section>
    `;
  } else {
    const myBoarded = m.boardedMap.get(me.id);
    const myLate = m.lateMap.get(me.id);
    const myVote = m.voteMap.get(me.id);
    const myVoteLabel = myVote ? VOTE_CHOICES[myVote]?.shortLabel : '미투표';

    myCardHtml = `
      <section class="card ${myBoarded ? 'card-teal' : ''}">
        <div class="row-between">
          <div>
            <div class="row">
              <strong style="font-size:15px;">${escapeHtml(me.name)}</strong>
              <span class="badge badge-slate">${escapeHtml(me.employeeId)}</span>
              ${state.isProfileLocked ? `<span class="badge badge-primary">사번 고정</span>` : ''}
            </div>
            <p class="muted-text" style="margin-top:2px;">${escapeHtml(routeNameOf(me.routeId, state.routes))}${me.department ? ' · ' + escapeHtml(me.department) : ''}</p>
          </div>
          ${isAdmin
            ? `<button class="btn btn-sm btn-outline" data-action="open-admin-profile">내 정보 수정</button>`
            : !state.isProfileLocked
              ? `<button class="btn btn-sm btn-outline" data-action="open-redeem-invite">초대코드</button>`
              : ''}
        </div>
        ${m.isFuture
          ? `
          <div class="row-between" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);">
            <span class="sub-text">${escapeHtml(formatDateKorean(state.selectedDate))} 사전투표: <strong>${escapeHtml(myVoteLabel)}</strong></span>
            <button class="btn btn-sm btn-soft" data-action="goto-vote-for-date">투표 변경 →</button>
          </div>
        `
          : `
          <div class="row" style="margin-top:10px;">
            <button class="btn ${myBoarded ? 'btn-outline' : 'btn-teal'}" style="flex:1.4;" data-action="toggle-self-checkin">
              ${myBoarded ? `✓ 탑승완료 (${formatTimeHM(myBoarded.boardedAtMillis)}) · 취소` : `🚌 ${COMMUTE_TYPES[state.commuteType].shortLabel} 탑승 완료 체크`}
            </button>
            ${myBoarded
              ? ''
              : myLate
                ? `<button class="btn btn-soft-amber" data-action="cancel-self-late">지각 +${myLate.delayMinutes}분 취소</button>`
                : `<button class="btn btn-soft-amber" data-action="open-late-modal">⏰ 지각 신고</button>`}
          </div>
        `}
      </section>
    `;
  }

  // Rider Status List with Tabs (Default: PLANNED, NOT_BOARDED only when tapped!)
  const availableTabs = m.isFuture
    ? [
        { key: 'PLANNED', label: `탑승예정자 (${m.plannedList.length})` },
        { key: 'NOT_BOARDED', label: `미탑승 (${m.notBoardedList.length})` },
        { key: 'ALL', label: `전체 (${m.filteredActive.length})` }
      ]
    : [
        { key: 'PLANNED', label: `탑승예정자 (${m.plannedList.length})` },
        { key: 'BOARDED', label: `탑승완료 (${m.boardedList.length})` },
        { key: 'LATE', label: `지각예정 (${m.lateList.length})` },
        { key: 'NOT_BOARDED', label: `미탑승 (${m.notBoardedList.length})` },
        { key: 'ALL', label: `전체 (${m.filteredActive.length})` }
      ];

  let listToShow = m.plannedList;
  if (state.homeRiderTab === 'BOARDED') listToShow = m.boardedList;
  else if (state.homeRiderTab === 'LATE') listToShow = m.lateList;
  else if (state.homeRiderTab === 'NOT_BOARDED') listToShow = m.notBoardedList;
  else if (state.homeRiderTab === 'ALL') listToShow = m.filteredActive;

  // Sort: Boarded -> Late -> Planned -> Others, then by name
  const sortedList = [...listToShow].sort((a, b) => {
    const score = (p) => {
      if (!m.isFuture && m.boardedMap.has(p.id)) return 0;
      if (!m.isFuture && m.lateMap.has(p.id)) return 1;
      if (isChoicePlannedForCommute(m.voteMap.get(p.id), state.commuteType)) return 2;
      return 3;
    };
    const diff = score(a) - score(b);
    return diff !== 0 ? diff : a.name.localeCompare(b.name, 'ko');
  });

  const riderListHtml = `
    <section class="card">
      <div class="row-between" style="margin-bottom:8px;">
        <h2 class="section-title" style="font-size:15px;">탑승 명단</h2>
        <span class="muted-text">${m.isFuture ? '사전투표 기준' : '실시간 체크인 기준'}</span>
      </div>
      <div class="chips" style="margin-bottom:10px;">
        ${availableTabs
          .map(
            (t) => `
          <button class="chip ${state.homeRiderTab === t.key ? 'active' : ''}" data-action="set-home-rider-tab" data-tab="${t.key}">
            ${escapeHtml(t.label)}
          </button>`
          )
          .join('')}
      </div>

      ${sortedList.length === 0
        ? `<div class="empty-box">${
            state.homeRiderTab === 'PLANNED'
              ? '해당 날짜에 탑승 예정으로 투표한 인원이 없습니다.<br/>[일정/투표] 탭에서 일자별 투표를 진행해 주세요.'
              : '해당 조건의 탑승객이 없습니다.'
          }</div>`
        : sortedList
            .map((p) => {
              const rec = m.boardedMap.get(p.id);
              const late = m.lateMap.get(p.id);
              const vote = m.voteMap.get(p.id);
              const planned = isChoicePlannedForCommute(vote, state.commuteType);

              let statusBadge = '';
              if (m.isFuture) {
                if (planned) statusBadge = `<span class="badge badge-primary">탑승 예정 (${VOTE_CHOICES[vote].shortLabel})</span>`;
                else if (vote) statusBadge = `<span class="badge badge-slate">미탑승 응답</span>`;
                else statusBadge = `<span class="badge badge-amber">미투표</span>`;
              } else {
                if (rec) statusBadge = `<span class="badge badge-teal">✓ 탑승 ${formatTimeHM(rec.boardedAtMillis)}</span>`;
                else if (late) statusBadge = `<span class="badge badge-amber">지각 +${late.delayMinutes}분${late.reason ? ' · ' + escapeHtml(late.reason) : ''}</span>`;
                else if (planned) statusBadge = `<span class="badge badge-primary">예정 (대기)</span>`;
                else if (vote) statusBadge = `<span class="badge badge-slate">미탑승 응답</span>`;
                else statusBadge = `<span class="badge badge-slate">미탑승</span>`;
              }

              return `
              <div class="rider-row">
                <div class="rider-info">
                  <div class="rider-name">
                    <span>${escapeHtml(p.name)}</span>
                    <span class="muted-text">${escapeHtml(p.employeeId)}</span>
                    ${p.id === state.currentPassengerId ? `<span class="badge badge-primary">나</span>` : ''}
                  </div>
                  <div class="rider-meta">${escapeHtml(routeNameOf(p.routeId, state.routes))}${p.department ? ' · ' + escapeHtml(p.department) : ''}</div>
                </div>
                <div class="row">
                  ${statusBadge}
                  ${isAdmin && !m.isFuture
                    ? `<button class="btn btn-sm ${rec ? 'btn-outline' : 'btn-soft-teal'}" data-action="admin-toggle-checkin" data-id="${escapeHtml(p.id)}">${rec ? '취소' : '체크'}</button>`
                    : ''}
                </div>
              </div>
            `;
            })
            .join('')}
    </section>
  `;

  return headerHtml + dayNoticeHtml + kpiHtml + routeCardsHtml + myCardHtml + riderListHtml;
}

// =========================================================================
// TAB 2: 탑승객 (PASSENGERS)
// =========================================================================
function renderPassengersTab() {
  const isAdmin = state.userRole === 'ADMIN';
  const q = state.passengerSearch.trim().toLowerCase();
  const pendingCount = state.passengers.filter((p) => !p.inviteAccepted).length;
  const filtered = state.passengers.filter((p) => {
    if (state.passengerRouteFilter && p.routeId !== state.passengerRouteFilter) return false;
    if (state.passengerPendingInviteOnly && p.inviteAccepted) return false;
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.employeeId.toLowerCase().includes(q) ||
      p.department.toLowerCase().includes(q) ||
      (isAdmin && (p.inviteCode || '').toLowerCase().includes(q))
    );
  });

  return `
    <section class="card">
      <div class="row-between">
        <div>
          <h1 class="section-title">탑승객 명단 (${filtered.length}명)</h1>
          <p class="muted-text">초대코드 송신·재송신 및 노선 배정 관리</p>
        </div>
        ${isAdmin
          ? `<button class="btn btn-sm btn-primary" data-action="open-add-passenger">+ 등록</button>`
          : `<button class="btn btn-sm btn-soft" data-action="switch-role">관리자 전환</button>`}
      </div>

      ${!isAdmin
        ? `<div class="card card-warning" style="padding:10px;margin-top:10px;font-size:13px;">초대코드 송신·재송신 및 인원 편집은 우측 상단 <strong>[관리자 전환]</strong>(PIN 입력) 후 이용할 수 있습니다.</div>`
        : ''}

      <div style="margin-top:10px;">
        <input id="passenger-search-input" class="input" type="search" placeholder="${isAdmin ? '이름, 사번, 부서, 초대코드 검색...' : '이름, 사번, 부서 검색...'}" value="${escapeHtml(state.passengerSearch)}" />
      </div>

      <div class="chips" style="margin-top:10px;">
        <button class="chip ${state.passengerRouteFilter === null && !state.passengerPendingInviteOnly ? 'active' : ''}" data-action="filter-pax-route" data-route="">전체 (${state.passengers.length})</button>
        ${isAdmin
          ? `<button class="chip ${state.passengerPendingInviteOnly ? 'active' : ''}" data-action="toggle-pax-pending">초대 미연동만 (${pendingCount})</button>`
          : ''}
        ${state.routes
          .map((r) => {
            const cnt = state.passengers.filter((p) => p.routeId === r.id).length;
            return `<button class="chip ${state.passengerRouteFilter === r.id ? 'active' : ''}" data-action="filter-pax-route" data-route="${escapeHtml(r.id)}">${escapeHtml(r.name)} (${cnt})</button>`;
          })
          .join('')}
      </div>
    </section>

    <section class="card">
      ${filtered.length === 0
        ? `<div class="empty-box">조건에 맞는 탑승객이 없습니다.</div>`
        : filtered
            .map((p) => {
              const hasBeenInvited = Boolean(p.inviteSentAtMillis || p.inviteAccepted);
              return `
          <div class="rider-row" style="flex-direction:column;align-items:stretch;gap:8px;">
            <div class="row-between">
              <div class="rider-info">
                <div class="rider-name">
                  <span>${escapeHtml(p.name)}</span>
                  <span class="badge badge-slate">${escapeHtml(p.employeeId)}</span>
                  ${!p.active ? `<span class="badge badge-red">비활성</span>` : ''}
                  ${p.inviteAccepted ? `<span class="badge badge-teal">연동완료</span>` : p.inviteSentAtMillis ? `<span class="badge badge-primary">발송됨</span>` : `<span class="badge badge-amber">미발송</span>`}
                </div>
                <div class="rider-meta">
                  ${escapeHtml(routeNameOf(p.routeId, state.routes))}${p.department ? ' · ' + escapeHtml(p.department) : ''}${isAdmin && p.phoneNumber ? ' · ' + escapeHtml(p.phoneNumber) : ''}
                </div>
                ${isAdmin ? `<div class="muted-text" style="margin-top:2px;color:var(--primary);">초대코드: <strong>${escapeHtml(p.inviteCode || '미발급')}</strong>${p.inviteSentAtMillis ? ` · 최근 발송 ${escapeHtml(formatDateTimeShort(p.inviteSentAtMillis))}` : ''}</div>` : ''}
              </div>
            </div>
            ${isAdmin
              ? `
              <div class="row-wrap">
                <button class="btn btn-sm btn-soft" data-action="share-invite" data-id="${escapeHtml(p.id)}">${hasBeenInvited ? '🔄 초대코드 재송신' : '📨 초대코드 송신'}</button>
                <button class="btn btn-sm btn-outline" data-action="open-edit-passenger" data-id="${escapeHtml(p.id)}">수정</button>
                <button class="btn btn-sm btn-soft-red" data-action="delete-passenger" data-id="${escapeHtml(p.id)}">삭제</button>
              </div>
            `
              : ''}
          </div>
        `;
            })
            .join('')}
    </section>
  `;
}

// =========================================================================
// TAB 3: 일정/투표 (SCHEDULE & DAILY VOTING)
// =========================================================================
function renderVoteTab() {
  const isAdmin = state.userRole === 'ADMIN';
  const me = getCurrentPassenger();
  const ym = state.voteTargetMonth;
  const weekdays = weekdaysOfMonth(ym);
  const holidayMap = new Map(state.holidays.map((h) => [h.date, h]));
  const session = state.voteSession;

  const activePax = getActivePassengers().filter(
    (p) => !state.voteRouteFilter || p.routeId === state.voteRouteFilter
  );
  const voteByPaxId = new Map(state.monthlyVotes.map((v) => [v.passengerId, v]));
  const myVoteRecord = me ? voteByPaxId.get(me.id) : null;
  const myChoices = myVoteRecord?.dailyChoices || {};

  // Header + Month Picker + Session Banner
  const headerHtml = `
    <section class="card">
      <div class="row-between">
        <div>
          <h1 class="section-title">일자별 탑승 사전 투표</h1>
          <p class="muted-text">모든 탑승객이 날짜별 탑승 인원을 함께 확인할 수 있습니다</p>
        </div>
      </div>

      <div class="date-bar">
        <button class="icon-btn" data-action="shift-vote-month" data-delta="-1" aria-label="이전 월">◀</button>
        <div class="date-bar-label">
          <span>${escapeHtml(formatYearMonthKorean(ym))}</span>
          ${session
            ? session.isOpen
              ? `<span class="badge badge-teal">투표 진행 중</span>`
              : `<span class="badge badge-slate">마감됨</span>`
            : `<span class="badge badge-amber">미오픈</span>`}
        </div>
        <button class="icon-btn" data-action="shift-vote-month" data-delta="1" aria-label="다음 월">▶</button>
      </div>

      ${session
        ? `<p class="sub-text" style="margin-top:8px;"><strong>${escapeHtml(session.title)}</strong>${session.deadlineDate ? ` · 마감 ${escapeHtml(session.deadlineDate)}` : ''}</p>`
        : `<p class="muted-text" style="margin-top:8px;">아직 관리자가 이 달의 투표 회차를 열지 않았어도 미리 일자별 투표를 입력할 수 있습니다.</p>`}

      ${isAdmin
        ? `
        <div class="row-wrap" style="margin-top:10px;">
          <button class="btn btn-sm btn-primary" data-action="open-vote-session-modal">${session ? '투표 공지 재설정' : '투표 오픈 + 전체 공지'}</button>
          ${session
            ? `<button class="btn btn-sm btn-outline" data-action="toggle-vote-session-open">${session.isOpen ? '투표 마감' : '투표 재개'}</button>`
            : ''}
        </div>
      `
        : ''}

      <div class="chips" style="margin-top:10px;">
        <button class="chip ${state.voteSubTab === 'overview' ? 'active' : ''}" data-action="set-vote-subtab" data-sub="overview">📊 전체 일자별 현황</button>
        <button class="chip ${state.voteSubTab === 'myvote' ? 'active' : ''}" data-action="set-vote-subtab" data-sub="myvote">✅ 내 일자별 투표</button>
        <button class="chip ${state.voteSubTab === 'holidays' ? 'active' : ''}" data-action="set-vote-subtab" data-sub="holidays">🚫 휴무일 (${state.holidays.length})</button>
      </div>
    </section>
  `;

  let bodyHtml = '';

  if (state.voteSubTab === 'overview') {
    const routeChips = `
      <div class="chips" style="margin-bottom:10px;">
        <button class="chip ${state.voteRouteFilter === null ? 'active' : ''}" data-action="filter-vote-route" data-route="">전체 노선 (${getActivePassengers().length}명)</button>
        ${state.routes
          .map((r) => {
            const cnt = getActivePassengers().filter((p) => p.routeId === r.id).length;
            return `<button class="chip ${state.voteRouteFilter === r.id ? 'active' : ''}" data-action="filter-vote-route" data-route="${escapeHtml(r.id)}">${escapeHtml(r.name)} (${cnt})</button>`;
          })
          .join('')}
      </div>
    `;

    const rowsHtml = weekdays
      .map((dateIso) => {
        const hol = holidayMap.get(dateIso);
        const morningRiders = [];
        const eveningRiders = [];
        let notRidingCnt = 0;

        activePax.forEach((p) => {
          const ch = voteByPaxId.get(p.id)?.dailyChoices?.[dateIso];
          if (ch === 'BOTH') {
            morningRiders.push(p.name);
            eveningRiders.push(p.name);
          } else if (ch === 'MORNING_ONLY') {
            morningRiders.push(p.name);
          } else if (ch === 'EVENING_ONLY') {
            eveningRiders.push(p.name);
          } else if (ch === 'NOT_RIDING') {
            notRidingCnt++;
          }
        });

        return `
        <button class="overview-date-row" data-action="open-vote-date-detail" data-date="${dateIso}">
          <div class="row-between" style="width:100%;">
            <div class="row">
              <strong>${escapeHtml(formatDateKorean(dateIso))}</strong>
              ${hol ? `<span class="badge badge-red">휴무 · ${escapeHtml(hol.title)}</span>` : ''}
            </div>
            <div class="row">
              <span class="badge badge-primary">출근 ${morningRiders.length}</span>
              <span class="badge" style="background:#F5F3FF;color:#6D28D9;">퇴근 ${eveningRiders.length}</span>
              ${notRidingCnt > 0 ? `<span class="badge badge-slate">미탑승 ${notRidingCnt}</span>` : ''}
            </div>
          </div>
          ${!hol && (morningRiders.length > 0 || eveningRiders.length > 0)
            ? `
            <div class="col" style="gap:4px;margin-top:2px;">
              ${morningRiders.length > 0
                ? `<div class="row-wrap"><span class="muted-text">출근:</span> ${morningRiders.map((n) => `<span class="name-pill morning">${escapeHtml(n)}</span>`).join('')}</div>`
                : ''}
              ${eveningRiders.length > 0
                ? `<div class="row-wrap"><span class="muted-text">퇴근:</span> ${eveningRiders.map((n) => `<span class="name-pill evening">${escapeHtml(n)}</span>`).join('')}</div>`
                : ''}
            </div>
          `
            : `<span class="muted-text">${hol ? '운행 휴무일입니다.' : '아직 투표 인원이 없습니다. (눌러서 상세 보기)'}</span>`}
        </button>
      `;
      })
      .join('');

    bodyHtml = `
      <section class="card">
        <div class="row-between" style="margin-bottom:8px;">
          <h2 class="section-title" style="font-size:15px;">날짜별 탑승자 현황</h2>
          <span class="muted-text">날짜 탭 → 상세 명단</span>
        </div>
        ${routeChips}
        <div class="col" style="gap:8px;">${rowsHtml}</div>
      </section>
    `;
  } else if (state.voteSubTab === 'myvote') {
    if (!me) {
      bodyHtml = `
        <section class="card">
          <div class="empty-box">
            내 프로필이 연동되어 있지 않습니다.<br/>
            <button class="btn btn-primary" style="margin-top:12px;" data-action="open-redeem-invite">초대코드 등록하기</button>
          </div>
        </section>
      `;
    } else {
      const closed = session && !session.isOpen;
      const myRows = weekdays
        .map((dateIso) => {
          const hol = holidayMap.get(dateIso);
          const cur = myChoices[dateIso] || null;
          return `
          <div class="vote-date-card ${hol ? 'holiday' : ''}">
            <div class="row-between">
              <strong>${escapeHtml(formatDateKorean(dateIso))}</strong>
              ${hol
                ? `<span class="badge badge-red">휴무 · ${escapeHtml(hol.title)}</span>`
                : cur
                  ? `<span class="badge badge-primary">${VOTE_CHOICES[cur].shortLabel}</span>`
                  : `<span class="muted-text">미선택</span>`}
            </div>
            ${hol
              ? ''
              : `
              <div class="vote-choice-grid">
                ${['BOTH', 'MORNING_ONLY', 'EVENING_ONLY', 'NOT_RIDING']
                  .map(
                    (ck) => `
                  <button class="vote-btn ${cur === ck ? `active-${ck}` : ''}" ${closed ? 'disabled' : ''} data-action="submit-daily-vote" data-date="${dateIso}" data-choice="${ck}">
                    ${VOTE_CHOICES[ck].shortLabel}
                  </button>`
                  )
                  .join('')}
              </div>
            `}
          </div>
        `;
        })
        .join('');

      bodyHtml = `
        <section class="card">
          <div class="row-between" style="margin-bottom:6px;">
            <div>
              <h2 class="section-title" style="font-size:15px;">${escapeHtml(me.name)}님 일자별 투표</h2>
              <p class="muted-text">평일 전체 일괄 선택 후 필요한 날짜만 바꿀 수 있습니다</p>
            </div>
          </div>
          ${closed ? `<div class="card card-warning" style="padding:10px;margin-bottom:10px;">이 달의 사전 투표가 마감되어 수정할 수 없습니다.</div>` : ''}
          <div class="vote-choice-grid" style="margin-bottom:12px;">
            <button class="btn btn-sm btn-soft" ${closed ? 'disabled' : ''} data-action="bulk-vote" data-choice="BOTH">전체 출퇴근</button>
            <button class="btn btn-sm btn-soft-teal" ${closed ? 'disabled' : ''} data-action="bulk-vote" data-choice="MORNING_ONLY">전체 출근만</button>
            <button class="btn btn-sm btn-outline" ${closed ? 'disabled' : ''} data-action="bulk-vote" data-choice="EVENING_ONLY">전체 퇴근만</button>
            <button class="btn btn-sm btn-outline" ${closed ? 'disabled' : ''} data-action="bulk-vote" data-choice="NOT_RIDING">전체 미탑승</button>
          </div>
          <div class="col" style="gap:8px;">${myRows}</div>
        </section>
      `;
    }
  } else {
    // Holidays management
    bodyHtml = `
      <section class="card">
        <div class="row-between" style="margin-bottom:10px;">
          <div>
            <h2 class="section-title" style="font-size:15px;">버스 미운행 휴무일</h2>
            <p class="muted-text">지정된 휴일은 현황과 사전 투표에서 자동 제외됩니다</p>
          </div>
          ${isAdmin ? `<button class="btn btn-sm btn-primary" data-action="open-add-holiday">+ 휴무일 추가</button>` : ''}
        </div>
        ${state.holidays.length === 0
          ? `<div class="empty-box">등록된 지정 휴무일이 없습니다.</div>`
          : state.holidays
              .map(
                (h) => `
            <div class="rider-row">
              <div>
                <strong>${escapeHtml(formatFullDateKorean(h.date))}</strong>
                <div class="muted-text">${escapeHtml(h.title)}</div>
              </div>
              ${isAdmin ? `<button class="btn btn-sm btn-soft-red" data-action="delete-holiday" data-id="${escapeHtml(h.id)}">삭제</button>` : ''}
            </div>
          `
              )
              .join('')}
      </section>
    `;
  }

  return headerHtml + bodyHtml;
}

// =========================================================================
// TAB 4: 공지/노선 (NOTICES, ROUTES, SETTINGS)
// =========================================================================
function renderNoticesTab() {
  const isAdmin = state.userRole === 'ADMIN';

  const noticesHtml = `
    <section class="card">
      <div class="row-between" style="margin-bottom:8px;">
        <div>
          <h1 class="section-title">실시간 공지사항</h1>
          <p class="muted-text">운행 변경, 사전 투표 안내, 긴급 공지</p>
        </div>
        ${isAdmin ? `<button class="btn btn-sm btn-primary" data-action="open-add-notice">+ 공지 작성</button>` : ''}
      </div>
      ${state.notices.length === 0
        ? `<div class="empty-box">등록된 공지사항이 없습니다.</div>`
        : state.notices
            .map(
              (n) => `
          <div class="rider-row" style="flex-direction:column;align-items:stretch;gap:6px;">
            <div class="row-between">
              <div class="row-wrap">
                ${n.isUrgent ? `<span class="badge badge-red">긴급</span>` : ''}
                <span class="badge badge-primary">${escapeHtml(routeNameOf(n.routeId, state.routes))}</span>
              </div>
              <span class="muted-text">${escapeHtml(formatDateTimeShort(n.createdAtMillis))}</span>
            </div>
            <strong style="font-size:15px;">${escapeHtml(n.title)}</strong>
            <p class="sub-text" style="white-space:pre-line;">${escapeHtml(n.content)}</p>
            <div class="row-between">
              <span class="muted-text">작성: ${escapeHtml(n.author)}</span>
              ${isAdmin ? `<button class="btn btn-sm btn-soft-red" data-action="delete-notice" data-id="${escapeHtml(n.id)}">삭제</button>` : ''}
            </div>
          </div>
        `
            )
            .join('')}
    </section>
  `;

  const routesHtml = `
    <section class="card">
      <div class="row-between" style="margin-bottom:8px;">
        <div>
          <h2 class="section-title" style="font-size:15px;">운행 노선 및 정류장 (${state.routes.length})</h2>
          <p class="muted-text">노선별 출퇴근 시간표 및 경유지</p>
        </div>
        ${isAdmin ? `<button class="btn btn-sm btn-primary" data-action="open-route-editor" data-route="">+ 노선 추가</button>` : ''}
      </div>
      ${state.routes
        .map(
          (r) => `
        <div class="rider-row" style="flex-direction:column;align-items:stretch;gap:8px;">
          <div class="row-between">
            <div>
              <strong>${escapeHtml(r.name)}</strong>
              <div class="muted-text">출근 ${escapeHtml(r.departureTimeMorning)} · 퇴근 ${escapeHtml(r.departureTimeEvening)} · 정원 ${r.capacity}명 · 정류장 ${r.stops.length}개</div>
            </div>
          </div>
          <div class="row-wrap">
            <button class="btn btn-sm btn-soft" data-action="view-route-map" data-route="${escapeHtml(r.id)}">🗺️ 노선도 보기</button>
            ${isAdmin
              ? `
              <button class="btn btn-sm btn-outline" data-action="open-route-editor" data-route="${escapeHtml(r.id)}">편집</button>
              <button class="btn btn-sm btn-soft-red" data-action="delete-route" data-route="${escapeHtml(r.id)}">삭제</button>
            `
              : ''}
          </div>
        </div>
      `
        )
        .join('')}
    </section>
  `;

  const settingsHtml = `
    <section class="card">
      <h2 class="section-title" style="font-size:15px;margin-bottom:8px;">앱 안내 및 설정</h2>
      <div class="col" style="gap:8px;">
        <div class="row-between">
          <span class="sub-text">현재 접속 플랫폼</span>
          <span class="badge badge-teal">웹앱 (iOS · Android · PC)</span>
        </div>
        <div class="row-between">
          <span class="sub-text">클라우드 DB 연동</span>
          <span class="badge badge-primary">Firebase 실시간 연결됨</span>
        </div>
        <div class="divider"></div>
        <div class="row-wrap">
          <button class="btn btn-sm btn-soft" data-action="open-ios-guide">📱 아이폰 홈 화면 추가 방법</button>
          ${isAdmin ? `<button class="btn btn-sm btn-outline" data-action="open-change-pin">관리자 PIN 변경</button>` : ''}
          ${isAdmin && state.currentPassengerId ? `<button class="btn btn-sm btn-outline" data-action="reset-profile">내 프로필 연동 해제</button>` : ''}
          <a class="btn btn-sm btn-outline" href="${ANDROID_APK_URL}" target="_blank" rel="noopener">안드로이드 APK 다운로드</a>
        </div>
        <p class="muted-text" style="margin-top:4px;">
          아이폰(Safari)에서는 하단 <strong>공유(□↑) → 홈 화면에 추가</strong>를 누르면 앱 아이콘으로 바로 실행할 수 있습니다.
        </p>
      </div>
    </section>
  `;

  return noticesHtml + routesHtml + settingsHtml;
}

// =========================================================================
// MODALS
// =========================================================================
function openAdminPinModal() {
  openModal(
    '관리자 모드 전환',
    `
      <p class="sub-text" style="margin-bottom:12px;">설정된 관리자 PIN을 입력해 주세요.</p>
      <div class="field">
        <label for="pin-input">관리자 PIN</label>
        <input id="pin-input" class="input" type="password" inputmode="numeric" maxlength="8" placeholder="PIN 입력" autofocus />
      </div>
      <div class="row" style="margin-top:12px;">
        <button class="btn btn-outline" style="flex:1;" data-close-modal>취소</button>
        <button id="pin-submit" class="btn btn-primary" style="flex:1;">확인</button>
      </div>
    `,
    (sheet) => {
      const input = sheet.querySelector('#pin-input');
      const btn = sheet.querySelector('#pin-submit');
      const submit = async () => {
        const entered = input.value.trim();
        if (!entered) return;
        btn.disabled = true;
        try {
          const enteredHash = await hashAdminPin(entered);
          const expectedHash = await resolveEffectiveAdminPinHash();
          if (enteredHash === expectedHash) {
            closeModal();
            setRole('ADMIN', expectedHash);
            if (!state.cloudAdminPinHash && expectedHash !== DEFAULT_ADMIN_PIN_HASH) {
              api.saveAdminPinHash(expectedHash).catch(() => {});
            }
            showToast('관리자 모드로 전환되었습니다.');
          } else {
            showToast('PIN이 일치하지 않습니다.');
            input.value = '';
            input.focus();
            btn.disabled = false;
          }
        } catch (err) {
          showToast(api.formatFirebaseError(err));
          btn.disabled = false;
        }
      };
      btn.addEventListener('click', submit);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    }
  );
}

function openChangePinModal() {
  openModal(
    '관리자 PIN 변경',
    `
      <p class="sub-text" style="margin-bottom:12px;">새 PIN은 4~8자리 숫자로 입력해 주세요. 변경 시 Android 앱과 웹앱 모든 기기에 즉시 반영됩니다.</p>
      <div class="field">
        <label for="cur-pin">현재 PIN</label>
        <input id="cur-pin" class="input" type="password" inputmode="numeric" maxlength="8" />
      </div>
      <div class="field">
        <label for="new-pin">새 PIN (4~8자리 숫자)</label>
        <input id="new-pin" class="input" type="password" inputmode="numeric" maxlength="8" />
      </div>
      <button id="save-pin-btn" class="btn btn-primary btn-block">PIN 저장 (전체 기기 동기화)</button>
    `,
    (sheet) => {
      const btn = sheet.querySelector('#save-pin-btn');
      btn.addEventListener('click', async () => {
        const cur = sheet.querySelector('#cur-pin').value.trim();
        const next = sheet.querySelector('#new-pin').value.trim();
        if (!isValidPinFormat(next)) return showToast('새 PIN은 4~8자리 숫자로 입력해 주세요.');
        btn.disabled = true;
        try {
          const curHash = await hashAdminPin(cur);
          const expectedHash = await resolveEffectiveAdminPinHash();
          if (curHash !== expectedHash) {
            btn.disabled = false;
            return showToast('현재 PIN이 올바르지 않습니다.');
          }
          const newHash = await hashAdminPin(next);
          await api.saveAdminPinHash(newHash);
          state.cloudAdminPinHash = newHash;
          localStorage.setItem(STORAGE.ADMIN_PIN_HASH, newHash);
          localStorage.setItem(STORAGE.ADMIN_SESSION_HASH, newHash);
          localStorage.removeItem(STORAGE.ADMIN_PIN);
          closeModal();
          showToast('관리자 PIN이 변경되어 모든 기기에 동기화되었습니다.');
        } catch (err) {
          showToast(api.formatFirebaseError(err, 'PIN 저장에 실패했습니다.'));
          btn.disabled = false;
        }
      });
    }
  );
}

function openRedeemInviteModal(prefillCode = '') {
  openModal(
    '초대코드 등록',
    `
      <p class="sub-text" style="margin-bottom:12px;">관리자에게 받은 초대코드(예: BUS-XXXX-XXXX)를 입력하면 본인 사번 프로필이 고정 연동됩니다.</p>
      <div class="field">
        <label for="invite-code-input">초대코드</label>
        <input id="invite-code-input" class="input" type="text" value="${escapeHtml(prefillCode)}" placeholder="BUS-XXXX-XXXX" style="text-transform:uppercase;" />
      </div>
      <button id="redeem-submit" class="btn btn-primary btn-block">프로필 연동하기</button>
    `,
    (sheet) => {
      const input = sheet.querySelector('#invite-code-input');
      const btn = sheet.querySelector('#redeem-submit');
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const pax = await api.redeemInviteCode(input.value);
          setCurrentPassenger(pax.id, true);
          closeModal();
          showToast(`${pax.name}님(${pax.employeeId}) 프로필이 고정 연동되었습니다.`);
        } catch (err) {
          showToast(api.formatFirebaseError(err));
          btn.disabled = false;
        }
      });
    }
  );
}

function openIosHomeScreenGuideModal() {
  openModal(
    '아이폰 바탕화면(홈 화면) 추가 방법',
    `
      <div class="col" style="gap:10px;">
        <div class="card" style="padding:12px;background:var(--surface-alt);">
          <strong>1단계. Safari 브라우저에서 열기</strong>
          <p class="sub-text" style="margin-top:4px;">카카오톡이나 문자 내부 브라우저에서 열었다면, 우측 하단 <strong>Safari로 열기(나침반 아이콘)</strong>를 먼저 눌러 주세요.</p>
        </div>
        <div class="card" style="padding:12px;background:var(--surface-alt);">
          <strong>2단계. 공유(□↑) 버튼 누르기</strong>
          <p class="sub-text" style="margin-top:4px;">Safari 화면 맨 아래 가운데에 있는 <strong>공유 버튼(네모 위 화살표 □↑)</strong>을 눌러 주세요.</p>
        </div>
        <div class="card" style="padding:12px;background:var(--surface-alt);">
          <strong>3단계. '홈 화면에 추가' 선택</strong>
          <p class="sub-text" style="margin-top:4px;">메뉴를 살짝 위로 올려 <strong>'홈 화면에 추가'</strong>를 누른 뒤, 우측 상단 <strong>'추가'</strong>를 눌러 주세요.</p>
        </div>
        <div class="card" style="padding:12px;background:var(--primary-soft);border-color:var(--primary-border);">
          <strong>4단계. 바탕화면 아이콘으로 실행</strong>
          <p class="sub-text" style="margin-top:4px;">바탕화면에 생성된 <strong>'출퇴근 버스'</strong> 아이콘을 누르면 주소창 없는 앱 화면으로 바로 실행됩니다.</p>
        </div>
      </div>
    `
  );
}

function openSelectProfileModal() {
  const active = getActivePassengers();
  openModal(
    '내 프로필 선택',
    active.length === 0
      ? `<div class="empty-box">등록된 탑승객이 없습니다. 관리자에게 초대코드를 요청해 주세요.</div>`
      : `
        <p class="sub-text" style="margin-bottom:10px;">초대코드가 있다면 [초대코드 등록]을 권장합니다.</p>
        <div class="col">
          ${active
            .map(
              (p) => `
            <button class="overview-date-row" data-pick-pax="${escapeHtml(p.id)}">
              <div class="row-between" style="width:100%;">
                <strong>${escapeHtml(p.name)} (${escapeHtml(p.employeeId)})</strong>
                <span class="muted-text">${escapeHtml(routeNameOf(p.routeId, state.routes))}</span>
              </div>
            </button>
          `
            )
            .join('')}
        </div>
      `,
    (sheet) => {
      sheet.querySelectorAll('[data-pick-pax]').forEach((btn) => {
        btn.addEventListener('click', () => {
          setCurrentPassenger(btn.dataset.pickPax, false);
          closeModal();
          showToast('프로필이 선택되었습니다.');
        });
      });
    }
  );
}

function openAdminSelfProfileModal() {
  const me = getCurrentPassenger();
  const routeOpts = state.routes
    .map((r) => `<option value="${escapeHtml(r.id)}" ${me?.routeId === r.id ? 'selected' : ''}>${escapeHtml(r.name)}</option>`)
    .join('');

  openModal(
    me ? '관리자 본인 정보 수정' : '관리자 본인 정보 등록',
    `
      <div class="field"><label>사번 *</label><input id="ap-emp" class="input" value="${escapeHtml(me?.employeeId || '')}" placeholder="예: EMP-001" /></div>
      <div class="field"><label>이름 *</label><input id="ap-name" class="input" value="${escapeHtml(me?.name || '')}" placeholder="홍길동" /></div>
      <div class="field"><label>부서</label><input id="ap-dept" class="input" value="${escapeHtml(me?.department || '')}" placeholder="총무팀" /></div>
      <div class="field"><label>배정 노선</label><select id="ap-route" class="select">${routeOpts}</select></div>
      <div class="field"><label>연락처</label><input id="ap-phone" class="input" value="${escapeHtml(me?.phoneNumber || '')}" placeholder="010-0000-0000" /></div>
      <button id="ap-save" class="btn btn-primary btn-block">저장</button>
    `,
    (sheet) => {
      const btn = sheet.querySelector('#ap-save');
      btn.addEventListener('click', async () => {
        const emp = sheet.querySelector('#ap-emp').value.trim().toUpperCase();
        const name = sheet.querySelector('#ap-name').value.trim();
        const dept = sheet.querySelector('#ap-dept').value.trim();
        const routeId = sheet.querySelector('#ap-route').value;
        const phone = sheet.querySelector('#ap-phone').value.trim();
        if (!emp || !name) return showToast('사번과 이름을 입력해 주세요.');
        btn.disabled = true;
        try {
          const existingByEmp = state.passengers.find((p) => p.employeeId.toUpperCase() === emp);
          let saved;
          if (me) {
            saved = await api.updatePassenger({ ...me, employeeId: emp, name, department: dept, routeId, phoneNumber: phone, active: true });
          } else if (existingByEmp) {
            saved = await api.updatePassenger({ ...existingByEmp, name, department: dept, routeId, phoneNumber: phone, active: true });
          } else {
            saved = await api.addPassenger({ employeeId: emp, name, department: dept, routeId, phoneNumber: phone });
          }
          setCurrentPassenger(saved.id, false);
          closeModal();
          showToast('관리자 본인 정보가 저장되었습니다.');
        } catch (err) {
          showToast(api.formatFirebaseError(err));
          btn.disabled = false;
        }
      });
    }
  );
}

function openLateReportModal() {
  const me = getCurrentPassenger();
  if (!me) return;
  openModal(
    '지각 예상 신고',
    `
      <p class="sub-text" style="margin-bottom:10px;">${escapeHtml(formatDateKorean(state.selectedDate))} ${COMMUTE_TYPES[state.commuteType].shortLabel} 지연 예상 시간을 선택해 주세요.</p>
      <div class="vote-choice-grid" style="margin-bottom:12px;">
        <button class="btn btn-sm btn-soft-amber" data-delay="5">+5분</button>
        <button class="btn btn-sm btn-soft-amber" data-delay="10">+10분</button>
        <button class="btn btn-sm btn-soft-amber" data-delay="15">+15분</button>
        <button class="btn btn-sm btn-soft-amber" data-delay="20">+20분</button>
      </div>
      <div class="field">
        <label for="late-min">지연 시간 (분)</label>
        <input id="late-min" class="input" type="number" min="1" max="120" value="5" />
      </div>
      <div class="field">
        <label for="late-reason">사유 (선택)</label>
        <input id="late-reason" class="input" placeholder="예: 지하철 지연" />
      </div>
      <button id="late-submit" class="btn btn-amber btn-block">지각 신고 전송</button>
    `,
    (sheet) => {
      const minInput = sheet.querySelector('#late-min');
      sheet.querySelectorAll('[data-delay]').forEach((b) => {
        b.addEventListener('click', () => { minInput.value = b.dataset.delay; });
      });
      const submitBtn = sheet.querySelector('#late-submit');
      submitBtn.addEventListener('click', async () => {
        submitBtn.disabled = true;
        try {
          await api.reportLate(me, state.selectedDate, state.commuteType, Number(minInput.value), sheet.querySelector('#late-reason').value);
          closeModal();
          showToast(`+${minInput.value}분 지각 신고가 등록되었습니다.`);
        } catch (err) {
          showToast(api.formatFirebaseError(err));
          submitBtn.disabled = false;
        }
      });
    }
  );
}

function openPassengerFormModal(existing = null) {
  const routeOpts = state.routes
    .map((r) => `<option value="${escapeHtml(r.id)}" ${existing?.routeId === r.id ? 'selected' : ''}>${escapeHtml(r.name)}</option>`)
    .join('');

  openModal(
    existing ? '탑승객 정보 수정' : '신규 탑승객 등록',
    `
      <div class="field"><label>사번 *</label><input id="pf-emp" class="input" value="${escapeHtml(existing?.employeeId || '')}" placeholder="예: EMP-101" /></div>
      <div class="field"><label>이름 *</label><input id="pf-name" class="input" value="${escapeHtml(existing?.name || '')}" placeholder="홍길동" /></div>
      <div class="field"><label>부서</label><input id="pf-dept" class="input" value="${escapeHtml(existing?.department || '')}" placeholder="운영팀" /></div>
      <div class="field"><label>배정 노선</label><select id="pf-route" class="select">${routeOpts}</select></div>
      <div class="field"><label>연락처</label><input id="pf-phone" class="input" value="${escapeHtml(existing?.phoneNumber || '')}" placeholder="010-1234-5678" /></div>
      ${existing
        ? `<label class="row" style="margin-bottom:12px;"><input id="pf-active" type="checkbox" ${existing.active ? 'checked' : ''} /> <span>활성 탑승객 (체크 해제 시 통계/투표에서 제외)</span></label>`
        : ''}
      <button id="pf-save" class="btn btn-primary btn-block">${existing ? '수정 저장' : '등록하기'}</button>
    `,
    (sheet) => {
      const btn = sheet.querySelector('#pf-save');
      btn.addEventListener('click', async () => {
        const emp = sheet.querySelector('#pf-emp').value.trim();
        const name = sheet.querySelector('#pf-name').value.trim();
        const dept = sheet.querySelector('#pf-dept').value.trim();
        const routeId = sheet.querySelector('#pf-route').value;
        const phone = sheet.querySelector('#pf-phone').value.trim();
        if (!emp || !name) return showToast('사번과 이름을 입력해 주세요.');
        btn.disabled = true;
        try {
          if (existing) {
            const active = sheet.querySelector('#pf-active').checked;
            await api.updatePassenger({ ...existing, employeeId: emp, name, department: dept, routeId, phoneNumber: phone, active });
            showToast('탑승객 정보가 수정되었습니다.');
          } else {
            await api.addPassenger({ employeeId: emp, name, department: dept, routeId, phoneNumber: phone });
            showToast('신규 탑승객이 등록되었습니다.');
          }
          closeModal();
        } catch (err) {
          showToast(api.formatFirebaseError(err));
          btn.disabled = false;
        }
      });
    }
  );
}

function openInviteShareModal(passenger) {
  let currentCode = passenger.inviteCode || generateInviteCode();
  const hasBeenInvited = Boolean(passenger.inviteSentAtMillis || passenger.inviteAccepted);
  const initialMsg = buildInviteMessage({ ...passenger, inviteCode: currentCode }, state.routes);

  openModal(
    hasBeenInvited ? `${passenger.name}님 초대코드 재송신 · 재발급` : `${passenger.name}님 초대코드 송신`,
    `
      ${passenger.inviteSentAtMillis
        ? `<p class="muted-text" style="color:var(--primary);margin-bottom:10px;">최근 발송: ${escapeHtml(formatDateTimeShort(passenger.inviteSentAtMillis))} · ${passenger.inviteAccepted ? '연동 완료' : '미연동 (재송신 가능)'}</p>`
        : ''}
      <div class="field">
        <label for="inv-code">초대코드 (기존 코드 유지 또는 재발급)</label>
        <input id="inv-code" class="input" value="${escapeHtml(currentCode)}" style="text-transform:uppercase;font-weight:700;" />
      </div>
      <div class="row" style="margin-bottom:12px;">
        <button id="inv-regen" type="button" class="btn btn-sm btn-outline" style="flex:1;">🔄 새 코드 재발급</button>
        <button id="inv-copy-code" type="button" class="btn btn-sm btn-soft" style="flex:1;">📋 코드만 복사</button>
      </div>
      <div class="field">
        <label for="inv-msg">초대 메시지 (안드로이드 APK + 아이폰 웹앱 링크 포함)</label>
        <textarea id="inv-msg" class="textarea" rows="8">${escapeHtml(initialMsg)}</textarea>
      </div>
      <div class="row-wrap">
        <button id="inv-copy" class="btn btn-primary" style="flex:1;">📋 ${hasBeenInvited ? '재송신 문구 복사' : '문구 복사'}</button>
        ${navigator.share ? `<button id="inv-share" class="btn btn-teal" style="flex:1;">📤 공유하기</button>` : ''}
        ${passenger.phoneNumber ? `<a id="inv-sms" class="btn btn-outline" href="sms:${encodeURIComponent(passenger.phoneNumber)}?body=${encodeURIComponent(initialMsg)}">💬 ${hasBeenInvited ? '문자 재송신' : '문자'}</a>` : ''}
      </div>
    `,
    (sheet) => {
      const codeInput = sheet.querySelector('#inv-code');
      const msgArea = sheet.querySelector('#inv-msg');
      const smsLink = sheet.querySelector('#inv-sms');

      const syncMessage = () => {
        currentCode = codeInput.value.trim().toUpperCase() || generateInviteCode();
        const nextMsg = buildInviteMessage({ ...passenger, inviteCode: currentCode }, state.routes);
        msgArea.value = nextMsg;
        if (smsLink) {
          smsLink.href = `sms:${encodeURIComponent(passenger.phoneNumber)}?body=${encodeURIComponent(nextMsg)}`;
        }
      };

      const markSent = () => {
        currentCode = codeInput.value.trim().toUpperCase() || currentCode;
        return api.markInviteSent(passenger.id, currentCode).catch(() => {});
      };

      const copyText = async (text) => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          const tmp = document.createElement('textarea');
          tmp.value = text;
          document.body.appendChild(tmp);
          tmp.select();
          document.execCommand('copy');
          tmp.remove();
        }
      };

      codeInput.addEventListener('input', syncMessage);

      sheet.querySelector('#inv-regen').addEventListener('click', () => {
        codeInput.value = generateInviteCode();
        syncMessage();
        showToast('새 초대코드가 생성되었습니다. 복사/전송 시 자동 저장됩니다.');
      });

      sheet.querySelector('#inv-copy-code').addEventListener('click', async () => {
        syncMessage();
        await copyText(currentCode);
        await markSent();
        showToast(`초대코드(${currentCode}) 복사 및 저장 완료`);
      });

      sheet.querySelector('#inv-copy').addEventListener('click', async () => {
        await copyText(msgArea.value);
        await markSent();
        showToast('초대 메시지가 복사되고 발송 기록이 저장되었습니다.');
      });

      sheet.querySelector('#inv-share')?.addEventListener('click', async () => {
        try {
          await navigator.share({ title: '출퇴근 버스 앱 초대', text: msgArea.value });
          await markSent();
        } catch (_) {}
      });

      smsLink?.addEventListener('click', markSent);
    }
  );
}

function openRouteMapModal(route) {
  const stopsHtml =
    route.stops.length === 0
      ? `<div class="empty-box">등록된 경유 정류장이 없습니다.</div>`
      : `
      <div class="timeline">
        ${route.stops
          .map(
            (s, i) => `
          <div class="timeline-item">
            <div class="timeline-rail">
              <div class="timeline-dot"></div>
              <div class="timeline-line"></div>
            </div>
            <div style="flex:1;">
              <div class="row-between">
                <strong>${i + 1}. ${escapeHtml(s.name)}</strong>
                <span class="badge badge-primary">출근 ${escapeHtml(s.morningTime || '-')} / 퇴근 ${escapeHtml(s.eveningTime || '-')}</span>
              </div>
              ${s.description ? `<p class="muted-text" style="margin-top:2px;">${escapeHtml(s.description)}</p>` : ''}
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    `;

  openModal(
    route.name,
    `
      <div class="row-wrap" style="margin-bottom:14px;">
        <span class="badge badge-teal">출근 출발 ${escapeHtml(route.departureTimeMorning)}</span>
        <span class="badge badge-primary">퇴근 출발 ${escapeHtml(route.departureTimeEvening)}</span>
        <span class="badge badge-slate">정원 ${route.capacity}명</span>
      </div>
      ${stopsHtml}
    `
  );
}

function openRouteEditorModal(existing = null) {
  let stops = existing ? existing.stops.map((s) => ({ ...s })) : [];

  const renderStopsEditor = (container) => {
    container.innerHTML = stops
      .map(
        (s, idx) => `
      <div class="card" style="padding:10px;margin-bottom:8px;background:var(--surface-alt);">
        <div class="row-between" style="margin-bottom:6px;">
          <strong style="font-size:13px;">정류장 ${idx + 1}</strong>
          <button type="button" class="btn btn-sm btn-soft-red" data-rm-stop="${idx}">삭제</button>
        </div>
        <input class="input" style="margin-bottom:6px;" data-stop-field="name" data-idx="${idx}" placeholder="정류장 이름" value="${escapeHtml(s.name)}" />
        <div class="row" style="margin-bottom:6px;">
          <input class="input" data-stop-field="morningTime" data-idx="${idx}" placeholder="출근 시간 (07:40)" value="${escapeHtml(s.morningTime)}" />
          <input class="input" data-stop-field="eveningTime" data-idx="${idx}" placeholder="퇴근 시간 (18:50)" value="${escapeHtml(s.eveningTime)}" />
        </div>
        <input class="input" data-stop-field="description" data-idx="${idx}" placeholder="승차 위치 설명 (선택)" value="${escapeHtml(s.description)}" />
      </div>
    `
      )
      .join('');

    container.querySelectorAll('[data-rm-stop]').forEach((b) => {
      b.addEventListener('click', () => {
        stops.splice(Number(b.dataset.rmStop), 1);
        renderStopsEditor(container);
      });
    });
    container.querySelectorAll('[data-stop-field]').forEach((inp) => {
      inp.addEventListener('input', () => {
        stops[Number(inp.dataset.idx)][inp.dataset.stopField] = inp.value;
      });
    });
  };

  openModal(
    existing ? '노선 편집' : '새 노선 추가',
    `
      <div class="field"><label>노선명 *</label><input id="re-name" class="input" value="${escapeHtml(existing?.name || '')}" placeholder="예: 4호차 (수원 → 본사)" /></div>
      <div class="row">
        <div class="field" style="flex:1;"><label>출근 출발</label><input id="re-morn" class="input" value="${escapeHtml(existing?.departureTimeMorning || '07:40')}" /></div>
        <div class="field" style="flex:1;"><label>퇴근 출발</label><input id="re-eve" class="input" value="${escapeHtml(existing?.departureTimeEvening || '18:20')}" /></div>
        <div class="field" style="width:88px;"><label>정원</label><input id="re-cap" class="input" type="number" value="${existing?.capacity || 25}" /></div>
      </div>
      <div class="row-between" style="margin:8px 0;">
        <strong style="font-size:14px;">경유 정류장</strong>
        <button id="re-add-stop" type="button" class="btn btn-sm btn-soft">+ 정류장 추가</button>
      </div>
      <div id="re-stops-box"></div>
      <button id="re-save" class="btn btn-primary btn-block" style="margin-top:10px;">노선 저장</button>
    `,
    (sheet) => {
      const stopsBox = sheet.querySelector('#re-stops-box');
      renderStopsEditor(stopsBox);
      sheet.querySelector('#re-add-stop').addEventListener('click', () => {
        stops.push({ id: '', name: '', morningTime: '', eveningTime: '', description: '' });
        renderStopsEditor(stopsBox);
      });
      const saveBtn = sheet.querySelector('#re-save');
      saveBtn.addEventListener('click', async () => {
        const name = sheet.querySelector('#re-name').value.trim();
        if (!name) return showToast('노선명을 입력해 주세요.');
        saveBtn.disabled = true;
        try {
          await api.saveRoute({
            id: existing?.id || '',
            name,
            departureTimeMorning: sheet.querySelector('#re-morn').value.trim(),
            departureTimeEvening: sheet.querySelector('#re-eve').value.trim(),
            capacity: Number(sheet.querySelector('#re-cap').value) || 25,
            stops
          });
          closeModal();
          showToast('노선이 저장되었습니다.');
        } catch (err) {
          showToast(api.formatFirebaseError(err));
          saveBtn.disabled = false;
        }
      });
    }
  );
}

function openVoteDateDetailModal(dateIso) {
  const activePax = getActivePassengers().filter(
    (p) => !state.voteRouteFilter || p.routeId === state.voteRouteFilter
  );
  const voteByPaxId = new Map(state.monthlyVotes.map((v) => [v.passengerId, v]));

  const morning = [];
  const evening = [];
  const notRiding = [];
  const unvoted = [];

  activePax.forEach((p) => {
    const ch = voteByPaxId.get(p.id)?.dailyChoices?.[dateIso];
    if (ch === 'BOTH') {
      morning.push(p);
      evening.push(p);
    } else if (ch === 'MORNING_ONLY') {
      morning.push(p);
    } else if (ch === 'EVENING_ONLY') {
      evening.push(p);
    } else if (ch === 'NOT_RIDING') {
      notRiding.push(p);
    } else {
      unvoted.push(p);
    }
  });

  const renderGroup = (title, list, badgeClass) => `
    <div style="margin-bottom:12px;">
      <div class="row-between" style="margin-bottom:6px;">
        <strong style="font-size:14px;">${title}</strong>
        <span class="badge ${badgeClass}">${list.length}명</span>
      </div>
      ${list.length === 0
        ? `<p class="muted-text">해당 인원 없음</p>`
        : `<div class="row-wrap">${list.map((p) => `<span class="name-pill">${escapeHtml(p.name)} (${escapeHtml(routeNameOf(p.routeId, state.routes).split(' ')[0])})</span>`).join('')}</div>`}
    </div>
  `;

  openModal(
    `${formatFullDateKorean(dateIso)} 탑승자 명단`,
    `
      ${renderGroup('☀️ 출근 탑승 예정', morning, 'badge-primary')}
      ${renderGroup('🌙 퇴근 탑승 예정', evening, 'badge-teal')}
      ${renderGroup('미탑승 응답', notRiding, 'badge-slate')}
      ${renderGroup('미투표 인원', unvoted, 'badge-amber')}
      <button id="jump-home-date" class="btn btn-soft btn-block" style="margin-top:8px;">이 날짜 현황 대시보드에서 보기</button>
    `,
    (sheet) => {
      sheet.querySelector('#jump-home-date').addEventListener('click', () => {
        closeModal();
        state.activeTab = 'home';
        setSelectedDate(dateIso);
      });
    }
  );
}

function openVoteSessionModal() {
  const ym = state.voteTargetMonth;
  const existing = state.voteSession;
  openModal(
    `${formatYearMonthKorean(ym)} 사전 투표 오픈`,
    `
      <div class="field"><label>투표 제목</label><input id="vs-title" class="input" value="${escapeHtml(existing?.title || `${formatYearMonthKorean(ym)} 출퇴근 버스 탑승 사전 투표`)}" /></div>
      <div class="field"><label>마감일 (YYYY-MM-DD)</label><input id="vs-deadline" class="input" type="date" value="${escapeHtml(existing?.deadlineDate || todayDateString())}" /></div>
      <p class="muted-text" style="margin-bottom:12px;">저장 시 전체 탑승객에게 사전 투표 안내 공지가 자동 등록됩니다.</p>
      <button id="vs-save" class="btn btn-primary btn-block">투표 오픈 및 공지 발송</button>
    `,
    (sheet) => {
      const btn = sheet.querySelector('#vs-save');
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await api.openMonthlyVoteSession(ym, sheet.querySelector('#vs-title').value, sheet.querySelector('#vs-deadline').value);
          closeModal();
          showToast('사전 투표가 오픈되고 공지가 발송되었습니다.');
        } catch (err) {
          showToast(api.formatFirebaseError(err));
          btn.disabled = false;
        }
      });
    }
  );
}

function openAddHolidayModal() {
  openModal(
    '버스 미운행 휴무일 추가',
    `
      <div class="field"><label>날짜 *</label><input id="hd-date" class="input" type="date" value="${todayDateString()}" /></div>
      <div class="field"><label>휴무 사유 *</label><input id="hd-title" class="input" placeholder="예: 창립기념일 / 임시공휴일" /></div>
      <button id="hd-save" class="btn btn-primary btn-block">휴무일 등록</button>
    `,
    (sheet) => {
      const btn = sheet.querySelector('#hd-save');
      btn.addEventListener('click', async () => {
        const dt = sheet.querySelector('#hd-date').value;
        const title = sheet.querySelector('#hd-title').value.trim();
        if (!dt) return showToast('날짜를 선택해 주세요.');
        btn.disabled = true;
        try {
          await api.addHoliday(dt, title || '지정 휴무일');
          closeModal();
          showToast('휴무일이 등록되었습니다.');
        } catch (err) {
          showToast(api.formatFirebaseError(err));
          btn.disabled = false;
        }
      });
    }
  );
}

function openAddNoticeModal() {
  const routeOpts =
    `<option value="">전체 노선 공지</option>` +
    state.routes.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)}</option>`).join('');

  openModal(
    '공지사항 작성',
    `
      <div class="field"><label>대상 노선</label><select id="nt-route" class="select">${routeOpts}</select></div>
      <div class="field"><label>제목 *</label><input id="nt-title" class="input" placeholder="공지 제목" /></div>
      <div class="field"><label>내용 *</label><textarea id="nt-content" class="textarea" placeholder="공지 내용을 입력해 주세요"></textarea></div>
      <div class="field"><label>작성자</label><input id="nt-author" class="input" value="운행 관리자" /></div>
      <label class="row" style="margin-bottom:12px;"><input id="nt-urgent" type="checkbox" /> <span>긴급 공지로 강조 표시</span></label>
      <button id="nt-save" class="btn btn-primary btn-block">공지 등록</button>
    `,
    (sheet) => {
      const btn = sheet.querySelector('#nt-save');
      btn.addEventListener('click', async () => {
        const title = sheet.querySelector('#nt-title').value.trim();
        const content = sheet.querySelector('#nt-content').value.trim();
        if (!title || !content) return showToast('제목과 내용을 입력해 주세요.');
        btn.disabled = true;
        try {
          await api.addNotice({
            title,
            content,
            author: sheet.querySelector('#nt-author').value.trim(),
            routeId: sheet.querySelector('#nt-route').value || null,
            isUrgent: sheet.querySelector('#nt-urgent').checked
          });
          closeModal();
          showToast('공지사항이 등록되었습니다.');
        } catch (err) {
          showToast(api.formatFirebaseError(err));
          btn.disabled = false;
        }
      });
    }
  );
}

// =========================================================================
// EVENT DELEGATION
// =========================================================================
navButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    state.activeTab = btn.dataset.tab;
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
});

mainEl.addEventListener('input', (e) => {
  if (e.target.id === 'passenger-search-input') {
    state.passengerSearch = e.target.value;
    render();
  } else if (e.target.id === 'gate-invite-input') {
    state.pendingInviteCode = e.target.value.toUpperCase();
  }
});

mainEl.addEventListener('keydown', (e) => {
  if (e.target.id === 'gate-invite-input' && e.key === 'Enter') {
    document.getElementById('gate-redeem-btn')?.click();
  }
});

mainEl.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;

  try {
    switch (action) {
      case 'gate-redeem-invite': {
        const input = document.getElementById('gate-invite-input');
        const code = (input ? input.value : state.pendingInviteCode).trim();
        if (!code) {
          showToast('초대코드를 입력해 주세요.');
          return;
        }
        el.disabled = true;
        try {
          const pax = await api.redeemInviteCode(code);
          state.pendingInviteCode = '';
          setCurrentPassenger(pax.id, true);
          showToast(`${pax.name}님(${pax.employeeId}) 프로필이 고정 연동되었습니다.`);
        } catch (err) {
          showToast(api.formatFirebaseError(err));
          el.disabled = false;
        }
        break;
      }

      case 'switch-role':
        if (state.userRole === 'ADMIN') {
          setRole('PASSENGER');
          showToast('탑승객 모드로 전환되었습니다.');
        } else {
          openAdminPinModal();
        }
        break;

      case 'shift-date':
        setSelectedDate(shiftDateISO(state.selectedDate, Number(el.dataset.delta)));
        break;
      case 'select-today':
        setSelectedDate(todayDateString());
        break;
      case 'select-tomorrow':
        setSelectedDate(shiftDateISO(todayDateString(), 1));
        break;
      case 'set-commute':
        setCommuteType(el.dataset.type);
        break;
      case 'filter-home-route':
        state.selectedRouteId = el.dataset.route || null;
        render();
        break;
      case 'set-home-rider-tab':
        state.homeRiderTab = el.dataset.tab;
        render();
        break;

      case 'view-route-map': {
        const r = state.routes.find((x) => x.id === el.dataset.route);
        if (r) openRouteMapModal(r);
        break;
      }

      case 'open-redeem-invite':
        openRedeemInviteModal();
        break;
      case 'open-select-profile':
        openSelectProfileModal();
        break;
      case 'open-admin-profile':
        openAdminSelfProfileModal();
        break;
      case 'goto-vote-for-date':
        state.activeTab = 'vote';
        state.voteSubTab = 'myvote';
        setVoteTargetMonth(state.selectedDate.slice(0, 7));
        break;

      case 'toggle-self-checkin': {
        const me = getCurrentPassenger();
        if (!me) return;
        const res = await api.toggleCheckIn(me, state.selectedDate, state.commuteType, 'SELF_CHECK');
        showToast(res.status === 'boarded' ? '탑승 완료 체크되었습니다.' : '탑승 체크가 취소되었습니다.');
        break;
      }
      case 'open-late-modal':
        openLateReportModal();
        break;
      case 'cancel-self-late': {
        const me = getCurrentPassenger();
        const late = me ? getLateMap().get(me.id) : null;
        if (late) {
          await api.cancelLateReport(late.id);
          showToast('지각 신고가 취소되었습니다.');
        }
        break;
      }
      case 'admin-toggle-checkin': {
        const pax = state.passengers.find((p) => p.id === el.dataset.id);
        if (!pax) return;
        const res = await api.toggleCheckIn(pax, state.selectedDate, state.commuteType, 'ADMIN_CHECK');
        showToast(res.status === 'boarded' ? `${pax.name}님 탑승 처리됨` : `${pax.name}님 탑승 취소됨`);
        break;
      }

      // Passengers tab
      case 'filter-pax-route':
        state.passengerRouteFilter = el.dataset.route || null;
        if (!el.dataset.route) state.passengerPendingInviteOnly = false;
        render();
        break;
      case 'toggle-pax-pending':
        state.passengerPendingInviteOnly = !state.passengerPendingInviteOnly;
        render();
        break;
      case 'open-add-passenger':
        openPassengerFormModal(null);
        break;
      case 'open-edit-passenger': {
        const pax = state.passengers.find((p) => p.id === el.dataset.id);
        if (pax) openPassengerFormModal(pax);
        break;
      }
      case 'share-invite': {
        const pax = state.passengers.find((p) => p.id === el.dataset.id);
        if (pax) openInviteShareModal(pax);
        break;
      }
      case 'delete-passenger': {
        const pax = state.passengers.find((p) => p.id === el.dataset.id);
        if (!pax) return;
        if (!confirm(`${pax.name}(${pax.employeeId})님을 삭제할까요?\n관련 탑승기록·지각신고·투표도 함께 정리됩니다.`)) return;
        await api.deletePassenger(pax.id);
        if (state.currentPassengerId === pax.id) setCurrentPassenger(null, false);
        showToast(`${pax.name}님이 삭제되었습니다.`);
        break;
      }

      // Vote tab
      case 'shift-vote-month':
        setVoteTargetMonth(shiftYearMonth(state.voteTargetMonth, Number(el.dataset.delta)));
        break;
      case 'set-vote-subtab':
        state.voteSubTab = el.dataset.sub;
        render();
        break;
      case 'filter-vote-route':
        state.voteRouteFilter = el.dataset.route || null;
        render();
        break;
      case 'open-vote-date-detail':
        openVoteDateDetailModal(el.dataset.date);
        break;
      case 'open-vote-session-modal':
        openVoteSessionModal();
        break;
      case 'toggle-vote-session-open':
        if (state.voteSession) {
          const nextOpen = !state.voteSession.isOpen;
          await api.setMonthlyVoteSessionOpen(state.voteTargetMonth, nextOpen);
          showToast(nextOpen ? '사전 투표가 재개되었습니다.' : '사전 투표가 마감되었습니다.');
        }
        break;
      case 'submit-daily-vote': {
        const me = getCurrentPassenger();
        if (!me) return showToast('먼저 내 프로필을 연동해 주세요.');
        await api.submitDailyVote(state.voteTargetMonth, me, el.dataset.date, el.dataset.choice);
        showToast(`${formatDateKorean(el.dataset.date)} → ${VOTE_CHOICES[el.dataset.choice].shortLabel} 저장됨`);
        break;
      }
      case 'bulk-vote': {
        const me = getCurrentPassenger();
        if (!me) return showToast('먼저 내 프로필을 연동해 주세요.');
        const holidaySet = new Set(state.holidays.map((h) => h.date));
        const dates = weekdaysOfMonth(state.voteTargetMonth).filter((d) => !holidaySet.has(d));
        const map = {};
        dates.forEach((d) => { map[d] = el.dataset.choice; });
        await api.submitBulkMonthlyVote(state.voteTargetMonth, me, map);
        showToast(`평일 ${dates.length}일을 '${VOTE_CHOICES[el.dataset.choice].shortLabel}'(으)로 일괄 저장했습니다.`);
        break;
      }
      case 'open-add-holiday':
        openAddHolidayModal();
        break;
      case 'delete-holiday':
        if (!confirm('이 휴무일을 삭제할까요?')) return;
        await api.deleteHoliday(el.dataset.id);
        showToast('휴무일이 삭제되었습니다.');
        break;

      // Notices & Routes tab
      case 'open-add-notice':
        openAddNoticeModal();
        break;
      case 'delete-notice':
        if (!confirm('이 공지사항을 삭제할까요?')) return;
        await api.deleteNotice(el.dataset.id);
        showToast('공지사항이 삭제되었습니다.');
        break;
      case 'open-route-editor': {
        const r = el.dataset.route ? state.routes.find((x) => x.id === el.dataset.route) : null;
        openRouteEditorModal(r);
        break;
      }
      case 'delete-route': {
        const r = state.routes.find((x) => x.id === el.dataset.route);
        if (!r) return;
        if (!confirm(`'${r.name}' 노선을 삭제할까요?`)) return;
        await api.deleteRoute(r.id);
        if (state.selectedRouteId === r.id) state.selectedRouteId = null;
        showToast('노선이 삭제되었습니다.');
        break;
      }
      case 'open-ios-guide':
        openIosHomeScreenGuideModal();
        break;
      case 'open-change-pin':
        openChangePinModal();
        break;
      case 'reset-profile':
        if (!confirm('현재 기기의 프로필 연동을 해제할까요?')) return;
        setCurrentPassenger(null, false);
        showToast('프로필 연동이 해제되었습니다.');
        break;
    }
  } catch (err) {
    showToast(api.formatFirebaseError(err));
  }
});

// =========================================================================
// iOS INSTALL BANNER & SERVICE WORKER & BOOTSTRAP
// =========================================================================
function initIosInstallBanner() {
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const dismissed = localStorage.getItem(STORAGE.IOS_BANNER_DISMISSED) === '1';
  const banner = document.getElementById('ios-install-banner');
  if (isIos && !isStandalone && !dismissed) {
    banner.classList.remove('hidden');
  }
  banner?.querySelector('.ios-banner-text')?.addEventListener('click', () => {
    openIosHomeScreenGuideModal();
  });
  document.getElementById('ios-banner-close')?.addEventListener('click', () => {
    banner.classList.add('hidden');
    localStorage.setItem(STORAGE.IOS_BANNER_DISMISSED, '1');
  });
}

function handleInviteCodeUrlParam() {
  const params = new URLSearchParams(window.location.search);
  const code = (params.get('code') || '').trim().toUpperCase();
  if (!code) return;
  params.delete('code');
  const nextUrl = window.location.pathname + (params.toString() ? `?${params.toString()}` : '') + window.location.hash;
  window.history.replaceState({}, '', nextUrl);
  if (!state.currentPassengerId) {
    state.pendingInviteCode = code;
    if (isAuthenticatedAccess()) {
      openRedeemInviteModal(code);
    } else {
      render();
    }
  }
}

async function bootstrap() {
  initIosInstallBanner();
  handleInviteCodeUrlParam();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  try {
    await api.ensureAuthenticated();
  } catch (err) {
    state.cloudError = api.formatFirebaseError(err, 'Firebase 익명 로그인에 실패했습니다.');
  }

  // 클라우드 공유 관리자 PIN 해시 구독 및 기존 로컬 PIN 자동 마이그레이션
  unsubs.adminPin = api.observeAdminPinHash(async (remoteHash) => {
    state.cloudAdminPinHash = remoteHash;
    const legacyPlain = (localStorage.getItem(STORAGE.ADMIN_PIN) || '').trim();

    if (!remoteHash) {
      if (!state.adminPinSyncedOnce && legacyPlain && legacyPlain !== '0000') {
        state.adminPinSyncedOnce = true;
        try {
          const migratedHash = await hashAdminPin(legacyPlain);
          await api.saveAdminPinHash(migratedHash);
          localStorage.setItem(STORAGE.ADMIN_PIN_HASH, migratedHash);
          localStorage.setItem(STORAGE.ADMIN_SESSION_HASH, migratedHash);
          localStorage.removeItem(STORAGE.ADMIN_PIN);
          showToast('설정해 두신 관리자 PIN이 모든 기기에 자동 동기화되었습니다.');
        } catch (_) {}
      }
    } else {
      state.adminPinSyncedOnce = true;
      const savedSessionHash = localStorage.getItem(STORAGE.ADMIN_SESSION_HASH);
      const legacyHash = legacyPlain ? await hashAdminPin(legacyPlain) : null;

      localStorage.setItem(STORAGE.ADMIN_PIN_HASH, remoteHash);
      localStorage.removeItem(STORAGE.ADMIN_PIN);

      if (state.userRole === 'ADMIN') {
        if (savedSessionHash === null && legacyHash === remoteHash) {
          localStorage.setItem(STORAGE.ADMIN_SESSION_HASH, remoteHash);
        } else if (savedSessionHash && savedSessionHash !== remoteHash) {
          setRole('PASSENGER');
          showToast('관리자 PIN이 변경되어 탑승객 모드로 전환되었습니다.');
        } else if (savedSessionHash === null) {
          // 구버전 브라우저 관리자 세션 업그레이드 호환
          localStorage.setItem(STORAGE.ADMIN_SESSION_HASH, remoteHash);
        }
      }
    }

    if (!isAuthenticatedAccess() && !state.ready) {
      state.ready = true;
      render();
    }
  });

  if (isAuthenticatedAccess()) {
    startProtectedDataStreams();
  } else {
    state.ready = true;
    render();
  }

  // Ensure initial render even if Firestore cache is cold
  setTimeout(() => {
    if (!state.ready) {
      state.ready = true;
      render();
    }
  }, 1500);
}

bootstrap();
