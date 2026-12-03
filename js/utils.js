export const ANDROID_APK_URL =
  'https://github.com/skrwnszizi-cell/commuter-bus-app/releases/latest/download/commuter-bus-app.apk';
export const WEB_APP_URL =
  'https://skrwnszizi-cell.github.io/commuter-bus-web/';

export const DEFAULT_ADMIN_PIN_HASH =
  'fb400d721a1b3a4f671bc74347d52947ee6bf13dab8e07b50988640608d3e59d';

export async function hashAdminPin(pin) {
  const text = `commuter_bus_pin_v1:${String(pin ?? '').trim()}`;
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function isValidPinFormat(pin) {
  return /^\d{4,8}$/.test(String(pin ?? '').trim());
}

export const COMMUTE_TYPES = {
  MORNING: { key: 'MORNING', label: '출근 (오전)', shortLabel: '출근' },
  EVENING: { key: 'EVENING', label: '퇴근 (오후)', shortLabel: '퇴근' }
};

export const VOTE_CHOICES = {
  BOTH: { key: 'BOTH', label: '출퇴근 모두 탑승', shortLabel: '출퇴근' },
  MORNING_ONLY: { key: 'MORNING_ONLY', label: '출근만 탑승', shortLabel: '출근만' },
  EVENING_ONLY: { key: 'EVENING_ONLY', label: '퇴근만 탑승', shortLabel: '퇴근만' },
  NOT_RIDING: { key: 'NOT_RIDING', label: '미탑승', shortLabel: '미탑승' }
};

export const DEFAULT_ROUTES = [
  {
    id: 'route_1',
    name: '1호차 (강남 → 판교)',
    departureTimeMorning: '07:40',
    departureTimeEvening: '18:20',
    capacity: 25,
    stops: [
      { id: 'r1_s1', name: '강남역 5번 출구', morningTime: '07:40', eveningTime: '18:55', description: '서초대로 방면 셔틀 승강장' },
      { id: 'r1_s2', name: '양재역 9번 출구', morningTime: '07:50', eveningTime: '18:45', description: '서초문화예술회관 앞' },
      { id: 'r1_s3', name: '양재시민의숲역', morningTime: '07:58', eveningTime: '18:38', description: '매헌교 정류장' },
      { id: 'r1_s4', name: '판교 본사 정문', morningTime: '08:20', eveningTime: '18:20', description: '지하 1층 셔틀 승하차장' }
    ]
  },
  {
    id: 'route_2',
    name: '2호차 (사당 → 판교)',
    departureTimeMorning: '07:50',
    departureTimeEvening: '18:25',
    capacity: 25,
    stops: [
      { id: 'r2_s1', name: '사당역 4번 출구', morningTime: '07:50', eveningTime: '19:00', description: '홈플러스 앞 공영정류장' },
      { id: 'r2_s2', name: '남태령역', morningTime: '07:58', eveningTime: '18:50', description: '2번 출구 버스정류장' },
      { id: 'r2_s3', name: '인덕원역 4번 출구', morningTime: '08:10', eveningTime: '18:40', description: '롯데시네마 앞' },
      { id: 'r2_s4', name: '판교 본사 정문', morningTime: '08:30', eveningTime: '18:25', description: '지하 1층 셔틀 승하차장' }
    ]
  },
  {
    id: 'route_3',
    name: '3호차 (잠실 → 판교)',
    departureTimeMorning: '07:45',
    departureTimeEvening: '18:30',
    capacity: 25,
    stops: [
      { id: 'r3_s1', name: '잠실역 8번 출구', morningTime: '07:45', eveningTime: '19:05', description: '교통회관 앞 셔틀 정류장' },
      { id: 'r3_s2', name: '가락시장역 3번 출구', morningTime: '07:55', eveningTime: '18:55', description: '경찰병원 사거리 방면' },
      { id: 'r3_s3', name: '복정역 1번 출구', morningTime: '08:05', eveningTime: '18:45', description: '환승센터 앞' },
      { id: 'r3_s4', name: '판교 본사 정문', morningTime: '08:25', eveningTime: '18:30', description: '지하 1층 셔틀 승하차장' }
    ]
  }
];

const WEEKDAYS_KO = ['일', '월', '화', '수', '목', '금', '토'];

/** Local-timezone YYYY-MM-DD (never UTC toISOString) */
export function formatDateISO(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function todayDateString() {
  return formatDateISO(new Date());
}

export function parseISODate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function shiftDateISO(iso, deltaDays) {
  const dt = parseISODate(iso);
  dt.setDate(dt.getDate() + deltaDays);
  return formatDateISO(dt);
}

export function nextMonthString() {
  const d = new Date();
  const next = new Date(d.getFullYear(), d.getMonth() + 1, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
}

export function shiftYearMonth(ym, deltaMonths) {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(y, m - 1 + deltaMonths, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

export function formatYearMonthKorean(ym) {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  return `${y}년 ${m}월`;
}

export function formatDateKorean(iso) {
  const d = parseISODate(iso);
  return `${d.getMonth() + 1}/${String(d.getDate()).padStart(2, '0')} (${WEEKDAYS_KO[d.getDay()]})`;
}

export function formatFullDateKorean(iso) {
  const d = parseISODate(iso);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')} (${WEEKDAYS_KO[d.getDay()]})`;
}

export function isWeekendISO(iso) {
  const dow = parseISODate(iso).getDay();
  return dow === 0 || dow === 6;
}

export function relativeDayBadge(iso) {
  const today = todayDateString();
  if (iso === today) return '오늘';
  if (iso === shiftDateISO(today, 1)) return '내일';
  if (iso === shiftDateISO(today, -1)) return '어제';
  return '';
}

export function weekdaysOfMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const list = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const dt = new Date(y, m - 1, day);
    const dow = dt.getDay();
    if (dow !== 0 && dow !== 6) {
      list.push(formatDateISO(dt));
    }
  }
  return list;
}

export function defaultCommuteType() {
  return new Date().getHours() < 13 ? 'MORNING' : 'EVENING';
}

export function formatTimeHM(millis) {
  if (!millis) return '';
  const d = new Date(millis);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatDateTimeShort(millis) {
  if (!millis) return '';
  const d = new Date(millis);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function routeNameOf(routeId, routes) {
  if (!routeId) return '전체 노선';
  const found = routes.find((r) => r.id === routeId) || DEFAULT_ROUTES.find((r) => r.id === routeId);
  return found ? found.name : routeId;
}

export function generateInviteCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const rand = (len) => {
    const arr = new Uint32Array(len);
    crypto.getRandomValues(arr);
    return Array.from(arr, (n) => chars[n % chars.length]).join('');
  };
  return `BUS-${rand(4)}-${rand(4)}`;
}

export function buildInviteMessage(passenger, routes) {
  const route = routes.find((r) => r.id === passenger.routeId);
  const routeLabel = routeNameOf(passenger.routeId, routes);
  const timeInfo = route
    ? `출근 ${route.departureTimeMorning} / 퇴근 ${route.departureTimeEvening}`
    : '앱 내 시간표 확인';
  const code = passenger.inviteCode || generateInviteCode();

  const webInviteUrl = `${WEB_APP_URL}?code=${encodeURIComponent(code)}`;

  return [
    '[출퇴근 버스 탑승관리 앱 초대]',
    `${passenger.name}님(${passenger.employeeId}), 출퇴근 버스 탑승관리 앱에 초대되었습니다.`,
    '',
    `• 배정 노선: ${routeLabel} (${timeInfo})`,
    `• 초대 코드: ${code}`,
    `• 아이폰/PC 웹앱: ${webInviteUrl}`,
    `• 안드로이드 앱(APK): ${ANDROID_APK_URL}`,
    '',
    '아이폰은 Safari로 위 웹앱 링크를 연 뒤 [공유(□↑) → 홈 화면에 추가]로 바탕화면 아이콘을 만들어 바로 이용하실 수 있습니다.',
    '실행 후 [현황 > 초대코드 등록]에서 위 코드를 입력해 본인 프로필을 연동해 주세요.'
  ].join('\n');
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
