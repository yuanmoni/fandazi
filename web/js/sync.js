/*!
 * 饭搭子 · 同步引擎（sync.js）
 * ------------------------------------------------------------
 * 策略（阶段一）：
 *   登录 / 刷新 / 窗口重新可见 / 手动点击 → 拉取云端
 *   任意本地修改 → 先写 localStorage 待上传队列 → 1.2s 防抖上传
 *   上传使用 version 乐观锁；版本不一致 → 冲突弹窗，绝不静默覆盖
 *   断网 → 保留待上传数据，指数退避重试，联网后继续
 *
 * 本文件不直接操作 DOM，UI 通过回调 onState / onConflict / onMigration 接管。
 */
(function (root) {
  'use strict';

  var core = root.FandaziCore;
  if (!core) throw new Error('FandaziCore 未加载');

  var KEYS = {
    device: 'fandazi.device.id',
    pendingPrefix: 'fandazi.cloud.pending.',
    cachePrefix: 'fandazi.cloud.cache.',
    migratedPrefix: 'fandazi.cloud.migrated.',
    backupIndex: 'fandazi.backup.index',
    backupPrefix: 'fandazi.backup.'
  };

  function createSyncEngine(options) {
    var opts = options || {};
    var app = opts.app;
    var gateway = opts.gateway || null;
    var config = opts.config || {};
    var storage = opts.storage || root.localStorage;
    var clock = opts.clock || function () { return Date.now(); };
    var onState = opts.onState || function () {};
    var onConflict = opts.onConflict || function () {};
    var onMigration = opts.onMigration || function () {};
    var onNotice = opts.onNotice || function () {};

    if (!app) throw new Error('sync engine 需要 app 适配器');

    var deviceId = (function () {
      try {
        var saved = storage.getItem(KEYS.device);
        if (saved) return saved;
        var id = core.makeDeviceId();
        storage.setItem(KEYS.device, id);
        return id;
      } catch (error) {
        return core.makeDeviceId();
      }
    })();

    var state = {
      uid: null,
      email: null,
      emailConfirmed: false,
      session: null,
      version: 0,
      lastSyncAt: null,
      status: gateway ? 'signed-out' : 'unconfigured',
      error: '',
      errorHint: '',
      online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
      inFlight: null,
      ready: false,
      conflict: null,
      migration: null
    };

    var pending = null;
    var applyTimer = null;
    var retryTimer = null;
    var retryAttempt = 0;
    var generation = 0;
    var lastSnapshotHash = '';
    var pollTimer = null;

    function now() { return Number(clock()) || Date.now(); }

    function readJSON(key, fallback) {
      try {
        return core.safeParse(storage.getItem(key), fallback);
      } catch (error) {
        return fallback;
      }
    }

    function writeJSON(key, value) {
      try {
        storage.setItem(key, JSON.stringify(value));
        return true;
      } catch (error) {
        state.error = '本机存储写入失败（可能空间已满）';
        state.errorHint = '请先导出备份并清理浏览器存储；本次修改仍在内存中，不要关闭页面。';
        emit();
        return false;
      }
    }

    function removeKey(key) {
      try { storage.removeItem(key); } catch (error) { /* ignore */ }
    }

    function pendingKey(uid) { return KEYS.pendingPrefix + uid; }
    function cacheKey(uid) { return KEYS.cachePrefix + uid; }
    function migratedKey(uid) { return KEYS.migratedPrefix + uid; }

    function scopedKey(uid, key) { return 'fandazi.u.' + uid + '.' + key; }

    function readScopedSnapshot(uid) {
      return core.normalizeSnapshot({
        dishes: readJSON(scopedKey(uid, core.LEGACY_KEYS.dishes), []),
        stats: readJSON(scopedKey(uid, core.LEGACY_KEYS.stats), {}),
        history: readJSON(scopedKey(uid, core.LEGACY_KEYS.history), [])
      });
    }

    function readLegacy() {
      return core.migrateLegacy({
        dishes: readJSON(core.LEGACY_KEYS.dishes, []),
        stats: readJSON(core.LEGACY_KEYS.stats, {}),
        history: readJSON(core.LEGACY_KEYS.history, [])
      });
    }

    function loadPending(uid) {
      var raw = readJSON(pendingKey(uid), null);
      if (!raw || !raw.data) return null;
      return {
        data: core.normalizeSnapshot(raw.data),
        baseVersion: Number(raw.baseVersion) || 0,
        dirtyAt: Number(raw.dirtyAt) || now(),
        deviceId: raw.deviceId || deviceId,
        attempts: Number(raw.attempts) || 0
      };
    }

    function savePending() {
      if (!state.uid) return;
      if (!pending) {
        removeKey(pendingKey(state.uid));
        return;
      }
      writeJSON(pendingKey(state.uid), pending);
    }

    function loadCache(uid) {
      var raw = readJSON(cacheKey(uid), null);
      if (!raw) return null;
      return {
        version: Number(raw.version) || 0,
        updatedAt: raw.updatedAt || null,
        savedAt: Number(raw.savedAt) || null,
        deviceId: raw.deviceId || null,
        hash: raw.hash || ''
      };
    }

    function saveCache(row) {
      if (!state.uid) return;
      var entry = {
        version: Number(row.version) || state.version || 0,
        updatedAt: row.updated_at || new Date(now()).toISOString(),
        savedAt: now(),
        deviceId: deviceId,
        hash: core.snapshotHash(app.getSnapshot())
      };
      writeJSON(cacheKey(state.uid), entry);
      state.lastSyncAt = entry.savedAt;
    }

    function emit() {
      onState(getInfo());
    }

    function setStatus(status, error, hint) {
      state.status = status;
      state.error = error || '';
      state.errorHint = hint || '';
      emit();
    }

    function getInfo() {
      return {
        state: state.status,
        email: state.email,
        emailConfirmed: state.emailConfirmed,
        userId: state.uid,
        version: state.version,
        lastSyncAt: state.lastSyncAt,
        pending: Boolean(pending),
        pendingDirtyAt: pending ? pending.dirtyAt : null,
        conflict: Boolean(state.conflict),
        migration: state.migration ? state.migration.counts : null,
        online: state.online,
        error: state.error,
        errorHint: state.errorHint,
        configured: Boolean(gateway)
      };
    }

    /* ------------------------------------------------------------------
     * 备份（导入、冲突、恢复前自动调用）
     * ------------------------------------------------------------------ */
    function saveBackup(snapshot, reason, meta) {
      var stamp = now();
      var id = 'b' + stamp.toString(36) + Math.random().toString(36).slice(2, 5);
      var normalized = core.normalizeSnapshot(snapshot);
      var entry = {
        id: id,
        at: stamp,
        reason: reason || 'manual',
        counts: core.snapshotCounts(normalized),
        userId: (meta && meta.userId) || state.uid || null,
        email: (meta && meta.email) || state.email || null,
        snapshot: normalized
      };

      var index = readJSON(KEYS.backupIndex, []);
      if (!Array.isArray(index)) index = [];
      index.unshift({
        id: entry.id,
        at: entry.at,
        reason: entry.reason,
        counts: entry.counts,
        userId: entry.userId
      });

      var MAX_BACKUPS = 5;
      while (index.length > MAX_BACKUPS) {
        var removed = index.pop();
        removeKey(KEYS.backupPrefix + removed.id);
      }

      // 配额不足时，先删最旧的再重试一次
      if (!writeJSON(KEYS.backupPrefix + entry.id, entry)) {
        if (index.length > 1) {
          var oldest = index.pop();
          removeKey(KEYS.backupPrefix + oldest.id);
          if (!writeJSON(KEYS.backupPrefix + entry.id, entry)) return null;
        } else {
          return null;
        }
      }
      writeJSON(KEYS.backupIndex, index);
      return { id: entry.id, at: entry.at, reason: entry.reason, counts: entry.counts };
    }

    function listBackups() {
      var index = readJSON(KEYS.backupIndex, []);
      return Array.isArray(index) ? index : [];
    }

    function getBackup(id) {
      return readJSON(KEYS.backupPrefix + id, null);
    }

    function restoreBackup(id) {
      var entry = getBackup(id);
      if (!entry || !entry.snapshot) return { ok: false, error: '备份不存在或已损坏' };
      saveBackup(app.getSnapshot(), 'before-restore', { userId: state.uid });
      applyLocalSnapshot(entry.snapshot, { upload: Boolean(state.uid) });
      return { ok: true, counts: core.snapshotCounts(entry.snapshot) };
    }

    /* ------------------------------------------------------------------
     * 上传队列
     * ------------------------------------------------------------------ */
    function preparePending(force) {
      if (!state.uid) return false;
      var snapshot = core.normalizeSnapshot(app.getSnapshot());
      var hash = core.snapshotHash(snapshot);
      if (!force && hash === lastSnapshotHash) return false;

      var baseVersion = state.version;
      if (pending && pending.baseVersion > 0) baseVersion = pending.baseVersion;

      pending = {
        data: snapshot,
        baseVersion: baseVersion,
        dirtyAt: now(),
        deviceId: deviceId,
        attempts: 0
      };
      savePending();
      setStatus(pending.baseVersion > 0 ? 'pending' : 'pending', '', '');
      schedulePush(1200);
      return true;
    }

    function onLocalChange() {
      if (!state.uid) {
        if (state.status !== 'guest') {
          state.status = state.configured === false ? 'unconfigured' : 'signed-out';
          emit();
        }
        return;
      }
      if (state.conflict) {
        // 冲突未解决时，继续把新修改并入待上传快照，但不覆盖云端
        var snap = core.normalizeSnapshot(app.getSnapshot());
        pending = {
          data: snap,
          baseVersion: pending ? pending.baseVersion : state.version,
          dirtyAt: now(),
          deviceId: deviceId,
          attempts: pending ? pending.attempts : 0
        };
        savePending();
        setStatus('conflict');
        return;
      }
      preparePending(false);
    }

    function schedulePush(delay) {
      if (applyTimer) clearTimeout(applyTimer);
      applyTimer = setTimeout(function () {
        applyTimer = null;
        pushPending().catch(function (error) {
          handlePushFailure(error);
        });
      }, Math.max(0, Number(delay) || 0));
    }

    function scheduleRetry() {
      if (retryTimer) clearTimeout(retryTimer);
      var delay = core.nextRetryDelay(retryAttempt);
      retryAttempt += 1;
      retryTimer = setTimeout(function () {
        retryTimer = null;
        if (state.uid) {
          if (pending) {
            pushPending().catch(handlePushFailure);
          } else if (state.status === 'offline') {
            pullRemote(false).catch(function () { scheduleRetry(); });
          }
        }
      }, delay);
    }

    function handlePushFailure(error) {
      var classified = error && error.kind ? error : root.FandaziCloud.classifyError(error);
      if (classified.kind === 'network') {
        setStatus('offline', '网络异常，修改已保存在本机', '联网后会自动重试，也可以点“重试”。');
        scheduleRetry();
        return;
      }
      if (classified.kind === 'auth') {
        setStatus('error', '登录状态已失效', '请退出后重新登录，待同步修改仍保留在本机。');
        return;
      }
      if (classified.kind === 'conflict') {
        raiseConflict(state.conflict ? state.conflict.cloudRow : null, pending);
        return;
      }
      setStatus('error', classified.hint || '同步失败', '修改已保存在本机，可点击重试。');
      scheduleRetry();
    }

    async function pushPending() {
      if (!state.uid || !gateway) return false;
      if (!pending) return false;
      if (state.inFlight === 'push') return false;
      if (state.conflict) return false;
      var owner = state.uid;

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        state.online = false;
        setStatus('offline', '当前处于离线状态', '修改已保存在本机，联网后自动上传。');
        scheduleRetry();
        return false;
      }

      if (pending.baseVersion < 1) {
        // 云端还没有行，先走初始化
        await initializeFromPending();
        return true;
      }

      state.inFlight = 'push';
      state.online = true;
      setStatus('syncing');

      var pushing = pending;
      var pushingHash = core.snapshotHash(pushing.data);

      try {
        var row = await gateway.updateRow(owner, pushing.data, pushing.baseVersion, deviceId);
        if (state.uid !== owner) {
          // 上传期间用户退出/切换账号：云端已成功，清掉该账号残留队列即可
          if (row) removeKey(pendingKey(owner));
          return false;
        }
        if (!row) {
          var latest = await gateway.fetchRow(owner);
          if (state.uid !== owner) return false;
          if (!latest) {
            // 行被删除：重新初始化
            pending.baseVersion = 0;
            savePending();
            state.inFlight = null;
            await initializeFromPending();
            return true;
          }
          state.inFlight = null;
          if (Number(latest.version) === Number(pushing.baseVersion)) {
            // 极端竞态：版本没变但更新没命中，重试一次
            return pushPending();
          }
          raiseConflict(latest, pending);
          return false;
        }

        state.version = Number(row.version);
        state.lastSyncAt = now();
        lastSnapshotHash = pushingHash;
        retryAttempt = 0;
        saveCache(row);

        if (pending && core.snapshotHash(pending.data) === pushingHash) {
          pending = null;
          savePending();
          setStatus('synced');
        } else if (pending) {
          // 上传期间又产生了新修改：以新版本为基线继续上传
          pending.baseVersion = state.version;
          savePending();
          setStatus('pending');
          schedulePush(300);
        } else {
          setStatus('synced');
        }
        return true;
      } catch (error) {
        state.inFlight = null;
        if (state.uid !== owner) return false;
        if (error && error.kind === 'conflict') {
          var row2 = await gateway.fetchRow(state.uid);
          raiseConflict(row2, pending);
          return false;
        }
        throw error;
      } finally {
        if (state.inFlight === 'push') state.inFlight = null;
      }
    }

    async function initializeFromPending() {
      var owner = state.uid;
      var snapshot = pending ? pending.data : core.normalizeSnapshot(app.getSnapshot());
      state.inFlight = 'init';
      setStatus('syncing');
      try {
        var row = await gateway.createRow(owner, snapshot, deviceId);
        if (state.uid !== owner) {
          if (row) removeKey(pendingKey(owner));
          return false;
        }
        if (!row) {
          row = await gateway.fetchRow(owner);
          if (state.uid !== owner) return false;
        }
        if (!row) throw new Error('云端初始化失败：没有返回数据行');
        state.version = Number(row.version) || 1;
        state.lastSyncAt = now();
        app.applySnapshot(snapshot);
        lastSnapshotHash = core.snapshotHash(snapshot);
        pending = null;
        savePending();
        saveCache(row);
        retryAttempt = 0;
        setStatus('synced');
        return row;
      } catch (error) {
        if (error && error.kind === 'conflict') {
          var existing = await gateway.fetchRow(owner);
          if (state.uid !== owner) return false;
          if (existing) {
            state.version = Number(existing.version);
            // 已有行：按冲突逻辑处理，绝不覆盖
            raiseConflict(existing, pending);
            return existing;
          }
        }
        throw error;
      } finally {
        if (state.inFlight === 'init') state.inFlight = null;
      }
    }

    /* ------------------------------------------------------------------
     * 拉取
     * ------------------------------------------------------------------ */
    async function pullRemote(manual) {
      if (!state.uid || !gateway) return false;
      if (state.inFlight) return false;
      if (state.conflict) {
        if (manual) onConflict(state.conflict);
        return false;
      }
      var owner = state.uid;

      // 本地有尚未进入队列的修改（防抖窗口内）：先转成 pending，避免被云端覆盖
      if (!pending && lastSnapshotHash &&
        core.snapshotHash(app.getSnapshot()) !== lastSnapshotHash) {
        preparePending(true);
        return false;
      }

      state.inFlight = 'pull';
      if (manual) setStatus('syncing');

      try {
        var row = await gateway.fetchRow(owner);
        state.inFlight = null;
        if (state.uid !== owner) return false;

        if (!row) {
          if (pending) {
            await initializeFromPending();
          } else {
            var local = readScopedSnapshot(state.uid);
            if (!core.isSnapshotEmpty(local)) {
              pending = { data: local, baseVersion: 0, dirtyAt: now(), deviceId: deviceId, attempts: 0 };
              savePending();
              await initializeFromPending();
            } else {
              await initializeEmpty();
            }
          }
          return true;
        }

        // 拉取期间用户又改了数据：不覆盖本地，转为待上传/冲突
        if (pending && core.snapshotHash(pending.data) !== lastSnapshotHash) {
          if (Number(pending.baseVersion) === Number(row.version)) {
            schedulePush(200);
            return false;
          }
          raiseConflict(row, pending);
          return false;
        }

        state.version = Number(row.version);
        state.lastSyncAt = now();
        app.applySnapshot(core.normalizeSnapshot(row.data));
        lastSnapshotHash = core.snapshotHash(row.data);
        saveCache(row);
        retryAttempt = 0;
        setStatus('synced');
        return true;
      } catch (error) {
        state.inFlight = null;
        var classified = error && error.kind ? error : root.FandaziCloud.classifyError(error);
        if (state.uid !== owner) return false;
        if (classified.kind === 'network') {
          setStatus('offline', '暂时连不上云端', '正在显示本机缓存，联网后自动重试。');
          scheduleRetry();
          return false;
        }
        setStatus('error', classified.hint || classified.message || '读取云端失败');
        return false;
      }
    }

    async function initializeEmpty() {
      var owner = state.uid;
      state.inFlight = 'init';
      setStatus('syncing');
      var empty = core.normalizeSnapshot({ dishes: [], stats: {}, history: [] });
      try {
        var row = await gateway.createRow(owner, empty, deviceId);
        if (state.uid !== owner) return false;
        state.version = Number((row && row.version) || 1);
        state.lastSyncAt = now();
        pending = null;
        savePending();
        app.applySnapshot(empty);
        lastSnapshotHash = core.snapshotHash(empty);
        saveCache(row || { version: 1, updated_at: new Date(now()).toISOString() });
        setStatus('synced');
      } finally {
        if (state.inFlight === 'init') state.inFlight = null;
      }
    }

    /* ------------------------------------------------------------------
     * 登录 / 会话
     * ------------------------------------------------------------------ */
    async function attachSession(session) {
      if (!session || !session.user) {
        detach('signed-out');
        return;
      }
      if (!gateway && config.isConfigured && config.isConfigured()) {
        setStatus('error', 'Supabase 客户端未初始化', '请刷新页面；若仍失败，检查 vendor/supabase.js 是否加载。');
        return;
      }

      var uid = session.user.id;
      var sameUser = state.uid === uid && state.ready;
      state.session = session;
      state.email = session.user.email || '';
      state.emailConfirmed = Boolean(session.user.email_confirmed_at || session.user.confirmed_at);
      if (sameUser) {
        emit();
        return;
      }

      generation += 1;
      var myGeneration = generation;
      state.uid = uid;
      state.ready = true;
      state.conflict = null;
      state.migration = null;
      state.error = '';
      state.errorHint = '';
      state.status = 'syncing';

      app.setScope(uid);
      app.reloadFromStore();

      pending = loadPending(uid);
      var cache = loadCache(uid);
      state.version = cache ? Number(cache.version) || 0 : 0;
      state.lastSyncAt = cache ? cache.savedAt : null;
      lastSnapshotHash = core.snapshotHash(app.getSnapshot());

      emit();

      try {
        var row = await gateway.fetchRow(uid);
        if (myGeneration !== generation) return;

        if (!row) {
          var legacy = readLegacy();
          var migrated = Boolean(readJSON(migratedKey(uid), false));
          var decision = core.decideLoginSync({
            cloud: null,
            pending: pending,
            legacy: { hasData: legacy.hadData, migrated: migrated, counts: legacy.counts },
            scopedLocal: readScopedSnapshot(uid)
          });

          if (decision.action === 'prompt-migration') {
            state.migration = legacy;
            setStatus('migration');
            onMigration({
              counts: legacy.counts,
              snapshot: legacy.snapshot,
              email: state.email
            });
            return;
          }
          if (decision.action === 'create-from-pending') {
            await initializeFromPending();
            return;
          }
          if (decision.action === 'create-from-local') {
            var local = readScopedSnapshot(uid);
            pending = { data: local, baseVersion: 0, dirtyAt: now(), deviceId: deviceId, attempts: 0 };
            savePending();
            await initializeFromPending();
            return;
          }
          await initializeEmpty();
          return;
        }

        state.version = Number(row.version);
        var loginDecision = core.decideLoginSync({
          cloud: row,
          pending: pending,
          legacy: { hasData: false, migrated: true },
          scopedLocal: null
        });

        if (loginDecision.action === 'conflict') {
          raiseConflict(row, pending);
          return;
        }
        if (loginDecision.action === 'push-pending') {
          await pushPending();
          return;
        }

        // 默认：云端优先。本机没有 pending 时，分命名空间里的旧缓存只作为离线展示，
        // 登录成功后以云端为准；若确实存在未上传修改，onLocalChange 会先生成 pending。
        app.applySnapshot(core.normalizeSnapshot(row.data));
        lastSnapshotHash = core.snapshotHash(row.data);
        saveCache(row);
        retryAttempt = 0;
        setStatus('synced');
      } catch (error) {
        if (myGeneration !== generation) return;
        var classified = error && error.kind ? error : root.FandaziCloud.classifyError(error);
        if (classified.kind === 'network') {
          setStatus('offline', '暂时连不上云端', '已显示本机缓存，联网后自动重试。');
          scheduleRetry();
        } else if (classified.kind === 'missing-table') {
          setStatus('error', '云端数据表不存在', classified.hint);
        } else if (classified.kind === 'permission') {
          setStatus('error', '数据库权限不足', classified.hint);
        } else if (classified.kind === 'auth') {
          setStatus('error', '登录已失效', '请重新登录。');
        } else {
          setStatus('error', classified.hint || classified.message || '同步失败');
        }
      }
    }

    function detach(status) {
      generation += 1;
      state.uid = null;
      state.email = null;
      state.emailConfirmed = false;
      state.session = null;
      state.ready = false;
      state.version = 0;
      state.lastSyncAt = null;
      state.conflict = null;
      state.migration = null;
      state.error = '';
      state.inFlight = null;
      pending = null;
      lastSnapshotHash = '';
      if (applyTimer) { clearTimeout(applyTimer); applyTimer = null; }
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      retryAttempt = 0;
      app.setScope('');
      app.reloadFromStore();
      state.status = status || (gateway ? 'signed-out' : 'unconfigured');
      emit();
    }

    /* ------------------------------------------------------------------
     * 冲突
     * ------------------------------------------------------------------ */
    function raiseConflict(cloudRow, localPending) {
      if (!cloudRow) {
        setStatus('error', '云端数据发生异常', '请稍后重试。');
        return;
      }
      state.conflict = {
        cloudRow: cloudRow,
        pending: localPending || pending,
        detectedAt: now()
      };
      setStatus('conflict');
      onConflict({
        cloudVersion: Number(cloudRow.version),
        cloudUpdatedAt: cloudRow.updated_at,
        cloudDevice: cloudRow.device_id,
        cloudCounts: core.snapshotCounts(cloudRow.data),
        localCounts: core.snapshotCounts(localPending ? localPending.data : app.getSnapshot()),
        localVersion: localPending ? localPending.baseVersion : state.version
      });
    }

    async function resolveConflict(choice) {
      if (!state.conflict) return { ok: false, error: '当前没有冲突' };
      var conflict = state.conflict;

      if (choice === 'cloud') {
        saveBackup(conflict.pending ? conflict.pending.data : app.getSnapshot(), 'conflict-local', { userId: state.uid });
        pending = null;
        savePending();
        state.conflict = null;
        state.version = Number(conflict.cloudRow.version);
        state.lastSyncAt = now();
        app.applySnapshot(core.normalizeSnapshot(conflict.cloudRow.data));
        lastSnapshotHash = core.snapshotHash(conflict.cloudRow.data);
        saveCache(conflict.cloudRow);
        retryAttempt = 0;
        setStatus('synced');
        onNotice({ type: 'info', message: '已使用云端数据；本机未同步修改已备份到“本机备份”。' });
        return { ok: true };
      }

      if (choice === 'local') {
        saveBackup(conflict.cloudRow.data, 'conflict-cloud', { userId: state.uid });
        var localData = core.normalizeSnapshot(conflict.pending ? conflict.pending.data : app.getSnapshot());
        state.conflict = null;
        pending = {
          data: localData,
          baseVersion: Number(conflict.cloudRow.version),
          dirtyAt: now(),
          deviceId: deviceId,
          attempts: 0
        };
        savePending();
        setStatus('pending');
        try {
          await pushPending();
          return { ok: true };
        } catch (error) {
          handlePushFailure(error);
          return { ok: false, error: state.error || '上传失败' };
        }
      }

      // later
      setStatus('conflict');
      return { ok: true };
    }

    function resolveMigration(choice) {
      if (!state.migration || !state.uid) return Promise.resolve({ ok: false, error: '没有待迁移的数据' });
      var migration = state.migration;

      if (choice === 'import') {
        saveBackup(migration.snapshot, 'before-migration', { userId: state.uid });
        pending = { data: migration.snapshot, baseVersion: 0, dirtyAt: now(), deviceId: deviceId, attempts: 0 };
        state.migration = null;
        savePending();
        writeJSON(migratedKey(state.uid), true);
        return initializeFromPending()
          .then(function () {
            app.applySnapshot(migration.snapshot);
            lastSnapshotHash = core.snapshotHash(migration.snapshot);
            onNotice({ type: 'success', message: '旧数据已导入云端（菜品 ' + migration.counts.dishes + ' 道，记录 ' + migration.counts.records + ' 条）。' });
            return { ok: true };
          })
          .catch(function (error) {
            handlePushFailure(error);
            return { ok: false, error: state.error || '导入失败，旧数据仍保留在本机' };
          });
      }

      if (choice === 'skip') {
        var scoped = readScopedSnapshot(state.uid);
        pending = { data: scoped, baseVersion: 0, dirtyAt: now(), deviceId: deviceId, attempts: 0 };
        state.migration = null;
        writeJSON(migratedKey(state.uid), true);
        savePending();
        return initializeFromPending()
          .then(function () {
            onNotice({ type: 'info', message: '已从空白云端开始；本机旧数据仍保留，可在账号面板随时上传。' });
            return { ok: true };
          })
          .catch(function (error) {
            handlePushFailure(error);
            return { ok: false, error: state.error || '初始化失败' };
          });
      }

      // later：保持登录与提示，不创建云端行
      setStatus('migration');
      return Promise.resolve({ ok: true });
    }

    /* ------------------------------------------------------------------
     * 导入 / 手动上传
     * ------------------------------------------------------------------ */
    function applyLocalSnapshot(snapshot, options) {
      var normalized = core.normalizeSnapshot(snapshot);
      app.applySnapshot(normalized);
      lastSnapshotHash = core.snapshotHash(normalized);

      if (!state.uid) {
        setStatus(gateway ? 'signed-out' : 'unconfigured');
        return { ok: true, uploaded: false };
      }
      if (options && options.upload === false) {
        setStatus(state.status === 'conflict' ? 'conflict' : 'synced');
        return { ok: true, uploaded: false };
      }

      pending = {
        data: normalized,
        baseVersion: state.conflict ? Number(state.conflict.cloudRow.version) : state.version,
        dirtyAt: now(),
        deviceId: deviceId,
        attempts: 0
      };
      state.conflict = null;
      savePending();
      setStatus('pending');
      schedulePush(200);
      return { ok: true, uploaded: true };
    }

    function uploadLegacySnapshot() {
      var legacy = readLegacy();
      if (!legacy.hadData) return Promise.resolve({ ok: false, error: '本机没有可上传的旧数据' });
      return resolveUpload(legacy.snapshot);
    }

    function resolveUpload(snapshot) {
      if (!state.uid) return Promise.resolve({ ok: false, error: '请先登录' });
      saveBackup(app.getSnapshot(), 'before-upload-local', { userId: state.uid });
      pending = {
        data: core.normalizeSnapshot(snapshot),
        baseVersion: state.version,
        dirtyAt: now(),
        deviceId: deviceId,
        attempts: 0
      };
      state.conflict = null;
      savePending();
      setStatus('pending');
      return pushPending()
        .then(function () { return { ok: true }; })
        .catch(function (error) {
          handlePushFailure(error);
          return { ok: false, error: state.error || '上传失败' };
        });
    }

    function syncNow() {
      if (!state.uid) return Promise.resolve({ ok: false, error: '未登录' });
      if (state.conflict) {
        onConflict(state.conflict);
        return Promise.resolve({ ok: false, error: '存在待处理的冲突' });
      }
      if (pending) {
        return pushPending().then(function () { return { ok: true }; }).catch(function (error) {
          handlePushFailure(error);
          return { ok: false, error: state.error };
        });
      }
      return pullRemote(true).then(function (ok) { return { ok: ok }; });
    }

    function maybePullOnFocus() {
      if (!state.uid || !gateway) return;
      if (pending || state.conflict || state.inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      pullRemote(false).catch(function () { /* 静默 */ });
    }

    function setOnline(value) {
      state.online = Boolean(value);
      if (state.online && state.uid) {
        if (pending) {
          pushPending().catch(handlePushFailure);
        } else if (state.status === 'offline') {
          pullRemote(false).catch(function () {});
        }
      } else if (!state.online) {
        setStatus('offline', '当前处于离线状态', '修改会保存在本机，联网后自动同步。');
      }
      emit();
    }

    function startPolling() {
      var interval = Number(config.pollIntervalMs) || 0;
      if (interval > 0 && !pollTimer) {
        pollTimer = setInterval(function () { maybePullOnFocus(); }, interval);
      }
    }

    function destroy() {
      if (applyTimer) clearTimeout(applyTimer);
      if (retryTimer) clearTimeout(retryTimer);
      if (pollTimer) clearInterval(pollTimer);
      applyTimer = null;
      retryTimer = null;
      pollTimer = null;
    }

    return {
      deviceId: deviceId,
      attachSession: attachSession,
      detach: detach,
      onLocalChange: onLocalChange,
      syncNow: syncNow,
      pull: pullRemote,
      maybePullOnFocus: maybePullOnFocus,
      resolveConflict: resolveConflict,
      resolveMigration: resolveMigration,
      applyLocalSnapshot: applyLocalSnapshot,
      uploadLegacySnapshot: uploadLegacySnapshot,
      restoreBackup: restoreBackup,
      saveBackup: saveBackup,
      listBackups: listBackups,
      getBackup: getBackup,
      getInfo: getInfo,
      readLegacy: readLegacy,
      readScopedSnapshot: readScopedSnapshot,
      setOnline: setOnline,
      startPolling: startPolling,
      destroy: destroy,
      scopedKey: scopedKey
    };
  }

  root.FandaziSync = { createSyncEngine: createSyncEngine, KEYS: KEYS };
})(window);
