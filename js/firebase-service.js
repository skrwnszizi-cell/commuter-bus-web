import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js';
import { getAuth, signInAnonymously } from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  query,
  where,
  orderBy,
  limit,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  writeBatch
} from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-firestore.js';
import {
  DEFAULT_ROUTES,
  formatYearMonthKorean,
  generateInviteCode,
  todayDateString
} from './utils.js';

// Shared Firebase project (kogas-yangju-bus) — same Firestore DB as the Android app
const firebaseConfig = {
  apiKey: 'AIzaSyDXs5XGGBA_jJ7pIN6BCbu1BUVDtbhAi6w',
  authDomain: 'kogas-yangju-bus.firebaseapp.com',
  projectId: 'kogas-yangju-bus',
  storageBucket: 'kogas-yangju-bus.firebasestorage.app',
  messagingSenderId: '453063493643'
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const COL = {
  APP_META: 'app_meta',
  ROUTES: 'bus_routes',
  PASSENGERS: 'passengers',
  BOARDING_RECORDS: 'boarding_records',
  LATE_REPORTS: 'late_reports',
  HOLIDAYS: 'holidays',
  VOTE_SESSIONS: 'monthly_vote_sessions',
  MONTHLY_VOTES: 'monthly_votes',
  NOTICES: 'notices'
};

let authPromise = null;
let defaultRoutesSeeded = false;

export async function ensureAuthenticated() {
  if (auth.currentUser) return auth.currentUser;
  if (!authPromise) {
    authPromise = signInAnonymously(auth)
      .then((cred) => cred.user)
      .catch((err) => {
        authPromise = null;
        throw err;
      });
  }
  return authPromise;
}

export function formatFirebaseError(err, fallback = '처리 중 오류가 발생했습니다.') {
  const code = err?.code || '';
  if (code.includes('permission-denied')) {
    return 'Firebase 권한 거부: Authentication(익명 로그인)과 Firestore 보안 규칙을 확인해 주세요.';
  }
  if (code.includes('unavailable') || code.includes('network')) {
    return '네트워크 연결을 확인해 주세요. (Firebase 서버 연결 불가)';
  }
  return err?.message || fallback;
}

function buildRecordId(date, commuteType, passengerId) {
  return `${date}_${commuteType}_${passengerId}`;
}

function routeToMap(route) {
  return {
    name: route.name,
    departureTimeMorning: route.departureTimeMorning,
    departureTimeEvening: route.departureTimeEvening,
    capacity: route.capacity,
    stops: (route.stops || []).map((s) => ({
      id: s.id,
      name: s.name,
      morningTime: s.morningTime || '',
      eveningTime: s.eveningTime || '',
      description: s.description || ''
    }))
  };
}

async function seedDefaultRoutesOnce() {
  if (defaultRoutesSeeded) return;
  defaultRoutesSeeded = true;
  try {
    const snap = await getDocs(query(collection(db, COL.ROUTES), limit(1)));
    if (!snap.empty) return;
    const batch = writeBatch(db);
    DEFAULT_ROUTES.forEach((r) => {
      batch.set(doc(db, COL.ROUTES, r.id), routeToMap(r));
    });
    await batch.commit();
  } catch (err) {
    defaultRoutesSeeded = false;
    console.warn('Default route seeding failed:', err);
  }
}

export function observeRoutes(onData, onError) {
  const q = query(collection(db, COL.ROUTES), orderBy('name', 'asc'));
  return onSnapshot(
    q,
    (snapshot) => {
      const routes = [];
      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        if (!d?.name) return;
        const rawStops = Array.isArray(d.stops) ? d.stops : [];
        const stops = rawStops
          .map((s, idx) => ({
            id: s?.id || `${docSnap.id}_s${idx + 1}`,
            name: String(s?.name || '').trim(),
            morningTime: String(s?.morningTime || ''),
            eveningTime: String(s?.eveningTime || ''),
            description: String(s?.description || '')
          }))
          .filter((s) => s.name);
        routes.push({
          id: docSnap.id,
          name: d.name,
          departureTimeMorning: d.departureTimeMorning || '07:40',
          departureTimeEvening: d.departureTimeEvening || '18:20',
          capacity: Number(d.capacity ?? 25),
          stops
        });
      });

      if (routes.length === 0 && !snapshot.metadata.fromCache) {
        seedDefaultRoutesOnce();
        onData(DEFAULT_ROUTES);
      } else if (routes.length > 0) {
        defaultRoutesSeeded = true;
        onData(routes);
      } else {
        onData(DEFAULT_ROUTES);
      }
    },
    (err) => {
      onError?.(formatFirebaseError(err, '노선 목록을 불러오지 못했습니다.'));
      onData(DEFAULT_ROUTES);
    }
  );
}

export function observePassengers(onData, onError) {
  const q = query(collection(db, COL.PASSENGERS), orderBy('name', 'asc'));
  return onSnapshot(
    q,
    (snapshot) => {
      const list = [];
      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        if (!d?.employeeId) return;
        list.push({
          id: docSnap.id,
          employeeId: String(d.employeeId),
          name: String(d.name || ''),
          department: String(d.department || ''),
          routeId: String(d.routeId || ''),
          phoneNumber: String(d.phoneNumber || ''),
          active: d.active !== false,
          inviteCode: String(d.inviteCode || ''),
          inviteSentAtMillis: d.inviteSentAtMillis ?? null,
          inviteAccepted: Boolean(d.inviteAccepted)
        });
      });
      onData(list);
    },
    (err) => {
      onError?.(formatFirebaseError(err, '탑승객 목록을 불러오지 못했습니다.'));
      onData([]);
    }
  );
}

export function observeBoardingRecords(date, commuteType, onData) {
  const q = query(
    collection(db, COL.BOARDING_RECORDS),
    where('date', '==', date),
    where('commuteType', '==', commuteType)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const records = [];
      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        if (!d?.passengerId) return;
        records.push({
          id: docSnap.id,
          passengerId: String(d.passengerId),
          employeeId: String(d.employeeId || ''),
          passengerName: String(d.passengerName || ''),
          department: String(d.department || ''),
          routeId: String(d.routeId || ''),
          date: String(d.date || date),
          commuteType: String(d.commuteType || commuteType),
          boardedAtMillis: Number(d.boardedAtMillis || Date.now()),
          method: String(d.method || 'SELF_CHECK')
        });
      });
      records.sort((a, b) => b.boardedAtMillis - a.boardedAtMillis);
      onData(records);
    },
    () => onData([])
  );
}

export function observeLateReports(date, commuteType, onData) {
  const q = query(
    collection(db, COL.LATE_REPORTS),
    where('date', '==', date),
    where('commuteType', '==', commuteType)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const reports = [];
      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        if (!d?.passengerId) return;
        reports.push({
          id: docSnap.id,
          passengerId: String(d.passengerId),
          employeeId: String(d.employeeId || ''),
          passengerName: String(d.passengerName || ''),
          department: String(d.department || ''),
          routeId: String(d.routeId || ''),
          date: String(d.date || date),
          commuteType: String(d.commuteType || commuteType),
          delayMinutes: Number(d.delayMinutes ?? 5),
          reason: String(d.reason || ''),
          reportedAtMillis: Number(d.reportedAtMillis || Date.now())
        });
      });
      reports.sort((a, b) => b.reportedAtMillis - a.reportedAtMillis);
      onData(reports);
    },
    () => onData([])
  );
}

export function observeHolidays(onData) {
  const q = query(collection(db, COL.HOLIDAYS), orderBy('date', 'asc'));
  return onSnapshot(
    q,
    (snapshot) => {
      const holidays = [];
      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        holidays.push({
          id: docSnap.id,
          date: String(d.date || docSnap.id),
          title: String(d.title || '지정 휴무일'),
          createdAtMillis: Number(d.createdAtMillis || Date.now())
        });
      });
      onData(holidays);
    },
    () => onData([])
  );
}

export function observeVoteSession(targetMonth, onData) {
  return onSnapshot(
    doc(db, COL.VOTE_SESSIONS, targetMonth),
    (docSnap) => {
      if (!docSnap.exists()) {
        onData(null);
        return;
      }
      const d = docSnap.data();
      onData({
        targetMonth: String(d.targetMonth || targetMonth),
        title: String(d.title || `${formatYearMonthKorean(targetMonth)} 탑승 사전 투표`),
        noticeDate: String(d.noticeDate || ''),
        deadlineDate: String(d.deadlineDate || ''),
        isOpen: d.isOpen !== false
      });
    },
    () => onData(null)
  );
}

export function observeMonthlyVotes(targetMonth, onData) {
  const q = query(collection(db, COL.MONTHLY_VOTES), where('targetMonth', '==', targetMonth));
  return onSnapshot(
    q,
    (snapshot) => {
      const votes = [];
      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        if (!d?.passengerId) return;
        const dailyChoices = {};
        if (d.dailyChoices && typeof d.dailyChoices === 'object') {
          for (const [k, v] of Object.entries(d.dailyChoices)) {
            if (['BOTH', 'MORNING_ONLY', 'EVENING_ONLY', 'NOT_RIDING'].includes(v)) {
              dailyChoices[k] = v;
            }
          }
        }
        votes.push({
          id: docSnap.id,
          targetMonth: String(d.targetMonth || targetMonth),
          passengerId: String(d.passengerId),
          employeeId: String(d.employeeId || ''),
          passengerName: String(d.passengerName || ''),
          routeId: String(d.routeId || ''),
          dailyChoices,
          votedAtMillis: Number(d.votedAtMillis || Date.now())
        });
      });
      votes.sort((a, b) => b.votedAtMillis - a.votedAtMillis);
      onData(votes);
    },
    () => onData([])
  );
}

export function observeAdminPinHash(onData) {
  return onSnapshot(
    doc(db, COL.APP_META, 'security'),
    (docSnap) => {
      if (!docSnap.exists()) {
        onData(null);
        return;
      }
      const hash = String(docSnap.data()?.adminPinHash || '').trim();
      onData(hash || null);
    },
    () => onData(null)
  );
}

export async function saveAdminPinHash(pinHash) {
  await ensureAuthenticated();
  await setDoc(doc(db, COL.APP_META, 'security'), {
    adminPinHash: String(pinHash || '').trim(),
    updatedAtMillis: Date.now()
  });
}

export function observeNotices(onData) {
  const q = query(collection(db, COL.NOTICES), orderBy('createdAtMillis', 'desc'), limit(50));
  return onSnapshot(
    q,
    (snapshot) => {
      const notices = [];
      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        notices.push({
          id: docSnap.id,
          title: String(d.title || ''),
          content: String(d.content || ''),
          author: String(d.author || '운행 관리자'),
          routeId: d.routeId || null,
          isUrgent: Boolean(d.isUrgent),
          createdAtMillis: Number(d.createdAtMillis || Date.now())
        });
      });
      onData(notices);
    },
    () => onData([])
  );
}

// --- Write Operations (100% compatible with FirebaseBusRepository.kt) ---

export async function toggleCheckIn(passenger, date, commuteType, method = 'SELF_CHECK') {
  await ensureAuthenticated();
  const recordId = buildRecordId(date, commuteType, passenger.id);
  const ref = doc(db, COL.BOARDING_RECORDS, recordId);
  const existing = await getDoc(ref);
  if (existing.exists()) {
    await deleteDoc(ref);
    return { status: 'cancelled' };
  }
  const now = Date.now();
  await setDoc(ref, {
    passengerId: passenger.id,
    employeeId: passenger.employeeId,
    passengerName: passenger.name,
    department: passenger.department || '',
    routeId: passenger.routeId || '',
    date,
    commuteType,
    boardedAtMillis: now,
    method
  });
  // Auto-clear same-day late report on check-in
  try {
    await deleteDoc(doc(db, COL.LATE_REPORTS, recordId));
  } catch (_) {}
  return { status: 'boarded' };
}

export async function reportLate(passenger, date, commuteType, delayMinutes, reason = '') {
  await ensureAuthenticated();
  const safeMin = Math.max(1, Math.min(120, Number(delayMinutes) || 5));
  const reportId = buildRecordId(date, commuteType, passenger.id);
  await setDoc(doc(db, COL.LATE_REPORTS, reportId), {
    passengerId: passenger.id,
    employeeId: passenger.employeeId,
    passengerName: passenger.name,
    department: passenger.department || '',
    routeId: passenger.routeId || '',
    date,
    commuteType,
    delayMinutes: safeMin,
    reason: String(reason || '').trim(),
    reportedAtMillis: Date.now()
  });
}

export async function cancelLateReport(reportId) {
  await ensureAuthenticated();
  await deleteDoc(doc(db, COL.LATE_REPORTS, reportId));
}

export async function addPassenger({ employeeId, name, department, routeId, phoneNumber }) {
  await ensureAuthenticated();
  const normalizedEmpId = String(employeeId || '').trim().toUpperCase();
  if (!normalizedEmpId) throw new Error('사번을 입력해 주세요.');
  if (!String(name || '').trim()) throw new Error('이름을 입력해 주세요.');

  const dupSnap = await getDocs(
    query(collection(db, COL.PASSENGERS), where('employeeId', '==', normalizedEmpId), limit(1))
  );
  if (!dupSnap.empty) {
    throw new Error(`이미 등록된 사번입니다: ${normalizedEmpId}`);
  }
  const docRef = doc(collection(db, COL.PASSENGERS));
  const payload = {
    employeeId: normalizedEmpId,
    name: String(name).trim(),
    department: String(department || '').trim(),
    routeId: String(routeId || ''),
    phoneNumber: String(phoneNumber || '').trim(),
    active: true,
    inviteCode: generateInviteCode(),
    inviteSentAtMillis: null,
    inviteAccepted: false
  };
  await setDoc(docRef, payload);
  return { id: docRef.id, ...payload };
}

export async function updatePassenger(passenger) {
  await ensureAuthenticated();
  const normalizedEmpId = String(passenger.employeeId || '').trim().toUpperCase();
  const payload = {
    employeeId: normalizedEmpId,
    name: String(passenger.name || '').trim(),
    department: String(passenger.department || '').trim(),
    routeId: String(passenger.routeId || ''),
    phoneNumber: String(passenger.phoneNumber || '').trim(),
    active: passenger.active !== false,
    inviteCode: String(passenger.inviteCode || ''),
    inviteSentAtMillis: passenger.inviteSentAtMillis ?? null,
    inviteAccepted: Boolean(passenger.inviteAccepted)
  };
  await setDoc(doc(db, COL.PASSENGERS, passenger.id), payload);
  return { id: passenger.id, ...payload };
}

export async function deletePassenger(passengerId) {
  await ensureAuthenticated();
  const [bSnap, lSnap, vSnap] = await Promise.all([
    getDocs(query(collection(db, COL.BOARDING_RECORDS), where('passengerId', '==', passengerId))),
    getDocs(query(collection(db, COL.LATE_REPORTS), where('passengerId', '==', passengerId))),
    getDocs(query(collection(db, COL.MONTHLY_VOTES), where('passengerId', '==', passengerId)))
  ]);
  const refs = [
    doc(db, COL.PASSENGERS, passengerId),
    ...bSnap.docs.map((d) => d.ref),
    ...lSnap.docs.map((d) => d.ref),
    ...vSnap.docs.map((d) => d.ref)
  ];
  for (let i = 0; i < refs.length; i += 450) {
    const batch = writeBatch(db);
    refs.slice(i, i + 450).forEach((r) => batch.delete(r));
    await batch.commit();
  }
}

export async function markInviteSent(passengerId, inviteCode) {
  await ensureAuthenticated();
  await updateDoc(doc(db, COL.PASSENGERS, passengerId), {
    inviteCode: String(inviteCode || '').trim().toUpperCase(),
    inviteSentAtMillis: Date.now()
  });
}

export async function redeemInviteCode(code) {
  await ensureAuthenticated();
  const normalized = String(code || '').trim().toUpperCase();
  if (!normalized) throw new Error('초대코드를 입력해 주세요.');
  const snap = await getDocs(
    query(collection(db, COL.PASSENGERS), where('inviteCode', '==', normalized), limit(1))
  );
  if (snap.empty) {
    throw new Error(`유효하지 않은 초대코드입니다: ${normalized}`);
  }
  const docSnap = snap.docs[0];
  await updateDoc(docSnap.ref, { inviteAccepted: true, active: true });
  return { id: docSnap.id, ...docSnap.data(), inviteAccepted: true, active: true };
}

export async function saveRoute(route) {
  await ensureAuthenticated();
  const routeId = route.id || `route_${Math.random().toString(36).slice(2, 8)}`;
  const normalizedStops = (route.stops || [])
    .map((s, idx) => ({
      id: s.id || `${routeId}_s${idx + 1}_${Math.random().toString(36).slice(2, 6)}`,
      name: String(s.name || '').trim(),
      morningTime: String(s.morningTime || '').trim(),
      eveningTime: String(s.eveningTime || '').trim(),
      description: String(s.description || '').trim()
    }))
    .filter((s) => s.name);

  const normalized = {
    id: routeId,
    name: String(route.name || '').trim(),
    departureTimeMorning: String(route.departureTimeMorning || '07:40').trim(),
    departureTimeEvening: String(route.departureTimeEvening || '18:20').trim(),
    capacity: Math.max(5, Math.min(100, Number(route.capacity) || 25)),
    stops: normalizedStops
  };

  const existingSnap = await getDocs(collection(db, COL.ROUTES));
  const batch = writeBatch(db);
  if (existingSnap.empty) {
    DEFAULT_ROUTES.filter((r) => r.id !== routeId).forEach((r) => {
      batch.set(doc(db, COL.ROUTES, r.id), routeToMap(r));
    });
  }
  batch.set(doc(db, COL.ROUTES, routeId), routeToMap(normalized));
  await batch.commit();
  defaultRoutesSeeded = true;
  return normalized;
}

export async function deleteRoute(routeId) {
  await ensureAuthenticated();
  const existingSnap = await getDocs(collection(db, COL.ROUTES));
  if (existingSnap.empty) {
    const remaining = DEFAULT_ROUTES.filter((r) => r.id !== routeId);
    if (remaining.length === 0) throw new Error('최소 1개 이상의 노선이 필요합니다.');
    const batch = writeBatch(db);
    remaining.forEach((r) => batch.set(doc(db, COL.ROUTES, r.id), routeToMap(r)));
    await batch.commit();
    defaultRoutesSeeded = true;
    return;
  }
  const existsInDb = existingSnap.docs.some((d) => d.id === routeId);
  if (existsInDb && existingSnap.size <= 1) {
    throw new Error('최소 1개 이상의 노선이 필요합니다.');
  }
  await deleteDoc(doc(db, COL.ROUTES, routeId));
}

export async function addHoliday(date, title) {
  await ensureAuthenticated();
  const normalizedDate = String(date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalizedDate)) {
    throw new Error('날짜 형식이 올바르지 않습니다 (YYYY-MM-DD).');
  }
  const cleanTitle = String(title || '').trim() || '지정 휴무일';
  await setDoc(doc(db, COL.HOLIDAYS, normalizedDate), {
    date: normalizedDate,
    title: cleanTitle,
    createdAtMillis: Date.now()
  });
}

export async function deleteHoliday(holidayId) {
  await ensureAuthenticated();
  await deleteDoc(doc(db, COL.HOLIDAYS, holidayId));
}

export async function openMonthlyVoteSession(targetMonth, title, deadlineDate) {
  await ensureAuthenticated();
  const cleanTitle = String(title || '').trim() || `${formatYearMonthKorean(targetMonth)} 출퇴근 버스 탑승 사전 투표`;
  const cleanDeadline = String(deadlineDate || '').trim();
  await setDoc(doc(db, COL.VOTE_SESSIONS, targetMonth), {
    targetMonth,
    title: cleanTitle,
    noticeDate: todayDateString(),
    deadlineDate: cleanDeadline,
    isOpen: true
  });
  await addNotice({
    title: `[사전 투표 공지] ${cleanTitle}`,
    content: `${formatYearMonthKorean(targetMonth)} 출퇴근 버스 탑승 여부를 ${cleanDeadline || '마감일'}까지 [일정/투표] 탭에서 투표해 주세요.`,
    author: '총무팀 운행관리',
    routeId: null,
    isUrgent: true
  });
}

export async function setMonthlyVoteSessionOpen(targetMonth, isOpen) {
  await ensureAuthenticated();
  await updateDoc(doc(db, COL.VOTE_SESSIONS, targetMonth), { isOpen: Boolean(isOpen) });
}

export async function submitDailyVote(targetMonth, passenger, date, choice) {
  await ensureAuthenticated();
  const recordId = `${targetMonth}_${passenger.id}`;
  const ref = doc(db, COL.MONTHLY_VOTES, recordId);
  const snap = await getDoc(ref);
  const existing = snap.exists() && snap.data()?.dailyChoices ? { ...snap.data().dailyChoices } : {};
  existing[date] = choice;
  await submitBulkMonthlyVote(targetMonth, passenger, existing);
}

export async function submitBulkMonthlyVote(targetMonth, passenger, dailyChoices) {
  await ensureAuthenticated();
  const recordId = `${targetMonth}_${passenger.id}`;
  await setDoc(doc(db, COL.MONTHLY_VOTES, recordId), {
    targetMonth,
    passengerId: passenger.id,
    employeeId: passenger.employeeId,
    passengerName: passenger.name,
    routeId: passenger.routeId || '',
    dailyChoices,
    votedAtMillis: Date.now()
  });
}

export async function addNotice({ title, content, author, routeId, isUrgent }) {
  await ensureAuthenticated();
  const docRef = doc(collection(db, COL.NOTICES));
  await setDoc(docRef, {
    title: String(title || '').trim(),
    content: String(content || '').trim(),
    author: String(author || '').trim() || '운행 관리자',
    routeId: routeId || null,
    isUrgent: Boolean(isUrgent),
    createdAtMillis: Date.now()
  });
}

export async function deleteNotice(noticeId) {
  await ensureAuthenticated();
  await deleteDoc(doc(db, COL.NOTICES, noticeId));
}
