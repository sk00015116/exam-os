(() => {
  'use strict';

  /* ============================================================
   * Constants & small helpers
   * ============================================================ */
  const LEGACY_KEY = 'exam-os-data-v1'; // 旧ローカル保存（読み取り専用・移行元。絶対に書き換えない）
  const CACHE_PREFIX = 'exam-os-cache-v1:';
  const QUEUE_PREFIX = 'exam-os-queue-v1:';
  const MIGRATED_PREFIX = 'exam-os-migrated-v1:';
  const MIGRATION_DISMISSED_PREFIX = 'exam-os-migration-dismissed-v1:';
  const REQUEST_TIMEOUT_MS = 15000;
  const subjects = ['国語', '数学', '英語', '理科', '社会'];
  const categories = ['勉強', '模試', '入試', '学校・塾', 'その他'];
  const DATA_TABLES = ['events', 'tasks', 'sessions', 'exams', 'schools', 'weaknesses'];
  const TABLE_LABELS = { events: '予定', tasks: 'タスク', sessions: '学習記録', exams: '模試', schools: '志望校', weaknesses: '弱点メモ', settings: '受験設定' };
  const VIEWS = ['home', 'calendar', 'study', 'exams', 'schools', 'weaknesses'];
  const VIEW_LABELS = { home: 'COMMAND CENTER', calendar: 'SCHEDULE SYSTEM', study: 'STUDY TRACKER', exams: 'MOCK EXAM ANALYTICS', schools: 'TARGET SCHOOLS', weaknesses: 'WEAK POINT DATABASE' };
  const SYNC_LABELS = { synced: '同期済み', syncing: '同期中', error: '同期エラー', offline: 'オフライン', unconfigured: '未設定', signedout: '未ログイン' };

  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const nextOpId = () => `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const jpDate = (date, opt = { month: 'long', day: 'numeric', weekday: 'short' }) => new Intl.DateTimeFormat('ja-JP', opt).format(new Date(date + 'T12:00:00'));
  const fmtMonth = d => `${d.getFullYear()}年 ${String(d.getMonth() + 1).padStart(2, '0')}月`;
  const fmtTime = d => new Intl.DateTimeFormat('ja-JP', { hour: '2-digit', minute: '2-digit' }).format(d);
  const fmtDateTime = d => new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
  const categoryClass = c => `tag-${c}`;
  const catTag = c => `<span class="tag ${categoryClass(c)}">${esc(c)}</span>`;
  const addDays = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return dateStr(d); };
  const dateStr = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const escapeOptions = (arr, chosen) => arr.map(v => `<option ${v === chosen ? 'selected' : ''}>${esc(v)}</option>`).join('');
  const mkArr = v => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object').map(x => ({ ...x })) : []);
  const emptyData = () => ({ events: [], tasks: [], sessions: [], exams: [], schools: [], weaknesses: [], examDate: '' });
  const normalizeData = raw => {
    const base = emptyData();
    if (!raw || typeof raw !== 'object') return base;
    base.events = mkArr(raw.events);
    base.tasks = mkArr(raw.tasks);
    base.sessions = mkArr(raw.sessions);
    base.exams = mkArr(raw.exams);
    base.schools = mkArr(raw.schools);
    base.weaknesses = mkArr(raw.weaknesses);
    base.examDate = typeof raw.examDate === 'string' ? raw.examDate : '';
    return base;
  };

  /* ============================================================
   * App state
   * ============================================================ */
  let config = { url: '', key: '', configured: false };
  let sb = null;
  let currentUser = null;
  let uidValue = null;
  let data = emptyData();
  let queue = [];
  let activeFlush = null;
  let activeSync = null;
  let realtimeChannel = null;
  let realtimeSubscribed = false;
  let lastSyncAt = null;
  let settingsUpdatedAt = null;
  let syncStatus = 'unconfigured';
  let lastSyncError = null;
  let recoveryMode = false;
  let recoveryIntent = false;
  let authBusy = false;
  let initialSessionHandled = false;
  let renderTimer = null;
  let toastTimer = null;
  let lastMigrationLegacy = null;

  let view = 'home', calMode = 'month', cursor = new Date(), selectedDate = today();

  /* ============================================================
   * Config
   * ============================================================ */
  function readConfig() {
    const cfg = window.EXAM_OS_CONFIG || {};
    const url = String(cfg.SUPABASE_URL || '').trim();
    const key = String(cfg.SUPABASE_ANON_KEY || '').trim();
    const ok = /^https?:\/\//i.test(url)
      && !/YOUR[-_ ]?PROJECT[-_ ]?REF/i.test(url)
      && key.length > 20
      && !/YOUR[-_ ]?SUPABASE/i.test(key);
    return { url, key, configured: ok };
  }

  /* ============================================================
   * Row <-> record mapping (record-level tables)
   * ============================================================ */
  function toRow(table, rec, userId) {
    switch (table) {
      case 'events':
        return {
          user_id: userId, id: rec.id, title: rec.title || '', date: rec.date || today(),
          time: rec.time || '', category: rec.category || 'その他', memo: rec.memo || '',
          source_school_id: rec.sourceSchoolId || null
        };
      case 'tasks':
        return {
          user_id: userId, id: rec.id, title: rec.title || '', subject: rec.subject || '英語',
          minutes: Number(rec.minutes) || 0, date: rec.date || null, done: !!rec.done
        };
      case 'sessions':
        return {
          user_id: userId, id: rec.id, date: rec.date || today(), subject: rec.subject || '英語',
          title: rec.title || '', minutes: Number(rec.minutes) || 0
        };
      case 'exams':
        return {
          user_id: userId, id: rec.id, title: rec.title || '', date: rec.date || today(),
          deviation: Number(rec.deviation) || 0,
          scores: rec.scores && typeof rec.scores === 'object' ? rec.scores : {},
          memo: rec.memo || ''
        };
      case 'schools':
        return {
          user_id: userId, id: rec.id, name: rec.name || '', type: rec.type || '', location: rec.location || '',
          deviation: rec.deviation == null ? '' : String(rec.deviation),
          current: rec.current == null ? '' : String(rec.current),
          exam_date: rec.examDate || null, status: rec.status || '検討中', memo: rec.memo || ''
        };
      case 'weaknesses':
        return {
          user_id: userId, id: rec.id, title: rec.title || '', subject: rec.subject || '数学',
          memo: rec.memo || '', date: rec.date || null
        };
      default:
        return null;
    }
  }

  function fromRow(table, row) {
    switch (table) {
      case 'events': {
        const rec = {
          id: row.id, title: row.title || '', date: row.date || '', time: row.time || '',
          category: row.category || 'その他', memo: row.memo || '', updated_at: row.updated_at
        };
        if (row.source_school_id) rec.sourceSchoolId = row.source_school_id;
        return rec;
      }
      case 'tasks':
        return {
          id: row.id, title: row.title || '', subject: row.subject || '英語', minutes: Number(row.minutes) || 0,
          date: row.date || '', done: !!row.done, updated_at: row.updated_at
        };
      case 'sessions':
        return {
          id: row.id, date: row.date || '', subject: row.subject || '英語', title: row.title || '',
          minutes: Number(row.minutes) || 0, updated_at: row.updated_at
        };
      case 'exams':
        return {
          id: row.id, title: row.title || '', date: row.date || '', deviation: Number(row.deviation) || 0,
          scores: row.scores && typeof row.scores === 'object' ? row.scores : {}, memo: row.memo || '',
          updated_at: row.updated_at
        };
      case 'schools':
        return {
          id: row.id, name: row.name || '', type: row.type || '', location: row.location || '',
          deviation: row.deviation == null ? '' : String(row.deviation),
          current: row.current == null ? '' : String(row.current),
          examDate: row.exam_date || '', status: row.status || '検討中', memo: row.memo || '',
          updated_at: row.updated_at
        };
      case 'weaknesses':
        return {
          id: row.id, title: row.title || '', subject: row.subject || '数学', memo: row.memo || '',
          date: row.date || '', updated_at: row.updated_at
        };
      default:
        return null;
    }
  }

  /* ============================================================
   * Toast & sync UI
   * ============================================================ */
  const toast = msg => {
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  };

  function updateSyncUI() {
    const el = $('#syncIndicator');
    const note = $('#storageNote');
    let status = syncStatus;
    if (!config.configured) status = 'unconfigured';
    if (!currentUser && status !== 'unconfigured') status = 'signedout';
    if (el) {
      el.dataset.state = status;
      let label = SYNC_LABELS[status] || '同期済み';
      if (queue.length > 0 && status !== 'synced') label += `(${queue.length})`;
      const text = $('#syncText');
      if (text) text.textContent = label;
      const timeEl = $('#syncTime');
      if (timeEl) timeEl.textContent = (status === 'synced' && lastSyncAt) ? ' · ' + fmtTime(lastSyncAt) : '';
      let detail = 'クラウド同期状態（クリックで今すぐ同期）';
      if (status === 'synced') detail = lastSyncAt ? `同期済み（最終同期 ${fmtDateTime(lastSyncAt)}）— クリックで今すぐ同期` : '同期済み — クリックで今すぐ同期';
      else if (status === 'syncing') detail = 'クラウドと同期中…';
      else if (status === 'error') detail = `同期エラー${lastSyncError && lastSyncError.message ? '：' + lastSyncError.message : ''}。未送信 ${queue.length} 件 — クリックで再同期`;
      else if (status === 'offline') detail = `オフラインです。変更は端末に保存され、オンライン復帰時に自動送信されます（未送信 ${queue.length} 件）`;
      else if (status === 'unconfigured') detail = 'Supabase未設定：exam-os/config.js を設定してください';
      el.title = detail;
      el.setAttribute('aria-label', detail);
    }
    if (note) {
      const notes = {
        syncing: '<span>◌</span> クラウドと同期中…',
        synced: '<span>◌</span> クラウドに保存済み',
        error: `<span class="note-warn">!</span> 同期エラー${queue.length ? '・未送信 ' + queue.length + '件' : ''}`,
        offline: `<span class="note-warn">!</span> オフライン（端末に保存${queue.length ? '・未送信 ' + queue.length + '件' : ''}）`,
        unconfigured: '<span>◌</span> クラウド未設定',
        signedout: '<span>◌</span> 未ログイン'
      };
      note.innerHTML = notes[status] || notes.synced;
    }
    const setTxt = (id, txt) => { const e = $(id); if (e) e.textContent = txt; };
    setTxt('#settingsSyncState', SYNC_LABELS[status] || status);
    setTxt('#settingsLastSync', lastSyncAt ? fmtDateTime(lastSyncAt) : '未同期');
    setTxt('#settingsPending', `${queue.length} 件`);
  }
  function setSyncStatus(s) {
    syncStatus = s;
    updateSyncUI();
  }

  /* ============================================================
   * Local cache & offline queue (per user)
   * ============================================================ */
  function saveCache() {
    if (!uidValue) return;
    try {
      localStorage.setItem(CACHE_PREFIX + uidValue, JSON.stringify({
        data: {
          events: data.events, tasks: data.tasks, sessions: data.sessions, exams: data.exams,
          schools: data.schools, weaknesses: data.weaknesses, examDate: data.examDate
        },
        lastSyncAt: lastSyncAt ? lastSyncAt.toISOString() : null,
        settingsUpdatedAt: settingsUpdatedAt || null
      }));
    } catch (e) { /* storage quota — ignore */ }
  }

  function loadUserStorage() {
    const uid = uidValue;
    data = emptyData();
    queue = [];
    lastSyncAt = null;
    settingsUpdatedAt = null;
    try {
      const rawCache = localStorage.getItem(CACHE_PREFIX + uid);
      if (rawCache) {
        const parsed = JSON.parse(rawCache);
        data = normalizeData(parsed && parsed.data ? parsed.data : parsed);
        lastSyncAt = parsed && parsed.lastSyncAt ? new Date(parsed.lastSyncAt) : null;
        settingsUpdatedAt = parsed && parsed.settingsUpdatedAt ? parsed.settingsUpdatedAt : null;
      }
    } catch (e) { data = emptyData(); }
    try {
      const rawQueue = localStorage.getItem(QUEUE_PREFIX + uid);
      if (rawQueue) {
        const parsed = JSON.parse(rawQueue);
        if (Array.isArray(parsed)) queue = parsed.filter(op => op && op.opId && op.table);
      }
    } catch (e) { queue = []; }
  }

  function saveQueue() {
    if (!uidValue) return;
    try { localStorage.setItem(QUEUE_PREFIX + uidValue, JSON.stringify(queue)); } catch (e) { /* ignore */ }
  }

  function queueHas(table, id) {
    return queue.some(q => q.table === table && q.id === id);
  }

  function enqueueUpsert(table, row) {
    if (!uidValue || !row) return;
    const id = table === 'settings' ? uidValue : row.id;
    queue = queue.filter(q => !(q.table === table && q.id === id));
    queue.push({ opId: nextOpId(), kind: 'upsert', table, id, row, at: new Date().toISOString() });
    saveQueue();
    updateSyncUI();
  }

  function enqueueDelete(table, id) {
    if (!uidValue) return;
    queue = queue.filter(q => !(q.table === table && q.id === id));
    queue.push({ opId: nextOpId(), kind: 'delete', table, id, at: new Date().toISOString() });
    saveQueue();
    updateSyncUI();
  }

  /* ============================================================
   * Cloud write queue (record-level upsert / delete)
   * ============================================================ */
  function withTimeout(promiseLike, ms) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('通信がタイムアウトしました')), ms);
      Promise.resolve(promiseLike).then(
        v => { clearTimeout(timer); resolve(v); },
        e => { clearTimeout(timer); reject(e); }
      );
    });
  }

  async function applyOp(op) {
    if (op.kind === 'delete') {
      const res = await withTimeout(
        sb.from(op.table).delete().eq('user_id', uidValue).eq('id', op.id),
        REQUEST_TIMEOUT_MS
      );
      if (res && res.error) throw res.error;
      return;
    }
    if (op.table === 'settings') {
      const res = await withTimeout(
        sb.from('settings').upsert(op.row, { onConflict: 'user_id' }).select(),
        REQUEST_TIMEOUT_MS
      );
      if (res && res.error) throw res.error;
      const saved = res && Array.isArray(res.data) ? res.data[0] : null;
      if (saved && !queueHas('settings', uidValue)) {
        settingsUpdatedAt = saved.updated_at || settingsUpdatedAt;
        saveCache();
      }
      return;
    }
    const res = await withTimeout(
      sb.from(op.table).upsert(op.row, { onConflict: 'user_id,id' }).select(),
      REQUEST_TIMEOUT_MS
    );
    if (res && res.error) throw res.error;
    const saved = res && Array.isArray(res.data) ? res.data[0] : null;
    if (saved && !queueHas(op.table, op.id)) {
      const rec = data[op.table].find(r => r.id === op.id);
      if (rec) {
        rec.updated_at = saved.updated_at || rec.updated_at;
        saveCache();
      }
    }
  }

  async function runFlush() {
    if (!sb || !currentUser) return false;
    if (!navigator.onLine) { setSyncStatus('offline'); return queue.length === 0; }
    if (!queue.length) return true;
    setSyncStatus('syncing');
    let ok = true;
    while (queue.length) {
      if (!navigator.onLine) { ok = false; setSyncStatus('offline'); break; }
      const op = queue[0];
      try {
        await applyOp(op);
      } catch (err) {
        ok = false;
        lastSyncError = err;
        setSyncStatus('error');
        break;
      }
      const idx = queue.findIndex(q => q.opId === op.opId);
      if (idx !== -1) queue.splice(idx, 1);
      saveQueue();
      updateSyncUI();
    }
    if (ok && queue.length === 0) {
      lastSyncError = null;
      lastSyncAt = new Date();
      saveCache();
      setSyncStatus('synced');
    }
    updateSyncUI();
    return ok && queue.length === 0;
  }

  function flushQueue() {
    if (activeFlush) {
      return activeFlush.then(ok => {
        if (queue.length && navigator.onLine) return flushQueue();
        return ok && queue.length === 0;
      });
    }
    activeFlush = runFlush().finally(() => { activeFlush = null; });
    return activeFlush;
  }

  // Local mutation committed: cache + queue already updated by caller, then flush.
  function commitChanges(successMessage) {
    saveCache();
    if (!sb || !currentUser) return Promise.resolve(false);
    if (!navigator.onLine) {
      setSyncStatus('offline');
      updateSyncUI();
      toast('オフラインのため端末に保存しました（オンライン復帰時に自動同期）');
      return Promise.resolve(false);
    }
    return flushQueue().then(ok => {
      if (ok) {
        if (successMessage) toast(successMessage);
      } else {
        toast(`クラウドへの保存に失敗しました（端末に保存済み・未送信 ${queue.length} 件）`);
      }
      return ok;
    });
  }

  /* ============================================================
   * Cloud pull & merge (updated_at LWW per record)
   * ============================================================ */
  async function refreshFromCloud() {
    const fetches = DATA_TABLES.map(table =>
      withTimeout(sb.from(table).select('*').eq('user_id', uidValue), REQUEST_TIMEOUT_MS)
    );
    const settingsFetch = withTimeout(
      sb.from('settings').select('*').eq('user_id', uidValue),
      REQUEST_TIMEOUT_MS
    );
    const results = await Promise.all([...fetches, settingsFetch]);
    for (const res of results) {
      if (res && res.error) throw res.error;
    }
    const cloud = emptyData();
    DATA_TABLES.forEach((table, i) => {
      const rows = results[i] && Array.isArray(results[i].data) ? results[i].data : [];
      cloud[table] = rows.map(row => fromRow(table, row)).filter(Boolean);
    });
    const settingsRes = results[DATA_TABLES.length];
    const settingsRows = settingsRes && Array.isArray(settingsRes.data) ? settingsRes.data : [];
    const settingsRow = settingsRows[0] || null;
    cloud.examDate = settingsRow && settingsRow.exam_date ? settingsRow.exam_date : '';
    mergeCloudData(cloud, settingsRow ? settingsRow.updated_at : null);
    lastSyncAt = new Date();
    saveCache();
    scheduleRender();
  }

  function mergeCloudData(cloud, cloudSettingsUpdatedAt) {
    DATA_TABLES.forEach(table => {
      const cloudMap = new Map(cloud[table].map(r => [r.id, r]));
      const pendingUpsertIds = new Set(queue.filter(q => q.table === table && q.kind === 'upsert').map(q => q.id));
      const pendingDeleteIds = new Set(queue.filter(q => q.table === table && q.kind === 'delete').map(q => q.id));
      const localMap = new Map(data[table].map(r => [r.id, r]));
      const merged = [];
      cloudMap.forEach((crec, id) => {
        if (pendingDeleteIds.has(id)) return;
        const lrec = localMap.get(id);
        if (pendingUpsertIds.has(id) && lrec) { merged.push(lrec); return; }
        if (lrec && lrec.updated_at && crec.updated_at && Date.parse(lrec.updated_at) > Date.parse(crec.updated_at)) {
          merged.push(lrec);
        } else {
          merged.push(crec);
        }
      });
      localMap.forEach((lrec, id) => {
        if (!cloudMap.has(id) && pendingUpsertIds.has(id)) merged.push(lrec);
      });
      data[table] = merged;
    });
    if (!queueHas('settings', uidValue)) {
      data.examDate = cloud.examDate;
      settingsUpdatedAt = cloudSettingsUpdatedAt;
    }
  }

  /* ============================================================
   * Realtime (Supabase postgres_changes)
   * ============================================================ */
  function teardownRealtime() {
    if (realtimeChannel && sb) {
      try { sb.removeChannel(realtimeChannel); } catch (e) { /* ignore */ }
    }
    realtimeChannel = null;
    realtimeSubscribed = false;
  }

  function setupRealtime() {
    teardownRealtime();
    if (!sb || !currentUser || typeof sb.channel !== 'function') return;
    const uid = uidValue;
    let ch = sb.channel(`exam-os:${uid}`);
    DATA_TABLES.forEach(table => {
      ch = ch.on('postgres_changes', { event: '*', schema: 'public', table, filter: `user_id=eq.${uid}` },
        payload => handleRealtimePayload(table, payload));
    });
    ch = ch.on('postgres_changes', { event: '*', schema: 'public', table: 'settings', filter: `user_id=eq.${uid}` },
      payload => handleRealtimePayload('settings', payload));
    try {
      ch.subscribe(status => {
        if (status === 'SUBSCRIBED') realtimeSubscribed = true;
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') realtimeSubscribed = false;
      });
    } catch (e) { /* ignore */ }
    realtimeChannel = ch;
  }

  function handleRealtimePayload(table, payload) {
    if (!currentUser || !payload) return;
    const eventType = payload.eventType || payload.type;
    if (table === 'settings') {
      if (queueHas('settings', uidValue)) return;
      if (eventType === 'DELETE') {
        const oldRow = payload.old || {};
        if (oldRow.user_id && oldRow.user_id !== uidValue) return;
        data.examDate = '';
        settingsUpdatedAt = null;
      } else {
        const row = payload.new || {};
        if (row.user_id && row.user_id !== uidValue) return;
        if (settingsUpdatedAt && row.updated_at && Date.parse(row.updated_at) < Date.parse(settingsUpdatedAt)) return;
        data.examDate = row.exam_date || '';
        settingsUpdatedAt = row.updated_at || null;
      }
      saveCache();
      scheduleRender();
      return;
    }
    if (!DATA_TABLES.includes(table)) return;
    if (eventType === 'DELETE') {
      const oldRow = payload.old || {};
      if (oldRow.user_id && oldRow.user_id !== uidValue) return;
      const id = oldRow.id;
      if (!id) return;
      if (queueHas(table, id)) return;
      const before = data[table].length;
      data[table] = data[table].filter(r => r.id !== id);
      if (data[table].length !== before) { saveCache(); scheduleRender(); }
      return;
    }
    const row = payload.new;
    if (!row || !row.id) return;
    if (row.user_id && row.user_id !== uidValue) return;
    if (queueHas(table, row.id)) return;
    const rec = fromRow(table, row);
    const list = data[table];
    const idx = list.findIndex(r => r.id === rec.id);
    if (idx >= 0) {
      const existing = list[idx];
      if (existing.updated_at && rec.updated_at && Date.parse(rec.updated_at) < Date.parse(existing.updated_at)) return;
      list[idx] = rec;
    } else {
      list.push(rec);
    }
    saveCache();
    scheduleRender();
  }

  /* ============================================================
   * Full sync (flush queue -> pull cloud)
   * ============================================================ */
  function syncNow(opts = {}) {
    if (activeSync) return activeSync;
    activeSync = doSyncNow(opts).finally(() => { activeSync = null; });
    return activeSync;
  }

  async function doSyncNow(opts = {}) {
    if (!sb || !currentUser) return false;
    if (!navigator.onLine) {
      setSyncStatus('offline');
      if (opts.manual) toast('オフラインです。オンライン復帰時に自動で同期します');
      return false;
    }
    const hadPending = queue.length > 0;
    setSyncStatus('syncing');
    try {
      if (queue.length) {
        const ok = await flushQueue();
        if (!ok) {
          if (opts.manual) toast('同期に失敗しました。未送信の変更は保持されています');
          return false;
        }
      }
      setSyncStatus('syncing');
      await refreshFromCloud();
      lastSyncError = null;
      lastSyncAt = new Date();
      saveCache();
      setSyncStatus('synced');
      if (opts.manual) toast('最新のデータを同期しました');
      else if (opts.reconnect && hadPending) toast('オンラインに復帰しました。クラウドと同期しました');
      return true;
    } catch (err) {
      lastSyncError = err;
      setSyncStatus('error');
      if (opts.manual) toast('同期に失敗しました: ' + ((err && err.message) || '通信エラー'));
      return false;
    } finally {
      updateSyncUI();
      scheduleRender();
    }
  }

  /* ============================================================
   * Auth
   * ============================================================ */
  function appUrl() {
    return location.origin + location.pathname;
  }

  function authErrorMessage(err) {
    const raw = err && (err.message || err.error_description || err.msg) ? String(err.message || err.error_description || err.msg) : String(err || '');
    const m = raw.toLowerCase();
    if (m.includes('invalid login credentials')) return 'メールアドレスまたはパスワードが正しくありません。';
    if (m.includes('email not confirmed')) return 'メールアドレスが未確認です。届いた確認メールのリンクを開いてください。';
    if (m.includes('already registered') || m.includes('already been registered')) return 'このメールアドレスはすでに登録されています。ログインしてください。';
    if (m.includes('password should be at least') || m.includes('password is too short') || m.includes('password is too weak')) return 'パスワードは6文字以上にしてください。';
    if (m.includes('unable to validate email') || m.includes('invalid format')) return 'メールアドレスの形式が正しくありません。';
    if (m.includes('rate limit') || m.includes('only request this after') || m.includes('too many')) return 'リクエストが多すぎます。少し時間をおいて再度お試しください。';
    if (m.includes('for security purposes')) return 'セキュリティのため、少し時間をおいて再度お試しください。';
    if (m.includes('signups not allowed')) return '現在、新規登録が無効になっています（Supabaseの設定を確認してください）。';
    if (m.includes('session missing') || m.includes('expired') || m.includes('invalid')) return 'リンクが無効か期限切れです。もう一度お試しください。';
    if (m.includes('failed to fetch') || m.includes('network') || m.includes('timeout')) return '通信に失敗しました。インターネット接続を確認してください。';
    return raw || '認証エラーが発生しました。';
  }

  function showAuthMessage(kind, text) {
    const el = $('#authStatus');
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ''; el.className = 'auth-status'; return; }
    el.className = 'auth-status ' + (kind || '');
    el.textContent = text;
    el.hidden = false;
  }

  function showAuthPanel(name) {
    const map = { login: '#authLogin', signup: '#authSignup', reset: '#authReset', recovery: '#authRecovery' };
    Object.keys(map).forEach(k => {
      const el = $(map[k]);
      if (el) el.hidden = k !== name;
    });
  }

  function showAuth(name) {
    const appShell = $('#appShell');
    const authScreen = $('#authScreen');
    if (appShell) appShell.hidden = true;
    if (authScreen) authScreen.hidden = false;
    showAuthPanel(name || 'login');
    setSyncStatus(config.configured ? 'signedout' : 'unconfigured');
  }

  function updateAccountUI() {
    const email = (currentUser && currentUser.email) || '';
    const emailEl = $('#accountEmail');
    const avatarEl = $('#accountAvatar');
    const btn = $('#accountButton');
    if (emailEl) emailEl.textContent = email;
    if (avatarEl) avatarEl.textContent = (email[0] || 'U').toUpperCase();
    if (btn) btn.setAttribute('aria-label', `アカウント設定（${email}）`);
  }

  function handleAuthEvent(event, session) {
    if (event === 'PASSWORD_RECOVERY') {
      recoveryMode = true;
      recoveryIntent = false;
      leaveApp();
      $('#appShell').hidden = true;
      $('#authScreen').hidden = false;
      showAuthPanel('recovery');
      showAuthMessage('', '');
      setSyncStatus('signedout');
      return;
    }
    if (event === 'SIGNED_OUT') {
      recoveryMode = false;
      recoveryIntent = false;
      leaveApp();
      showAuth('login');
      return;
    }
    if (event === 'INITIAL_SESSION' || event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
      if (event === 'INITIAL_SESSION') initialSessionHandled = true;
      const user = session && session.user;
      if (!user) {
        if (event === 'INITIAL_SESSION') {
          if (recoveryIntent) {
            recoveryMode = false;
            recoveryIntent = false;
            showAuth('login');
            showAuthMessage('warn', 'リカバリーリンクが無効か期限切れです。「パスワードを忘れた方」からもう一度メールを送信してください。');
          } else {
            showAuth('login');
          }
        }
        return;
      }
      if (recoveryMode || recoveryIntent) {
        recoveryMode = true;
        recoveryIntent = false;
        leaveApp();
        showAuth('recovery');
        showAuthMessage('', '');
        return;
      }
      enterApp(user);
    }
  }

  function enterApp(user) {
    const appVisible = !$('#appShell').hidden;
    const same = currentUser && currentUser.id === user.id && appVisible;
    if (same) { updateAccountUI(); return; }
    teardownRealtime();
    currentUser = user;
    if (uidValue !== user.id) uidValue = user.id;
    loadUserStorage();
    updateAccountUI();
    updateMigrationBanner();
    $('#authScreen').hidden = true;
    $('#appShell').hidden = false;
    showAuthMessage('', '');
    const hashView = location.hash.replace('#', '');
    const startView = VIEWS.includes(hashView) ? hashView : (VIEWS.includes(view) ? view : 'home');
    navigate(startView);
    updateSyncUI();
    setupRealtime();
    syncNow({ manual: false });
  }

  function leaveApp() {
    teardownRealtime();
    currentUser = null;
    uidValue = null;
    data = emptyData();
    queue = [];
    lastSyncAt = null;
    settingsUpdatedAt = null;
    lastSyncError = null;
    activeSync = null;
    activeFlush = null;
    updateMigrationBanner();
    updateSyncUI();
  }

  async function logout() {
    if (!sb) return;
    if (queue.length > 0 && !confirm(`未送信の変更が ${queue.length} 件あります。ログアウトすると未送信の変更とこの端末のキャッシュは削除されます。よろしいですか？`)) return;
    const uid = uidValue;
    try {
      const res = await sb.auth.signOut();
      if (res && res.error) { try { await sb.auth.signOut({ scope: 'local' }); } catch (e) { /* ignore */ } }
    } catch (e) {
      try { await sb.auth.signOut({ scope: 'local' }); } catch (_) { /* ignore */ }
    }
    if (uid) {
      try {
        localStorage.removeItem(CACHE_PREFIX + uid);
        localStorage.removeItem(QUEUE_PREFIX + uid);
      } catch (e) { /* ignore */ }
    }
    closeModal();
    leaveApp();
    showAuth('login');
    toast('ログアウトしました');
  }

  function bindAuthForms() {
    document.querySelectorAll('[data-auth-switch]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.authSwitch;
        if (target !== 'recovery') {
          // Leaving the recovery panel: allow normal sign-in again and clear the recovery hash.
          recoveryMode = false;
          recoveryIntent = false;
          if (location.hash) {
            try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ }
          }
        }
        showAuthPanel(target);
        showAuthMessage('', '');
      });
    });

    const loginForm = $('#loginForm');
    if (loginForm) loginForm.addEventListener('submit', async e => {
      e.preventDefault();
      if (authBusy || !sb) return;
      const email = loginForm.querySelector('input[name="email"]').value.trim();
      const password = loginForm.querySelector('input[name="password"]').value;
      if (!email || !password) { showAuthMessage('warn', 'メールアドレスとパスワードを入力してください。'); return; }
      if (!navigator.onLine) { showAuthMessage('error', 'オフラインです。インターネット接続を確認してください。'); return; }
      authBusy = true;
      const btn = loginForm.querySelector('button[type="submit"]');
      const label = btn.textContent;
      btn.disabled = true; btn.textContent = 'ログイン中…';
      try {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
        showAuthMessage('', '');
      } catch (err) {
        showAuthMessage('error', authErrorMessage(err));
      } finally {
        authBusy = false; btn.disabled = false; btn.textContent = label;
      }
    });

    const signupForm = $('#signupForm');
    if (signupForm) signupForm.addEventListener('submit', async e => {
      e.preventDefault();
      if (authBusy || !sb) return;
      const email = signupForm.querySelector('input[name="email"]').value.trim();
      const password = signupForm.querySelector('input[name="password"]').value;
      const confirmPw = signupForm.querySelector('input[name="confirm"]').value;
      if (!email) { showAuthMessage('warn', 'メールアドレスを入力してください。'); return; }
      if (password.length < 6) { showAuthMessage('warn', 'パスワードは6文字以上にしてください。'); return; }
      if (password !== confirmPw) { showAuthMessage('warn', '確認用パスワードが一致しません。'); return; }
      if (!navigator.onLine) { showAuthMessage('error', 'オフラインです。インターネット接続を確認してください。'); return; }
      authBusy = true;
      const btn = signupForm.querySelector('button[type="submit"]');
      const label = btn.textContent;
      btn.disabled = true; btn.textContent = '作成中…';
      try {
        const { data: res, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: appUrl() } });
        if (error) throw error;
        if (res && res.session) {
          showAuthMessage('ok', 'アカウントを作成しました。');
        } else {
          signupForm.reset();
          showAuthMessage('ok', '確認メールを送信しました。メール内のリンクを開くと登録が完了します。');
        }
      } catch (err) {
        showAuthMessage('error', authErrorMessage(err));
      } finally {
        authBusy = false; btn.disabled = false; btn.textContent = label;
      }
    });

    const resetForm = $('#resetForm');
    if (resetForm) resetForm.addEventListener('submit', async e => {
      e.preventDefault();
      if (authBusy || !sb) return;
      const email = resetForm.querySelector('input[name="email"]').value.trim();
      if (!email) { showAuthMessage('warn', 'メールアドレスを入力してください。'); return; }
      if (!navigator.onLine) { showAuthMessage('error', 'オフラインです。インターネット接続を確認してください。'); return; }
      authBusy = true;
      const btn = resetForm.querySelector('button[type="submit"]');
      const label = btn.textContent;
      btn.disabled = true; btn.textContent = '送信中…';
      try {
        const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: appUrl() });
        if (error) throw error;
        showAuthMessage('ok', 'パスワード再設定メールを送信しました。メール内のリンクから新しいパスワードを設定してください。');
      } catch (err) {
        showAuthMessage('error', authErrorMessage(err));
      } finally {
        authBusy = false; btn.disabled = false; btn.textContent = label;
      }
    });

    const recoveryForm = $('#recoveryForm');
    if (recoveryForm) recoveryForm.addEventListener('submit', async e => {
      e.preventDefault();
      if (authBusy || !sb) return;
      const password = recoveryForm.querySelector('input[name="password"]').value;
      const confirmPw = recoveryForm.querySelector('input[name="confirm"]').value;
      if (password.length < 6) { showAuthMessage('warn', 'パスワードは6文字以上にしてください。'); return; }
      if (password !== confirmPw) { showAuthMessage('warn', '確認用パスワードが一致しません。'); return; }
      if (!navigator.onLine) { showAuthMessage('error', 'オフラインです。インターネット接続を確認してください。'); return; }
      authBusy = true;
      const btn = recoveryForm.querySelector('button[type="submit"]');
      const label = btn.textContent;
      btn.disabled = true; btn.textContent = '変更中…';
      try {
        const { error } = await sb.auth.updateUser({ password });
        if (error) throw error;
        recoveryMode = false; recoveryIntent = false;
        try { history.replaceState(null, '', location.pathname + location.search); } catch (err) { /* ignore */ }
        showAuthMessage('', '');
        recoveryForm.reset();
        let user = currentUser;
        try {
          const sess = await sb.auth.getSession();
          if (sess && sess.data && sess.data.session && sess.data.session.user) user = sess.data.session.user;
        } catch (err) { /* ignore */ }
        if (user) {
          enterApp(user);
          toast('パスワードを変更しました');
        } else {
          showAuth('login');
          showAuthMessage('ok', 'パスワードを変更しました。新しいパスワードでログインしてください。');
        }
      } catch (err) {
        showAuthMessage('error', authErrorMessage(err));
      } finally {
        authBusy = false; btn.disabled = false; btn.textContent = label;
      }
    });
  }

  /* ============================================================
   * Legacy localStorage data (exam-os-data-v1) — read-only migration
   * ============================================================ */
  function readLegacy() {
    try {
      const raw = localStorage.getItem(LEGACY_KEY);
      if (!raw) return null;
      return normalizeData(JSON.parse(raw));
    } catch (e) {
      return null;
    }
  }
  function legacySummary(legacy) {
    return [
      ['予定', legacy.events.length],
      ['タスク', legacy.tasks.length],
      ['学習記録', legacy.sessions.length],
      ['模試', legacy.exams.length],
      ['志望校', legacy.schools.length],
      ['弱点メモ', legacy.weaknesses.length]
    ];
  }
  function hasLegacyData(legacy) {
    if (!legacy) return false;
    return legacy.events.length + legacy.tasks.length + legacy.sessions.length + legacy.exams.length + legacy.schools.length + legacy.weaknesses.length > 0 || !!legacy.examDate;
  }
  function legacySummaryText(legacy) {
    const parts = legacySummary(legacy).filter(r => r[1] > 0).map(r => `${r[0]} ${r[1]}件`);
    if (legacy.examDate) parts.push(`入試日 ${legacy.examDate}`);
    return parts.join(' / ');
  }
  function legacyPreviewTable(legacy) {
    const rows = legacySummary(legacy).map(r => `<tr><td>${r[0]}</td><td class="num">${r[1]} 件</td></tr>`).join('');
    const examDateRow = `<tr><td>入試日</td><td class="num">${legacy.examDate ? esc(legacy.examDate) : '未設定'}</td></tr>`;
    return `<table class="migration-table"><thead><tr><th>種別</th><th style="text-align:right">旧ローカルデータ</th></tr></thead><tbody>${rows}${examDateRow}</tbody></table>`;
  }

  function updateMigrationBanner() {
    const banner = $('#migrationBanner');
    if (!banner) return;
    if (!currentUser || !uidValue) { banner.hidden = true; return; }
    let dismissed = false, migrated = false;
    try {
      dismissed = localStorage.getItem(MIGRATION_DISMISSED_PREFIX + uidValue) === '1';
      migrated = !!localStorage.getItem(MIGRATED_PREFIX + uidValue);
    } catch (e) { /* ignore */ }
    const legacy = readLegacy();
    if (!legacy || !hasLegacyData(legacy) || dismissed || migrated) { banner.hidden = true; return; }
    const summary = $('#migrationBannerSummary');
    if (summary) summary.textContent = legacySummaryText(legacy);
    banner.hidden = false;
  }

  function dismissMigrationBanner() {
    if (uidValue) {
      try { localStorage.setItem(MIGRATION_DISMISSED_PREFIX + uidValue, '1'); } catch (e) { /* ignore */ }
    }
    updateMigrationBanner();
  }

  function setMigrationResultHtml(html) {
    const el = $('#migrationResult');
    if (el) el.innerHTML = html;
  }

  function openMigrationDialog() {
    if (!currentUser) return;
    const legacy = readLegacy();
    if (!legacy || !hasLegacyData(legacy)) {
      dialogShell('データ移行', `<p class="muted-note">この端末に旧EXAM OSのデータ（<code>exam-os-data-v1</code>）は見つかりませんでした。移行できるローカルデータがありません。</p><div class="modal-actions"><button class="secondary-button" type="button" data-close-modal>閉じる</button></div>`, { wide: true });
      return;
    }
    dialogShell('データ移行（ローカル → クラウド）', `
      <p class="muted-note">この端末の <code>exam-os-data-v1</code> に保存されている既存データを、このクラウドアカウント（${esc(currentUser.email || '')}）へ移行します。</p>
      <div class="panel-kicker">LOCAL DATA PREVIEW</div>
      ${legacyPreviewTable(legacy)}
      <div class="migration-warning">・既存のローカルデータは読み取り専用で、移行後も削除しません。<br>・移行完了後、クラウドから再取得して件数と状態を確認します。<br>・通信エラー時は旧データがそのまま残ります。</div>
      <label class="checkbox-label"><input type="checkbox" id="migrationOverwrite"><span>クラウドに同じIDのデータが既にある場合、この端末の内容で上書きする（通常はオフのまま：不足分のみ追加）</span></label>
      <div id="migrationResult"></div>
      <div class="modal-actions">
        <button class="secondary-button" type="button" data-close-modal>閉じる</button>
        <button class="primary-button" type="button" id="migrationRunButton" data-action="run-migration">クラウドへ移行する</button>
      </div>
    `, { wide: true });
  }

  async function uploadRows(table, rows, overwrite) {
    const CHUNK = 200;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK);
      const opts = overwrite ? { onConflict: 'user_id,id' } : { onConflict: 'user_id,id', ignoreDuplicates: true };
      const res = await withTimeout(sb.from(table).upsert(chunk, opts), 20000);
      if (res && res.error) return res;
    }
    return { error: null };
  }

  async function runMigrationFromDialog() {
    if (!sb || !currentUser) return;
    if (!navigator.onLine) {
      setMigrationResultHtml(`<div class="migration-result"><span class="status-warn">オフラインのため移行できません。</span> 通信が可能になってから実行してください（旧データはそのまま残っています）。</div>`);
      return;
    }
    const legacy = readLegacy();
    if (!legacy) {
      setMigrationResultHtml(`<div class="migration-result"><span class="status-warn">旧データが見つかりません。</span></div>`);
      return;
    }
    lastMigrationLegacy = legacy;
    const overwriteEl = $('#migrationOverwrite');
    const overwrite = !!(overwriteEl && overwriteEl.checked);
    const btn = $('#migrationRunButton');
    if (btn) { btn.disabled = true; btn.textContent = '移行中…'; }
    setMigrationResultHtml(`<div class="migration-result">クラウドへ移行しています…</div>`);
    try {
      if (queue.length) {
        const ok = await flushQueue();
        if (!ok) throw new Error('未送信の変更を先に同期できませんでした。同期状態を確認してから再試行してください。');
      }
      for (const table of DATA_TABLES) {
        const records = legacy[table] || [];
        if (!records.length) continue;
        const rows = records.map(r => toRow(table, { ...r, id: r.id || uid() }, uidValue)).filter(Boolean);
        const res = await uploadRows(table, rows, overwrite);
        if (res && res.error) throw new Error(`${TABLE_LABELS[table]}: ${res.error.message || res.error}`);
      }
      if (legacy.examDate) {
        const row = { user_id: uidValue, exam_date: legacy.examDate };
        const opts = overwrite ? { onConflict: 'user_id' } : { onConflict: 'user_id', ignoreDuplicates: true };
        const res = await withTimeout(sb.from('settings').upsert(row, opts), REQUEST_TIMEOUT_MS);
        if (res && res.error) throw new Error('受験設定（入試日）: ' + (res.error.message || res.error));
      }
      const verified = await verifyMigration(legacy);
      if (verified) {
        try { localStorage.setItem(MIGRATED_PREFIX + uidValue, new Date().toISOString()); } catch (e) { /* ignore */ }
        updateMigrationBanner();
      }
      if (btn) { btn.disabled = false; btn.textContent = 'クラウドへ移行する'; }
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = 'クラウドへ移行する'; }
      setMigrationResultHtml(`<div class="migration-result"><span class="status-warn">移行に失敗しました:</span> ${esc((err && err.message) || String(err))}<br>通信状況を確認して、もう一度お試しください（既存のローカルデータはそのまま残っています）。</div>`);
    }
  }

  async function verifyMigration(legacy) {
    lastMigrationLegacy = legacy;
    setMigrationResultHtml(`<div class="migration-result">クラウドから再取得して確認しています…</div>`);
    try {
      await refreshFromCloud();
    } catch (err) {
      setMigrationResultHtml(`<div class="migration-result"><span class="status-warn">クラウドの再取得に失敗しました:</span> ${esc((err && err.message) || String(err))}<br>通信状況を確認して「再確認」を押してください。</div>`);
      return false;
    }
    const rows = legacySummary(legacy);
    let allOk = true;
    const bodyRows = rows.map(([label], i) => {
      const table = DATA_TABLES[i];
      const expected = rows[i][1];
      const actual = (data[table] || []).length;
      const ok = actual >= expected;
      if (!ok) allOk = false;
      return `<tr><td>${label}</td><td class="num">${expected} 件</td><td class="num">${actual} 件</td><td class="${ok ? 'status-ok' : 'status-warn'}">${ok ? '✓ 確認OK' : '⚠ 不足'}</td></tr>`;
    }).join('');
    let examRow = '';
    if (legacy.examDate) {
      const ok = data.examDate === legacy.examDate;
      if (!ok) allOk = false;
      examRow = `<tr><td>入試日</td><td class="num">${esc(legacy.examDate)}</td><td class="num">${esc(data.examDate || '未設定')}</td><td class="${ok ? 'status-ok' : 'status-warn'}">${ok ? '✓ 確認OK' : '⚠ 不一致'}</td></tr>`;
    }
    setMigrationResultHtml(`<div class="migration-result">
      <div class="panel-kicker">CLOUD VERIFICATION · 再取得結果</div>
      <table class="migration-table"><thead><tr><th>種別</th><th style="text-align:right">旧データ</th><th style="text-align:right">クラウド</th><th>状態</th></tr></thead><tbody>${bodyRows}${examRow}</tbody></table>
      <div class="migration-warning">${allOk ? '✓ クラウドに正しく保存されていることを確認しました。旧データ（exam-os-data-v1）は削除していません。' : '⚠ 一部の件数がクラウドで確認できませんでした。通信状況を確認し「再確認」を押してください（旧データは残っています）。'}</div>
      <div style="margin-top:8px"><button class="mini-button" type="button" data-action="reverify-migration">↻ 再確認</button></div>
    </div>`);
    return allOk;
  }

  /* ============================================================
   * Account settings dialog
   * ============================================================ */
  function openAccountDialog() {
    if (!currentUser) return;
    dialogShell('アカウント設定', `
      <div class="settings-block">
        <div class="panel-kicker">ACCOUNT</div>
        <div class="settings-row"><span>メールアドレス</span><strong>${esc(currentUser.email || '')}</strong></div>
        <div class="settings-row"><span>同期状態</span><strong id="settingsSyncState">—</strong></div>
        <div class="settings-row"><span>最終同期</span><strong id="settingsLastSync">—</strong></div>
        <div class="settings-row"><span>未送信の変更</span><strong id="settingsPending">0 件</strong></div>
        <div style="margin-top:8px"><button class="secondary-button" type="button" data-action="sync-now">今すぐ同期</button></div>
      </div>
      <div class="settings-block">
        <div class="panel-kicker">PASSWORD</div>
        <form id="changePasswordForm" class="form-stack">
          <label class="form-label">新しいパスワード<input class="field" type="password" id="newPassword" minlength="6" required autocomplete="new-password" placeholder="6文字以上"></label>
          <label class="form-label">新しいパスワード（確認）<input class="field" type="password" id="newPasswordConfirm" minlength="6" required autocomplete="new-password"></label>
          <button class="secondary-button" type="submit" id="changePasswordButton">パスワードを変更</button>
        </form>
      </div>
      <div class="settings-block">
        <div class="panel-kicker">DATA MIGRATION</div>
        <p class="muted-note">この端末に保存されている旧EXAM OSのローカルデータ（<code>exam-os-data-v1</code>）を、このクラウドアカウントへ移行できます。旧データは読み取りのみで、削除・変更しません。</p>
        <button class="secondary-button" type="button" data-action="open-migration">データ移行画面を開く</button>
      </div>
      <div class="settings-actions">
        <span class="muted-note" style="margin:0">ログアウトするとこの端末のキャッシュを削除します。</span>
        <button class="danger-button" type="button" data-action="logout">ログアウト</button>
      </div>
    `);
    updateSyncUI();
    const form = $('#changePasswordForm');
    if (form) form.onsubmit = async ev => {
      ev.preventDefault();
      const p1 = $('#newPassword').value;
      const p2 = $('#newPasswordConfirm').value;
      if (p1.length < 6) { toast('パスワードは6文字以上にしてください'); return; }
      if (p1 !== p2) { toast('確認用パスワードが一致しません'); return; }
      const btn = $('#changePasswordButton');
      btn.disabled = true; btn.textContent = '変更中…';
      try {
        const { error } = await sb.auth.updateUser({ password: p1 });
        if (error) throw error;
        toast('パスワードを変更しました');
        openAccountDialog();
      } catch (err) {
        toast('パスワードを変更できませんでした: ' + authErrorMessage(err));
        btn.disabled = false; btn.textContent = 'パスワードを変更';
      }
    };
  }

  /* ============================================================
   * Views (preserved from original EXAM OS)
   * ============================================================ */
  const eventsOn = date => data.events.filter(e => e.date === date).sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  const sessionsToday = date => data.sessions.filter(s => s.date === date);
  const minutesToday = date => sessionsToday(date).reduce((n, s) => n + Number(s.minutes || 0), 0);

  function navigate(name) {
    view = VIEWS.includes(name) ? name : 'home';
    document.querySelectorAll('.nav-item').forEach(a => a.classList.toggle('active', a.dataset.view === view));
    const label = $('#pageLabel');
    if (label) label.textContent = VIEW_LABELS[view] || 'COMMAND CENTER';
    if (currentUser) render();
  }

  function render() {
    if (!currentUser) return;
    const topDate = $('#topDate');
    if (topDate) topDate.textContent = jpDate(today(), { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' });
    const page = $('#pageContent');
    if (!page) return;
    ({ home: renderHome, calendar: renderCalendar, study: renderStudy, exams: renderExams, schools: renderSchools, weaknesses: renderWeaknesses }[view] || renderHome)(page);
  }

  function scheduleRender() {
    if (!currentUser) return;
    if (renderTimer) return;
    renderTimer = setTimeout(() => {
      renderTimer = null;
      if (!currentUser) return;
      renderPreservingInputs();
    }, 60);
  }

  // Background re-render (realtime / sync): keep in-progress form input values
  // so a remote update does not wipe what the user is typing.
  function renderPreservingInputs() {
    const ids = ['sessionSubject', 'sessionTitle', 'sessionMinutes', 'examDate'];
    const preserved = {};
    ids.forEach(id => {
      const el = document.getElementById(id);
      if (el && (el.dataset.dirty === '1' || document.activeElement === el)) preserved[id] = el.value;
    });
    const active = document.activeElement;
    const activeId = active && active.id ? active.id : null;
    render();
    ids.forEach(id => {
      if (preserved[id] === undefined) return;
      const el = document.getElementById(id);
      if (el) {
        if (el.value !== preserved[id]) el.value = preserved[id];
        el.dataset.dirty = '1';
      }
    });
    if (activeId) {
      const el = document.getElementById(activeId);
      if (el && typeof el.focus === 'function') { try { el.focus(); } catch (e) { /* ignore */ } }
    }
  }

  function heading(kicker, title, subtitle, action = '') { return `<div class="page-heading"><div><div class="eyebrow">${kicker}</div><h1>${title}</h1><p class="page-subtitle">${subtitle}</p></div>${action}</div>`; }

  function renderHome(el) {
    const t = today(), todayTasks = data.tasks.filter(x => x.date === t), done = todayTasks.filter(x => x.done).length;
    const totalMinutes = minutesToday(t), upcoming = [...data.events].filter(e => e.date >= t).sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`)).slice(0, 4);
    const target = data.examDate ? new Date(data.examDate + 'T00:00:00') : null;
    const days = target ? Math.max(0, Math.ceil((target - new Date(t + 'T00:00:00')) / 86400000)) : null;
    const weekly = subjects.map(s => [s, data.sessions.filter(x => x.subject === s && x.date >= addDays(t, -6) && x.date <= t).reduce((n, x) => n + Number(x.minutes), 0)]);
    const max = Math.max(1, ...weekly.map(x => x[1]));
    el.innerHTML = `${heading('SYSTEM OVERVIEW · 2027 ADMISSION', 'ダッシュボード', '今日の進捗と受験までの道のりをひと目で確認。', '<button class="primary-button" data-action="add-event">＋ 予定を追加</button>')}
      <div class="dashboard-grid"><section class="hero-card"><div class="hero-meta"><i class="live-dot"></i> ADMISSION COUNTDOWN ${data.examDate ? '· ' + esc(data.examDate.replaceAll('-', '.')) : '· DATE NOT SET'}</div><div class="hero-title">高校入試まで</div><div class="countdown"><strong>${days === null ? '—' : days}</strong><span>${days === null ? '入試日を設定' : 'DAYS TO GO'}</span></div><div class="hero-footer">YOUR NEXT CHAPTER STARTS HERE.</div></section>
      <div class="metric-row"><div class="metric-card"><div class="metric-label">TODAY'S STUDY</div><div class="metric-value">${Math.floor(totalMinutes / 60)}<small> h </small>${String(totalMinutes % 60).padStart(2, '0')}<small> min</small></div><div class="metric-note">今日の勉強時間</div></div><div class="metric-card"><div class="metric-label">DAILY MISSIONS</div><div class="metric-value">${done}<small> / ${todayTasks.length} 件</small></div><div class="metric-note">今日のタスク完了</div></div><div class="metric-card"><div class="metric-label">MOCK EXAMS</div><div class="metric-value">${data.exams.length}<small> 回</small></div><div class="metric-note">記録済み模試</div></div></div>
      <section class="panel"><div class="panel-header"><div><div class="panel-title">教科別・今週の学習時間</div><div class="panel-kicker">LAST 7 DAYS · HOURS</div></div><button class="text-link" data-nav="study">詳細を見る →</button></div><div class="subject-list">${weekly.map(([s, m]) => `<div class="subject-line"><span class="subject-name">${s}</span><div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, m / max * 100)}%"></div></div><span class="subject-hours">${(m / 60).toFixed(1)}h</span></div>`).join('')}</div></section>
      <section class="panel"><div class="panel-header"><div><div class="panel-title">次の予定</div><div class="panel-kicker">UPCOMING SCHEDULE</div></div><button class="text-link" data-nav="calendar">カレンダー →</button></div><div class="upcoming-list">${upcoming.length ? upcoming.map(e => `<div class="upcoming-item"><div class="date-box"><b>${e.date.slice(8)}</b><span>${e.date.slice(5, 7)}月</span></div><div class="upcoming-copy"><strong>${esc(e.title)}</strong><small>${jpDate(e.date)}${e.time ? ' · ' + esc(e.time) : ''}</small></div>${catTag(e.category)}</div>`).join('') : '<div class="empty-state">予定はまだありません</div>'}</div></section>
      <section class="panel"><div class="panel-header"><div><div class="panel-title">クイックアクセス</div><div class="panel-kicker">QUICK ACTIONS</div></div></div><div class="quick-actions"><button class="quick-action" data-action="add-task"><span>＋</span>タスク追加</button><button class="quick-action" data-action="log-study"><span>◷</span>勉強を記録</button><button class="quick-action" data-action="add-exam"><span>⌁</span>模試を記録</button></div></section>
      <section class="panel"><div class="panel-header"><div><div class="panel-title">受験設定</div><div class="panel-kicker">EXAM DATE</div></div></div><div class="log-form"><input class="field" type="date" id="examDate" value="${esc(data.examDate || '')}" aria-label="入試日"><button class="secondary-button" data-action="save-exam-date">保存</button></div><div class="metric-note">入試日を設定すると、カウントダウンを表示します。</div></section></div>`;
  }

  function calendarControls() { return `<div class="calendar-toolbar"><button class="small-button" data-action="cal-prev">‹</button><strong>${fmtMonth(cursor)}</strong><button class="small-button" data-action="cal-next">›</button><button class="secondary-button" data-action="cal-today">今日</button><div class="segmented">${[['month', '月'], ['week', '週'], ['day', '日']].map(([v, l]) => `<button class="segment ${calMode === v ? 'active' : ''}" data-mode="${v}">${l}</button>`).join('')}</div></div>`; }

  function renderCalendar(el) {
    el.innerHTML = `${heading('SCHEDULE SYSTEM', 'カレンダー', '受験勉強・模試・学校行事をまとめて管理。', '<button class="primary-button" data-action="add-event">＋ 予定を追加</button>')}<section class="panel"><div class="panel-header">${calendarControls()}</div><div class="calendar-layout"><div>${calMode === 'month' ? monthGrid() : calMode === 'week' ? weekGrid() : dayView()}</div><aside class="day-agenda"><h3>選択日の予定</h3><div class="agenda-date">${jpDate(selectedDate, { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })}</div>${eventsOn(selectedDate).map(eventRow).join('') || '<div class="empty-inline">予定はありません</div>'}<button class="secondary-button" style="width:100%;margin-top:8px" data-action="add-event" data-date="${selectedDate}">＋ この日に追加</button></aside></div></section>`;
  }

  function monthGrid() {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1), start = new Date(first); start.setDate(1 - first.getDay());
    return `<div class="calendar-grid">${['日', '月', '火', '水', '木', '金', '土'].map(d => `<div class="weekday">${d}</div>`).join('')}${Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); const key = dateStr(d), ev = data.events.filter(e => e.date === key); return `<div class="cal-day ${d.getMonth() !== cursor.getMonth() ? 'outside' : ''} ${key === today() ? 'today' : ''} ${key === selectedDate ? 'selected' : ''}" data-select-date="${key}"><span class="day-num">${d.getDate()}</span>${ev.slice(0, 2).map(e => `<span class="cal-event kind-${esc(e.category)}" title="${esc(e.title)}">${esc(e.title)}</span>`).join('')}${ev.length > 2 ? `<span class="cal-event">+${ev.length - 2}件</span>` : ''}</div>`; }).join('')}</div>`;
  }

  function weekGrid() { const base = new Date(cursor); base.setDate(base.getDate() - base.getDay()); return `<div class="week-grid">${Array.from({ length: 7 }, (_, i) => { const d = new Date(base); d.setDate(base.getDate() + i); const key = dateStr(d); return `<div class="week-card ${key === selectedDate ? 'selected' : ''}" data-select-date="${key}"><div class="week-card-head">${['日', '月', '火', '水', '木', '金', '土'][i]}<b>${d.getDate()}</b></div>${data.events.filter(e => e.date === key).map(e => `<span class="cal-event kind-${esc(e.category)}">${esc(e.title)}</span>`).join('')}</div>`; }).join('')}</div>`; }

  function dayView() { return `<div class="panel" style="background:#0b1725"><div class="panel-header"><strong>${jpDate(selectedDate, { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })}</strong><span class="muted">${eventsOn(selectedDate).length} 件</span></div>${eventsOn(selectedDate).map(eventRow).join('') || '<div class="empty-state">この日の予定はありません</div>'}<button class="secondary-button" data-action="add-event" data-date="${selectedDate}">＋ 予定を追加</button></div>`; }

  function eventRow(e) { return `<div class="agenda-row"><strong>${e.time ? esc(e.time) + ' · ' : ''}${esc(e.title)}</strong><small>${esc(e.memo || '')}</small><div style="display:flex;align-items:center;justify-content:space-between;margin-top:5px">${catTag(e.category)}<span><button class="mini-button" data-action="edit-event" data-id="${e.id}">編集</button><button class="mini-button" data-action="delete-event" data-id="${e.id}">削除</button></span></div></div>`; }

  function renderStudy(el) {
    const t = today(), tasks = [...data.tasks].filter(x => !x.date || x.date === t).sort((a, b) => Number(a.done) - Number(b.done)), total = minutesToday(t);
    el.innerHTML = `${heading('STUDY TRACKER · FIVE SUBJECTS', '学習トラッカー', '教科ごとのタスクを整理し、学習時間を記録。', '<button class="primary-button" data-action="add-task">＋ タスクを追加</button>')}<div class="section-grid"><section class="panel"><div class="panel-header"><div><div class="panel-title">今日のタスク</div><div class="panel-kicker">${jpDate(t, { month: 'long', day: 'numeric', weekday: 'long' })} · ${tasks.filter(x => x.done).length}/${tasks.length} COMPLETE</div></div><span class="tag">${tasks.length ? Math.round(tasks.filter(x => x.done).length / tasks.length * 100) : 0}%</span></div><div class="task-list">${tasks.length ? tasks.map(taskRow).join('') : '<div class="empty-state">タスクを追加して、今日の学習を組み立てましょう。</div>'}</div></section><section class="panel"><div class="panel-header"><div><div class="panel-title">勉強時間を記録</div><div class="panel-kicker">TODAY · ${Math.floor(total / 60)}H ${total % 60}MIN</div></div></div><div class="form-stack"><label class="form-label">教科<select class="select-field" id="sessionSubject">${escapeOptions(subjects, '英語')}</select></label><label class="form-label">内容<input class="field" id="sessionTitle" placeholder="例：長文読解・過去問"></label><label class="form-label">時間（分）<input class="field" id="sessionMinutes" type="number" min="1" value="30"></label><button class="primary-button" data-action="save-session">学習時間を保存</button></div></section><section class="panel wide-panel"><div class="panel-header"><div><div class="panel-title">学習ログ</div><div class="panel-kicker">RECENT STUDY SESSIONS</div></div></div>${data.sessions.length ? `<table class="table"><thead><tr><th>日付</th><th>教科</th><th>内容</th><th>時間</th><th></th></tr></thead><tbody>${[...data.sessions].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 15).map(s => `<tr><td>${esc(s.date)}</td><td>${esc(s.subject)}</td><td>${esc(s.title || '—')}</td><td>${s.minutes} 分</td><td><button class="mini-button" data-action="delete-session" data-id="${s.id}">削除</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty-inline">学習ログはまだありません</div>'}</section></div>`;
  }

  function taskRow(x) { return `<div class="task-row"><input class="task-check" type="checkbox" ${x.done ? 'checked' : ''} data-action="toggle-task" data-id="${x.id}" aria-label="完了"><div class="task-body ${x.done ? 'done' : ''}"><strong>${esc(x.title)}</strong><small>${esc(x.subject)} · ${x.date ? esc(x.date) : '日付なし'}</small></div><span class="task-duration">${x.minutes ? x.minutes + '分' : ''}</span><div class="row-actions"><button class="mini-button" data-action="edit-task" data-id="${x.id}">✎</button><button class="mini-button" data-action="delete-task" data-id="${x.id}">×</button></div></div>`; }

  function renderExams(el) {
    const exams = [...data.exams].sort((a, b) => a.date.localeCompare(b.date)), latest = exams.at(-1), avg = latest ? Math.round(subjects.reduce((n, s) => n + Number(latest.scores?.[s] || 0), 0) / 5) : 0;
    el.innerHTML = `${heading('MOCK EXAM ANALYTICS', '模試分析', '点数と偏差値の記録を並べて、伸びを確認。', '<button class="primary-button" data-action="add-exam">＋ 模試を記録</button>')}<div class="section-grid"><section class="panel"><div class="panel-header"><div><div class="panel-title">偏差値の推移</div><div class="panel-kicker">DEVIATION SCORE TREND</div></div>${latest ? `<span class="tag">最新 ${latest.deviation}</span>` : ''}</div>${chart(exams)}</section><section class="panel"><div class="panel-header"><div><div class="panel-title">直近の得点</div><div class="panel-kicker">LATEST SUBJECT SCORES</div></div></div>${latest ? `<div class="subject-list">${subjects.map(s => `<div class="subject-line"><span class="subject-name">${s}</span><div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, (latest.scores?.[s] || 0))}%"></div></div><span class="subject-hours">${latest.scores?.[s] || 0}点</span></div>`).join('')}</div><div class="metric-note" style="margin-top:13px">5教科平均 ${avg} 点</div>` : '<div class="empty-state">模試の結果を記録すると、ここに表示されます。</div>'}</section><section class="panel wide-panel"><div class="panel-header"><div><div class="panel-title">模試履歴</div><div class="panel-kicker">EXAM HISTORY</div></div></div>${exams.length ? `<table class="table"><thead><tr><th>模試名</th><th>受験日</th><th>5教科合計</th><th>偏差値</th><th>メモ</th><th></th></tr></thead><tbody>${exams.map(e => `<tr><td>${esc(e.title)}</td><td>${esc(e.date)}</td><td>${subjects.reduce((n, s) => n + Number(e.scores?.[s] || 0), 0)} 点</td><td>${esc(e.deviation)}</td><td>${esc(e.memo || '')}</td><td><button class="mini-button" data-action="delete-exam" data-id="${e.id}">削除</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty-inline">模試の履歴はまだありません</div>'}</section></div>`;
  }

  function chart(exams) {
    if (!exams.length) return '<div class="empty-state">偏差値の推移グラフは、模試を2回以上記録すると表示されます。</div>';
    const W = 600, H = 175, pad = { l: 35, r: 25, t: 20, b: 27 }, values = exams.map(e => Number(e.deviation || 0)), lo = Math.min(30, ...values) - 2, hi = Math.max(70, ...values) + 2;
    const x = i => pad.l + (exams.length === 1 ? (W - pad.l - pad.r) / 2 : i * (W - pad.l - pad.r) / (exams.length - 1)), y = v => pad.t + (hi - v) * (H - pad.t - pad.b) / (hi - lo);
    const pts = values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
    return `<div class="chart-wrap"><svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="模試偏差値の推移">${[40, 50, 60, 70].map(v => `<line class="chart-gridline" x1="${pad.l}" y1="${y(v)}" x2="${W - pad.r}" y2="${y(v)}"/><text class="chart-label" x="0" y="${y(v) + 3}">${v}</text>`).join('')}<polyline class="chart-line" points="${pts}"/>${values.map((v, i) => `<circle class="chart-dot" cx="${x(i)}" cy="${y(v)}" r="4"/><text class="chart-value" x="${x(i)}" y="${y(v) - 9}" text-anchor="middle">${v}</text><text class="chart-label" x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(exams[i].date.slice(5))}</text>`).join('')}</svg></div>`;
  }

  function renderSchools(el) {
    const full = data.schools.length >= 3;
    el.innerHTML = `${heading('TARGET SCHOOLS', '志望校管理', '最大3校まで登録。各校の入試日をカレンダーでまとめて確認できます。', `<button class="primary-button" data-action="add-school" ${full ? 'disabled' : ''}>＋ 志望校を追加</button>`)}<div class="section-grid"><section class="panel wide-panel"><div class="panel-header"><div><div class="panel-title">志望校リスト</div><div class="panel-kicker">TARGET SCHOOLS · ${data.schools.length}/3</div></div><span class="tag">${data.schools.length} / 3 校</span></div>${data.schools.length ? data.schools.map(s => `<div class="school-card"><div class="school-top"><div><strong>${esc(s.name)}</strong><small>${esc(s.type || '')} ${s.location ? '· ' + esc(s.location) : ''}</small></div><span class="tag">${esc(s.status || '未設定')}</span></div><div class="school-meta"><span>目標偏差値 <b>${esc(s.deviation || '—')}</b></span><span>模試偏差値 <b>${esc(s.current || '—')}</b></span><span>入試日 <b>${s.examDate ? esc(jpDate(s.examDate, { year: 'numeric', month: 'long', day: 'numeric' })) : '未設定'}</b></span></div>${s.memo ? `<div class="metric-note">${esc(s.memo)}</div>` : ''}<div style="text-align:right"><button class="mini-button" data-action="edit-school" data-id="${s.id}">編集</button><button class="mini-button" data-action="delete-school" data-id="${s.id}">削除</button></div></div>`).join('') : '<div class="empty-state">志望校を登録して、目標を見える化しましょう。</div>'}</section></div>`;
  }

  function renderWeaknesses(el) {
    el.innerHTML = `${heading('WEAK POINT DATABASE', '弱点ノート', '苦手単元とつまずきをメモして、復習につなげる。', '<button class="primary-button" data-action="add-weakness">＋ 弱点を記録</button>')}<div class="section-grid"><section class="panel wide-panel"><div class="panel-header"><div><div class="panel-title">苦手単元一覧</div><div class="panel-kicker">REVIEW QUEUE · ${data.weaknesses.length} TOPICS</div></div></div>${data.weaknesses.length ? [...data.weaknesses].sort((a, b) => (a.subject || '').localeCompare(b.subject || '')).map(w => `<div class="weak-item"><div class="weak-head"><strong>${esc(w.title)}</strong><div class="weak-actions"><span class="weak-subject">${esc(w.subject)}</span><button class="mini-button" data-action="edit-weakness" data-id="${w.id}">編集</button><button class="mini-button" data-action="delete-weakness" data-id="${w.id}">×</button></div></div><p>${esc(w.memo || 'メモなし')} ${w.date ? `<span class="muted">· ${esc(w.date)}</span>` : ''}</p></div>`).join('') : '<div class="empty-state">つまずいた単元や問題を、ここに記録しましょう。</div>'}</section></div>`;
  }

  /* ============================================================
   * Modals
   * ============================================================ */
  function modal(title, body, saveLabel = '保存') {
    $('#modalRoot').innerHTML = `<div class="modal-backdrop" data-close-modal><section class="modal" role="dialog" aria-modal="true"><div class="modal-head"><h2>${title}</h2><button class="close-button" data-close-modal aria-label="閉じる">×</button></div><form id="modalForm">${body}<div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>キャンセル</button><button class="primary-button" type="submit">${saveLabel}</button></div></form></section></div>`;
    $('#modalForm').querySelector('input,select,textarea')?.focus();
  }

  function dialogShell(title, bodyHtml, opts = {}) {
    $('#modalRoot').innerHTML = `<div class="modal-backdrop" data-close-modal><section class="modal ${opts.wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true"><div class="modal-head"><h2>${esc(title)}</h2><button class="close-button" data-close-modal aria-label="閉じる">×</button></div>${bodyHtml}</section></div>`;
  }

  function closeModal() { $('#modalRoot').innerHTML = ''; }

  /* ============================================================
   * CRUD handlers (local optimistic update + cloud queue)
   * ============================================================ */
  function openEvent(id, date) {
    const e = data.events.find(x => x.id === id) || { date: date || selectedDate, category: '勉強' };
    modal(id ? '予定を編集' : '予定を追加', `<div class="form-stack"><label class="form-label">予定名<input class="field" name="title" required value="${esc(e.title || '')}" placeholder="例：英語の過去問"></label><div class="section-grid"><label class="form-label">日付<input class="field" name="date" type="date" required value="${esc(e.date)}"></label><label class="form-label">時刻<input class="field" name="time" type="time" value="${esc(e.time || '')}"></label></div><label class="form-label">分類<select class="select-field" name="category">${escapeOptions(categories, e.category)}</select></label><label class="form-label">メモ<textarea class="textarea-field" name="memo">${esc(e.memo || '')}</textarea></label></div>`);
    $('#modalForm').onsubmit = ev => {
      ev.preventDefault();
      const f = new FormData(ev.currentTarget);
      const item = { ...e, id: e.id || uid(), title: f.get('title').trim(), date: f.get('date'), time: f.get('time'), category: f.get('category'), memo: f.get('memo').trim(), updated_at: new Date().toISOString() };
      if (!item.date) item.date = today();
      if (id) data.events = data.events.map(x => x.id === id ? item : x); else data.events.push(item);
      closeModal(); render();
      enqueueUpsert('events', toRow('events', item, uidValue));
      commitChanges('予定を保存しました');
    };
  }

  function openTask(id) {
    const x = data.tasks.find(a => a.id === id) || { date: today(), subject: '英語' };
    modal(id ? 'タスクを編集' : '学習タスクを追加', `<div class="form-stack"><label class="form-label">タスク名<input class="field" name="title" required value="${esc(x.title || '')}" placeholder="例：二次関数の問題を10問"></label><div class="section-grid"><label class="form-label">教科<select class="select-field" name="subject">${escapeOptions(subjects, x.subject)}</select></label><label class="form-label">目安時間（分）<input class="field" name="minutes" type="number" min="0" value="${esc(x.minutes || 30)}"></label></div><label class="form-label">日付<input class="field" name="date" type="date" value="${esc(x.date || today())}"></label></div>`);
    $('#modalForm').onsubmit = ev => {
      ev.preventDefault();
      const f = new FormData(ev.currentTarget);
      const item = { ...x, id: x.id || uid(), title: f.get('title').trim(), subject: f.get('subject'), minutes: Number(f.get('minutes')), date: f.get('date'), done: !!x.done, updated_at: new Date().toISOString() };
      if (id) data.tasks = data.tasks.map(a => a.id === id ? item : a); else data.tasks.push(item);
      closeModal(); render();
      enqueueUpsert('tasks', toRow('tasks', item, uidValue));
      commitChanges('タスクを保存しました');
    };
  }

  function openExam() {
    modal('模試の結果を記録', `<div class="form-stack"><label class="form-label">模試名<input class="field" name="title" required placeholder="例：第3回 全県模試"></label><div class="section-grid"><label class="form-label">受験日<input class="field" name="date" type="date" required value="${today()}"></label><label class="form-label">偏差値<input class="field" name="deviation" type="number" step="0.1" min="1" max="100" placeholder="52.4"></label></div><div class="section-grid">${subjects.map(s => `<label class="form-label">${s}（点）<input class="field" name="score-${s}" type="number" min="0" max="100" value="0"></label>`).join('')}</div><label class="form-label">メモ<input class="field" name="memo" placeholder="判定や振り返り"></label></div>`);
    $('#modalForm').onsubmit = ev => {
      ev.preventDefault();
      const f = new FormData(ev.currentTarget), scores = {};
      subjects.forEach(s => scores[s] = Number(f.get('score-' + s)));
      const item = { id: uid(), title: f.get('title').trim(), date: f.get('date'), deviation: Number(f.get('deviation')) || 0, scores, memo: f.get('memo').trim(), updated_at: new Date().toISOString() };
      data.exams.push(item);
      closeModal(); render();
      enqueueUpsert('exams', toRow('exams', item, uidValue));
      commitChanges('模試を記録しました');
    };
  }

  function openSchool(id) {
    const s = data.schools.find(x => x.id === id) || {};
    if (!id && data.schools.length >= 3) { toast('志望校は3校まで登録できます'); return; }
    modal(id ? '志望校を編集' : '志望校を追加', `<div class="form-stack"><label class="form-label">学校名<input class="field" name="name" required value="${esc(s.name || '')}" placeholder="例：〇〇高等学校"></label><div class="section-grid"><label class="form-label">学校の種類<input class="field" name="type" value="${esc(s.type || '')}" placeholder="公立・私立"></label><label class="form-label">エリア<input class="field" name="location" value="${esc(s.location || '')}"></label></div><div class="section-grid"><label class="form-label">目標偏差値<input class="field" name="deviation" type="number" step="0.1" value="${esc(s.deviation || '')}"></label><label class="form-label">現在の偏差値<input class="field" name="current" type="number" step="0.1" value="${esc(s.current || '')}"></label></div><div class="section-grid"><label class="form-label">入試日<input class="field" name="examDate" type="date" value="${esc(s.examDate || '')}"></label><label class="form-label">状況<select class="select-field" name="status">${escapeOptions(['第一志望', '挑戦校', '実力相応校', '安全校', '検討中'], s.status || '検討中')}</select></label></div><label class="form-label">メモ<input class="field" name="memo" value="${esc(s.memo || '')}"></label></div>`);
    $('#modalForm').onsubmit = ev => {
      ev.preventDefault();
      const f = new FormData(ev.currentTarget);
      const now = new Date().toISOString();
      const item = { id: s.id || uid(), name: f.get('name').trim(), type: f.get('type').trim(), location: f.get('location').trim(), deviation: f.get('deviation'), current: f.get('current'), examDate: f.get('examDate'), status: f.get('status'), memo: f.get('memo').trim(), updated_at: now };
      if (id) data.schools = data.schools.map(x => x.id === id ? item : x); else data.schools.push(item);
      const prevEvent = data.events.find(x => x.sourceSchoolId === item.id);
      let newEvent = null;
      if (item.examDate) {
        newEvent = { id: prevEvent ? prevEvent.id : uid(), sourceSchoolId: item.id, title: `${item.name} 入試`, date: item.examDate, time: '', category: '入試', memo: `${item.type || '高校'}入試`, updated_at: now };
      }
      const removedEvents = data.events.filter(x => x.sourceSchoolId === item.id && (!newEvent || x.id !== newEvent.id));
      data.events = data.events.filter(x => x.sourceSchoolId !== item.id);
      if (newEvent) data.events.push(newEvent);
      closeModal(); render();
      enqueueUpsert('schools', toRow('schools', item, uidValue));
      removedEvents.forEach(ev => enqueueDelete('events', ev.id));
      if (newEvent) enqueueUpsert('events', toRow('events', newEvent, uidValue));
      commitChanges('志望校と入試日を保存しました');
    };
  }

  function openWeakness(id) {
    const w = data.weaknesses.find(x => x.id === id) || { subject: '数学' };
    modal(id ? '弱点メモを編集' : '弱点単元を記録', `<div class="form-stack"><label class="form-label">単元・テーマ<input class="field" name="title" required value="${esc(w.title || '')}" placeholder="例：一次関数の利用"></label><label class="form-label">教科<select class="select-field" name="subject">${escapeOptions(subjects, w.subject)}</select></label><label class="form-label">つまずき・復習メモ<textarea class="textarea-field" name="memo" placeholder="どこで迷ったか、次に復習すること">${esc(w.memo || '')}</textarea></label></div>`);
    $('#modalForm').onsubmit = ev => {
      ev.preventDefault();
      const f = new FormData(ev.currentTarget);
      const item = { id: w.id || uid(), title: f.get('title').trim(), subject: f.get('subject'), memo: f.get('memo').trim(), date: w.date || today(), updated_at: new Date().toISOString() };
      if (id) data.weaknesses = data.weaknesses.map(x => x.id === id ? item : x); else data.weaknesses.push(item);
      closeModal(); render();
      enqueueUpsert('weaknesses', toRow('weaknesses', item, uidValue));
      commitChanges('弱点メモを保存しました');
    };
  }

  function askDelete(message, fn) {
    if (confirm(message)) {
      fn();
      render();
      commitChanges('削除しました');
    }
  }

  function enqueueSettings() {
    if (!uidValue) return;
    enqueueUpsert('settings', { user_id: uidValue, exam_date: data.examDate || null });
  }

  /* ============================================================
   * Event wiring
   * ============================================================ */
  function bindGlobalControls() {
    const accountBtn = $('#accountButton');
    if (accountBtn) accountBtn.addEventListener('click', openAccountDialog);
    const syncBtn = $('#syncIndicator');
    if (syncBtn) syncBtn.addEventListener('click', () => { if (currentUser) syncNow({ manual: true }); });
    const quick = $('#quickAdd');
    if (quick) quick.addEventListener('click', () => {
      if (!currentUser) return;
      openEvent(null, view === 'calendar' ? selectedDate : today());
    });
    const markDirty = e => {
      const t = e.target;
      if (t && t.id && ['sessionSubject', 'sessionTitle', 'sessionMinutes', 'examDate'].includes(t.id)) t.dataset.dirty = '1';
    };
    document.addEventListener('input', markDirty);
    document.addEventListener('change', markDirty);
    window.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });
    window.addEventListener('online', () => {
      updateSyncUI();
      if (currentUser && !recoveryMode) syncNow({ manual: false, reconnect: true });
    });
    window.addEventListener('offline', () => {
      if (currentUser) setSyncStatus('offline');
      else updateSyncUI();
    });
    window.addEventListener('focus', () => { if (currentUser && !recoveryMode) syncNow({ manual: false }); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && currentUser && !recoveryMode) syncNow({ manual: false });
    });
    window.addEventListener('hashchange', () => {
      if (!currentUser) return;
      const h = location.hash.replace('#', '');
      if (VIEWS.includes(h) && h !== view) navigate(h);
    });

    document.addEventListener('click', e => {
      const nav = e.target.closest('[data-nav]'); if (nav) { navigate(nav.dataset.nav); return; }
      const link = e.target.closest('[data-view]'); if (link) { e.preventDefault(); navigate(link.dataset.view); return; }
      const mode = e.target.closest('[data-mode]'); if (mode) { calMode = mode.dataset.mode; render(); return; }
      const day = e.target.closest('[data-select-date]'); if (day) { selectedDate = day.dataset.selectDate; cursor = new Date(selectedDate + 'T12:00:00'); render(); return; }
      if (e.target.matches('[data-close-modal]')) { closeModal(); return; }
      const b = e.target.closest('[data-action]'); if (!b) return;
      const id = b.dataset.id, action = b.dataset.action;
      if (action === 'add-event') openEvent(null, b.dataset.date);
      else if (action === 'edit-event') openEvent(id);
      else if (action === 'delete-event') askDelete('この予定を削除しますか？', () => { data.events = data.events.filter(x => x.id !== id); enqueueDelete('events', id); });
      else if (action === 'add-task') openTask();
      else if (action === 'edit-task') openTask(id);
      else if (action === 'delete-task') askDelete('このタスクを削除しますか？', () => { data.tasks = data.tasks.filter(x => x.id !== id); enqueueDelete('tasks', id); });
      else if (action === 'log-study') navigate('study');
      else if (action === 'save-session') {
        const title = $('#sessionTitle').value.trim();
        const minutes = Number($('#sessionMinutes').value);
        if (!minutes || minutes < 1) { toast('勉強時間を入力してください'); return; }
        const item = { id: uid(), date: today(), subject: $('#sessionSubject').value, title, minutes, updated_at: new Date().toISOString() };
        data.sessions.push(item);
        render();
        enqueueUpsert('sessions', toRow('sessions', item, uidValue));
        commitChanges('学習時間を記録しました');
      }
      else if (action === 'delete-session') askDelete('この学習記録を削除しますか？', () => { data.sessions = data.sessions.filter(x => x.id !== id); enqueueDelete('sessions', id); });
      else if (action === 'toggle-task') {
        const t = data.tasks.find(x => x.id === id);
        if (t) {
          t.done = b.checked;
          t.updated_at = new Date().toISOString();
          render();
          enqueueUpsert('tasks', toRow('tasks', t, uidValue));
          commitChanges(null);
        }
      }
      else if (action === 'add-exam') openExam();
      else if (action === 'delete-exam') askDelete('この模試記録を削除しますか？', () => { data.exams = data.exams.filter(x => x.id !== id); enqueueDelete('exams', id); });
      else if (action === 'add-school') openSchool();
      else if (action === 'edit-school') openSchool(id);
      else if (action === 'delete-school') askDelete('この志望校を削除しますか？', () => {
        const linked = data.events.filter(x => x.sourceSchoolId === id);
        data.schools = data.schools.filter(x => x.id !== id);
        data.events = data.events.filter(x => x.sourceSchoolId !== id);
        enqueueDelete('schools', id);
        linked.forEach(ev => enqueueDelete('events', ev.id));
      });
      else if (action === 'add-weakness') openWeakness();
      else if (action === 'edit-weakness') openWeakness(id);
      else if (action === 'delete-weakness') askDelete('この弱点メモを削除しますか？', () => { data.weaknesses = data.weaknesses.filter(x => x.id !== id); enqueueDelete('weaknesses', id); });
      else if (action === 'save-exam-date') { data.examDate = $('#examDate').value; render(); enqueueSettings(); commitChanges('入試日を保存しました'); }
      else if (action === 'cal-prev') { if (calMode === 'month') cursor.setMonth(cursor.getMonth() - 1); else cursor.setDate(cursor.getDate() - (calMode === 'week' ? 7 : 1)); selectedDate = dateStr(cursor); render(); }
      else if (action === 'cal-next') { if (calMode === 'month') cursor.setMonth(cursor.getMonth() + 1); else cursor.setDate(cursor.getDate() + (calMode === 'week' ? 7 : 1)); selectedDate = dateStr(cursor); render(); }
      else if (action === 'cal-today') { cursor = new Date(); selectedDate = today(); render(); }
      else if (action === 'open-migration') openMigrationDialog();
      else if (action === 'run-migration') runMigrationFromDialog();
      else if (action === 'reverify-migration') { if (lastMigrationLegacy) verifyMigration(lastMigrationLegacy); }
      else if (action === 'dismiss-migration') dismissMigrationBanner();
      else if (action === 'sync-now') { syncNow({ manual: true }); }
      else if (action === 'logout') logout();
    });
  }

  /* ============================================================
   * Boot
   * ============================================================ */
  async function boot() {
    config = readConfig();
    bindAuthForms();
    bindGlobalControls();

    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
    if (hashParams.get('type') === 'recovery') recoveryIntent = true;
    const hashError = hashParams.get('error_description') || hashParams.get('error');

    if (!config.configured) {
      showAuth('login');
      showAuthMessage('warn', 'Supabaseが未設定です。exam-os/config.js に Supabase の Project URL と anon key を設定してください（README.md 参照）。');
      updateSyncUI();
      return;
    }

    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      showAuth('login');
      showAuthMessage('error', 'Supabase SDKを読み込めませんでした。インターネット接続を確認してページを再読み込みしてください。');
      setSyncStatus('offline');
      return;
    }

    try {
      sb = window.supabase.createClient(config.url, config.key, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
      });
    } catch (err) {
      showAuth('login');
      showAuthMessage('error', 'Supabaseの初期化に失敗しました: ' + authErrorMessage(err));
      return;
    }

    // Register the auth listener before reading the session (Supabase best practice).
    sb.auth.onAuthStateChange((event, session) => {
      // Defer async work out of the callback to avoid Supabase auth deadlocks.
      setTimeout(() => {
        try { handleAuthEvent(event, session); } catch (err) { console.error(err); }
      }, 0);
    });

    if (hashError) {
      showAuth('login');
      showAuthMessage('error', '認証リンクのエラー: ' + hashError);
    }

    // Session auto-restore (persistSession + detectSessionInUrl + getSession fallback).
    try {
      const res = await sb.auth.getSession();
      const session = res && res.data ? res.data.session : null;
      if (!initialSessionHandled) {
        initialSessionHandled = true;
        handleAuthEvent('INITIAL_SESSION', session ? { user: session.user } : null);
      }
    } catch (err) {
      if (!initialSessionHandled) {
        initialSessionHandled = true;
        handleAuthEvent('INITIAL_SESSION', null);
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
