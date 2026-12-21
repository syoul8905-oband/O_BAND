/**
 * 오늘부터 밴드부 (오뺀) - Firebase Cloud Firestore 데이터 계층 모듈 (oband-db.js)
 *
 * - GitHub Pages Edge CDN + Firebase Firestore 직결로 콜드스타트 없이 초고속 로딩
 * - 복합 색인 불필요 설계 (단일 equality 필터: source_sheet / res_month / delivery_date)
 * - 월별 예약 쿼리(res_month) + 단일 문서 실시간 구독(oband_meta/live_sync)으로 무료 쿼터 보호
 * - 기존 window.ObandDB 인터페이스 및 숫자 ID 체계 100% 호환 유지
 */

(function(window) {
  'use strict';

  const COLLECTION_NAME = 'delivery_schedules';
  const META_COLLECTION = 'oband_meta';
  const COUNTER_DOC = 'counter';
  const LIVE_SYNC_DOC = 'live_sync';

  const cfg = window.FIREBASE_CONFIG;
  let db = null;

  function getDb() {
    if (db) return db;
    if (!window.firebase || !cfg || !cfg.projectId) {
      throw new Error('Firebase SDK 또는 FIREBASE_CONFIG가 로드되지 않았습니다.');
    }
    const app = window.firebase.apps && window.firebase.apps.length > 0
      ? window.firebase.app()
      : window.firebase.initializeApp(cfg);
    db = app.firestore();
    return db;
  }

  function colRef() {
    return getDb().collection(COLLECTION_NAME);
  }

  function metaRef(docId) {
    return getDb().collection(META_COLLECTION).doc(docId);
  }

  // 순수 JS 동기 SHA-256 해시 (HTTP/HTTPS/file 모두 동일 동작)
  function sha256(ascii) {
    function rightRotate(value, amount) { return (value >>> amount) | (value << (32 - amount)); }
    var mathPow = Math.pow, maxWord = mathPow(2, 32), lengthProperty = 'length', i, j, result = '';
    var words = [], asciiBitLength = ascii[lengthProperty] * 8;
    var hash = sha256.h = sha256.h || [], k = sha256.k = sha256.k || [], primeCounter = k[lengthProperty];
    var isComposite = {};
    for (var candidate = 2; primeCounter < 64; candidate++) {
      if (!isComposite[candidate]) {
        for (i = 0; i < 313; i += candidate) isComposite[i] = candidate;
        hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
        k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
      }
    }
    ascii += '\x80';
    while (ascii[lengthProperty] % 64 - 56) ascii += '\x00';
    for (i = 0; i < ascii[lengthProperty]; i++) {
      j = ascii.charCodeAt(i);
      if (j >> 8) return '';
      words[i >> 2] |= j << ((3 - i) % 4) * 8;
    }
    words[words[lengthProperty]] = ((asciiBitLength / maxWord) | 0);
    words[words[lengthProperty]] = asciiBitLength;
    for (j = 0; j < words[lengthProperty];) {
      var w = words.slice(j, j += 16), oldHash = hash;
      hash = hash.slice(0, 8);
      for (i = 0; i < 64; i++) {
        var w15 = w[i - 15], w2 = w[i - 2], a = hash[0], e = hash[4];
        var temp1 = hash[7] + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) + ((e & hash[5]) ^ ((~e) & hash[6])) + k[i] +
          (w[i] = (i < 16) ? w[i] : (w[i - 16] + (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) + w[i - 7] + (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) | 0);
        var temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
        hash = [(temp1 + temp2) | 0].concat(hash);
        hash[4] = (hash[4] + temp1) | 0;
      }
      for (i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
    }
    for (i = 0; i < 8; i++) {
      for (j = 3; j + 1; j--) {
        var b = (hash[i] >> (j * 8)) & 255;
        result += ((b < 16) ? 0 : '') + b.toString(16);
      }
    }
    return result;
  }

  function hashPassword(rawPassword) {
    const utf8Str = unescape(encodeURIComponent('OBAND_SALT_2026:' + String(rawPassword || '')));
    return sha256(utf8Str);
  }

  function getSessionUser() {
    try {
      const raw = window.sessionStorage.getItem('oppaen_auth_user');
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function isAdminSession() {
    const user = getSessionUser();
    return Boolean(user && user.role === 'admin');
  }

  function isAdminOrStaffSession() {
    const user = getSessionUser();
    return Boolean(user && (user.role === 'admin' || user.role === 'staff'));
  }

  function isReservationOwner(row, user) {
    if (!row || !user || !user.username) return false;
    const uname = String(user.username).trim().toLowerCase();
    const dname = String(user.display_name || '').trim().toLowerCase();
    const creator = String(row.call_status || '').trim().toLowerCase();
    if (creator) {
      return creator === uname;
    }
    // 구 예약(등록자 ID 미기록) 호환: 예약자명 일치 시 본인 인정
    const memberName = String(row.customer_name || '').trim().toLowerCase();
    return Boolean(memberName && (memberName === uname || (dname && memberName === dname)));
  }

  function getKstDate() {
    return new Date(Date.now() + 9 * 3600 * 1000);
  }

  function getTodayString() {
    const host = (window.location.hostname || '').toLowerCase();
    const isLocalTest = (host === 'localhost' || host === '127.0.0.1');
    if (isLocalTest || isAdminSession()) {
      const params = new URLSearchParams(window.location.search);
      const mockDate = params.get('test_date');
      if (mockDate && /^\d{4}-\d{2}-\d{2}$/.test(mockDate.trim())) {
        return mockDate.trim();
      }
    }
    const kst = getKstDate();
    const y = kst.getUTCFullYear();
    const m = String(kst.getUTCMonth() + 1).padStart(2, '0');
    const d = String(kst.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // 일요일(resetDay=0) 00:00 기준 예약 허용 마감일(다음 주 토요일) 정밀 계산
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

  // Firestore 문서 -> 기존 row 포맷 정규화
  function docToRow(docSnap) {
    const data = docSnap.data() || {};
    const numId = Number(data.id != null ? data.id : docSnap.id);
    return {
      ...data,
      id: Number.isFinite(numId) ? numId : docSnap.id
    };
  }

  // 트랜잭션 기반 원자적 숫자 ID 발급 (기존 숫자 ID 체계 및 동시성 Tie-Breaker 호환)
  async function allocateNextId() {
    const firestore = getDb();
    const counterDocRef = metaRef(COUNTER_DOC);
    return await firestore.runTransaction(async (tx) => {
      const snap = await tx.get(counterDocRef);
      let nextId = 3000;
      if (snap.exists && Number.isFinite(Number(snap.data().next_id))) {
        nextId = Number(snap.data().next_id);
      }
      tx.set(counterDocRef, { next_id: nextId + 1 }, { merge: true });
      return nextId;
    });
  }

  async function insertRow(payload) {
    const newId = await allocateNextId();
    const record = {
      delivery_date: null,
      contract_no: null,
      category: null,
      driver_name: null,
      customer_name: null,
      address: null,
      visit_time: null,
      contact: null,
      items: null,
      danpra_storage: null,
      call_status: null,
      status: 'active',
      delivery_method: '직배송',
      memo_special: '',
      memo_full: null,
      source_sheet: null,
      latitude: null,
      longitude: null,
      stop_order: null,
      ...payload,
      id: newId,
      created_at: new Date().toISOString()
    };
    if (record.source_sheet === 'OBAND_RESERVATION' && record.delivery_date) {
      record.res_month = String(record.delivery_date).slice(0, 7);
    }
    await colRef().doc(String(newId)).set(record);
    return record;
  }

  async function getRowById(id, expectedSheet = null) {
    const snap = await colRef().doc(String(Number(id))).get();
    if (!snap.exists) return null;
    const row = docToRow(snap);
    if (expectedSheet && row.source_sheet !== expectedSheet) return null;
    return row;
  }

  async function getSheetRows(sheetName) {
    const snap = await colRef().where('source_sheet', '==', sheetName).get();
    return snap.docs.map(docToRow);
  }

  // =========================================================================
  // 경량 네이티브 실시간 동기화 엔진 (Firestore 단일 문서 onSnapshot + Tab Sync)
  // =========================================================================
  const CLIENT_INSTANCE_ID = 'ob_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
  let rtUnsubscribe = null;
  let rtConnected = false;
  let rtFirstSnapshotSkipped = false;
  let rtRefSeq = 0;
  let rtSyncHandler = null;
  let rtStatusHandler = null;
  let tabChannel = null;
  const recentEventIds = new Set();

  function rememberEventId(evtId) {
    if (!evtId) return false;
    if (recentEventIds.has(evtId)) return true;
    recentEventIds.add(evtId);
    if (recentEventIds.size > 100) {
      const firstKey = recentEventIds.values().next().value;
      recentEventIds.delete(firstKey);
    }
    return false;
  }

  function handleIncomingSyncPayload(payload) {
    if (!payload || payload.senderId === CLIENT_INSTANCE_ID) return;
    if (payload.eventId && rememberEventId(payload.eventId)) return;
    if (typeof rtSyncHandler === 'function') {
      try {
        rtSyncHandler(payload);
      } catch (err) {
        console.warn('[ObandDB Realtime] 핸들러 오류:', err);
      }
    }
  }

  function initSameBrowserTabChannel() {
    if (tabChannel || typeof window.BroadcastChannel !== 'function') return;
    try {
      tabChannel = new window.BroadcastChannel('oband_tab_sync_v1');
      tabChannel.onmessage = (e) => {
        if (e && e.data) handleIncomingSyncPayload(e.data);
      };
    } catch (e) {
      tabChannel = null;
    }
  }

  function notifyRealtimeStatus(connected) {
    rtConnected = Boolean(connected);
    if (typeof rtStatusHandler === 'function') {
      try {
        rtStatusHandler(rtConnected);
      } catch (e) {}
    }
  }

  function connectRealtime(onSyncEvent, onStatusChange) {
    rtSyncHandler = onSyncEvent || rtSyncHandler;
    rtStatusHandler = onStatusChange || rtStatusHandler;
    initSameBrowserTabChannel();

    if (rtUnsubscribe) return;
    rtFirstSnapshotSkipped = false;

    try {
      rtUnsubscribe = metaRef(LIVE_SYNC_DOC).onSnapshot(
        (docSnap) => {
          if (!rtConnected) {
            notifyRealtimeStatus(true);
          }
          if (!rtFirstSnapshotSkipped) {
            rtFirstSnapshotSkipped = true;
            if (docSnap.exists) {
              const initData = docSnap.data();
              if (initData && initData.eventId) rememberEventId(initData.eventId);
            }
            return;
          }
          if (docSnap.exists) {
            handleIncomingSyncPayload(docSnap.data());
          }
        },
        (err) => {
          console.warn('[ObandDB Realtime] Firestore 실시간 구독 오류:', err);
          notifyRealtimeStatus(false);
        }
      );
    } catch (err) {
      console.warn('[ObandDB Realtime] 구독 초기화 실패:', err);
      notifyRealtimeStatus(false);
    }
  }

  function disconnectRealtime() {
    if (rtUnsubscribe) {
      try {
        rtUnsubscribe();
      } catch (e) {}
      rtUnsubscribe = null;
    }
    rtFirstSnapshotSkipped = false;
    notifyRealtimeStatus(false);
  }

  function publishSyncEvent(kind, meta = {}) {
    const payload = {
      kind,
      ...meta,
      senderId: CLIENT_INSTANCE_ID,
      eventId: CLIENT_INSTANCE_ID + '_' + (++rtRefSeq) + '_' + Date.now(),
      ts: Date.now()
    };
    rememberEventId(payload.eventId);

    if (tabChannel) {
      try {
        tabChannel.postMessage(payload);
      } catch (e) {}
    }

    try {
      metaRef(LIVE_SYNC_DOC).set(payload).catch((err) => {
        console.warn('[ObandDB Realtime] 동기화 이벤트 전파 실패:', err);
      });
    } catch (e) {}
  }

  const ObandDB = {
    // 0. 초기 관리자 계정 시드 확인 (admin / 123456789)
    async ensureDefaultAdmin() {
      const existing = await colRef().where('source_sheet', '==', 'OBAND_USERS').limit(1).get();
      if (existing.empty) {
        await insertRow({
          source_sheet: 'OBAND_USERS',
          customer_name: 'admin',
          contact: hashPassword('123456789'),
          category: 'admin',
          driver_name: '총괄 관리자',
          status: 'active',
          memo_special: getTodayString()
        });
      }
    },

    // 0-1. 로그인 인증 (외부 차단 게이트)
    async login(username, password) {
      const cleanId = String(username || '').trim().toLowerCase();
      const rawPw = String(password || '');

      if (!cleanId || !rawPw) {
        return { success: false, message: '아이디와 비밀번호를 모두 입력해 주세요.' };
      }

      await ObandDB.ensureDefaultAdmin();

      const userSnap = await colRef().where('customer_name', '==', cleanId).get();
      let account = userSnap.docs
        .map(docToRow)
        .find(r => r.source_sheet === 'OBAND_USERS');
      if (!account) {
        // 대소문자 혼합 저장된 기존 계정 호환 폴백
        const allUsers = await getSheetRows('OBAND_USERS');
        account = allUsers.find(r => String(r.customer_name || '').trim().toLowerCase() === cleanId);
      }

      if (!account) {
        return { success: false, message: '아이디 또는 비밀번호가 일치하지 않습니다.' };
      }

      // 휴식 계정 (비밀번호 일치 여부와 무관하게 로그인 원천 차단)
      if (account.category === 'rest' || account.status === 'rest' || account.status === 'inactive') {
        return { success: false, message: '현재 휴식 중인 계정입니다. 관리자에게 문의해 주세요.' };
      }

      const inputHash = hashPassword(rawPw);
      const rawHash = sha256(unescape(encodeURIComponent(rawPw)));
      if (account.contact !== inputHash && account.contact !== rawHash) {
        return { success: false, message: '아이디 또는 비밀번호가 일치하지 않습니다.' };
      }

      // 구버전 미솔트 해시 계정 자동 업그레이드
      if (account.contact === rawHash && account.contact !== inputHash) {
        colRef().doc(String(Number(account.id))).update({ contact: inputHash }).catch(() => {});
      }

      const role = account.category === 'admin' ? 'admin' : (account.category === 'staff' ? 'staff' : (account.category === 'rest' ? 'rest' : 'member'));

      return {
        success: true,
        user: {
          id: account.id,
          username: account.customer_name,
          role: role,
          display_name: account.driver_name || account.customer_name
        }
      };
    },

    // 0-2. 계정 목록 조회 (관리자 전용)
    async getUsers() {
      if (!isAdminSession()) {
        return { success: false, message: '관리자 권한이 필요합니다.' };
      }
      const rows = await getSheetRows('OBAND_USERS');
      const users = (rows || []).map(r => ({
        id: r.id,
        username: r.customer_name,
        role: r.category === 'admin' ? 'admin' : (r.category === 'staff' ? 'staff' : (r.category === 'rest' || r.status === 'rest' ? 'rest' : 'member')),
        display_name: r.driver_name || r.customer_name,
        status: r.status || 'active',
        created_at: r.memo_special || (r.created_at ? String(r.created_at).substring(0, 10) : '')
      }));

      // 계정 정렬 규칙: 1) admin 최상단 -> 2) 이윤형 -> 3) 가입일자 없는 계정 -> 4) 가입일자 빠른 순서(오름차순)
      users.sort((a, b) => {
        if (a.username === 'admin') return -1;
        if (b.username === 'admin') return 1;
        if (a.username === '이윤형') return -1;
        if (b.username === '이윤형') return 1;

        const dateA = String(a.created_at || '').trim();
        const dateB = String(b.created_at || '').trim();
        const hasDateA = Boolean(dateA && dateA !== '-');
        const hasDateB = Boolean(dateB && dateB !== '-');

        if (!hasDateA && hasDateB) return -1;
        if (hasDateA && !hasDateB) return 1;
        if (!hasDateA && !hasDateB) {
          return a.id - b.id;
        }

        const normA = dateA.replace(/\./g, '-');
        const normB = dateB.replace(/\./g, '-');
        if (normA !== normB) {
          return normA.localeCompare(normB);
        }
        return a.id - b.id;
      });

      return { success: true, users };
    },

    // 0-3. 새 계정(관리자/운영진/회원/휴식) 생성 (관리자 전용)
    async createUser(data) {
      if (!isAdminSession()) {
        return { success: false, message: '관리자 권한이 필요합니다.' };
      }
      const username = String(data.username || '').trim().toLowerCase();
      const password = String(data.password || '');
      const validRoles = ['admin', 'staff', 'member', 'rest'];
      const role = validRoles.includes(data.role) ? data.role : 'member';

      let defaultName = '회원';
      if (role === 'admin') defaultName = '관리자';
      else if (role === 'staff') defaultName = '운영진';
      else if (role === 'rest') defaultName = '휴식';

      const display_name = String(data.display_name || '').trim() || defaultName;

      if (username.length < 2 || /\s/.test(username)) {
        return { success: false, message: '아이디는 공백 없이 2글자 이상 입력해 주세요.' };
      }
      if (password.length < 4) {
        return { success: false, message: '비밀번호는 최소 4자 이상 입력해 주세요.' };
      }

      const allUsers = await getSheetRows('OBAND_USERS');
      const dup = allUsers.find(r => String(r.customer_name || '').trim().toLowerCase() === username);
      if (dup) {
        return { success: false, message: `이미 존재하는 아이디(${username})입니다.` };
      }

      const inserted = await insertRow({
        source_sheet: 'OBAND_USERS',
        customer_name: username,
        contact: hashPassword(password),
        category: role,
        driver_name: display_name,
        status: role === 'rest' ? 'rest' : 'active',
        memo_special: getTodayString()
      });

      return {
        success: true,
        message: `새 계정 [${username}]이 성공적으로 생성되었습니다.`,
        id: inserted ? inserted.id : null
      };
    },

    // 0-4. 계정 정보(구분, 표시이름, 아이디) 수정 (관리자 전용)
    async updateAccount(userId, data) {
      if (!isAdminSession()) {
        return { success: false, message: '관리자 권한이 필요합니다.' };
      }
      const target = await getRowById(userId, 'OBAND_USERS');
      if (!target) {
        return { success: false, message: '수정할 계정을 찾을 수 없습니다.' };
      }

      const patchPayload = {};
      if (data.role) {
        const validRoles = ['admin', 'staff', 'member', 'rest'];
        if (!validRoles.includes(data.role)) {
          return { success: false, message: '올바른 계정 구분을 선택해 주세요.' };
        }
        if (target.category === 'admin' && data.role !== 'admin') {
          const allUsers = await getSheetRows('OBAND_USERS');
          const allAdmins = allUsers.filter(r => r.category === 'admin' && r.status === 'active');
          if (allAdmins.length <= 1) {
            return { success: false, message: '마지막 관리자 계정의 권한은 변경할 수 없습니다.' };
          }
        }
        patchPayload.category = data.role;
        patchPayload.status = (data.role === 'rest') ? 'rest' : 'active';
      }
      if (typeof data.display_name !== 'undefined') {
        patchPayload.driver_name = String(data.display_name).trim();
      }
      if (data.username) {
        const cleanId = String(data.username).trim();
        if (cleanId.length < 2 || /\s/.test(cleanId)) {
          return { success: false, message: '아이디는 공백 없이 2글자 이상 입력해 주세요.' };
        }
        if (target.customer_name === 'admin' && cleanId.toLowerCase() !== 'admin') {
          return { success: false, message: '기본 admin 아이디는 변경할 수 없습니다.' };
        }
        const allUsers = await getSheetRows('OBAND_USERS');
        const dup = allUsers.find(r =>
          String(r.customer_name || '').trim().toLowerCase() === cleanId.toLowerCase() &&
          Number(r.id) !== Number(userId)
        );
        if (dup) {
          return { success: false, message: `이미 존재하는 아이디(${cleanId})입니다.` };
        }
        patchPayload.customer_name = cleanId;
      }

      await colRef().doc(String(Number(userId))).update(patchPayload);
      return { success: true, message: '계정 정보가 성공적으로 수정되었습니다.' };
    },

    // 0-4. 계정 비밀번호 변경 (관리자 전용)
    async updateUserPassword(userId, newPassword) {
      if (!isAdminSession()) {
        return { success: false, message: '관리자 권한이 필요합니다.' };
      }
      const pw = String(newPassword || '');
      if (pw.length < 4) {
        return { success: false, message: '새 비밀번호는 최소 4자 이상 입력해 주세요.' };
      }

      await colRef().doc(String(Number(userId))).update({ contact: hashPassword(pw) });
      return { success: true, message: '비밀번호가 성공적으로 변경되었습니다.' };
    },

    // 0-4b. 일반 부원 본인 비밀번호 변경 (트랜잭션 CAS 검증 포함)
    async changeOwnPassword(currentPassword, newPassword) {
      const sessionUser = getSessionUser();
      if (!sessionUser || !sessionUser.id || !sessionUser.username) {
        return { success: false, message: '로그인 세션이 만료되었습니다. 다시 로그인해 주세요.' };
      }

      const curPw = String(currentPassword || '');
      const nextPw = String(newPassword || '');
      if (!curPw) {
        return { success: false, message: '현재 비밀번호를 입력해 주세요.' };
      }
      if (nextPw.length < 4) {
        return { success: false, message: '새 비밀번호는 최소 4자 이상 입력해 주세요.' };
      }
      if (nextPw === curPw) {
        return { success: false, message: '현재 비밀번호와 다른 새 비밀번호를 입력해 주세요.' };
      }

      const cleanId = String(sessionUser.username).trim().toLowerCase();
      const currentHash = hashPassword(curPw);
      const nextHash = hashPassword(nextPw);
      const docRef = colRef().doc(String(Number(sessionUser.id)));

      const result = await getDb().runTransaction(async (tx) => {
        const snap = await tx.get(docRef);
        if (!snap.exists) {
          return {
            success: false,
            code: 'ACCOUNT_NOT_FOUND',
            message: '계정 정보를 찾을 수 없거나 관리자에 의해 삭제되었습니다. 다시 로그인해 주세요.'
          };
        }
        const account = snap.data();
        if (
          account.source_sheet !== 'OBAND_USERS' ||
          String(account.customer_name || '').trim().toLowerCase() !== cleanId ||
          account.status !== 'active'
        ) {
          return {
            success: false,
            code: 'ACCOUNT_NOT_FOUND',
            message: '계정 정보를 찾을 수 없거나 관리자에 의해 삭제되었습니다. 다시 로그인해 주세요.'
          };
        }
        if (account.contact !== currentHash) {
          return { success: false, message: '현재 비밀번호가 일치하지 않습니다.' };
        }
        tx.update(docRef, { contact: nextHash });
        return { success: true, message: '비밀번호가 성공적으로 변경되었습니다.' };
      });

      return result;
    },

    // 0-5. 계정 삭제 (관리자 전용 / 마지막 관리자 및 본인 계정 보호)
    async deleteUser(userId) {
      if (!isAdminSession()) {
        return { success: false, message: '관리자 권한이 필요합니다.' };
      }
      const sessionUser = getSessionUser();
      const target = await getRowById(userId, 'OBAND_USERS');
      if (!target) {
        return { success: false, message: '삭제할 계정을 찾을 수 없습니다.' };
      }

      if (sessionUser && sessionUser.username === target.customer_name) {
        return { success: false, message: '현재 로그인 중인 본인 계정은 삭제할 수 없습니다.' };
      }

      if (target.category === 'admin') {
        const allUsers = await getSheetRows('OBAND_USERS');
        const allAdmins = allUsers.filter(r => r.category === 'admin' && r.status === 'active');
        if (allAdmins.length <= 1) {
          return { success: false, message: '최소 1명의 관리자 계정은 유지되어야 하므로 삭제할 수 없습니다.' };
        }
      }

      await colRef().doc(String(Number(userId))).delete();
      return { success: true, message: `계정 [${target.customer_name}]이 삭제되었습니다.` };
    },

    // 1. 시스템 설정 및 예약 허용 윈도우 조회
    async getBookingWindow() {
      try {
        const rows = await getSheetRows('OBAND_CONFIG');
        const settingsMap = {};
        rows.forEach(r => {
          settingsMap[r.customer_name] = r.memo_full;
        });

        const open_weeks = Number(settingsMap.open_weeks || 2);
        const reset_day = Number(settingsMap.reset_day || 0);
        const quick_teams = settingsMap.quick_teams || '1팀, 2팀, 3팀, 4팀, 5팀, 6팀, 개인연습';
        const kakao_js_key = settingsMap.kakao_js_key || '';

        const today = getTodayString();
        const max_allowed_date = calcMaxAllowedDate(today, open_weeks, reset_day);

        return {
          success: true,
          window: {
            today,
            max_allowed_date,
            open_weeks,
            reset_day,
            quick_teams,
            kakao_js_key,
            description: ''
          }
        };
      } catch (err) {
        console.warn('[ObandDB] 설정 로드 실패, 기본값 사용:', err);
        const today = getTodayString();
        return {
          success: true,
          window: {
            today,
            max_allowed_date: calcMaxAllowedDate(today, 2, 0),
            open_weeks: 2,
            reset_day: 0,
            quick_teams: '1팀, 2팀, 3팀, 4팀, 5팀, 6팀, 개인연습',
            kakao_js_key: '',
            description: ''
          }
        };
      }
    },

    // 2. 월간 예약 데이터 조회 (res_month 단일 필터로 해당 월만 조회 -> 읽기 쿼터 보호)
    async getMonthReservations(year, month) {
      const monthStr = `${year}-${String(month).padStart(2, '0')}`;
      const snap = await colRef().where('res_month', '==', monthStr).get();
      const rows = snap.docs
        .map(docToRow)
        .filter(r => r.source_sheet === 'OBAND_RESERVATION' && r.status === 'confirmed');

      rows.sort((a, b) => {
        const dCmp = String(a.delivery_date || '').localeCompare(String(b.delivery_date || ''));
        if (dCmp !== 0) return dCmp;
        return String(a.visit_time || '').localeCompare(String(b.visit_time || ''));
      });

      const reservations = rows.map(r => ({
        id: r.id,
        res_date: r.delivery_date,
        start_time: r.visit_time,
        end_time: r.contract_no,
        member_name: r.customer_name,
        band_team: r.driver_name || '전체합주',
        part: r.items || '합주',
        purpose: r.memo_special || '',
        created_by: r.call_status || '',
        created_at: r.created_at,
        status: r.status || 'confirmed'
      }));

      return {
        success: true,
        reservations
      };
    },

    // 3. 예약 등록 및 수정 (로그인 아이디 기반 소유권 + 관리자/운영진 권한)
    async saveBooking(data) {
      const sessionUser = getSessionUser();
      if (!sessionUser || !sessionUser.username) {
        return { success: false, message: '로그인 후 예약을 등록·수정할 수 있습니다.' };
      }

      const res_date = data.res_date;
      const start_time = data.start_time;
      const end_time = data.end_time;
      const member_name = (data.member_name || '').trim();
      const band_team = (data.band_team || '전체합주').trim();
      const part = (data.part || '합주').trim();
      const purpose = (data.purpose || '').trim();
      const isAdminReq = Boolean(data.isAdminBypass || isAdminSession());
      const canManageAll = Boolean(isAdminReq || isAdminOrStaffSession());
      const isEditMode = Boolean(data.id);
      const editId = data.id ? Number(data.id) : null;

      if (!res_date || !start_time || !end_time || !member_name) {
        return { success: false, message: '날짜, 시작/종료 시간, 예약자명은 필수입니다.' };
      }

      if (start_time >= end_time) {
        return { success: false, message: '종료 시간은 시작 시간보다 늦어야 합니다.' };
      }

      // 최신 예약 윈도우 조회
      const winResult = await ObandDB.getBookingWindow();
      const windowData = winResult.window;

      // 예약 오픈 기간 검증 (관리자 계정 로그인 시 제한 없음)
      if (!isAdminReq) {
        if (res_date < windowData.today) {
          return { success: false, message: '지난 날짜는 예약할 수 없습니다.' };
        }
        if (res_date > windowData.max_allowed_date) {
          return {
            success: false,
            message: `해당 날짜는 아직 예약이 오픈되지 않았습니다.\n(현재 예약 가능 기간: ${windowData.today} ~ ${windowData.max_allowed_date})\n매주 일요일에 다음 주 예약이 순차 오픈됩니다.`
          };
        }
      }

      // 수정 모드인 경우: 등록한 본인 아이디 또는 관리자·운영진 권한 검증
      let existingRecordForRollback = null;
      if (isEditMode) {
        const existing = await getRowById(editId, 'OBAND_RESERVATION');
        if (!existing) {
          return { success: false, message: '수정할 예약 정보를 찾을 수 없습니다.' };
        }
        existingRecordForRollback = existing;
        if (existing.status === 'cancelled') {
          return { success: false, message: '이미 취소된 예약은 수정할 수 없습니다.' };
        }
        const isOwner = isReservationOwner(existing, sessionUser);
        if (!isOwner && !canManageAll) {
          return { success: false, status: 403, message: '본인이 등록한 예약만 수정할 수 있습니다. (관리자·운영진 제외)' };
        }
      }

      // 중복 예약 검증 (동일 날짜의 확정 예약과 시간 겹침 체크 - 단일 equality 쿼리)
      const daySnap = await colRef().where('delivery_date', '==', res_date).get();
      const existingDateRows = daySnap.docs
        .map(docToRow)
        .filter(r =>
          r.source_sheet === 'OBAND_RESERVATION' &&
          r.status === 'confirmed' &&
          (!isEditMode || Number(r.id) !== editId)
        );

      for (const r of existingDateRows) {
        const exStart = r.visit_time;
        const exEnd = r.contract_no;
        if (!(exEnd <= start_time || exStart >= end_time)) {
          return {
            success: false,
            status: 409,
            message: `해당 시간대(${start_time}~${end_time})에 이미 예약(${r.customer_name}님, ${exStart}~${exEnd})이 존재합니다.`
          };
        }
      }

      // DB 저장 또는 갱신 + 동시성 경합(TOCTOU) 사후 검증 및 자동 롤백
      if (isEditMode) {
        const updatePayload = {
          delivery_date: res_date,
          res_month: res_date.slice(0, 7),
          visit_time: start_time,
          contract_no: end_time,
          customer_name: member_name,
          driver_name: band_team,
          items: part,
          memo_special: purpose
        };
        await colRef().doc(String(editId)).update(updatePayload);

        // 동시 수정/등록 경합 사후 검증
        const postSnap = await colRef().where('delivery_date', '==', res_date).get();
        const postRows = postSnap.docs
          .map(docToRow)
          .filter(r =>
            r.source_sheet === 'OBAND_RESERVATION' &&
            r.status === 'confirmed' &&
            Number(r.id) !== editId
          )
          .sort((a, b) => a.id - b.id);

        const raced = postRows.find(r => !(r.contract_no <= start_time || r.visit_time >= end_time));
        if (raced && existingRecordForRollback) {
          await colRef().doc(String(editId)).update({
            delivery_date: existingRecordForRollback.delivery_date,
            res_month: String(existingRecordForRollback.delivery_date || '').slice(0, 7),
            visit_time: existingRecordForRollback.visit_time,
            contract_no: existingRecordForRollback.contract_no,
            customer_name: existingRecordForRollback.customer_name,
            driver_name: existingRecordForRollback.driver_name,
            items: existingRecordForRollback.items,
            memo_special: existingRecordForRollback.memo_special
          }).catch(() => {});
          return {
            success: false,
            status: 409,
            message: `⚠️ 방금 다른 부원(${raced.customer_name}님, ${raced.visit_time}~${raced.contract_no})이 해당 시간대를 먼저 예약했습니다. 다른 시간대를 선택해 주세요.`
          };
        }

        publishSyncEvent('reservation', {
          action: 'update',
          month: res_date.slice(0, 7),
          res_date,
          start_time,
          end_time,
          member_name
        });
        return {
          success: true,
          message: '예약 내용이 성공적으로 수정되었습니다!',
          id: editId
        };
      } else {
        const inserted = await insertRow({
          source_sheet: 'OBAND_RESERVATION',
          delivery_date: res_date,
          res_month: res_date.slice(0, 7),
          visit_time: start_time,
          contract_no: end_time,
          customer_name: member_name,
          driver_name: band_team,
          items: part,
          contact: '',
          call_status: String(sessionUser.username).trim().toLowerCase(),
          status: 'confirmed',
          memo_special: purpose
        });
        const newId = inserted ? Number(inserted.id) : null;

        // Post-Insert Tie-Breaker: 동시 클릭 시 먼저 발급된 최소 ID만 생존
        if (newId) {
          const postSnap = await colRef().where('delivery_date', '==', res_date).get();
          const priorRows = postSnap.docs
            .map(docToRow)
            .filter(r =>
              r.source_sheet === 'OBAND_RESERVATION' &&
              r.status === 'confirmed' &&
              Number(r.id) < newId
            )
            .sort((a, b) => a.id - b.id);

          const winner = priorRows.find(r => !(r.contract_no <= start_time || r.visit_time >= end_time));
          if (winner) {
            await colRef().doc(String(newId)).delete().catch(() => {});
            return {
              success: false,
              status: 409,
              message: `⚠️ 방금 다른 부원(${winner.customer_name}님, ${winner.visit_time}~${winner.contract_no})이 먼저 예약을 완료했습니다. 다른 시간대를 선택해 주세요!`
            };
          }
        }

        publishSyncEvent('reservation', {
          action: 'create',
          month: res_date.slice(0, 7),
          res_date,
          start_time,
          end_time,
          member_name
        });
        return {
          success: true,
          message: '합주실 예약이 완료되었습니다!',
          id: newId
        };
      }
    },

    // 4. 예약 취소 (등록한 본인 아이디 또는 관리자·운영진 권한)
    async cancelBooking(id, pin = '', isAdminBypass = false) {
      const cancelId = Number(id);
      const sessionUser = getSessionUser();
      const canManageAll = Boolean(isAdminBypass || isAdminOrStaffSession());

      if (!cancelId) {
        return { success: false, message: '취소할 예약 ID가 올바르지 않습니다.' };
      }
      if (!sessionUser && !canManageAll) {
        return { success: false, message: '로그인 후 예약을 취소할 수 있습니다.' };
      }

      const existing = await getRowById(cancelId, 'OBAND_RESERVATION');
      if (!existing) {
        return { success: false, message: '취소할 예약 정보를 찾을 수 없습니다.' };
      }
      const isOwner = isReservationOwner(existing, sessionUser);

      if (!isOwner && !canManageAll) {
        return { success: false, status: 403, message: '본인이 등록한 예약만 취소할 수 있습니다. (관리자·운영진 제외)' };
      }

      await colRef().doc(String(cancelId)).update({ status: 'cancelled' });

      publishSyncEvent('reservation', {
        action: 'cancel',
        month: existing.delivery_date ? existing.delivery_date.slice(0, 7) : '',
        res_date: existing.delivery_date || '',
        start_time: existing.visit_time || '',
        end_time: existing.contract_no || '',
        member_name: existing.customer_name || ''
      });

      return {
        success: true,
        message: '예약이 성공적으로 취소되었습니다.'
      };
    },

    // 5. 관리자 예약 조건 설정 변경 (관리자 계정 전용)
    async saveSettings(data) {
      if (!isAdminSession() && !data.isAdminBypass) {
        return { success: false, message: '관리자 계정으로 로그인해야 설정을 변경할 수 있습니다.' };
      }

      const updates = [];
      if (data.open_weeks !== undefined) {
        updates.push({ key: 'open_weeks', val: String(data.open_weeks) });
      }
      if (data.reset_day !== undefined) {
        updates.push({ key: 'reset_day', val: String(data.reset_day) });
      }
      if (data.quick_teams !== undefined) {
        updates.push({ key: 'quick_teams', val: String(data.quick_teams) });
      }
      if (data.kakao_js_key !== undefined) {
        updates.push({ key: 'kakao_js_key', val: String(data.kakao_js_key) });
      }

      const configRows = await getSheetRows('OBAND_CONFIG');
      for (const item of updates) {
        const existing = configRows.find(r => r.customer_name === item.key);
        if (existing) {
          await colRef().doc(String(Number(existing.id))).update({ memo_full: item.val });
        } else {
          await insertRow({
            source_sheet: 'OBAND_CONFIG',
            customer_name: item.key,
            memo_full: item.val,
            status: '진행중'
          });
        }
      }

      publishSyncEvent('config', { action: 'update' });

      return {
        success: true,
        message: '설정이 성공적으로 저장되었습니다.'
      };
    },

    // 7. 공지사항 조회
    async getNotices() {
      const rows = await getSheetRows('OBAND_NOTICE');
      rows.sort((a, b) => {
        const pinDiff = Number(b.stop_order || 0) - Number(a.stop_order || 0);
        if (pinDiff !== 0) return pinDiff;
        return Number(b.id) - Number(a.id);
      });
      const notices = rows.map(r => ({
        id: r.id,
        title: r.driver_name,
        content: r.memo_full || '',
        author: r.customer_name || '관리자',
        category: r.category || '일반',
        is_pinned: Number(r.stop_order || 0),
        created_by: r.call_status || '',
        created_at: r.memo_special || r.created_at
      }));
      return { success: true, notices };
    },

    // 8. 공지사항 등록
    async saveNotice(data) {
      const sessionUser = getSessionUser();
      await insertRow({
        source_sheet: 'OBAND_NOTICE',
        driver_name: data.title,
        customer_name: data.author || (sessionUser && (sessionUser.display_name || sessionUser.username)) || '관리자',
        category: data.category || '일반',
        contact: data.pin || '0000',
        call_status: sessionUser && sessionUser.username ? String(sessionUser.username).trim().toLowerCase() : '',
        stop_order: data.is_pinned ? 1 : 0,
        memo_full: data.content,
        memo_special: getTodayString(),
        status: '진행중'
      });
      publishSyncEvent('notice', { action: 'create' });
      return { success: true, message: '공지사항이 등록되었습니다.' };
    },

    // 8-b. 공지사항 수정 (작성자 본인 또는 관리자·운영진)
    async updateNotice(id, data) {
      const noticeId = Number(id);
      const sessionUser = getSessionUser();
      const canManageAll = isAdminOrStaffSession();

      const existing = await getRowById(noticeId, 'OBAND_NOTICE');
      if (!existing) {
        return { success: false, message: '수정할 공지사항을 찾을 수 없습니다.' };
      }

      const isOwnerByAccount = Boolean(
        sessionUser &&
        existing.call_status &&
        String(existing.call_status).trim().toLowerCase() === String(sessionUser.username || '').trim().toLowerCase()
      );
      const isOwnerByPin = Boolean(data.pin && existing.contact && String(existing.contact) === String(data.pin).trim());

      if (!canManageAll && !isOwnerByAccount && !isOwnerByPin) {
        return { success: false, status: 403, message: '본인이 작성한 공지사항만 수정할 수 있습니다. (관리자·운영진 제외)' };
      }

      const updatePayload = {
        driver_name: String(data.title || '').trim(),
        memo_full: String(data.content || '').trim(),
        customer_name: String(data.author || existing.customer_name || '관리자').trim(),
        category: data.category || existing.category || '일반',
        stop_order: data.is_pinned ? 1 : 0
      };
      if (!updatePayload.driver_name || !updatePayload.memo_full) {
        return { success: false, message: '공지 제목과 내용을 모두 입력해 주세요.' };
      }

      await colRef().doc(String(noticeId)).update(updatePayload);
      publishSyncEvent('notice', { action: 'update' });
      return { success: true, message: '공지사항이 수정되었습니다.' };
    },

    // 9. 공지사항 삭제 (작성자 본인 또는 관리자·운영진)
    async deleteNotice(id, pin = '', isAdminBypass = false) {
      const noticeId = Number(id);
      const inputPin = String(pin || '').trim();
      const sessionUser = getSessionUser();
      const canManageAll = Boolean(isAdminBypass || isAdminOrStaffSession());

      const existing = await getRowById(noticeId, 'OBAND_NOTICE');
      if (!existing) {
        return { success: false, message: '삭제할 공지사항을 찾을 수 없습니다.' };
      }
      const isOwnerByAccount = Boolean(
        sessionUser &&
        existing.call_status &&
        String(existing.call_status).trim().toLowerCase() === String(sessionUser.username || '').trim().toLowerCase()
      );
      const isOwnerByPin = Boolean(inputPin && existing.contact && String(existing.contact) === inputPin);

      if (!canManageAll && !isOwnerByAccount && !isOwnerByPin) {
        return { success: false, message: '본인이 작성한 공지사항만 삭제할 수 있습니다. (관리자·운영진 제외)' };
      }

      await colRef().doc(String(noticeId)).delete();
      publishSyncEvent('notice', { action: 'delete' });
      return { success: true, message: '공지사항이 삭제되었습니다.' };
    },

    // 10. 팀별 합주곡 선곡/투표 목록 조회 (팀 지정 시 단일 category 필터로 해당 팀만 읽어 쿼터 절감)
    async getSetlists(team = null) {
      let filtered;
      if (team) {
        const snap = await colRef().where('category', '==', String(team)).get();
        filtered = snap.docs
          .map(docToRow)
          .filter(r => r.source_sheet === 'OBAND_SETLIST');
      } else {
        filtered = await getSheetRows('OBAND_SETLIST');
      }
      filtered.sort((a, b) => Number(a.id) - Number(b.id));
      const setlists = filtered.map(r => {
        const rawVotes = (r.votes && typeof r.votes === 'object' && !Array.isArray(r.votes)) ? r.votes : {};
        const voteEntries = Object.entries(rawVotes).filter(([, v]) => Boolean(v));
        return {
          id: r.id,
          team: r.category || '1팀',
          title: r.driver_name || '',
          artist: r.customer_name || '',
          youtube_url: r.address || '',
          nominator: r.danpra_storage || r.call_status || '부원',
          nominator_username: r.call_status || '',
          sheet_status: r.items || '없음',
          sheet_url: r.contract_no || '',
          status: r.status || '선곡후보',
          memo: r.memo_full || '',
          votes: rawVotes,
          vote_count: voteEntries.length,
          created_at: r.memo_special || r.created_at
        };
      });
      return { success: true, setlists };
    },

    // 11. 팀별 합주곡 선곡 등록
    async saveSetlist(data) {
      const sessionUser = getSessionUser();
      const team = String(data.team || '1팀').trim();
      const title = String(data.title || '').trim();
      const artist = String(data.artist || '').trim();
      if (!title || !artist) {
        return { success: false, message: '뮤지션 이름과 곡명을 모두 입력해 주세요.' };
      }

      let youtubeUrl = String(data.youtube_url || '').trim();
      if (youtubeUrl && !/^https?:\/\//i.test(youtubeUrl)) {
        youtubeUrl = 'https://' + youtubeUrl;
      }
      let sheetUrl = String(data.sheet_url || '').trim();
      if (sheetUrl && !/^https?:\/\//i.test(sheetUrl)) {
        sheetUrl = 'https://' + sheetUrl;
      }

      const nominator = String(data.nominator || (sessionUser && (sessionUser.display_name || sessionUser.username)) || '부원').trim();
      const nominatorUsername = String((sessionUser && sessionUser.username) || '').trim().toLowerCase();
      const sheetStatus = data.sheet_status === '있음' ? '있음' : '없음';

      const inserted = await insertRow({
        source_sheet: 'OBAND_SETLIST',
        category: team,
        driver_name: title,
        customer_name: artist,
        address: youtubeUrl,
        danpra_storage: nominator,
        call_status: nominatorUsername,
        items: sheetStatus,
        contract_no: sheetUrl,
        status: '선곡후보',
        memo_full: String(data.memo || '').trim(),
        memo_special: getTodayString(),
        votes: {}
      });
      publishSyncEvent('setlist', { action: 'create', team });
      return { success: true, message: `[${team}] 새 선곡이 등록되었습니다.`, id: inserted ? inserted.id : null };
    },

    // 11-b. 합주곡 투표 토글 (트랜잭션으로 동시 투표 충돌 방지)
    async toggleSetlistVote(songId) {
      const sessionUser = getSessionUser();
      if (!sessionUser || !sessionUser.username) {
        return { success: false, message: '로그인 후 투표할 수 있습니다.' };
      }
      const voterKey = String(sessionUser.username).trim().toLowerCase().replace(/[.#$/\[\]]/g, '_');
      const voterName = String(sessionUser.display_name || sessionUser.username).trim();
      const docRef = colRef().doc(String(Number(songId)));

      const result = await getDb().runTransaction(async (tx) => {
        const snap = await tx.get(docRef);
        if (!snap.exists) {
          return { success: false, message: '곡 정보를 찾을 수 없습니다.' };
        }
        const data = snap.data() || {};
        if (data.source_sheet !== 'OBAND_SETLIST') {
          return { success: false, message: '곡 정보를 찾을 수 없습니다.' };
        }
        const votes = (data.votes && typeof data.votes === 'object' && !Array.isArray(data.votes))
          ? { ...data.votes }
          : {};
        let voted = false;
        if (votes[voterKey]) {
          delete votes[voterKey];
          voted = false;
        } else {
          votes[voterKey] = { name: voterName, ts: Date.now() };
          voted = true;
        }
        tx.update(docRef, { votes });
        return {
          success: true,
          voted,
          votes,
          vote_count: Object.keys(votes).length,
          team: data.category || '1팀'
        };
      });

      if (result.success) {
        publishSyncEvent('setlist', { action: 'vote', songId: Number(songId), team: result.team });
      }
      return result;
    },

    // 12. 합주곡 삭제 (관리자·운영진 또는 선곡자 본인)
    async deleteSetlist(id) {
      const sessionUser = getSessionUser();
      const existing = await getRowById(id, 'OBAND_SETLIST');
      if (!existing) {
        return { success: false, message: '삭제할 곡을 찾을 수 없습니다.' };
      }
      const isOwner = Boolean(
        sessionUser &&
        existing.call_status &&
        String(existing.call_status).toLowerCase() === String(sessionUser.username || '').toLowerCase()
      );
      if (!isAdminOrStaffSession() && !isOwner) {
        return { success: false, message: '선곡자 본인 또는 관리자·운영진만 삭제할 수 있습니다.' };
      }
      await colRef().doc(String(Number(id))).delete();
      publishSyncEvent('setlist', { action: 'delete', team: existing.category || '1팀' });
      return { success: true, message: '선곡이 삭제되었습니다.' };
    },

    // 12-a. 팀별 선곡 리스트 일괄 삭제 (관리자·운영진 전용)
    async clearTeamSetlists(team) {
      if (!isAdminOrStaffSession()) {
        return { success: false, status: 403, message: '관리자 또는 운영진만 팀 선곡을 일괄 삭제할 수 있습니다.' };
      }
      const cleanTeam = String(team || '').trim();
      if (!cleanTeam) {
        return { success: false, message: '팀 정보가 올바르지 않습니다.' };
      }

      const snap = await colRef().where('category', '==', cleanTeam).get();
      const targetDocs = snap.docs.filter(d => (d.data() || {}).source_sheet === 'OBAND_SETLIST');
      if (targetDocs.length === 0) {
        return { success: true, deleted_count: 0, message: `[${cleanTeam}] 삭제할 선곡이 없습니다.` };
      }

      const firestore = getDb();
      // Firestore writeBatch 최대 500건 제한 안전 분할 처리
      for (let i = 0; i < targetDocs.length; i += 450) {
        const chunk = targetDocs.slice(i, i + 450);
        const batch = firestore.batch();
        chunk.forEach(docSnap => batch.delete(docSnap.ref));
        await batch.commit();
      }

      publishSyncEvent('setlist', { action: 'clear', team: cleanTeam });
      return {
        success: true,
        deleted_count: targetDocs.length,
        message: `[${cleanTeam}] 선곡 ${targetDocs.length}곡이 일괄 삭제되었습니다.`
      };
    },

    // 12-b. 팀별 PIN 잠금 상태 조회 (해시 미노출, 잠금 여부 boolean만 반환)
    async getTeamPinStatus() {
      try {
        const snap = await metaRef('team_pins').get();
        const data = snap.exists ? (snap.data() || {}) : {};
        const locks = {};
        Object.keys(data).forEach(team => {
          if (data[team]) locks[team] = true;
        });
        return { success: true, locks };
      } catch (err) {
        console.warn('[ObandDB] 팀 PIN 상태 조회 실패:', err);
        return { success: true, locks: {} };
      }
    },

    // 12-c. 팀별 PIN 검증
    async verifyTeamPin(team, pin) {
      const cleanTeam = String(team || '').trim();
      const cleanPin = String(pin || '').trim();
      if (!/^\d{4}$/.test(cleanPin)) {
        return { success: false, message: 'PIN 번호는 숫자 4자리로 입력해 주세요.' };
      }
      const snap = await metaRef('team_pins').get();
      const data = snap.exists ? (snap.data() || {}) : {};
      const storedHash = data[cleanTeam];
      if (!storedHash) {
        return { success: true, message: '잠금이 설정되지 않은 팀입니다.' };
      }
      if (storedHash !== hashPassword('TEAM_PIN:' + cleanTeam + ':' + cleanPin)) {
        return { success: false, message: 'PIN 번호가 일치하지 않습니다.' };
      }
      return { success: true, message: '잠금이 해제되었습니다.' };
    },

    // 12-d. 팀별 PIN 설정 / 변경
    async setTeamPin(team, newPin, currentPin = '') {
      const cleanTeam = String(team || '').trim();
      const cleanNewPin = String(newPin || '').trim();
      if (!cleanTeam) {
        return { success: false, message: '팀 정보가 올바르지 않습니다.' };
      }
      if (!/^\d{4}$/.test(cleanNewPin)) {
        return { success: false, message: 'PIN 번호는 숫자 4자리로 입력해 주세요.' };
      }
      const docRef = metaRef('team_pins');
      const snap = await docRef.get();
      const data = snap.exists ? (snap.data() || {}) : {};
      if (data[cleanTeam] && !isAdminOrStaffSession()) {
        const curHash = hashPassword('TEAM_PIN:' + cleanTeam + ':' + String(currentPin || '').trim());
        if (data[cleanTeam] !== curHash) {
          return { success: false, message: '기존 PIN 번호가 일치하지 않습니다.' };
        }
      }
      const nextData = { ...data, [cleanTeam]: hashPassword('TEAM_PIN:' + cleanTeam + ':' + cleanNewPin) };
      await docRef.set(nextData);
      publishSyncEvent('setlist', { action: 'pin_update', team: cleanTeam });
      return { success: true, message: `[${cleanTeam}] PIN 잠금이 설정되었습니다.` };
    },

    // 12-e. 팀별 PIN 잠금 해제(삭제)
    async removeTeamPin(team, currentPin = '') {
      const cleanTeam = String(team || '').trim();
      const docRef = metaRef('team_pins');
      const snap = await docRef.get();
      const data = snap.exists ? (snap.data() || {}) : {};
      if (!data[cleanTeam]) {
        return { success: true, message: '이미 잠금이 해제된 팀입니다.' };
      }
      if (!isAdminOrStaffSession()) {
        const curHash = hashPassword('TEAM_PIN:' + cleanTeam + ':' + String(currentPin || '').trim());
        if (data[cleanTeam] !== curHash) {
          return { success: false, message: '기존 PIN 번호가 일치하지 않습니다.' };
        }
      }
      const nextData = { ...data };
      delete nextData[cleanTeam];
      await docRef.set(nextData);
      publishSyncEvent('setlist', { action: 'pin_update', team: cleanTeam });
      return { success: true, message: `[${cleanTeam}] PIN 잠금이 해제되었습니다.` };
    },

    // 13. 실시간 동기화 제어 API
    connectRealtime,
    disconnectRealtime,
    publishSyncEvent,
    isRealtimeConnected: () => Boolean(rtConnected)
  };

  window.ObandDB = ObandDB;
})(window);
