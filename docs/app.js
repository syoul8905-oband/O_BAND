/**
 * 오늘부터 밴드부 (오뺀) - 모바일 전용 캘린더 & 합주실 예약 시스템
 */

const API_BASE = '';
let todayStr = getTodayString();
let selectedDate = todayStr;

// 캘린더 표시 상태 (한국 표준시 KST 또는 WTT 테스트 기준일)
const [initY, initM] = todayStr.split('-').map(Number);
let calYear = initY;
let calMonth = initM; // 1 ~ 12

// 데이터 캐시 (0초 즉시 렌더링 시에도 일요일 기준 2주 마감일을 즉시 계산하여 잠금 오작동 원천 차단)
let bookingWindow = {
  today: todayStr,
  max_allowed_date: calcMaxAllowedDate(todayStr, 2, 0),
  open_weeks: 2,
  reset_day: 0,
  quick_teams: '1팀, 2팀, 3팀, 4팀, 5팀, 6팀, 개인연습',
  description: ''
};
let monthReservations = [];

// 인증 및 권한 상태 (sessionStorage 전용: 브라우저 종료 시 자동 로그아웃)
const SAVED_CREDS_KEY = 'oppaen_saved_creds';
const SAVED_CREDS_CHK_KEY = 'oppaen_save_creds_checked';

function loadAuthSessionUser() {
  try {
    const raw = sessionStorage.getItem('oppaen_auth_user');
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

let currentUser = loadAuthSessionUser();
let isAdmin = Boolean(currentUser && currentUser.role === 'admin');
let appInitialized = false;

function refreshAuthStateFromStorage() {
  currentUser = loadAuthSessionUser();
  isAdmin = Boolean(currentUser && currentUser.role === 'admin');
}

function prefillSavedCredentials() {
  const userEl = document.getElementById('loginUsername');
  const pwEl = document.getElementById('loginPassword');
  const chkEl = document.getElementById('chkSaveCreds');
  const errEl = document.getElementById('gateLoginError');
  if (errEl) {
    errEl.style.display = 'none';
    errEl.textContent = '';
  }

  try {
    const isSaved = localStorage.getItem(SAVED_CREDS_CHK_KEY) === 'true';
    const rawCreds = localStorage.getItem(SAVED_CREDS_KEY);
    if (isSaved && rawCreds) {
      const creds = JSON.parse(rawCreds);
      if (userEl) userEl.value = creds.username || '';
      if (pwEl) pwEl.value = creds.password || '';
      if (chkEl) chkEl.checked = true;
      return;
    }
  } catch (e) {}

  if (userEl) userEl.value = '';
  if (pwEl) pwEl.value = '';
  if (chkEl) chkEl.checked = false;
}

function showLoginGateScreen() {
  const gate = document.getElementById('loginGateScreen');
  const appContainer = document.getElementById('mainAppContainer');
  const wttBar = document.getElementById('wttTimeTravelBar');
  if (wttBar) wttBar.remove();
  if (appContainer) appContainer.style.display = 'none';
  if (gate) gate.style.display = 'flex';
  prefillSavedCredentials();
}

function toggleGatePasswordVisibility() {
  const pwEl = document.getElementById('loginPassword');
  const btnEl = document.querySelector('.pw-toggle-btn');
  if (!pwEl) return;
  if (pwEl.type === 'password') {
    pwEl.type = 'text';
    if (btnEl) btnEl.textContent = '🙈';
  } else {
    pwEl.type = 'password';
    if (btnEl) btnEl.textContent = '👁️';
  }
}

async function submitGateLogin(e) {
  e.preventDefault();
  const userEl = document.getElementById('loginUsername');
  const pwEl = document.getElementById('loginPassword');
  const chkEl = document.getElementById('chkSaveCreds');
  const errEl = document.getElementById('gateLoginError');
  const submitBtn = document.getElementById('btnGateLoginSubmit');

  const username = userEl ? userEl.value.trim() : '';
  const password = pwEl ? pwEl.value : '';
  const saveCreds = Boolean(chkEl && chkEl.checked);

  if (errEl) {
    errEl.style.display = 'none';
    errEl.textContent = '';
  }
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = '⏳ 로그인 확인 중...';
  }

  try {
    if (!window.ObandDB) {
      throw new Error('데이터 연결 모듈이 준비되지 않았습니다.');
    }
    const result = await window.ObandDB.login(username, password);
    if (!result || !result.success) {
      if (errEl) {
        errEl.textContent = (result && result.message) || '아이디 또는 비밀번호가 일치하지 않습니다.';
        errEl.style.display = 'block';
      }
      return;
    }

    sessionStorage.setItem('oppaen_auth_user', JSON.stringify(result.user));
    currentUser = result.user;
    isAdmin = (result.user.role === 'admin');

    if (saveCreds) {
      localStorage.setItem(SAVED_CREDS_CHK_KEY, 'true');
      localStorage.setItem(SAVED_CREDS_KEY, JSON.stringify({ username, password }));
    } else {
      localStorage.removeItem(SAVED_CREDS_CHK_KEY);
      localStorage.removeItem(SAVED_CREDS_KEY);
    }

    await enterAuthenticatedApp();
  } catch (err) {
    if (errEl) {
      errEl.textContent = `로그인 중 오류가 발생했습니다: ${err.message}`;
      errEl.style.display = 'block';
    }
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = '🔓 로그인';
    }
  }
}

function logoutAuthSession() {
  if (!confirm('로그아웃 하시겠습니까?')) return;

  stopRealtimeSync();
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
  lastMonthSyncAt = 0;

  sessionStorage.removeItem('oppaen_auth_user');
  sessionStorage.removeItem('oband_unlocked_teams');
  cachedTeamSetlists = {};
  teamLocksLoaded = false;
  currentUser = null;
  isAdmin = false;
  appInitialized = false;
  monthReservations = [];

  if (midnightWatcherTimer) {
    clearInterval(midnightWatcherTimer);
    midnightWatcherTimer = null;
  }
  if (keepAliveInterval) {
    clearInterval(keepAliveInterval);
    keepAliveInterval = null;
  }

  document.querySelectorAll('.modal-overlay.active').forEach(m => m.classList.remove('active'));
  const tl = document.getElementById('dayTimelineList');
  if (tl) tl.innerHTML = '';
  const nl = document.getElementById('noticeList');
  if (nl) nl.innerHTML = '';
  const sl = document.getElementById('setlistContainer');
  if (sl) sl.innerHTML = '';

  showLoginGateScreen();
}

function updateAdminHeaderUI() {
  refreshAuthStateFromStorage();
  const btnAdminHub = document.getElementById('btnOpenAdminHub');
  const memberBadge = document.getElementById('memberUserBadge');

  if (btnAdminHub) {
    btnAdminHub.style.display = isAdmin ? 'inline-flex' : 'none';
  }
  if (memberBadge) {
    if (!isAdmin && currentUser) {
      memberBadge.style.display = 'inline-flex';
      const rolePrefix = currentUser.role === 'staff' ? '⭐' : '👤';
      memberBadge.textContent = `${rolePrefix} ${currentUser.display_name || currentUser.username}`;
    } else {
      memberBadge.style.display = 'none';
    }
  }

  document.querySelectorAll('.admin-only').forEach(el => {
    el.style.display = isAdmin ? 'inline-flex' : 'none';
  });
}

// 카카오톡 브라우저 감지 시 상단 안내 바 표출
function checkKakaoBanner() {
  const ua = navigator.userAgent || '';
  if (/KAKAOTALK/i.test(ua)) {
    const topBar = document.getElementById('kakaoTopNoticeBar');
    if (topBar) topBar.style.display = 'flex';
  }
}

// 상단 1초 앱 설치 배너 비활성화 (사용자 지시로 삭제 완료)
function checkPwaInstallBanner() {}

function dismissPwaBanner() {}

// WTT 타임머신 모드 컨트롤러 (?test_date= 활성화 시 표출)
function initTimeTravelWTTBar() {
  const params = new URLSearchParams(window.location.search);
  const testDate = params.get('test_date');
  if (!testDate) return;

  const existing = document.getElementById('wttTimeTravelBar');
  if (existing) existing.remove();

  const bar = document.createElement('div');
  bar.id = 'wttTimeTravelBar';
  bar.className = 'wtt-bar';
  bar.innerHTML = `
    <div class="wtt-bar-content">
      <div class="wtt-header">
        <span class="wtt-badge">🧪 WTT 타임머신</span>
        <span class="wtt-current-date">가상 기준일: <strong>${escapeHtml(testDate)}</strong></span>
        <button type="button" class="wtt-btn-exit" onclick="exitTimeTravelMode()">✕ 해제(현재로)</button>
      </div>
      <div class="wtt-quick-pills">
        <button type="button" class="wtt-pill ${testDate === '2026-11-06' ? 'is-active' : ''}" onclick="setTimeTravelDate('2026-11-06')">11/6(금 현재)</button>
        <button type="button" class="wtt-pill ${testDate === '2026-11-07' ? 'is-active' : ''}" onclick="setTimeTravelDate('2026-11-07')">11/7(토 마감)</button>
        <button type="button" class="wtt-pill ${testDate === '2026-11-08' ? 'is-active' : ''}" onclick="setTimeTravelDate('2026-11-08')">11/8(일 1차리셋)</button>
        <button type="button" class="wtt-pill ${testDate === '2026-11-15' ? 'is-active' : ''}" onclick="setTimeTravelDate('2026-11-15')">11/15(일 2차리셋)</button>
        <button type="button" class="wtt-pill" onclick="promptCustomDate()">📅 날짜선택</button>
      </div>
    </div>
  `;
  document.body.appendChild(bar);
}

function setTimeTravelDate(dateStr) {
  const url = new URL(window.location.href);
  url.searchParams.set('test_date', dateStr);
  window.location.href = url.toString();
}

function exitTimeTravelMode() {
  const url = new URL(window.location.href);
  url.searchParams.delete('test_date');
  window.location.href = url.pathname;
}

function promptCustomDate() {
  const val = prompt('테스트할 기준일자를 입력하세요 (형식: YYYY-MM-DD):', getTodayString());
  if (val && /^\d{4}-\d{2}-\d{2}$/.test(val.trim())) {
    setTimeTravelDate(val.trim());
  }
}

async function enterAuthenticatedApp() {
  refreshAuthStateFromStorage();
  const gate = document.getElementById('loginGateScreen');
  const appContainer = document.getElementById('mainAppContainer');
  if (gate) gate.style.display = 'none';
  if (appContainer) appContainer.style.display = 'flex';

  initTimeTravelWTTBar();
  updateAdminHeaderUI();

  if (!appInitialized) {
    appInitialized = true;
    initCalendarSwipe();
    initSleepModeTracker();
  }
  initMidnightResetWatcher();
  initServerKeepAlive();

  // 1. 달력 및 오늘 현황 즉시 동기 렌더링
  renderCalendar();
  renderDayTimeline(selectedDate);
  refreshTimeSlotsForDate(selectedDate);
  renderTeamQuickChips();

  // 2. 비동기 데이터 로드 및 달력 실시간 업데이트
  await loadBookingWindow();
  await loadMonthData(calYear, calMonth);
  renderCalendar();
  renderDayTimeline(selectedDate);

  // 3. 실시간 Broadcast 동기화 시작 및 기타 탭 데이터 백그라운드 프리로드
  startRealtimeSync();
  loadNotices();
  // 합주곡은 탭 진입 시 지연 로딩하여 초기 접속 읽기 쿼터 절감
}

// 앱 시작 즉시 초기화 (로그인 게이트 우선 검사)
async function initApp() {
  checkKakaoBanner();
  checkPwaInstallBanner();
  refreshAuthStateFromStorage();

  if (currentUser && currentUser.username) {
    await enterAuthenticatedApp();
  } else {
    showLoginGateScreen();
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  try {
    await initApp();
  } catch (err) {
    console.error('초기 로딩 중 오류 발생:', err);
    if (currentUser && currentUser.username) {
      renderCalendar();
      renderDayTimeline(selectedDate);
    } else {
      showLoginGateScreen();
    }
  }
});

function initTimeOptions() {
  refreshTimeSlotsForDate(selectedDate);
}

// 달력 모바일 좌우 터치 슬라이드 (Swipe Gesture)
function initCalendarSwipe() {
  const calCard = document.querySelector('.calendar-card');
  if (!calCard) return;

  let touchStartX = 0;
  let touchStartY = 0;
  let touchStartTime = 0;

  calCard.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
    touchStartTime = Date.now();
  }, { passive: true });

  calCard.addEventListener('touchend', (e) => {
    if (e.changedTouches.length !== 1) return;
    const endX = e.changedTouches[0].clientX;
    const endY = e.changedTouches[0].clientY;
    const elapsed = Date.now() - touchStartTime;

    const diffX = endX - touchStartX;
    const diffY = endY - touchStartY;

    // 수평 이동 거리가 50px 이상이고, 수평 이동이 수직 이동의 1.3배 이상이며 600ms 이내 스와이프인 경우
    if (Math.abs(diffX) > 50 && Math.abs(diffX) > Math.abs(diffY) * 1.3 && elapsed < 600) {
      if (diffX < 0) {
        // 오른쪽 -> 왼쪽: 다음 달 (▶)
        changeMonth(1);
      } else {
        // 왼쪽 -> 오른쪽: 이전 달 (◀)
        changeMonth(-1);
      }
    }
  }, { passive: true });
}

// 날짜 헬퍼 (한국 표준시 KST UTC+9 기준 고정 / WTT ?test_date= 지원)
function getTodayString() {
  const params = new URLSearchParams(window.location.search);
  const mockDate = params.get('test_date');
  if (mockDate && /^\d{4}-\d{2}-\d{2}$/.test(mockDate.trim())) {
    return mockDate.trim();
  }
  const kst = new Date(Date.now() + 9 * 3600 * 1000);
  const year = kst.getUTCFullYear();
  const month = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const day = String(kst.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// 일요일(resetDay=0) 00:00 기준 예약 허용 마감일(다음 주 토요일) 로컬 즉시 계산
function calcMaxAllowedDate(baseDateStr, openWeeks = 2, resetDay = 0) {
  const [y, m, d] = baseDateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const jsDay = dt.getUTCDay(); // 0: 일요일 ~ 6: 토요일
  const daysSinceReset = (jsDay - Number(resetDay) + 7) % 7;
  const maxDt = new Date(Date.UTC(y, m - 1, d - daysSinceReset + (Number(openWeeks) * 7) - 1));
  const my = maxDt.getUTCFullYear();
  const mm = String(maxDt.getUTCMonth() + 1).padStart(2, '0');
  const md = String(maxDt.getUTCDate()).padStart(2, '0');
  return `${my}-${mm}-${md}`;
}

// 매주 일요일 00:00:00 정각 실시간 자동 오픈 감시자 (새로고침 없이도 0시 정각 즉시 잠금 해제)
let midnightWatcherTimer = null;

async function checkAndApplyMidnightRollover() {
  const currentToday = getTodayString();
  if (currentToday !== todayStr) {
    const prevMax = bookingWindow.max_allowed_date;
    todayStr = currentToday;
    bookingWindow.today = currentToday;
    bookingWindow.max_allowed_date = calcMaxAllowedDate(
      currentToday,
      bookingWindow.open_weeks || 2,
      bookingWindow.reset_day || 0
    );

    // 즉시 화면 잠금 해제 반영 후 서버 설정 동기화
    renderCalendar();
    renderDayTimeline(selectedDate);
    await loadBookingWindow();
    renderCalendar();
    renderDayTimeline(selectedDate);

    if (bookingWindow.max_allowed_date > prevMax) {
      showToast(`🎉 일요일 0시 정각! 새로운 예약 가능 날짜(~${bookingWindow.max_allowed_date})가 오픈되었습니다!`);
    }
    return true;
  }
  return false;
}

let isLifecycleSyncListenersBound = false;

function initMidnightResetWatcher() {
  if (midnightWatcherTimer) clearInterval(midnightWatcherTimer);
  midnightWatcherTimer = setInterval(() => {
    if (!isSleeping && currentUser) {
      checkAndApplyMidnightRollover();
    }
  }, 1000);

  if (isLifecycleSyncListenersBound) return;
  isLifecycleSyncListenersBound = true;

  const onAppForeground = () => {
    if (!currentUser || isSleeping) return;
    checkAndApplyMidnightRollover();
    if (Date.now() - lastMonthSyncAt > 3500) {
      syncLiveAppData({ source: 'focus', silent: true });
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      onAppForeground();
    }
  });
  window.addEventListener('focus', onAppForeground);
}

function formatDateDisplay(dateStr) {
  const days = ['일', '월', '화', '수', '목', '금', '토'];
  const d = new Date(dateStr + 'T00:00:00');
  const month = d.getMonth() + 1;
  const date = d.getDate();
  const dayName = days[d.getDay()];
  return {
    full: `${month}월 ${date}일 (${dayName})`,
    year: d.getFullYear(),
    month: month,
    dayNum: date,
    dayName: dayName,
    dayOfWeek: d.getDay()
  };
}

// 1. 예약 윈도우 규칙 불러오기
function getNextResetDateStr() {
  const [y, m, d] = getTodayString().split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay(); // 0(일) ~ 6(토)
  const diff = day === 0 ? 7 : (7 - day);
  const nextSun = new Date(Date.UTC(y, m - 1, d + diff));
  const mm = String(nextSun.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(nextSun.getUTCDate()).padStart(2, '0');
  return `${mm}월 ${dd}일(일) 00:00`;
}

async function loadBookingWindow() {
  try {
    let data;
    if (window.ObandDB) {
      data = await window.ObandDB.getBookingWindow();
    } else {
      const res = await fetch(`${API_BASE}/api/settings`);
      data = await res.json();
    }
    if (data.success && data.window) {
      bookingWindow = data.window;
      renderTeamQuickChips();
      initKakaoSDK();
      const noticeEl = document.getElementById('windowNoticeText');
      if (noticeEl) {
        if (isAdmin) {
          noticeEl.innerHTML = `👑 <strong>관리자</strong>: 모든 날짜 선예약 가능 · <span style="text-decoration:underline; cursor:pointer; color:var(--accent-cyan);" onclick="openAdminHubModal('tab-settings')">⚙️ 기간설정</span>`;
        } else {
          const nextReset = getNextResetDateStr();
          noticeEl.textContent = `현재 ~${bookingWindow.max_allowed_date} 오픈 (다음: ${nextReset})`;
        }
      }
    }
  } catch (err) {
    console.warn('설정 로드 실패, 기본값 사용:', err);
  }
}

// 2. 월간 예약 데이터 불러오기 & 실시간 다중 기기 동기화 엔진
let lastMonthSyncAt = 0;
let monthFetchSeq = 0;
let syncDebounceTimer = null;
let isSyncInFlight = false;
let pendingSyncOpts = null;

async function loadMonthData(year, month) {
  const monthStr = `${year}-${String(month).padStart(2, '0')}`;
  const mySeq = ++monthFetchSeq;
  try {
    if (window.ObandDB) {
      const data = await window.ObandDB.getMonthReservations(year, month);
      if (data.success && mySeq === monthFetchSeq) {
        monthReservations = data.reservations || [];
        lastMonthSyncAt = Date.now();
      }
    } else {
      const res = await fetch(`${API_BASE}/api/reservations?month=${monthStr}`);
      const data = await res.json();
      if (data.success && mySeq === monthFetchSeq) {
        monthReservations = data.reservations || [];
        lastMonthSyncAt = Date.now();
      }
    }
  } catch (err) {
    console.error('월간 예약 로드 실패:', err);
  }
}

function updateConnectionStatusBadge(connected) {
  const textEl = document.getElementById('statusText');
  if (textEl) {
    textEl.textContent = connected ? '실시간' : 'LTE/5G';
  }
}

function syncOpenBookingModalNonDestructive() {
  const modal = document.getElementById('bookingModal');
  if (!modal || !modal.classList.contains('active')) return;

  const modalDateEl = document.getElementById('bookDate');
  const startSelect = document.getElementById('bookStartTime');
  const endSelect = document.getElementById('bookEndTime');
  const modalDate = modalDateEl ? modalDateEl.value : selectedDate;
  if (!modalDate || !startSelect || !endSelect) return;

  const prevStart = startSelect.value;
  const prevEnd = endSelect.value;

  refreshTimeSlotsForDate(modalDate);

  let conflictDetected = false;
  const startOpt = prevStart
    ? Array.from(startSelect.options).find(o => o.value === prevStart && !o.disabled)
    : null;

  if (startOpt) {
    startSelect.value = prevStart;
    updateEndTimeOptions();
    const endOpt = prevEnd
      ? Array.from(endSelect.options).find(o => o.value === prevEnd && !o.disabled)
      : null;
    if (endOpt) {
      endSelect.value = prevEnd;
    } else if (prevEnd) {
      conflictDetected = true;
    }
  } else if (prevStart) {
    conflictDetected = true;
  }

  validateSelectedTimeRange();

  if (conflictDetected) {
    const msgEl = document.getElementById('timeValidationMessage');
    if (msgEl) {
      msgEl.style.color = '#f87171';
      msgEl.textContent = '⚠️ 방금 다른 부원이 선택한 시간대를 먼저 예약했습니다! 빈 시간대를 다시 선택해 주세요.';
    }
    showToast('⚠️ 방금 다른 부원이 해당 시간대를 먼저 예약했습니다.\n시간대를 다시 선택해 주세요!');
  }
}

function buildRemoteSyncToast(ev) {
  if (!ev || ev.kind !== 'reservation') return '';
  const dateLabel = ev.res_date ? ev.res_date.slice(5).replace('-', '/') : '';
  const timeLabel = ev.start_time ? ` ${ev.start_time}` : '';
  if (ev.action === 'create') {
    return `🔄 실시간 반영: ${dateLabel}${timeLabel} 새 예약이 등록되었습니다.`;
  }
  if (ev.action === 'update') {
    return `🔄 실시간 반영: ${dateLabel}${timeLabel} 예약이 수정되었습니다.`;
  }
  if (ev.action === 'cancel') {
    return `🔄 실시간 반영: ${dateLabel}${timeLabel} 예약이 취소되었습니다.`;
  }
  return '🔄 실시간 예약 일정이 업데이트되었습니다.';
}

async function syncLiveAppData(opts = {}) {
  if (!currentUser || isSleeping) return;
  if (isSyncInFlight) {
    pendingSyncOpts = opts;
    return;
  }
  isSyncInFlight = true;
  try {
    const source = opts.source || 'remote';
    if (source === 'config' || source === 'focus' || source === 'reconnected') {
      await loadBookingWindow();
    }
    if (source === 'notice') {
      await loadNotices();
    } else if (source === 'setlist') {
      await loadSetlists();
    } else {
      await loadMonthData(calYear, calMonth);
      renderCalendar();
      renderDayTimeline(selectedDate);
      syncOpenBookingModalNonDestructive();
    }

    if (!opts.silent && opts.notifyText) {
      showToast(opts.notifyText);
    }
  } catch (err) {
    console.warn('[LiveSync] 동기화 실패:', err);
  } finally {
    isSyncInFlight = false;
    if (pendingSyncOpts) {
      const nextOpts = pendingSyncOpts;
      pendingSyncOpts = null;
      syncLiveAppData(nextOpts);
    }
  }
}

function handleRealtimeSyncEvent(ev) {
  if (!currentUser || isSleeping || !ev) return;
  if (ev.kind === 'reservation') {
    const activePrefix = `${calYear}-${String(calMonth).padStart(2, '0')}`;
    if (ev.month && ev.month !== activePrefix) {
      const notice = buildRemoteSyncToast(ev);
      if (notice) showToast(notice);
      return;
    }
    if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
    syncDebounceTimer = setTimeout(() => {
      syncLiveAppData({
        source: 'reservation',
        silent: false,
        notifyText: buildRemoteSyncToast(ev)
      });
    }, 1200);
  } else if (ev.kind === 'notice') {
    syncLiveAppData({ source: 'notice', silent: false, notifyText: '📢 공지사항이 실시간 업데이트되었습니다.' });
  } else if (ev.kind === 'setlist') {
    const isSetlistTabActive = Boolean(document.getElementById('tab-setlist')?.classList.contains('active'));
    if (!isSetlistTabActive) {
      setlistDirtyTeams.add(ev.team || '*');
      return;
    }
    if (ev.action === 'pin_update') {
      loadTeamPinStatusOnly().then(() => {
        renderSetlistTeamTabs();
        renderCurrentTeamSetlist();
      });
      return;
    }
    if (ev.team && activeSetlistTeam && ev.team !== activeSetlistTeam) {
      setlistDirtyTeams.add(ev.team);
      return;
    }
    if (setlistSyncDebounceTimer) clearTimeout(setlistSyncDebounceTimer);
    setlistSyncDebounceTimer = setTimeout(() => {
      syncLiveAppData({ source: 'setlist', silent: false, notifyText: `🎵 [${activeSetlistTeam || '팀'}] 선곡/투표가 실시간 반영되었습니다.` });
    }, 1500);
  } else if (ev.kind === 'config') {
    syncLiveAppData({ source: 'config', silent: false, notifyText: '⚙️ 예약 운영 설정이 실시간 반영되었습니다.' });
  } else if (ev.kind === 'reconnected') {
    syncLiveAppData({ source: 'reconnected', silent: true });
  }
}

function startRealtimeSync() {
  if (!currentUser || !window.ObandDB || typeof window.ObandDB.connectRealtime !== 'function') {
    return;
  }
  window.ObandDB.connectRealtime(handleRealtimeSyncEvent, updateConnectionStatusBadge);
}

function stopRealtimeSync() {
  if (window.ObandDB && typeof window.ObandDB.disconnectRealtime === 'function') {
    window.ObandDB.disconnectRealtime();
  }
  updateConnectionStatusBadge(false);
}

// 3. 월간 캘린더 그리드 렌더링
function renderCalendar() {
  document.getElementById('calMonthTitle').textContent = `${calYear}년 ${calMonth}월`;

  const container = document.getElementById('calDaysGrid');
  container.innerHTML = '';

  const firstDayOfMonth = new Date(calYear, calMonth - 1, 1).getDay(); // 0(일) ~ 6(토)
  const daysInMonth = new Date(calYear, calMonth, 0).getDate();
  const daysInPrevMonth = new Date(calYear, calMonth - 1, 0).getDate();

  // (1) 이전 달 날짜 채우기
  for (let i = firstDayOfMonth - 1; i >= 0; i--) {
    const dayNum = daysInPrevMonth - i;
    const prevMonthDate = new Date(calYear, calMonth - 2, dayNum);
    const dateStr = formatDateToStr(prevMonthDate);
    container.appendChild(createDayCell(dayNum, dateStr, true));
  }

  // (2) 이번 달 날짜 채우기
  for (let d = 1; d <= daysInMonth; d++) {
    const thisDate = new Date(calYear, calMonth - 1, d);
    const dateStr = formatDateToStr(thisDate);
    container.appendChild(createDayCell(d, dateStr, false));
  }

  // (3) 다음 달 날짜 채우기 (달력 7열 정렬용)
  const totalRendered = firstDayOfMonth + daysInMonth;
  const remainingCells = (7 - (totalRendered % 7)) % 7;
  for (let d = 1; d <= remainingCells; d++) {
    const nextMonthDate = new Date(calYear, calMonth, d);
    const dateStr = formatDateToStr(nextMonthDate);
    container.appendChild(createDayCell(d, dateStr, true));
  }
}

function formatDateToStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// 달력 날짜 셀 엘리먼트 생성
function createDayCell(dayNum, dateStr, isOtherMonth) {
  const cell = document.createElement('div');
  cell.className = 'cal-day-cell';

  const d = new Date(dateStr + 'T00:00:00');
  const dayOfWeek = d.getDay();
  if (dayOfWeek === 0) cell.classList.add('is-sun');
  if (dayOfWeek === 6) cell.classList.add('is-sat');
  if (isOtherMonth) cell.classList.add('other-month');
  if (dateStr === todayStr) cell.classList.add('is-today');
  if (dateStr === selectedDate) cell.classList.add('selected');

  // 기간 조건: 지난 날짜인가?
  const isPast = dateStr < todayStr;
  if (isPast) cell.classList.add('is-past');

  // 기간 조건: 예약 허용 범위(일요일 기준 2주 토요일까지)를 초과한 잠금 날짜인가?
  const isLocked = dateStr > bookingWindow.max_allowed_date;
  if (isLocked) cell.classList.add('is-locked');

  // 날짜 헤더
  const header = document.createElement('div');
  header.className = 'cal-day-header';
  header.innerHTML = `<span class="cal-day-num">${dayNum}</span>`;
  cell.appendChild(header);

  // 당일 예약 현황 컴팩트 인디케이터 (도트 + 건수 배지)
  const dayRes = monthReservations.filter(r => r.res_date === dateStr && r.status !== 'cancelled');
  const resContainer = document.createElement('div');
  resContainer.className = 'cal-res-container';

  if (dayRes.length > 0) {
    const badge = document.createElement('div');
    badge.className = 'cal-res-pill cal-res-badge';
    if (dayRes.length >= 3) {
      badge.classList.add('is-heavy');
    }
    badge.innerHTML = `<span class="badge-dot"></span><span class="badge-num">${dayRes.length}건</span>`;
    resContainer.appendChild(badge);
  }

  cell.appendChild(resContainer);

  // 셀 클릭 이벤트
  cell.onclick = async () => {
    // 0시 정각 자정 경과 즉시 감지 및 잠금 실시간 해제
    if (getTodayString() !== todayStr) {
      await checkAndApplyMidnightRollover();
    }
    const nowLocked = dateStr > bookingWindow.max_allowed_date;
    if (nowLocked) {
      if (isAdmin) {
        // 관리자 모드 가동 시 잠긴 날짜 프리패스 선택 허용
        console.log(`[Admin Bypass] 잠긴 날짜(${dateStr}) 관리자 권한 선택`);
      } else {
        alert(`🔒 아직 예약이 오픈되지 않은 기간입니다.\n\n매주 일요일 0시에 다음 주 예약이 오픈됩니다!\n(현재 예약 가능 기간: ~ ${bookingWindow.max_allowed_date}까지)`);
        return;
      }
    }
    selectedDate = dateStr;
    document.querySelectorAll('.cal-day-cell').forEach(c => c.classList.remove('selected'));
    cell.classList.add('selected');
    renderDayTimeline(dateStr);
  };

  return cell;
}

// 달 변경
async function changeMonth(delta) {
  calMonth += delta;
  if (calMonth > 12) {
    calMonth = 1;
    calYear++;
  } else if (calMonth < 1) {
    calMonth = 12;
    calYear--;
  }
  await loadMonthData(calYear, calMonth);
  const activePrefix = `${calYear}-${String(calMonth).padStart(2, '0')}`;
  if (!selectedDate.startsWith(activePrefix)) {
    selectedDate = `${activePrefix}-01`;
  }
  renderCalendar();
  renderDayTimeline(selectedDate);
}

async function goToToday() {
  todayStr = getTodayString();
  const kst = new Date(Date.now() + 9 * 3600 * 1000);
  calYear = kst.getUTCFullYear();
  calMonth = kst.getUTCMonth() + 1;
  selectedDate = todayStr;
  await loadBookingWindow();
  await loadMonthData(calYear, calMonth);
  renderCalendar();
  renderDayTimeline(selectedDate);
}

// 4. 선택된 날짜 상세 타임라인 렌더링
function canManageReservation(r) {
  if (!currentUser || !r) return false;
  if (currentUser.role === 'admin' || currentUser.role === 'staff') return true;
  const uname = String(currentUser.username || '').trim().toLowerCase();
  const dname = String(currentUser.display_name || '').trim().toLowerCase();
  const creator = String(r.created_by || '').trim().toLowerCase();
  if (creator) return creator === uname;
  const memberName = String(r.member_name || '').trim().toLowerCase();
  return Boolean(memberName && (memberName === uname || (dname && memberName === dname)));
}

function renderDayTimeline(dateStr) {
  const info = formatDateDisplay(dateStr);
  const dayRes = monthReservations.filter(r => r.res_date === dateStr && r.status !== 'cancelled');
  dayRes.sort((a, b) => a.start_time.localeCompare(b.start_time));

  const titleEl = document.getElementById('selectedDateTitle');
  if (titleEl) {
    titleEl.innerHTML = `
      <span class="day-date-text">📅 ${escapeHtml(info.full)}</span>
      ${dayRes.length > 0
        ? `<span class="day-count-badge">총 ${dayRes.length}건</span>`
        : `<span class="day-count-badge is-empty">합주 현황</span>`}
    `;
  }
  
  const isLocked = dateStr > bookingWindow.max_allowed_date;
  const isPast = dateStr < todayStr;
  const btnBook = document.getElementById('btnBookSlot');

  if (isLocked) {
    if (isAdmin) {
      document.getElementById('selectedDateSub').innerHTML = `<span style="color:#fbbf24; font-weight:800;">👑 [관리자 권한] 미오픈 날짜 선예약/스케줄 등록 가능</span>`;
      btnBook.disabled = false;
    } else {
      document.getElementById('selectedDateSub').innerHTML = `<span style="color:#f87171;">🔒 미오픈 (매주 일요일에 다음 주 순차 오픈)</span>`;
      btnBook.disabled = true;
    }
  } else if (isPast) {
    if (isAdmin) {
      document.getElementById('selectedDateSub').innerHTML = `<span style="color:#fbbf24;">👑 [관리자 권한] 지난 일정 관리</span>`;
      btnBook.disabled = false;
    } else {
      document.getElementById('selectedDateSub').innerHTML = `<span style="color:var(--text-dim);">지난 일정입니다</span>`;
      btnBook.disabled = true;
    }
  } else {
    document.getElementById('selectedDateSub').innerHTML = `<span style="color:var(--success);">✨ 원하는 시간에 자유롭게 예약 가능</span>`;
    btnBook.disabled = false;
  }

  const listEl = document.getElementById('dayTimelineList');

  if (dayRes.length === 0) {
    let emptyHint = '';
    if (isAdmin) {
      emptyHint = '<span style="color:#fbbf24;">[+ 합주 예약] 버튼을 눌러 관리자 선예약을 등록할 수 있습니다.</span>';
    } else if (isLocked) {
      emptyHint = '<span style="color:#f87171;">🔒 매주 일요일에 예약이 순차 오픈됩니다.</span>';
    } else if (!isPast) {
      emptyHint = '<span style="color:#c084fc;">[+ 합주 예약] 버튼을 눌러 먼저 예약해 보세요!</span>';
    }

    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🎵</div>
        <div class="empty-text">
          등록된 합주 예약이 없습니다.<br>
          ${emptyHint}
        </div>
      </div>
    `;
    return;
  }

  listEl.innerHTML = dayRes.map(r => `
    <div class="timeline-item">
      <div class="timeline-top-row">
        <div class="timeline-time-badge">
          <span class="timeline-clock-icon">⏰</span>
          <span class="timeline-time-text">${r.start_time} ~ ${r.end_time}</span>
        </div>
        <span class="badge-team">${escapeHtml(r.band_team || '전체합주')}</span>
      </div>
      <div class="timeline-bottom-row">
        <div class="timeline-member">
          <span class="timeline-user-icon">👤</span>
          <span class="timeline-user-name">${escapeHtml(r.member_name)} 님 예약</span>
        </div>
        <div class="timeline-actions">
          <button type="button" class="btn-share-icon" onclick="shareReservationById(${r.id})">
            💬 공유
          </button>
          ${canManageReservation(r) ? `
            <button type="button" class="btn-edit-res" onclick="openEditBookingModal(${r.id})">
              ✏️ 수정
            </button>
            <button class="${isAdmin ? 'btn-force-cancel' : 'btn-cancel-res'}" onclick="openCancelModal(${r.id}, '${r.start_time}~${r.end_time}', '${escapeJsArg(r.member_name)}')">
              ${isAdmin ? '👑 취소' : (currentUser && currentUser.role === 'staff' ? '⭐ 취소' : '취소')}
            </button>
          ` : ''}
        </div>
      </div>
      ${r.purpose ? `<div class="timeline-sub">💡 ${escapeHtml(r.purpose)}</div>` : ''}
    </div>
  `).join('');
}

// 5. 스마트 시간대 생성 및 예약 마감 자동 차단 시스템
let currentDayBookings = [];

function onBookingDateChange() {
  const dateVal = document.getElementById('bookDate').value;
  if (dateVal) {
    refreshTimeSlotsForDate(dateVal);
  }
}

function refreshTimeSlotsForDate(targetDate) {
  const alertBox = document.getElementById('modalBookedSlotsAlert');
  const startSelect = document.getElementById('bookStartTime');
  const endSelect = document.getElementById('bookEndTime');
  if (!startSelect || !endSelect) return;

  // 당일 예약 건수 조회 (확정 건만, 수정 모드일 때는 수정 중인 본인 예약 제외하여 시간 재선택 허용)
  const editIdEl = document.getElementById('editBookingId');
  const editingId = (editIdEl && editIdEl.value) ? Number(editIdEl.value) : 0;
  currentDayBookings = monthReservations.filter(
    r => r.res_date === targetDate && r.status === 'confirmed' && Number(r.id) !== editingId
  );
  currentDayBookings.sort((a, b) => a.start_time.localeCompare(b.start_time));

  // 상단 예약 완료 알림 박스 표출
  if (alertBox) {
    if (currentDayBookings.length === 0) {
      alertBox.style.background = 'rgba(16, 185, 129, 0.1)';
      alertBox.style.borderColor = 'rgba(16, 185, 129, 0.3)';
      alertBox.innerHTML = '<span style="color:var(--success); font-weight:800;">✨ 전 시간대(06:00 ~ 24:00) 예약 가능</span>';
    } else {
      alertBox.style.background = 'rgba(239, 68, 68, 0.12)';
      alertBox.style.borderColor = 'rgba(239, 68, 68, 0.3)';
      const listHtml = currentDayBookings.map(b => 
        `<div>🚫 <strong>${b.start_time} ~ ${b.end_time}</strong> [${escapeHtml(b.band_team)}] ${escapeHtml(b.member_name)}</div>`
      ).join('');
      alertBox.innerHTML = `
        <div style="color:#f87171; font-weight:800; margin-bottom:4px;">⚠️ 이미 예약된 시간대 (선택 불가):</div>
        <div style="font-size:11px; color:#e2e8f0; line-height:1.6;">${listHtml}</div>
      `;
    }
  }

  // 1) 시작 시간 옵션 채우기 (06:00 ~ 23:30, 30분 단위)
  startSelect.innerHTML = '';
  let firstAvailableStart = null;

  for (let h = 6; h <= 23; h++) {
    ['00', '30'].forEach(m => {
      const timeStr = `${String(h).padStart(2, '0')}:${m}`;
      // 해당 시간이 기존 예약 구간에 포함되는지 확인: b.start_time <= time < b.end_time
      const isBooked = currentDayBookings.some(b => b.start_time <= timeStr && timeStr < b.end_time);

      const opt = document.createElement('option');
      opt.value = timeStr;
      if (isBooked) {
        opt.disabled = true;
        opt.textContent = `${timeStr} (❌ 마감)`;
        opt.style.color = '#64748b';
        opt.style.background = '#1e293b';
      } else {
        opt.textContent = timeStr;
        if (!firstAvailableStart) {
          firstAvailableStart = timeStr;
        }
      }
      startSelect.appendChild(opt);
    });
  }

  // 기본 시작 시간 설정 (18:00이 가능하면 18:00, 안 되면 첫 번째 가능한 시간)
  if (Array.from(startSelect.options).some(o => o.value === '18:00' && !o.disabled)) {
    startSelect.value = '18:00';
  } else if (firstAvailableStart) {
    startSelect.value = firstAvailableStart;
  }

  // 2) 종료 시간 옵션 갱신
  updateEndTimeOptions();
}

function onStartTimeChange() {
  updateEndTimeOptions();
}

function updateEndTimeOptions() {
  const startSelect = document.getElementById('bookStartTime');
  const endSelect = document.getElementById('bookEndTime');
  if (!startSelect || !endSelect) return;

  const startVal = startSelect.value;
  if (!startVal) return;

  // 시작 시간 이후에 존재하는 가장 빠른 예약 찾기 (마감 상한선)
  const nextBooking = currentDayBookings.find(b => b.start_time > startVal);
  const maxAllowedEnd = nextBooking ? nextBooking.start_time : '24:00';

  endSelect.innerHTML = '';
  const [sh, sm] = startVal.split(':').map(Number);
  const startMinutes = sh * 60 + sm;

  let defaultEndVal = null;
  const targetEndMins = startMinutes + 120; // 기본 2시간

  for (let mins = startMinutes + 30; mins <= 24 * 60; mins += 30) {
    const eh = Math.floor(mins / 60);
    const em = mins % 60;
    const timeStr = `${String(eh).padStart(2, '0')}:${String(em).padStart(2, '0')}`;

    const opt = document.createElement('option');
    opt.value = timeStr;

    // 상한선(다음 예약 시작 시간)을 초과하는 종료 시간은 비활성화
    if (timeStr > maxAllowedEnd) {
      opt.disabled = true;
      opt.textContent = `${timeStr} (❌ ${nextBooking.band_team} 예약과 겹침)`;
      opt.style.color = '#64748b';
      opt.style.background = '#1e293b';
    } else {
      opt.textContent = timeStr;
      if (!defaultEndVal) {
        defaultEndVal = timeStr;
      }
      if (mins === targetEndMins && timeStr <= maxAllowedEnd) {
        defaultEndVal = timeStr;
      }
    }
    endSelect.appendChild(opt);
  }

  if (defaultEndVal) {
    endSelect.value = defaultEndVal;
  }

  validateSelectedTimeRange();
}

function validateSelectedTimeRange() {
  const start = document.getElementById('bookStartTime').value;
  const end = document.getElementById('bookEndTime').value;
  const msgEl = document.getElementById('timeValidationMessage');
  const btnSubmit = document.getElementById('btnSubmitBooking');

  if (!start || !end) return;

  if (start >= end) {
    if (msgEl) {
      msgEl.style.color = '#f87171';
      msgEl.textContent = '❌ 종료 시간은 시작 시간보다 늦어야 합니다.';
    }
    if (btnSubmit) btnSubmit.disabled = true;
    return;
  }

  // 중복 겹침 정밀 검사
  const conflict = currentDayBookings.find(b => !(b.end_time <= start || b.start_time >= end));
  if (conflict) {
    if (msgEl) {
      msgEl.style.color = '#f87171';
      msgEl.textContent = `❌ 선택하신 시간대(${start}~${end})에 기존 예약(${conflict.start_time}~${conflict.end_time} [${conflict.band_team}])이 포함되어 선택할 수 없습니다!`;
    }
    if (btnSubmit) btnSubmit.disabled = true;
    return;
  }

  // 정상
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  const durationMinutes = (eh * 60 + em) - (sh * 60 + sm);
  const hours = durationMinutes / 60;

  if (msgEl) {
    msgEl.style.color = 'var(--success)';
    msgEl.textContent = `✅ ${hours}시간 합주 예약 가능 (${start} ~ ${end})`;
  }
  if (btnSubmit) btnSubmit.disabled = false;
}

function setQuickDuration(minutes) {
  const startStr = document.getElementById('bookStartTime').value;
  if (!startStr) return;

  const [sh, sm] = startStr.split(':').map(Number);
  const totalMins = sh * 60 + sm + minutes;

  const eh = Math.min(24, Math.floor(totalMins / 60));
  const em = totalMins % 60;
  const endStr = `${String(eh).padStart(2, '0')}:${String(em).padStart(2, '0')}`;

  const endSelect = document.getElementById('bookEndTime');
  // 다음 예약 상한선 체크
  const nextBooking = currentDayBookings.find(b => b.start_time > startStr);
  const maxAllowedEnd = nextBooking ? nextBooking.start_time : '24:00';

  if (endStr > maxAllowedEnd) {
    alert(`⚠️ 선택하신 시작 시간(${startStr}) 이후에 기존 예약(${nextBooking.start_time} ${nextBooking.band_team})이 있어 ${maxAllowedEnd}까지만 예약 가능합니다.`);
    endSelect.value = maxAllowedEnd;
  } else {
    if (Array.from(endSelect.options).some(o => o.value === endStr && !o.disabled)) {
      endSelect.value = endStr;
    }
  }

  validateSelectedTimeRange();
}

function setTeamName(name) {
  const selectEl = document.getElementById('bookBandTeam');
  if (!selectEl) return;
  let opt = Array.from(selectEl.options).find(o => o.value === name);
  if (!opt) {
    opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    selectEl.insertBefore(opt, selectEl.lastElementChild);
  }
  opt.selected = true;
}

// 팀명 드롭다운 옵션 동적 렌더링
function renderTeamOptions() {
  const selectEl = document.getElementById('bookBandTeam');
  if (!selectEl) return;

  const raw = bookingWindow.quick_teams || '1팀, 2팀, 3팀, 4팀, 5팀, 6팀, 개인연습';
  const teams = raw.split(',').map(t => t.trim()).filter(Boolean);

  selectEl.innerHTML = teams.map(t => 
    `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`
  ).join('') + '<option value="__custom__">✏️ 직접 입력...</option>';
}

function renderTeamQuickChips() {
  renderTeamOptions();
}

// 팀명 드롭다운 직접 입력 핸들러
function onBandTeamChange() {
  const selectEl = document.getElementById('bookBandTeam');
  if (!selectEl) return;

  if (selectEl.value === '__custom__') {
    const customName = prompt('팀명을 직접 입력해 주세요:');
    if (customName && customName.trim()) {
      const trimmed = customName.trim();
      const opt = document.createElement('option');
      opt.value = trimmed;
      opt.textContent = trimmed;
      opt.selected = true;
      selectEl.insertBefore(opt, selectEl.lastElementChild);
    } else {
      selectEl.selectedIndex = 0;
    }
  }
}

function focusDateInput() {
  const el = document.getElementById('bookDate');
  if (!el) return;
  try {
    if (typeof el.showPicker === 'function') {
      el.showPicker();
    } else {
      el.focus();
    }
  } catch (e) {
    el.focus();
  }
}

// 팀명 빠른 선택 메뉴 관리자 수정 (통합 관리자 센터 연결)
function openTeamChipsModal() {
  openAdminHubModal('tab-teams');
}

async function submitTeamChips(e) {
  e.preventDefault();
  if (!isAdmin) {
    alert('관리자 계정으로만 변경할 수 있습니다.');
    return;
  }
  const teamsVal = document.getElementById('inputQuickTeams').value.trim();

  if (!teamsVal) {
    alert('최소 1개 이상의 팀명을 입력해 주세요.');
    return;
  }

  try {
    let result;
    if (window.ObandDB) {
      result = await window.ObandDB.saveSettings({
        quick_teams: teamsVal,
        isAdminBypass: true
      });
    } else {
      const res = await fetch(`${API_BASE}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quick_teams: teamsVal
        })
      });
      result = await res.json();
    }
    if (!result.success) {
      alert(result.message || '저장 실패');
      return;
    }

    bookingWindow.quick_teams = teamsVal;
    renderTeamOptions();
    closeModal('adminHubModal');
    alert('🎉 팀명 메뉴가 성공적으로 변경되었습니다!');
  } catch (err) {
    alert(`오류: ${err.message}`);
  }
}

// 6. 예약 모달 열기(신규 등록 / 기존 예약 수정) 및 제출
let isSubmittingBooking = false;

function openBookingModalForSelectedDate() {
  const editIdEl = document.getElementById('editBookingId');
  const titleEl = document.getElementById('bookingModalTitle');
  const noticeEl = document.getElementById('editBookingNotice');
  const submitBtnEl = document.getElementById('btnSubmitBooking');

  if (editIdEl) editIdEl.value = '';
  if (titleEl) titleEl.textContent = '🎸 합주실 예약 등록';
  if (noticeEl) noticeEl.style.display = 'none';
  if (submitBtnEl) submitBtnEl.textContent = '예약 완료하기';

  document.getElementById('bookDate').value = selectedDate;
  const memberNameEl = document.getElementById('bookMemberName');
  if (memberNameEl) {
    memberNameEl.value = (currentUser && (currentUser.display_name || currentUser.username)) || '';
  }
  
  renderTeamOptions();
  updateAdminHeaderUI();
  refreshTimeSlotsForDate(selectedDate);
  openModal('bookingModal');

  // 모달 오픈 직후 최신 서버 예약 현황 온디맨드 동기화 (비파괴)
  if (currentUser && !isSleeping && window.ObandDB && (Date.now() - lastMonthSyncAt > 1500)) {
    syncLiveAppData({ source: 'modal_open', silent: true });
  }
}

function openEditBookingModal(id) {
  const r = monthReservations.find(item => Number(item.id) === Number(id));
  if (!r) {
    alert('수정할 예약 정보를 찾을 수 없습니다.');
    return;
  }
  if (!canManageReservation(r)) {
    alert('본인이 등록한 예약만 수정할 수 있습니다. (관리자·운영진 제외)');
    return;
  }

  const editIdEl = document.getElementById('editBookingId');
  const titleEl = document.getElementById('bookingModalTitle');
  const noticeEl = document.getElementById('editBookingNotice');
  const submitBtnEl = document.getElementById('btnSubmitBooking');

  if (editIdEl) editIdEl.value = String(r.id);
  if (titleEl) titleEl.textContent = '✏️ 합주실 예약 내용 수정';
  if (noticeEl) noticeEl.style.display = 'none';
  if (submitBtnEl) submitBtnEl.textContent = '✏️ 예약 수정 완료하기';

  document.getElementById('bookDate').value = r.res_date;
  document.getElementById('bookMemberName').value = r.member_name || '';

  renderTeamOptions();
  updateAdminHeaderUI();
  setTeamName(r.band_team || '전체합주');
  refreshTimeSlotsForDate(r.res_date);

  const startSelect = document.getElementById('bookStartTime');
  const endSelect = document.getElementById('bookEndTime');
  if (startSelect) {
    startSelect.value = r.start_time;
    updateEndTimeOptions();
  }
  if (endSelect) {
    endSelect.value = r.end_time;
    validateSelectedTimeRange();
  }

  openModal('bookingModal');
}

async function submitBooking(e) {
  e.preventDefault();
  if (isSubmittingBooking) return;

  const teamEl = document.getElementById('bookBandTeam');
  const selectedTeam = teamEl ? teamEl.value.trim() : '전체합주';
  const editIdEl = document.getElementById('editBookingId');
  const editId = editIdEl ? editIdEl.value.trim() : '';
  const isEditMode = Boolean(editId);

  const body = {
    res_date: document.getElementById('bookDate').value,
    start_time: document.getElementById('bookStartTime').value,
    end_time: document.getElementById('bookEndTime').value,
    member_name: document.getElementById('bookMemberName').value.trim(),
    band_team: selectedTeam === '__custom__' ? '전체합주' : selectedTeam,
    part: '합주',
    purpose: '',
    isAdminBypass: isAdmin
  };

  if (isEditMode) {
    body.id = Number(editId);
  }

  if (body.start_time >= body.end_time) {
    alert('종료 시간은 시작 시간보다 늦어야 합니다.');
    return;
  }

  const submitBtn = document.getElementById('btnSubmitBooking');
  const prevBtnText = submitBtn ? submitBtn.textContent : '';
  isSubmittingBooking = true;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = '⏳ 예약 확인 중...';
  }

  try {
    let result;
    if (window.ObandDB) {
      result = await window.ObandDB.saveBooking(body);
    } else {
      const endpoint = isEditMode ? `${API_BASE}/api/reservations/update` : `${API_BASE}/api/reservations`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      result = await res.json();
      result.status = res.status;
    }

    if (!result.success) {
      if (result.status === 409) {
        const [ry, rm] = body.res_date.split('-').map(Number);
        if (ry && rm) {
          calYear = ry;
          calMonth = rm;
          selectedDate = body.res_date;
        }
        await loadMonthData(calYear, calMonth);
        renderCalendar();
        renderDayTimeline(selectedDate);
        syncOpenBookingModalNonDestructive();
      }
      alert(result.message || (isEditMode ? '예약 수정 실패' : '예약 실패'));
      if (result.status === 403) {
        const pinInput = document.getElementById('bookPin');
        if (pinInput) pinInput.focus();
      }
      return;
    }
    if (editIdEl) editIdEl.value = '';
    closeModal('bookingModal');

    // 날짜가 변경된 경우 해당 날짜/월로 포커스 이동
    selectedDate = body.res_date;
    const [ry, rm] = body.res_date.split('-').map(Number);
    if (ry && rm) {
      calYear = ry;
      calMonth = rm;
    }

    // 캘린더 데이터 갱신
    await loadMonthData(calYear, calMonth);
    renderCalendar();
    renderDayTimeline(selectedDate);

    if (isEditMode) {
      showToast('✏️ 예약 내용이 성공적으로 수정되었습니다!');
    } else {
      // 신규 예약 완료 시 카톡 공유 모달 표출
      openBookingSuccessModal({
        res_date: body.res_date,
        start_time: body.start_time,
        end_time: body.end_time,
        band_team: body.band_team,
        member_name: body.member_name
      });
    }
  } catch (err) {
    alert(`오류 발생: ${err.message}`);
  } finally {
    isSubmittingBooking = false;
    if (submitBtn) {
      submitBtn.textContent = prevBtnText || (isEditMode ? '✏️ 예약 수정 완료하기' : '예약 완료하기');
      validateSelectedTimeRange();
    }
  }
}

// 7. 예약 취소 모달 및 제출 (PIN 없이 등록자 본인·관리자·운영진 원터치 취소)
function openCancelModal(id, timeRange, name) {
  const r = monthReservations.find(item => Number(item.id) === Number(id));
  if (r && !canManageReservation(r)) {
    alert('본인이 등록한 예약만 취소할 수 있습니다. (관리자·운영진 제외)');
    return;
  }
  document.getElementById('cancelResId').value = id;
  document.getElementById('cancelTargetDesc').textContent = `[${selectedDate} ${timeRange}] ${name}님의 예약을 취소하시겠습니까?`;
  openModal('cancelModal');
}

async function submitCancel(e) {
  e.preventDefault();
  const id = document.getElementById('cancelResId').value;

  try {
    let result;
    if (window.ObandDB) {
      result = await window.ObandDB.cancelBooking(id, '', isAdmin);
    } else {
      const res = await fetch(`${API_BASE}/api/reservations/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: Number(id) })
      });
      result = await res.json();
    }
    if (!result.success) {
      alert(result.message || '취소 실패');
      return;
    }
    alert(result.message);
    closeModal('cancelModal');

    await loadMonthData(calYear, calMonth);
    renderCalendar();
    renderDayTimeline(selectedDate);
  } catch (err) {
    alert(`취소 오류: ${err.message}`);
  }
}

// 8. 통합 관리자 센터 & 예약 조건 설정
function openSettingsModal() {
  openAdminHubModal('tab-settings');
}

function openAdminHubModal(initialTab = 'tab-accounts') {
  if (!isAdmin) {
    alert('관리자 계정으로 로그인해야 접근할 수 있습니다.');
    return;
  }
  switchAdminHubTab(initialTab);
  openModal('adminHubModal');
}

function switchAdminHubTab(tabName) {
  document.querySelectorAll('.admin-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.adminTab === tabName);
  });
  document.querySelectorAll('.admin-tab-pane').forEach(pane => {
    pane.classList.toggle('active', pane.id === `adminTab-${tabName}`);
  });

  if (tabName === 'tab-accounts') {
    loadAdminAccounts();
  } else if (tabName === 'tab-settings') {
    const openEl = document.getElementById('cfgOpenWeeks');
    const resetEl = document.getElementById('cfgResetDay');
    const kakaoInput = document.getElementById('cfgKakaoJsKey');
    if (openEl) openEl.value = String(bookingWindow.open_weeks || 2);
    if (resetEl) resetEl.value = String(bookingWindow.reset_day || 0);
    if (kakaoInput) kakaoInput.value = bookingWindow.kakao_js_key || '';
  } else if (tabName === 'tab-teams') {
    const inputTeams = document.getElementById('inputQuickTeams');
    if (inputTeams) {
      inputTeams.value = bookingWindow.quick_teams || '1팀, 2팀, 3팀, 4팀, 5팀, 6팀, 개인연습';
    }
  }
}

let cachedAdminAccounts = [];

function renderAdminAccounts(users) {
  const listEl = document.getElementById('adminAccountList');
  const countEl = document.getElementById('adminAccountCount');
  if (!listEl) return;

  if (countEl) {
    const total = cachedAdminAccounts.length;
    const current = (users || []).length;
    countEl.textContent = (current === total) ? `(${total}명)` : `(${current}명 / 전체 ${total}명)`;
  }

  if (!users || users.length === 0) {
    listEl.innerHTML = '<div class="empty-text">검색 결과가 없습니다.</div>';
    return;
  }

  listEl.innerHTML = users.map(u => {
    const isSelf = Boolean(currentUser && currentUser.username === u.username);
    let roleLabel = '🎸 회원';
    let roleClass = 'role-member';
    if (u.role === 'admin') {
      roleLabel = '👑 관리자';
      roleClass = 'role-admin';
    } else if (u.role === 'staff') {
      roleLabel = '⭐ 운영진';
      roleClass = 'role-staff';
    } else if (u.role === 'rest') {
      roleLabel = '💤 휴식';
      roleClass = 'role-rest';
    }
    return `
      <div class="admin-account-card">
        <div class="admin-account-info">
          <div class="admin-account-id-row">
            <span class="admin-account-username">${escapeHtml(u.username)}</span>
            <span class="admin-account-role-badge ${roleClass}">${roleLabel}</span>
            ${isSelf ? '<span style="font-size:10px; color:#38bdf8; font-weight:800;">(접속중)</span>' : ''}
          </div>
          <div class="admin-account-sub">${u.created_at ? '가입일: ' + escapeHtml(u.created_at) : '가입일 미등록'}</div>
        </div>
        <div class="admin-account-actions">
          <button type="button" class="btn-acct-edit" onclick="openEditAccountModal(${u.id}, '${escapeJsArg(u.username)}', '${u.role}')">✏️ 수정</button>
          <button type="button" class="btn-acct-pw" onclick="resetAccountPassword(${u.id}, '${escapeJsArg(u.username)}')">🔑 비번</button>
          ${!isSelf ? `<button type="button" class="btn-acct-del" onclick="deleteAccount(${u.id}, '${escapeJsArg(u.username)}')">🗑️ 삭제</button>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

function filterAdminAccounts() {
  const searchEl = document.getElementById('adminAccountSearch');
  const clearBtn = document.getElementById('btnAdminAccountSearchClear');
  const q = (searchEl ? searchEl.value : '').trim().toLowerCase();

  if (clearBtn) {
    clearBtn.style.display = q ? 'block' : 'none';
  }

  if (!q) {
    renderAdminAccounts(cachedAdminAccounts);
    return;
  }

  const filtered = cachedAdminAccounts.filter(u => {
    const name = String(u.username || '').toLowerCase();
    const date = String(u.created_at || '').toLowerCase();
    const role = String(u.role || '').toLowerCase();
    let roleText = '회원 member';
    if (role === 'admin') roleText = '관리자 admin';
    else if (role === 'staff') roleText = '운영진 staff';
    else if (role === 'rest') roleText = '휴식 rest';

    return name.includes(q) || date.includes(q) || roleText.includes(q);
  });

  renderAdminAccounts(filtered);
}

function clearAdminAccountSearch() {
  const searchEl = document.getElementById('adminAccountSearch');
  if (searchEl) searchEl.value = '';
  filterAdminAccounts();
}

async function loadAdminAccounts() {
  const listEl = document.getElementById('adminAccountList');
  if (!listEl || !window.ObandDB) return;

  listEl.innerHTML = '<div class="empty-text" style="padding:12px 0;">계정 목록을 불러오는 중...</div>';
  try {
    const res = await window.ObandDB.getUsers();
    if (!res || !res.success) {
      listEl.innerHTML = `<div class="empty-text" style="color:#f87171;">${escapeHtml((res && res.message) || '목록 조회 실패')}</div>`;
      return;
    }
    cachedAdminAccounts = res.users || [];
    filterAdminAccounts();
  } catch (err) {
    listEl.innerHTML = `<div class="empty-text" style="color:#f87171;">오류: ${escapeHtml(err.message)}</div>`;
  }
}

function openEditAccountModal(userId, username, role) {
  const idEl = document.getElementById('editAccountUserId');
  const userEl = document.getElementById('editAccountUsername');
  const roleEl = document.getElementById('editAccountRole');
  const hintEl = document.getElementById('editAccountUsernameHint');

  if (idEl) idEl.value = userId;
  if (userEl) {
    userEl.value = username;
    const isDefaultAdmin = (username === 'admin');
    userEl.readOnly = isDefaultAdmin;
    userEl.style.opacity = isDefaultAdmin ? '0.7' : '1';
    userEl.style.background = isDefaultAdmin ? 'rgba(255,255,255,0.04)' : '';
    if (hintEl) {
      hintEl.textContent = isDefaultAdmin ? '기본 admin 아이디는 변경할 수 없습니다.' : '로그인 시 사용하는 고유 아이디입니다.';
    }
  }
  if (roleEl) roleEl.value = role || 'member';

  openModal('editAccountModal');
}

async function submitEditAccount(e) {
  e.preventDefault();
  if (!isAdmin || !window.ObandDB) return;

  const userId = document.getElementById('editAccountUserId').value;
  const username = document.getElementById('editAccountUsername').value.trim();
  const role = document.getElementById('editAccountRole').value;

  if (!username) {
    alert('계정 아이디를 입력해 주세요.');
    return;
  }

  try {
    const res = await window.ObandDB.updateAccount(userId, {
      username: username,
      role: role
    });

    if (res && res.success) {
      alert(res.message || '계정 정보가 성공적으로 수정되었습니다.');
      closeModal('editAccountModal');
      await loadAdminAccounts();
      if (currentUser && currentUser.id === Number(userId)) {
        currentUser.username = username;
        currentUser.role = role;
        sessionStorage.setItem('oband_session_user', JSON.stringify(currentUser));
        localStorage.setItem('oband_session_user', JSON.stringify(currentUser));
        updateAdminHeaderUI();
      }
    } else {
      alert((res && res.message) || '수정에 실패했습니다.');
    }
  } catch (err) {
    alert('수정 오류: ' + err.message);
  }
}

async function submitCreateAccount(e) {
  e.preventDefault();
  if (!isAdmin || !window.ObandDB) {
    alert('관리자 계정으로만 계정을 생성할 수 있습니다.');
    return;
  }

  const roleEl = document.getElementById('newAccountRole');
  const userEl = document.getElementById('newAccountUsername');
  const pwEl = document.getElementById('newAccountPassword');

  const payload = {
    role: roleEl ? roleEl.value : 'member',
    username: userEl ? userEl.value.trim() : '',
    password: pwEl ? pwEl.value : ''
  };

  try {
    const res = await window.ObandDB.createUser(payload);
    if (!res || !res.success) {
      alert((res && res.message) || '계정 생성 실패');
      return;
    }
    alert(res.message);
    if (userEl) userEl.value = '';
    if (pwEl) pwEl.value = '';
    await loadAdminAccounts();
  } catch (err) {
    alert(`계정 생성 오류: ${err.message}`);
  }
}

async function resetAccountPassword(userId, username) {
  if (!isAdmin || !window.ObandDB) return;
  const newPw = prompt(`[${username}] 계정의 새 비밀번호를 입력하세요 (4자 이상):`);
  if (newPw === null) return;
  if (newPw.length < 4) {
    alert('비밀번호는 최소 4자 이상 입력해 주세요.');
    return;
  }

  try {
    const res = await window.ObandDB.updateUserPassword(userId, newPw);
    if (!res || !res.success) {
      alert((res && res.message) || '비밀번호 변경 실패');
      return;
    }
    if (currentUser && currentUser.username && currentUser.username.toLowerCase() === String(username || '').trim().toLowerCase()) {
      syncSavedCredentialsPassword(username, newPw);
    }
    alert(`✅ [${username}] 계정의 비밀번호가 변경되었습니다.`);
  } catch (err) {
    alert(`오류: ${err.message}`);
  }
}

async function deleteAccount(userId, username) {
  if (!isAdmin || !window.ObandDB) return;
  if (!confirm(`계정 [${username}]을(를) 정말 삭제하시겠습니까?\n삭제 시 해당 아이디로는 더 이상 로그인할 수 없습니다.`)) return;

  try {
    const res = await window.ObandDB.deleteUser(userId);
    if (!res || !res.success) {
      alert((res && res.message) || '계정 삭제 실패');
      return;
    }
    alert(res.message);
    await loadAdminAccounts();
  } catch (err) {
    alert(`오류: ${err.message}`);
  }
}

let isSubmittingMemberPw = false;

function resetMemberPwToggleButtons() {
  const modal = document.getElementById('memberPasswordModal');
  if (!modal) return;
  modal.querySelectorAll('.pw-toggle-btn').forEach(btn => {
    btn.textContent = '👁️';
  });
}

function clearMemberPwError() {
  const errEl = document.getElementById('memberPwError');
  if (errEl) {
    errEl.style.display = 'none';
    errEl.textContent = '';
  }
}

function syncSavedCredentialsPassword(targetUsername, newPassword) {
  try {
    const isSaved = localStorage.getItem(SAVED_CREDS_CHK_KEY) === 'true';
    const rawCreds = localStorage.getItem(SAVED_CREDS_KEY);
    if (!isSaved || !rawCreds) return;
    const parsed = JSON.parse(rawCreds);
    const savedUser = String((parsed && parsed.username) || '').trim().toLowerCase();
    const curUser = String(targetUsername || '').trim().toLowerCase();
    if (savedUser && curUser && savedUser === curUser) {
      localStorage.setItem(SAVED_CREDS_KEY, JSON.stringify({
        username: parsed.username,
        password: newPassword
      }));
    }
  } catch (e) {}
}

function openMemberPasswordModal() {
  refreshAuthStateFromStorage();
  if (!currentUser) {
    showLoginGateScreen();
    return;
  }
  if (isAdmin) {
    openAdminHubModal('tab-accounts');
    return;
  }

  const infoEl = document.getElementById('memberPwAccountInfo');
  const curEl = document.getElementById('memberCurrentPw');
  const newEl = document.getElementById('memberNewPw');
  const confirmEl = document.getElementById('memberNewPwConfirm');
  const submitBtn = document.getElementById('btnMemberPwSubmit');

  if (infoEl) {
    const uname = currentUser.username || '';
    const dname = currentUser.display_name || uname;
    const labelHtml = (dname && dname.toLowerCase() !== uname.toLowerCase())
      ? `👤 <strong>${escapeHtml(dname)}</strong> <span style="color:#94a3b8;">(아이디: ${escapeHtml(uname)})</span>`
      : `👤 <strong>${escapeHtml(uname)}</strong>`;
    infoEl.innerHTML = `${labelHtml}<div style="font-size:11.5px; color:var(--text-sub); margin-top:3px;">로그인된 본인 계정의 비밀번호를 변경합니다.</div>`;
  }

  [curEl, newEl, confirmEl].forEach(el => {
    if (el) {
      el.value = '';
      el.type = 'password';
    }
  });
  resetMemberPwToggleButtons();
  clearMemberPwError();

  if (submitBtn) {
    submitBtn.disabled = false;
    submitBtn.textContent = '🔒 비밀번호 변경하기';
  }

  openModal('memberPasswordModal');
  setTimeout(() => {
    if (curEl) curEl.focus();
  }, 180);
}

function toggleMemberPwField(inputId, btnEl) {
  const inputEl = document.getElementById(inputId);
  if (!inputEl) return;
  if (inputEl.type === 'password') {
    inputEl.type = 'text';
    if (btnEl) btnEl.textContent = '🙈';
  } else {
    inputEl.type = 'password';
    if (btnEl) btnEl.textContent = '👁️';
  }
}

async function submitMemberPasswordChange(e) {
  e.preventDefault();
  if (isSubmittingMemberPw) return;

  refreshAuthStateFromStorage();
  if (!currentUser || !currentUser.username) {
    closeModal('memberPasswordModal');
    showLoginGateScreen();
    return;
  }

  const curEl = document.getElementById('memberCurrentPw');
  const newEl = document.getElementById('memberNewPw');
  const confirmEl = document.getElementById('memberNewPwConfirm');
  const errEl = document.getElementById('memberPwError');
  const submitBtn = document.getElementById('btnMemberPwSubmit');

  const showMemberPwErr = (msg) => {
    if (errEl) {
      errEl.textContent = msg;
      errEl.style.display = 'block';
    }
  };

  clearMemberPwError();

  const curPw = curEl ? curEl.value : '';
  const newPw = newEl ? newEl.value : '';
  const confirmPw = confirmEl ? confirmEl.value : '';

  if (!curPw) {
    showMemberPwErr('현재 비밀번호를 입력해 주세요.');
    if (curEl) curEl.focus();
    return;
  }
  if (newPw.length < 4) {
    showMemberPwErr('새 비밀번호는 최소 4자 이상 입력해 주세요.');
    if (newEl) newEl.focus();
    return;
  }
  if (newPw !== confirmPw) {
    showMemberPwErr('새 비밀번호와 비밀번호 확인이 일치하지 않습니다.');
    if (confirmEl) confirmEl.focus();
    return;
  }
  if (newPw === curPw) {
    showMemberPwErr('현재 비밀번호와 다른 새 비밀번호를 입력해 주세요.');
    if (newEl) newEl.focus();
    return;
  }
  if (!window.ObandDB || typeof window.ObandDB.changeOwnPassword !== 'function') {
    showMemberPwErr('데이터 연결 모듈이 준비되지 않았습니다.');
    return;
  }

  isSubmittingMemberPw = true;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = '⏳ 비밀번호 변경 중...';
  }

  try {
    const res = await window.ObandDB.changeOwnPassword(curPw, newPw);
    if (!res || !res.success) {
      showMemberPwErr((res && res.message) || '비밀번호 변경에 실패했습니다.');
      if (res && res.message && res.message.includes('현재 비밀번호') && curEl) {
        curEl.focus();
      }
      return;
    }

    syncSavedCredentialsPassword(currentUser.username, newPw);
    [curEl, newEl, confirmEl].forEach(el => {
      if (el) {
        el.value = '';
        el.type = 'password';
      }
    });
    resetMemberPwToggleButtons();
    closeModal('memberPasswordModal');
    showToast('🔒 비밀번호가 변경되었습니다! 다음 로그인부터 새 비밀번호를 사용하세요.');
  } catch (err) {
    showMemberPwErr(`비밀번호 변경 중 오류가 발생했습니다: ${err.message}`);
  } finally {
    isSubmittingMemberPw = false;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = '🔒 비밀번호 변경하기';
    }
  }
}

async function submitSettings(e) {
  e.preventDefault();
  if (!isAdmin) {
    alert('관리자 계정으로만 설정을 변경할 수 있습니다.');
    return;
  }
  const kakaoInput = document.getElementById('cfgKakaoJsKey');
  const body = {
    open_weeks: Number(document.getElementById('cfgOpenWeeks').value),
    reset_day: Number(document.getElementById('cfgResetDay').value),
    kakao_js_key: kakaoInput ? kakaoInput.value.trim() : '',
    isAdminBypass: true
  };

  try {
    let result;
    if (window.ObandDB) {
      result = await window.ObandDB.saveSettings(body);
    } else {
      const res = await fetch(`${API_BASE}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      result = await res.json();
    }
    if (!result.success) {
      alert(result.message || '설정 저장 실패');
      return;
    }
    alert('⚙️ 관리자 예약 기간 조건이 저장되었습니다!');
    closeModal('adminHubModal');

    await loadBookingWindow();
    renderCalendar();
    renderDayTimeline(selectedDate);
  } catch (err) {
    alert(`설정 오류: ${err.message}`);
  }
}

// 9. 공지사항 로드 및 등록
async function loadNotices() {
  const container = document.getElementById('noticeList');
  try {
    let data;
    if (window.ObandDB) {
      data = await window.ObandDB.getNotices();
    } else {
      const res = await fetch(`${API_BASE}/api/notices`);
      data = await res.json();
    }
    if (!data.success) throw new Error(data.message);

    const notices = data.notices || [];
    window._cachedNotices = notices;
    if (notices.length === 0) {
      container.innerHTML = '<div class="empty-state"><div class="empty-icon">📢</div><div class="empty-text">등록된 공지사항이 없습니다.</div></div>';
      return;
    }

    container.innerHTML = notices.map(n => {
      const canManage = canManageNotice(n);
      return `
      <div class="notice-card ${n.is_pinned ? 'pinned' : ''}">
        <div class="notice-header">
          <span class="notice-badge ${n.is_pinned ? 'pinned-badge' : 'cat-' + n.category}">
            ${n.is_pinned ? '📌 필독' : '#' + n.category}
          </span>
          <span class="notice-meta">${n.created_at ? n.created_at.substring(0, 10) : ''}</span>
        </div>
        <div class="notice-title">${escapeHtml(n.title)}</div>
        <div class="notice-content">${escapeHtml(n.content)}</div>
        <div class="notice-footer">
          <span class="notice-author">작성자: ${escapeHtml(n.author)}</span>
          ${canManage ? `
            <div style="display:flex; gap:6px; align-items:center;">
              <button type="button" class="btn-edit-res" style="padding:4px 10px; font-size:11.5px;" onclick="openEditNoticeModal(${n.id})">✏️ 수정</button>
              <button type="button" class="notice-delete-btn" onclick="deleteNotice(${n.id})">삭제</button>
            </div>
          ` : ''}
        </div>
      </div>
    `;
    }).join('');
  } catch (err) {
    console.error('공지 로드 실패:', err);
  }
}

function canManageNotice(n) {
  if (!currentUser || !n) return false;
  if (currentUser.role === 'admin' || currentUser.role === 'staff') return true;
  if (n.created_by && currentUser.username) {
    return String(n.created_by).trim().toLowerCase() === String(currentUser.username).trim().toLowerCase();
  }
  return false;
}

function openNoticeModal() {
  const editIdEl = document.getElementById('editNoticeId');
  const titleEl = document.getElementById('noticeModalTitle');
  const submitBtn = document.getElementById('btnSubmitNotice');
  if (editIdEl) editIdEl.value = '';
  if (titleEl) titleEl.textContent = '📢 새 공지사항 등록';
  if (submitBtn) submitBtn.textContent = '공지 등록하기';

  document.getElementById('noticeCategory').value = '필독';
  document.getElementById('noticeTitle').value = '';
  document.getElementById('noticeContent').value = '';
  document.getElementById('noticeAuthor').value = (currentUser && (currentUser.display_name || currentUser.username)) || '';
  const pinEl = document.getElementById('noticePin');
  if (pinEl) pinEl.value = '';
  document.getElementById('noticeIsPinned').checked = false;
  openModal('noticeModal');
}

function openEditNoticeModal(id) {
  const list = window._cachedNotices || [];
  const n = list.find(item => Number(item.id) === Number(id));
  if (!n) {
    alert('수정할 공지사항을 찾을 수 없습니다.');
    return;
  }
  if (!canManageNotice(n)) {
    alert('본인이 작성한 공지사항만 수정할 수 있습니다. (관리자·운영진 제외)');
    return;
  }

  const editIdEl = document.getElementById('editNoticeId');
  const titleEl = document.getElementById('noticeModalTitle');
  const submitBtn = document.getElementById('btnSubmitNotice');
  if (editIdEl) editIdEl.value = String(n.id);
  if (titleEl) titleEl.textContent = '✏️ 공지사항 수정';
  if (submitBtn) submitBtn.textContent = '✏️ 수정 완료하기';

  const catEl = document.getElementById('noticeCategory');
  if (catEl) {
    catEl.value = n.category || '일반';
    if (!catEl.value) catEl.value = '일반';
  }
  document.getElementById('noticeTitle').value = n.title || '';
  document.getElementById('noticeContent').value = n.content || '';
  document.getElementById('noticeAuthor').value = n.author || '';
  const pinEl = document.getElementById('noticePin');
  if (pinEl) pinEl.value = '';
  document.getElementById('noticeIsPinned').checked = Boolean(n.is_pinned);
  openModal('noticeModal');
}

async function submitNotice(e) {
  e.preventDefault();
  const editIdEl = document.getElementById('editNoticeId');
  const editId = editIdEl ? editIdEl.value.trim() : '';
  const isEditMode = Boolean(editId);

  const body = {
    title: document.getElementById('noticeTitle').value.trim(),
    content: document.getElementById('noticeContent').value.trim(),
    author: document.getElementById('noticeAuthor').value.trim(),
    category: document.getElementById('noticeCategory').value,
    is_pinned: document.getElementById('noticeIsPinned').checked ? 1 : 0,
    pin: (document.getElementById('noticePin')?.value || '').trim()
  };

  try {
    let result;
    if (window.ObandDB) {
      if (isEditMode) {
        result = await window.ObandDB.updateNotice(Number(editId), body);
      } else {
        result = await window.ObandDB.saveNotice(body);
      }
    } else {
      const res = await fetch(`${API_BASE}/api/notices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      result = await res.json();
    }
    if (!result.success) {
      alert(result.message || (isEditMode ? '수정 실패' : '등록 실패'));
      return;
    }
    showToast(isEditMode ? '✏️ 공지사항이 수정되었습니다!' : '📢 공지사항이 등록되었습니다!');
    closeModal('noticeModal');
    await loadNotices();
  } catch (err) {
    alert(`오류: ${err.message}`);
  }
}

async function deleteNotice(id) {
  if (!confirm('이 공지사항을 삭제하시겠습니까?')) return;

  try {
    let result;
    if (window.ObandDB) {
      result = await window.ObandDB.deleteNotice(id, '', isAdmin);
    } else {
      const res = await fetch(`${API_BASE}/api/notices/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: id })
      });
      result = await res.json();
    }
    if (!result.success) {
      alert(result.message || '삭제 실패');
      return;
    }
    showToast('🗑️ 공지사항이 삭제되었습니다.');
    await loadNotices();
  } catch (err) {
    alert(`오류: ${err.message}`);
  }
}

// -------------------------------------------------------------
// 관리자 전용 제어 함수 (강제 취소 & 연습곡 삭제)
// -------------------------------------------------------------
async function adminForceCancel(id, timeRange, name) {
  if (!isAdmin) return;
  if (!confirm(`[관리자 권한 강제 취소]\n\n${name}님의 예약(${timeRange})을 강제 취소하시겠습니까?\n취소 시 해당 타임슬롯이 즉시 반환됩니다.`)) {
    return;
  }

  try {
    let result;
    if (window.ObandDB) {
      result = await window.ObandDB.cancelBooking(id, '', true);
    } else {
      const res = await fetch(`${API_BASE}/api/reservations/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: Number(id) })
      });
      result = await res.json();
    }
    if (!result.success) {
      alert(result.message || '취소 실패');
      return;
    }
    alert(result.message);
    await loadMonthData(calYear, calMonth);
    renderCalendar();
    renderDayTimeline(selectedDate);
  } catch (err) {
    alert(`오류: ${err.message}`);
  }
}

// 10. 팀별 합주곡 선곡 & 투표 + 팀별 PIN 잠금 시스템 (팀 단위 지연 조회 + 디바운스 쿼터 최적화)
let activeSetlistTeam = null;
let setlistSortMode = 'votes'; // 'votes' | 'recent'
let setlistViewMode = 'card';  // 'card' | 'sheet'
let cachedTeamSetlists = {};   // { [team]: Array<song> }
let cachedTeamLocks = {};
let teamLocksLoaded = false;
let setlistSyncDebounceTimer = null;
const setlistDirtyTeams = new Set();

function getSetlistTeamList() {
  const raw = (bookingWindow && bookingWindow.quick_teams)
    ? bookingWindow.quick_teams
    : '1팀, 2팀, 3팀, 4팀, 5팀, 6팀';
  const teams = raw
    .split(',')
    .map(t => t.trim())
    .filter(t => t && t !== '개인연습');
  return teams.length > 0 ? teams : ['1팀', '2팀', '3팀', '4팀', '5팀', '6팀'];
}

function getUnlockedTeamsMap() {
  try {
    const raw = window.sessionStorage.getItem('oband_unlocked_teams');
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function markTeamUnlockedInSession(team) {
  const map = getUnlockedTeamsMap();
  map[team] = true;
  try {
    window.sessionStorage.setItem('oband_unlocked_teams', JSON.stringify(map));
  } catch (e) {}
}

function isTeamUnlocked(team) {
  if (!cachedTeamLocks[team]) return true;
  if (canBulkManageSetlist()) return true;
  const map = getUnlockedTeamsMap();
  return Boolean(map[team]);
}

function getCurrentVoterKey() {
  const username = (currentUser && currentUser.username) ? currentUser.username : '';
  return String(username).trim().toLowerCase().replace(/[.#$/\[\]]/g, '_');
}

function normalizeExternalUrl(url) {
  const u = String(url || '').trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  return 'https://' + u;
}

function extractYouTubeVideoId(rawUrl) {
  const urlStr = normalizeExternalUrl(rawUrl);
  if (!urlStr) return '';
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
    if (host === 'youtu.be') {
      const seg = parsed.pathname.split('/').filter(Boolean)[0] || '';
      return /^[A-Za-z0-9_-]{11}$/.test(seg) ? seg : '';
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const v = parsed.searchParams.get('v') || '';
      if (/^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(parts[0])) {
        return /^[A-Za-z0-9_-]{11}$/.test(parts[1]) ? parts[1] : '';
      }
    }
  } catch (e) {}
  return '';
}

function buildTeamYouTubePlaylistBar(team, songs) {
  const ids = [];
  const seen = new Set();
  (songs || []).forEach(s => {
    const vid = extractYouTubeVideoId(s.youtube_url);
    if (vid && !seen.has(vid)) {
      seen.add(vid);
      ids.push(vid);
    }
  });
  if (ids.length === 0) return '';
  const limitedIds = ids.slice(0, 50);
  const playlistUrl = `https://www.youtube.com/watch_videos?video_ids=${limitedIds.join(',')}`;
  const orderLabel = setlistSortMode === 'votes' ? '득표순' : '등록순';
  window._currentTeamPlaylist = { team, count: limitedIds.length, url: playlistUrl };
  return `
    <div class="setlist-playlist-bar">
      <div class="setlist-playlist-info">
        <div class="setlist-playlist-title">▶ ${escapeHtml(team)} 유튜브 플레이리스트 (${limitedIds.length}곡)</div>
        <div class="setlist-playlist-sub">현재 ${orderLabel}대로 유튜브에서 연속 재생</div>
      </div>
      <div class="setlist-playlist-btns">
        <button type="button" class="btn-yt-share" onclick="shareCurrentTeamPlaylist()">💬 공유</button>
        <a href="${escapeHtml(playlistUrl)}" target="_blank" rel="noopener noreferrer" class="btn-yt-playlist">
          <span>▶ 전곡 재생</span>
        </a>
      </div>
    </div>
  `;
}

function shareCurrentTeamPlaylist() {
  const info = window._currentTeamPlaylist;
  if (!info || !info.url) {
    showToast('공유할 플레이리스트가 없습니다.');
    return;
  }
  const shareText = `[오늘부터 밴드부 🎸 ${info.team} 선곡 플레이리스트 (${info.count}곡)]\n\n▶ 유튜브 전곡 연속 재생:\n${info.url}`;

  if (navigator.share) {
    navigator.share({
      title: `오뺀 ${info.team} 합주곡 플레이리스트 (${info.count}곡)`,
      text: shareText,
      url: info.url
    }).catch(err => {
      if (!err || err.name !== 'AbortError') {
        copyShareTextFallback(shareText, `📋 [${info.team}] 플레이리스트 링크가 복사되었습니다!\n카톡방에 붙여넣기하세요.`);
      }
    });
    return;
  }

  copyShareTextFallback(shareText, `📋 [${info.team}] 플레이리스트 링크가 복사되었습니다!\n카톡방에 붙여넣기(Ctrl+V)하세요.`);
}

async function loadTeamPinStatusOnly() {
  if (!window.ObandDB || !window.ObandDB.getTeamPinStatus) return;
  try {
    const pinRes = await window.ObandDB.getTeamPinStatus();
    cachedTeamLocks = (pinRes && pinRes.locks) ? pinRes.locks : {};
    teamLocksLoaded = true;
  } catch (err) {
    console.warn('팀 PIN 상태 로드 실패:', err);
  }
}

async function selectSetlistTeam(team) {
  activeSetlistTeam = team;
  renderSetlistTeamTabs();
  if (!cachedTeamSetlists[team] || setlistDirtyTeams.has(team) || setlistDirtyTeams.has('*')) {
    await loadSetlists(team, { refreshLocks: !teamLocksLoaded });
  } else {
    renderCurrentTeamSetlist();
  }
}

function setSetlistSort(mode) {
  setlistSortMode = mode;
  const btnV = document.getElementById('btnSortVotes');
  const btnR = document.getElementById('btnSortRecent');
  if (btnV) btnV.classList.toggle('active', mode === 'votes');
  if (btnR) btnR.classList.toggle('active', mode === 'recent');
  renderCurrentTeamSetlist();
}

function setSetlistView(mode) {
  setlistViewMode = mode;
  const btnC = document.getElementById('btnViewCard');
  const btnS = document.getElementById('btnViewSheet');
  if (btnC) btnC.classList.toggle('active', mode === 'card');
  if (btnS) btnS.classList.toggle('active', mode === 'sheet');
  renderCurrentTeamSetlist();
}

function renderSetlistTeamTabs() {
  const tabsEl = document.getElementById('setlistTeamTabs');
  if (!tabsEl) return;
  const teams = getSetlistTeamList();
  if (!activeSetlistTeam || !teams.includes(activeSetlistTeam)) {
    activeSetlistTeam = teams[0];
  }

  tabsEl.innerHTML = teams.map(team => {
    const locked = Boolean(cachedTeamLocks[team]);
    const isActive = team === activeSetlistTeam;
    const loadedList = cachedTeamSetlists[team];
    const cntText = Array.isArray(loadedList) ? ` (${loadedList.length})` : '';
    return `
      <button type="button" class="setlist-team-pill ${isActive ? 'active' : ''}" onclick="selectSetlistTeam('${escapeHtml(team)}')">
        <span>${locked ? '🔒' : '🎸'} ${escapeHtml(team)}</span>
        ${cntText ? `<span class="team-count-dot">${cntText}</span>` : ''}
      </button>
    `;
  }).join('');

  // 상단 PIN 버튼 상태 업데이트
  const pinBtn = document.getElementById('btnTeamPinLock');
  const pinIcon = document.getElementById('teamPinBtnIcon');
  const pinLabel = document.getElementById('teamPinBtnLabel');
  const isCurLocked = Boolean(cachedTeamLocks[activeSetlistTeam]);
  if (pinBtn) pinBtn.classList.toggle('is-locked', isCurLocked);
  if (pinIcon) pinIcon.textContent = isCurLocked ? '🔒' : '🔓';
  if (pinLabel) pinLabel.textContent = isCurLocked ? 'PIN 잠금됨' : 'PIN 잠금';
}

async function loadSetlists(targetTeam = null, opts = {}) {
  const container = document.getElementById('setlistContainer');
  if (!container) return;
  const teams = getSetlistTeamList();
  const team = targetTeam || activeSetlistTeam || teams[0];
  activeSetlistTeam = team;

  try {
    const needLocks = opts.refreshLocks || !teamLocksLoaded;
    let data;
    if (window.ObandDB) {
      if (needLocks) {
        const [setRes, pinRes] = await Promise.all([
          window.ObandDB.getSetlists(team),
          window.ObandDB.getTeamPinStatus ? window.ObandDB.getTeamPinStatus() : Promise.resolve({ success: true, locks: {} })
        ]);
        data = setRes;
        cachedTeamLocks = (pinRes && pinRes.locks) ? pinRes.locks : {};
        teamLocksLoaded = true;
      } else {
        data = await window.ObandDB.getSetlists(team);
      }
    } else {
      const res = await fetch(`${API_BASE}/api/setlists`);
      data = await res.json();
    }
    if (!data.success) throw new Error(data.message);

    cachedTeamSetlists[team] = data.setlists || [];
    setlistDirtyTeams.delete(team);
    setlistDirtyTeams.delete('*');
    renderSetlistTeamTabs();
    renderCurrentTeamSetlist();
  } catch (err) {
    console.error('곡 로드 실패:', err);
  }
}

function renderCurrentTeamSetlist() {
  const container = document.getElementById('setlistContainer');
  const toolbar = document.getElementById('setlistToolbar');
  const addBtn = document.getElementById('btnAddSetlistSong');
  if (!container) return;

  const team = activeSetlistTeam || getSetlistTeamList()[0];
  const unlocked = isTeamUnlocked(team);

  if (!unlocked) {
    if (toolbar) toolbar.style.display = 'none';
    if (addBtn) addBtn.style.display = 'none';
    updateHeaderBulkClearButton(team, 0, false);
    container.innerHTML = `
      <div class="setlist-lock-box">
        <div class="setlist-lock-icon">🔒</div>
        <div class="setlist-lock-title">[${escapeHtml(team)}] PIN 잠금 설정됨</div>
        <div class="setlist-lock-desc">팀 선곡 목록과 투표에 참여하려면<br>4자리 PIN 번호를 입력해 주세요.</div>
        <form class="setlist-lock-form" onsubmit="submitUnlockTeamPin(event)">
          <input type="password" inputmode="numeric" maxlength="4" pattern="\\d{4}" id="unlockTeamPinInput" class="setlist-lock-input" placeholder="••••" required autocomplete="off">
          <button type="submit" class="btn-submit" style="margin:0; padding:10px 14px; width:auto; white-space:nowrap;">해제</button>
        </form>
        <div id="unlockTeamPinError" class="setlist-lock-error" style="display:none;"></div>
      </div>
    `;
    return;
  }

  if (toolbar) toolbar.style.display = 'flex';
  if (addBtn) addBtn.style.display = '';

  const songs = (cachedTeamSetlists[team] || []).slice();

  if (setlistSortMode === 'votes') {
    songs.sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0) || Number(a.id) - Number(b.id));
  } else {
    songs.sort((a, b) => Number(a.id) - Number(b.id));
  }

  if (songs.length === 0) {
    updateHeaderBulkClearButton(team, 0, unlocked);
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🎵</div>
        <div class="empty-text">[${escapeHtml(team)}] 등록된 선곡 후보가 없습니다.<br>상단 <strong>+ 선곡 추가</strong> 버튼으로 첫 곡을 올려보세요!</div>
      </div>
    `;
    return;
  }

  const myKey = getCurrentVoterKey();
  const maxVotes = Math.max(...songs.map(s => s.vote_count || 0));
  const playlistBarHtml = buildTeamYouTubePlaylistBar(team, songs);
  updateHeaderBulkClearButton(team, songs.length, unlocked);

  if (setlistViewMode === 'sheet') {
    // 한 화면 100% 핏 투표 테이블 (모바일 360px 가로 넘침 0px)
    const rowsHtml = songs.map(s => {
      const ytUrl = normalizeExternalUrl(s.youtube_url);
      const sheetUrl = normalizeExternalUrl(s.sheet_url);
      const votesObj = s.votes || {};
      const votedByMe = Boolean(myKey && votesObj[myKey]);
      const voteEntries = Object.entries(votesObj).filter(([, v]) => Boolean(v));
      const total = voteEntries.length;
      const voterNames = voteEntries.map(([k, v]) => (v && v.name) ? v.name : k);
      const voterSummary = voterNames.length > 0
        ? (voterNames.length <= 2 ? voterNames.join(', ') : `${voterNames[0]} 외 ${voterNames.length - 1}`)
        : '';

      const sheetHtml = sheetUrl
        ? `<a href="${escapeHtml(sheetUrl)}" target="_blank" rel="noopener noreferrer" class="sheet-score-link">악보</a>`
        : (s.sheet_status === '있음'
          ? '<span class="sheet-score-link" style="text-decoration:none;">악보O</span>'
          : '<span class="sheet-score-none">악보X</span>');

      return `
        <tr>
          <td class="cell-song">
            <div class="sheet-song-title">${escapeHtml(s.title)}</div>
            <div class="sheet-song-sub">${escapeHtml(s.artist)} · ${escapeHtml(s.nominator || '-')}</div>
          </td>
          <td>
            <div class="sheet-link-stack">
              ${ytUrl ? `<a href="${escapeHtml(ytUrl)}" target="_blank" rel="noopener noreferrer" class="btn-sheet-yt">▶ 영상</a>` : '<span class="sheet-score-none">-</span>'}
              ${sheetHtml}
            </div>
          </td>
          <td>
            <button type="button" class="btn-sheet-vote-cell ${votedByMe ? 'voted' : ''}" onclick="toggleVoteSetlist(${s.id})" title="클릭해서 투표 토글">${votedByMe ? '1' : '+'}</button>
          </td>
          <td class="cell-total" style="cursor:pointer;" onclick="showSetlistVotersToast(${s.id})" title="눌러서 투표자 전체 보기">
            <div>${total}</div>
            ${voterSummary ? `<div class="sheet-voters-mini">${escapeHtml(voterSummary)}</div>` : ''}
          </td>
        </tr>
      `;
    }).join('');

    container.innerHTML = playlistBarHtml + `
      <div class="setlist-table-wrap">
        <table class="setlist-sheet-table">
          <colgroup>
            <col style="width: 47%;">
            <col style="width: 20%;">
            <col style="width: 16%;">
            <col style="width: 17%;">
          </colgroup>
          <thead>
            <tr class="sheet-banner-row">
              <th colspan="4" class="vote-guide-banner">🎸 ${escapeHtml(team)} 선곡 투표 — 원하는 곡에 + 를 눌러 1표를 주세요</th>
            </tr>
            <tr>
              <th class="col-info">곡명 · 뮤지션 · 선곡</th>
              <th class="col-info">영상/악보</th>
              <th class="col-vote-head">내 투표</th>
              <th class="col-total-head">합계</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    `;
    return;
  }

  // 카드형 뷰 (모바일 360px 최적화)
  container.innerHTML = playlistBarHtml + songs.map(s => {
    const ytUrl = normalizeExternalUrl(s.youtube_url);
    const sheetUrl = normalizeExternalUrl(s.sheet_url);
    const votesObj = s.votes || {};
    const votedByMe = Boolean(myKey && votesObj[myKey]);
    const voteEntries = Object.entries(votesObj).filter(([, v]) => Boolean(v));
    const total = voteEntries.length;
    const isTop = maxVotes > 0 && total === maxVotes;
    const canDelete = canBulkManageSetlist() || (currentUser && s.nominator_username && s.nominator_username.toLowerCase() === String(currentUser.username || '').toLowerCase());

    const voterChipsHtml = voteEntries.length > 0
      ? voteEntries.map(([k, v]) => `<span class="voter-chip ${k === myKey ? 'is-me' : ''}">${escapeHtml((v && v.name) ? v.name : k)} · 1</span>`).join('')
      : '<span style="font-size:11px; color:var(--text-dim);">아직 투표 없음 — 우측 버튼으로 1표 투표해보세요!</span>';

    return `
      <div class="setlist-vote-card ${isTop ? 'is-top-voted' : ''}">
        <div class="setlist-card-top">
          <div class="song-info" style="min-width:0; flex:1;">
            <div class="song-title">${isTop ? '🏆 ' : '🎶 '}${escapeHtml(s.title)}</div>
            <div class="song-artist">${escapeHtml(s.artist)}</div>
            <div class="setlist-card-meta">
              <span class="tag-pill">선곡: ${escapeHtml(s.nominator || '부원')}</span>
              <span class="tag-pill" style="color:${s.sheet_status === '있음' ? 'var(--accent-cyan)' : 'var(--text-sub)'};">악보: ${escapeHtml(s.sheet_status || '없음')}</span>
            </div>
            ${s.memo ? `<div style="font-size:11.5px; color:var(--text-dim); margin-top:5px;">💡 ${escapeHtml(s.memo)}</div>` : ''}
          </div>
          <div class="setlist-vote-box">
            <button type="button" class="btn-vote-toggle ${votedByMe ? 'voted' : ''}" onclick="toggleVoteSetlist(${s.id})">
              <span>${votedByMe ? '✅ 투표됨' : '👍 투표'}</span>
              <span class="vote-num">${total}</span>
            </button>
          </div>
        </div>

        <div class="setlist-voters-row">
          <span style="font-size:11px; font-weight:700; color:var(--text-sub);">합계 ${total}표:</span>
          ${voterChipsHtml}
        </div>

        <div class="setlist-card-actions">
          ${ytUrl ? `<a href="${escapeHtml(ytUrl)}" target="_blank" rel="noopener noreferrer" class="btn-youtube-direct">▶ 유튜브 바로 열기</a>` : ''}
          ${sheetUrl ? `<a href="${escapeHtml(sheetUrl)}" target="_blank" rel="noopener noreferrer" class="btn-link" style="color:var(--accent-cyan); border-color:rgba(0,223,216,0.3); background:rgba(0,223,216,0.1);">📄 악보 보기</a>` : ''}
          ${canDelete ? `<button type="button" class="btn-setlist-del" onclick="deleteSetlistItem(${s.id}, '${escapeHtml(s.title).replace(/'/g, "\\'")}')">🗑️ 삭제</button>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

function canBulkManageSetlist() {
  return Boolean(currentUser && (currentUser.role === 'admin' || currentUser.role === 'staff'));
}

function updateHeaderBulkClearButton(team, count, unlocked) {
  const btn = document.getElementById('btnTeamBulkClear');
  if (!btn) return;
  const shouldShow = canBulkManageSetlist() && Boolean(unlocked) && Number(count) > 0;
  btn.style.display = shouldShow ? 'inline-flex' : 'none';
}

function handleHeaderBulkClear() {
  const team = activeSetlistTeam || getSetlistTeamList()[0];
  const songs = cachedTeamSetlists[team] || [];
  if (songs.length === 0) return;
  confirmClearTeamSetlists(team, songs.length);
}

async function confirmClearTeamSetlists(team, count) {
  if (!canBulkManageSetlist() || !window.ObandDB || !window.ObandDB.clearTeamSetlists) return;
  const ok = confirm(
    `[${team}] 등록된 선곡 ${count}곡을 모두 일괄 삭제하시겠습니까?\n\n⚠️ 삭제된 선곡과 투표 내역은 복구할 수 없습니다.\n(다른 팀의 선곡은 영향받지 않습니다.)`
  );
  if (!ok) return;

  try {
    const res = await window.ObandDB.clearTeamSetlists(team);
    if (!res || !res.success) {
      alert((res && res.message) || '일괄 삭제 실패');
      return;
    }
    cachedTeamSetlists[team] = [];
    setlistDirtyTeams.delete(team);
    renderSetlistTeamTabs();
    renderCurrentTeamSetlist();
    showToast(`🗑️ ${res.message}`);
  } catch (err) {
    alert(`일괄 삭제 오류: ${err.message}`);
  }
}

function showSetlistVotersToast(songId) {
  const team = activeSetlistTeam || getSetlistTeamList()[0];
  const list = cachedTeamSetlists[team] || [];
  const song = list.find(s => Number(s.id) === Number(songId));
  if (!song) return;
  const entries = Object.entries(song.votes || {}).filter(([, v]) => Boolean(v));
  if (entries.length === 0) {
    showToast(`🗳️ [${song.title}] 아직 투표한 부원이 없습니다.`);
    return;
  }
  const names = entries.map(([k, v]) => (v && v.name) ? v.name : k).join(', ');
  showToast(`🗳️ [${song.title}] 투표자 (${entries.length}명)\n${names}`);
}

async function toggleVoteSetlist(songId) {
  if (!window.ObandDB || !window.ObandDB.toggleSetlistVote) return;
  try {
    const res = await window.ObandDB.toggleSetlistVote(songId);
    if (!res || !res.success) {
      alert((res && res.message) || '투표 처리 실패');
      return;
    }
    // 본인 화면은 전체 재조회 없이 로컬 캐시 즉시 반영 (추가 Firestore 읽기 0건)
    const team = res.team || activeSetlistTeam || getSetlistTeamList()[0];
    const list = cachedTeamSetlists[team];
    if (Array.isArray(list)) {
      const target = list.find(s => Number(s.id) === Number(songId));
      if (target) {
        target.votes = res.votes || target.votes || {};
        target.vote_count = Number(res.vote_count || 0);
      }
      renderCurrentTeamSetlist();
    } else {
      await loadSetlists(team);
    }
    showToast(res.voted ? '👍 1표 투표 완료!' : '투표가 취소되었습니다.');
  } catch (err) {
    alert(`투표 오류: ${err.message}`);
  }
}

async function submitUnlockTeamPin(e) {
  e.preventDefault();
  const team = activeSetlistTeam || getSetlistTeamList()[0];
  const input = document.getElementById('unlockTeamPinInput');
  const errEl = document.getElementById('unlockTeamPinError');
  const pin = input ? input.value.trim() : '';
  if (errEl) errEl.style.display = 'none';

  try {
    const res = await window.ObandDB.verifyTeamPin(team, pin);
    if (!res || !res.success) {
      if (errEl) {
        errEl.textContent = (res && res.message) || 'PIN 번호가 일치하지 않습니다.';
        errEl.style.display = 'block';
      }
      return;
    }
    markTeamUnlockedInSession(team);
    showToast(`🔓 [${team}] 잠금이 해제되었습니다.`);
    renderCurrentTeamSetlist();
  } catch (err) {
    if (errEl) {
      errEl.textContent = `오류: ${err.message}`;
      errEl.style.display = 'block';
    }
  }
}

function openTeamPinModal() {
  const team = activeSetlistTeam || getSetlistTeamList()[0];
  const isLocked = Boolean(cachedTeamLocks[team]);
  const titleEl = document.getElementById('teamPinModalTitle');
  const descEl = document.getElementById('teamPinStatusDesc');
  const curGroup = document.getElementById('teamPinCurrentGroup');
  const curInput = document.getElementById('teamPinCurrent');
  const newInput = document.getElementById('teamPinNew');
  const removeBtn = document.getElementById('btnRemoveTeamPin');

  if (titleEl) titleEl.textContent = `🔒 [${team}] PIN 잠금 관리`;
  if (descEl) {
    descEl.innerHTML = isLocked
      ? `현재 <strong>${escapeHtml(team)}</strong>은 <strong>PIN 잠금이 설정</strong>되어 있습니다.<br>새 PIN으로 변경하거나 잠금을 해제할 수 있습니다.`
      : `현재 <strong>${escapeHtml(team)}</strong>은 잠금이 없습니다.<br>4자리 숫자 PIN을 설정하면 PIN을 아는 팀원만 선곡·투표에 접근할 수 있습니다.`;
  }
  if (curGroup) curGroup.style.display = (isLocked && !canBulkManageSetlist()) ? 'block' : 'none';
  if (curInput) {
    curInput.value = '';
    curInput.required = (isLocked && !canBulkManageSetlist());
  }
  if (newInput) newInput.value = '';
  if (removeBtn) removeBtn.style.display = isLocked ? 'block' : 'none';

  openModal('teamPinModal');
}

async function submitTeamPinForm(e) {
  e.preventDefault();
  const team = activeSetlistTeam || getSetlistTeamList()[0];
  const currentPin = (document.getElementById('teamPinCurrent')?.value || '').trim();
  const newPin = (document.getElementById('teamPinNew')?.value || '').trim();

  try {
    const res = await window.ObandDB.setTeamPin(team, newPin, currentPin);
    if (!res || !res.success) {
      alert((res && res.message) || 'PIN 설정 실패');
      return;
    }
    markTeamUnlockedInSession(team);
    closeModal('teamPinModal');
    showToast(`🔒 ${res.message}`);
    await loadSetlists(team, { refreshLocks: true });
  } catch (err) {
    alert(`오류: ${err.message}`);
  }
}

async function handleRemoveTeamPin() {
  const team = activeSetlistTeam || getSetlistTeamList()[0];
  const currentPin = (document.getElementById('teamPinCurrent')?.value || '').trim();
  if (!confirm(`[${team}] PIN 잠금을 해제하시겠습니까?`)) return;

  try {
    const res = await window.ObandDB.removeTeamPin(team, currentPin);
    if (!res || !res.success) {
      alert((res && res.message) || 'PIN 해제 실패');
      return;
    }
    closeModal('teamPinModal');
    showToast(`🔓 ${res.message}`);
    await loadSetlists(team, { refreshLocks: true });
  } catch (err) {
    alert(`오류: ${err.message}`);
  }
}

async function deleteSetlistItem(id, title) {
  if (!window.ObandDB) return;
  if (!confirm(`선곡 "${title}"을(를) 삭제하시겠습니까?`)) return;
  try {
    const res = await window.ObandDB.deleteSetlist(id);
    if (!res || !res.success) {
      alert((res && res.message) || '삭제 실패');
      return;
    }
    showToast('🗑️ 선곡이 삭제되었습니다.');
    await loadSetlists();
  } catch (err) {
    alert(`오류: ${err.message}`);
  }
}

function openSetlistModal() {
  const teams = getSetlistTeamList();
  const team = activeSetlistTeam || teams[0];
  if (!isTeamUnlocked(team)) {
    alert(`[${team}] 잠금을 먼저 해제해 주세요.`);
    return;
  }
  const teamSelect = document.getElementById('songTeam');
  if (teamSelect) {
    teamSelect.innerHTML = teams.map(t => `<option value="${escapeHtml(t)}" ${t === team ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('');
  }
  const nomInput = document.getElementById('songNominator');
  if (nomInput) {
    nomInput.value = (currentUser && (currentUser.display_name || currentUser.username)) || '';
  }
  document.getElementById('songArtist').value = '';
  document.getElementById('songTitle').value = '';
  document.getElementById('songYoutube').value = '';
  const sheetStatusEl = document.getElementById('songSheetStatus');
  if (sheetStatusEl) sheetStatusEl.value = '있음';
  document.getElementById('songSheet').value = '';
  document.getElementById('songMemo').value = '';
  openModal('setlistModal');
}

async function submitSetlist(e) {
  e.preventDefault();
  const team = document.getElementById('songTeam')?.value || activeSetlistTeam || '1팀';
  const body = {
    team,
    nominator: document.getElementById('songNominator')?.value.trim() || '',
    artist: document.getElementById('songArtist').value.trim(),
    title: document.getElementById('songTitle').value.trim(),
    youtube_url: document.getElementById('songYoutube').value.trim(),
    sheet_status: document.getElementById('songSheetStatus')?.value || '없음',
    sheet_url: document.getElementById('songSheet').value.trim(),
    memo: document.getElementById('songMemo').value.trim()
  };

  try {
    let result;
    if (window.ObandDB) {
      result = await window.ObandDB.saveSetlist(body);
    } else {
      const res = await fetch(`${API_BASE}/api/setlists`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      result = await res.json();
    }
    if (!result.success) {
      alert(result.message || '등록 실패');
      return;
    }
    activeSetlistTeam = team;
    closeModal('setlistModal');
    showToast(`🎵 [${team}] 새 선곡이 등록되었습니다!`);
    await loadSetlists();
  } catch (err) {
    alert(`오류: ${err.message}`);
  }
}

// 11. 탭 전환
function switchTab(tabId, element) {
  document.querySelectorAll('.tab-content').forEach(tab => tab.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(nav => nav.classList.remove('active'));

  const target = document.getElementById(tabId);
  if (target) target.classList.add('active');
  if (element) element.classList.add('active');

  if (tabId === 'tab-setlist') {
    const team = activeSetlistTeam || getSetlistTeamList()[0];
    if (!cachedTeamSetlists[team] || setlistDirtyTeams.has(team) || setlistDirtyTeams.has('*')) {
      loadSetlists(team, { refreshLocks: !teamLocksLoaded });
    } else {
      renderSetlistTeamTabs();
      renderCurrentTeamSetlist();
    }
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// 13. 모달 제어
function openModal(id) {
  const m = document.getElementById(id);
  if (m) m.classList.add('active');

  if (id === 'iosInstallGuideModal') {
    const isKakao = /KAKAOTALK/i.test(navigator.userAgent || '');
    const alertBox = document.getElementById('iosKakaoAlert');
    if (alertBox) alertBox.style.display = isKakao ? 'block' : 'none';
  }
}

function closeModal(id) {
  const m = document.getElementById(id);
  if (m) m.classList.remove('active');
}

function openShareModal() {
  document.getElementById('cloudUrlDisplay').textContent = window.location.href;
  openModal('shareModal');
}

document.querySelectorAll('.modal-overlay').forEach(overlay => {
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) {
      overlay.classList.remove('active');
    }
  });
});

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function escapeJsArg(str) {
  return escapeHtml(String(str || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
}

// 14. 카카오톡 예약 내용 공유 시스템
const MASTER_KAKAO_KEY = '9c7896446460c61031857bb22b4c3d02';
let lastBookingInfo = null;
let toastTimer = null;

function ensureKakaoInitialized() {
  if (typeof window.Kakao === 'undefined') {
    return false;
  }
  if (!Kakao.isInitialized()) {
    const key = (bookingWindow && bookingWindow.kakao_js_key && bookingWindow.kakao_js_key.trim())
      ? bookingWindow.kakao_js_key.trim()
      : MASTER_KAKAO_KEY;
    try {
      Kakao.init(key);
      console.log('✅ Kakao SDK 초기화 완료:', key);
    } catch (e) {
      console.error('Kakao init error:', e);
    }
  }
  return Kakao.isInitialized();
}

function initKakaoSDK() {
  ensureKakaoInitialized();
}

function openBookingSuccessModal(info) {
  lastBookingInfo = info;
  const summaryEl = document.getElementById('bookingSuccessSummary');
  if (!summaryEl) return;

  const days = ['일', '월', '화', '수', '목', '금', '토'];
  const d = new Date(info.res_date + 'T00:00:00');
  const dayStr = isNaN(d.getDay()) ? '' : ` (${days[d.getDay()]})`;

  let durationText = '';
  if (info.start_time && info.end_time) {
    const [sh, sm] = info.start_time.split(':').map(Number);
    const [eh, em] = info.end_time.split(':').map(Number);
    const durHours = ((eh * 60 + em) - (sh * 60 + sm)) / 60;
    if (durHours > 0) durationText = ` (${durHours}시간)`;
  }

  summaryEl.innerHTML = `
    <div class="success-card-row">
      <span class="success-card-label">📅 일시</span>
      <span class="success-card-val">${info.res_date}${dayStr} ${info.start_time} ~ ${info.end_time}${durationText}</span>
    </div>
    <div class="success-card-row">
      <span class="success-card-label">🎸 팀명</span>
      <span class="success-card-val">${escapeHtml(info.band_team || '전체합주')}</span>
    </div>
    <div class="success-card-row">
      <span class="success-card-label">👤 예약자</span>
      <span class="success-card-val">${escapeHtml(info.member_name)} 님</span>
    </div>
    <div class="success-card-row">
      <span class="success-card-label">📍 장소</span>
      <span class="success-card-val">오뺀 합주실</span>
    </div>
  `;

  openModal('bookingSuccessModal');
}

function shareCurrentBookingSuccess() {
  if (!lastBookingInfo) return;
  shareReservationKakao(lastBookingInfo);
}

function shareReservationById(id) {
  const r = monthReservations.find(item => Number(item.id) === Number(id));
  if (r) {
    shareReservationKakao({
      res_date: r.res_date,
      start_time: r.start_time,
      end_time: r.end_time,
      band_team: r.band_team,
      member_name: r.member_name
    });
  }
}

function shareReservationDirect(resDate, startTime, endTime, bandTeam, memberName) {
  shareReservationKakao({
    res_date: resDate,
    start_time: startTime,
    end_time: endTime,
    band_team: bandTeam,
    member_name: memberName
  });
}

function canDirectLaunchKakaoTalkApp() {
  const ua = (navigator.userAgent || '').toLowerCase();
  const isKakaoInApp = /kakaotalk/.test(ua);
  if (isKakaoInApp) return true;

  // 카카오 JS SDK 2.7.4 yo() / Kt() 분기 기준과 100% 일치시킴
  // (모바일 앱 직결이 불가능한 PC/Opera/Huawei/안드로이드 데스크톱 보기에서는 웹 로그인 팝업 대신 즉시 복사 폴백 사용)
  const isBlockedMobileBrowser = /opr\/|opt\/|huawei/.test(ua);
  if (isBlockedMobileBrowser) return false;

  const isIosMobileOrTablet = /iphone|ipod|ipad/.test(ua) || (/macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const isAndroidMobile = /android.+mobile/.test(ua);
  return isIosMobileOrTablet || isAndroidMobile;
}

function canUseKakaoSdkShareOnCurrentHost() {
  const host = (window.location.hostname || '').toLowerCase();
  return host === 'oband-booking.web.app' || host === 'oband-booking.firebaseapp.com' || host === 'syoul8905-oband.github.io';
}

function getCanonicalShareUrl() {
  const host = (window.location.hostname || '').toLowerCase();
  if (host === 'oband-booking.web.app' || host === 'oband-booking.firebaseapp.com') {
    return window.location.origin + '/';
  }
  return 'https://oband-booking.web.app/';
}

function shareReservationKakao(info) {
  const days = ['일', '월', '화', '수', '목', '금', '토'];
  const d = new Date(info.res_date + 'T00:00:00');
  const dayStr = isNaN(d.getDay()) ? '' : ` (${days[d.getDay()]})`;

  let durationText = '';
  if (info.start_time && info.end_time) {
    const [sh, sm] = info.start_time.split(':').map(Number);
    const [eh, em] = info.end_time.split(':').map(Number);
    const durHours = ((eh * 60 + em) - (sh * 60 + sm)) / 60;
    if (durHours > 0) durationText = ` (${durHours}시간)`;
  }

  const shareUrl = getCanonicalShareUrl();
  const safeTeam = (info && info.band_team) ? info.band_team : '전체합주';
  const safeMember = (info && info.member_name) ? info.member_name : '부원';

  const shareText = `[오늘부터 밴드부 🎸 합주실 예약 안내]\n\n📅 일시: ${info.res_date}${dayStr} ${info.start_time} ~ ${info.end_time}${durationText}\n🎸 팀명: ${safeTeam}\n👤 예약자: ${safeMember} 님\n📍 장소: 오뺀 합주실\n\n👉 일정 및 세부 사항 확인:\n${shareUrl}`;

  // 1. 모바일·PC 모두 카카오톡 공식 SDK(Kakao.Share.sendDefault)로 카톡 직접 연결
  const isKakaoReady = ensureKakaoInitialized();
  if (isKakaoReady && window.Kakao && window.Kakao.Share && typeof window.Kakao.Share.sendDefault === 'function') {
    try {
      window.Kakao.Share.sendDefault({
        objectType: 'text',
        text: shareText,
        link: {
          mobileWebUrl: shareUrl,
          webUrl: shareUrl
        },
        buttons: [
          {
            title: '📅 합주실 일정 확인하기',
            link: {
              mobileWebUrl: shareUrl,
              webUrl: shareUrl
            }
          }
        ]
      });
      return;
    } catch (err) {
      console.error('Kakao.Share.sendDefault 에러:', err);
    }
  }

  // 2. SDK 미로드/오류 시 OS 공유 시트 또는 자동 복사 폴백
  if (navigator.share) {
    navigator.share({
      title: `오늘부터 밴드부 합주 예약 (${safeTeam})`,
      text: shareText
    }).catch(err => {
      if (!err || err.name !== 'AbortError') {
        copyShareTextFallback(shareText, '📋 카톡 공유 문구가 복사되었습니다!\n채팅 입력창에 붙여넣기하세요.');
      }
    });
    return;
  }

  copyShareTextFallback(shareText, '📋 카톡 공유 문구가 복사되었습니다!\n카카오톡 채팅방에 붙여넣기(Ctrl+V)하세요.');
}

function copyShareTextFallback(text, successToastMsg = '📋 카톡 공유 문구가 복사되었습니다!\n단톡방에 붙여넣기(Ctrl+V)하세요.') {
  if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => {
      showToast(successToastMsg);
    }).catch(() => {
      legacyCopyText(text, successToastMsg);
    });
  } else {
    legacyCopyText(text, successToastMsg);
  }
}

function legacyCopyText(text, successToastMsg = '📋 카톡 공유 문구가 복사되었습니다!\n단톡방에 붙여넣기(Ctrl+V)하세요.') {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch (e) {
    copied = false;
  }
  document.body.removeChild(ta);

  if (copied) {
    showToast(successToastMsg);
  } else {
    prompt('아래 문구를 복사하여 카카오톡에 붙여넣으세요:', text);
  }
}

function showToast(msg) {
  const el = document.getElementById('toastAlert');
  if (!el) return;
  el.innerHTML = msg.replace(/\n/g, '<br>');
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
  }, 3000);
}

// 15. 스마트 절전 모드 (10분 미조작 시 서버 트래픽 및 배터리 절약)
const SLEEP_TIMEOUT_MS = 10 * 60 * 1000; // 10분
let sleepTimer = null;
let isSleeping = false;

function resetSleepTimer() {
  if (isSleeping || !currentUser) return;
  if (sleepTimer) clearTimeout(sleepTimer);
  sleepTimer = setTimeout(enterSleepMode, SLEEP_TIMEOUT_MS);
}

function enterSleepMode() {
  if (!currentUser) return;
  isSleeping = true;
  // 10분 절전 진입 시 팀 PIN 잠금 해제 기록 초기화 (깨어날 때 재잠금)
  try {
    sessionStorage.removeItem('oband_unlocked_teams');
  } catch (e) {}
  if (keepAliveInterval) {
    clearInterval(keepAliveInterval);
    keepAliveInterval = null;
  }
  stopRealtimeSync();
  const overlay = document.getElementById('sleepModeOverlay');
  if (overlay) overlay.classList.add('active');
  if (document.getElementById('tab-setlist')?.classList.contains('active')) {
    renderCurrentTeamSetlist();
  }
  console.log('🌙 오뺀 절전 모드 가동 (트래픽 & 소켓 차단 + 팀 PIN 재잠금)');
}

async function wakeFromSleep() {
  const overlay = document.getElementById('sleepModeOverlay');
  if (overlay) overlay.classList.remove('active');
  isSleeping = false;
  resetSleepTimer();
  initServerKeepAlive();
  startRealtimeSync();

  // 최신 데이터 및 자정(0시) 경과 시 오픈 기간 즉시 갱신
  try {
    await checkAndApplyMidnightRollover();
    await loadBookingWindow();
    await loadMonthData(calYear, calMonth);
    renderCalendar();
    renderDayTimeline(selectedDate);
    syncOpenBookingModalNonDestructive();
    if (document.getElementById('tab-setlist')?.classList.contains('active')) {
      renderCurrentTeamSetlist();
    }
    showToast('⚡ 절전 모드가 해제되었습니다.');
  } catch (e) {
    console.warn('Wake update failed:', e);
  }
}

function initSleepModeTracker() {
  ['touchstart', 'click', 'mousemove', 'keydown', 'scroll'].forEach(evt => {
    window.addEventListener(evt, resetSleepTimer, { passive: true });
  });
  resetSleepTimer();
}

// Render.com 15분 무료 서버 절전(Spin-down) 방지용 클라이언트 하트비트
// Supabase 직결 모드(window.ObandDB)에서는 백엔드 핑이 불필요하므로 트래픽 완전 0(0%)으로 차단
let keepAliveInterval = null;
function initServerKeepAlive() {
  if (keepAliveInterval) {
    clearInterval(keepAliveInterval);
    keepAliveInterval = null;
  }
  if (window.ObandDB) {
    // Supabase BaaS 직결 체제에서는 클라이언트 핑 원천 배제 (트래픽 및 배터리 절약)
    return;
  }
  keepAliveInterval = setInterval(() => {
    if (!isSleeping) {
      fetch(`${API_BASE}/api/health?t=${Date.now()}`, { cache: 'no-store' }).catch(() => {});
    }
  }, 4 * 60 * 1000);
}

// 16. 바탕화면 바로가기 (앱 설치/PWA 완전 제거 ➔ 100% 순수 크롬/사파리 바로가기 전용)
let deferredInstallPrompt = null;

function isAppleMobile() {
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
}

// 기존 등록된 PWA 서비스워커가 있다면 즉시 해제하여 '앱 설치' 창 원천 차단
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.getRegistrations().then(regs => {
      regs.forEach(reg => reg.unregister());
    }).catch(() => {});

    if (currentUser && window.location.search.indexOf('action=safari_guide') !== -1) {
      setTimeout(() => executeSafariShortcut(), 300);
    } else if (currentUser && window.location.search.indexOf('action=chrome_shortcut') !== -1) {
      setTimeout(() => openModal('iosProfileCompleteModal'), 300);
    }
  });
}

// 브라우저의 자동 앱 설치(PWA) 배너 완전 차단
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
});

function handleShortcutNavClick() {
  openShortcutModal();
}

function openShortcutModal() {
  const userAgent = navigator.userAgent || '';
  const isKakao = /KAKAOTALK/i.test(userAgent);

  const kakaoTip = document.getElementById('shortcutKakaoTip');
  const guideBox = document.getElementById('shortcutGuideBox');
  const arrow = document.getElementById('guideArrowIcon');

  if (guideBox) guideBox.style.display = 'none';
  if (arrow) arrow.textContent = '▼';

  if (isKakao) {
    if (kakaoTip) kakaoTip.style.display = 'block';
  } else {
    if (kakaoTip) kakaoTip.style.display = 'none';
  }

  openModal('shortcutModal');
}

function toggleShortcutGuide() {
  const guideBox = document.getElementById('shortcutGuideBox');
  const arrow = document.getElementById('guideArrowIcon');
  if (!guideBox) return;

  const isHidden = (guideBox.style.display === 'none' || !guideBox.style.display);
  if (isHidden) {
    guideBox.style.display = 'flex';
    if (arrow) arrow.textContent = '▲';
  } else {
    guideBox.style.display = 'none';
    if (arrow) arrow.textContent = '▼';
  }
}

function executeShortcutCreation() {
  executeChromeShortcut();
}

// 1. 크롬 바로가기 (첨부된 3단계 스크린샷 표출 & 카톡/삼성인터넷 시 크롬 자동 연결)
function executeChromeShortcut() {
  const userAgent = navigator.userAgent || '';
  const isKakao = /KAKAOTALK/i.test(userAgent);
  const isSamsung = /SamsungBrowser/i.test(userAgent);

  closeModal('shortcutModal');

  // 카카오톡 또는 삼성 인터넷에서는 크롬(com.android.chrome)으로 즉시 이동하여 스크린샷 안내 표출
  if (isKakao || isSamsung) {
    showToast('🌐 크롬(Chrome) 브라우저로 이동합니다...');
    escapeKakaoToExternalBrowser('chrome');
    return;
  }

  openModal('iosProfileCompleteModal');
}

// 2. 사파리 바로가기 (첨부된 1번 스크린샷 표출)
function executeSafariShortcut() {
  const userAgent = navigator.userAgent || '';
  const isKakao = /KAKAOTALK/i.test(userAgent);

  closeModal('shortcutModal');

  const kakaoAlert = document.getElementById('iosKakaoAlert');
  if (kakaoAlert) {
    kakaoAlert.style.display = isKakao ? 'block' : 'none';
  }

  openModal('iosInstallGuideModal');
}

function executePcShortcut() {
  downloadDesktopShortcut();
  closeModal('shortcutModal');
}

function downloadIosProfile() {
  executeSafariShortcut();
}

function openIosSettingsApp() {
  executeSafariShortcut();
}

function switchToSafariGuideFromProfile() {
  closeModal('iosProfileCompleteModal');
  executeSafariShortcut();
}

function escapeKakaoToExternalBrowser(targetBrowser) {
  const userAgent = navigator.userAgent || '';
  const isAndroid = /Android/i.test(userAgent);
  const host = window.location.host;
  const path = window.location.pathname;
  const fullUrl = window.location.href;
  const actionParam = targetBrowser === 'safari' ? 'action=safari_guide' : 'action=chrome_shortcut';
  const targetUrl = `${host}${path}?${actionParam}`;

  if (isAndroid) {
    const chromeIntent = `intent://${targetUrl}#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;package=com.android.chrome;end`;
    window.location.href = chromeIntent;
  } else {
    if (targetBrowser === 'chrome') {
      window.location.href = `googlechrome://${targetUrl}`;
      setTimeout(() => {
        window.location.href = `kakaotalk://web/openExternal?url=${encodeURIComponent('https://' + targetUrl)}`;
      }, 500);
    } else {
      const safariTarget = targetBrowser === 'safari' ? `https://${targetUrl}` : fullUrl;
      window.location.href = `kakaotalk://web/openExternal?url=${encodeURIComponent(safariTarget)}`;
      setTimeout(() => {
        try { window.location.href = 'kakaoweb://closeBrowser'; } catch(e) {}
      }, 200);
    }
  }
}

function downloadDesktopShortcut() {
  const a = document.createElement('a');
  a.href = '/download-shortcut';
  a.download = '오늘부터밴드부_오뺀.url';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  showToast('📥 바탕화면 바로가기 파일이 다운로드되었습니다!');
}

// 17. 매뉴얼 사진 전체화면 확대/축소/이동 뷰어
let currentImageZoom = 1;
let pinchStartDist = 0;
let pinchStartZoom = 1;

function openImageZoom(src, title, initialScale = 1.8, focusArea = 'center') {
  const modal = document.getElementById('imageZoomModal');
  const img = document.getElementById('imageZoomTarget');
  const titleEl = document.getElementById('imageZoomTitle');
  if (!modal || !img) return;

  if (titleEl) {
    titleEl.textContent = `🔍 ${title || '매뉴얼 크게 보기'}`;
  }

  img.onload = () => {
    setImageZoom(initialScale, focusArea);
  };
  img.src = src;
  modal.classList.add('active');
  setImageZoom(initialScale, focusArea);
  initPinchZoomGesture();
}

function closeImageZoom() {
  const modal = document.getElementById('imageZoomModal');
  if (modal) modal.classList.remove('active');
}

function setImageZoom(scale, focusArea = null) {
  currentImageZoom = Math.max(1, Math.min(4, Number(scale) || 1));
  const img = document.getElementById('imageZoomTarget');
  const canvas = document.getElementById('imageZoomCanvas');
  const viewport = document.getElementById('imageZoomViewport');
  const btnText = document.getElementById('btnZoomLevelText');

  if (img) {
    img.style.width = `${Math.round(currentImageZoom * 100)}%`;
  }
  if (canvas) {
    canvas.style.justifyContent = currentImageZoom > 1 ? 'flex-start' : 'center';
    canvas.style.alignItems = currentImageZoom > 1 ? 'flex-start' : 'center';
  }
  if (btnText) {
    btnText.textContent = `${Math.round(currentImageZoom * 100)}%`;
  }

  if (viewport && currentImageZoom > 1) {
    setTimeout(() => {
      const maxScrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
      const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      if (focusArea === 'right' || focusArea === 'top-right') {
        viewport.scrollLeft = maxScrollLeft;
        viewport.scrollTop = 0;
      } else if (focusArea === 'bottom') {
        viewport.scrollLeft = Math.round(maxScrollLeft * 0.5);
        viewport.scrollTop = maxScrollTop;
      } else if (focusArea === 'center') {
        viewport.scrollLeft = Math.round(maxScrollLeft * 0.5);
        viewport.scrollTop = Math.round(maxScrollTop * 0.35);
      }
    }, 30);
  }
}

function adjustImageZoom(delta) {
  setImageZoom(Math.round((currentImageZoom + delta) * 10) / 10);
}

function toggleDoubleTapZoom(e) {
  if (e) e.preventDefault();
  if (currentImageZoom > 1.2) {
    setImageZoom(1);
  } else {
    setImageZoom(2.2, 'right');
  }
}

let isPinchListenerBound = false;
function initPinchZoomGesture() {
  if (isPinchListenerBound) return;
  const viewport = document.getElementById('imageZoomViewport');
  if (!viewport) return;
  isPinchListenerBound = true;

  viewport.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartDist = Math.hypot(dx, dy);
      pinchStartZoom = currentImageZoom;
    }
  }, { passive: true });

  viewport.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2 && pinchStartDist > 0) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const ratio = dist / pinchStartDist;
      setImageZoom(pinchStartZoom * ratio);
    }
  }, { passive: true });
}
