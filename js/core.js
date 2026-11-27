/*!
 * 饭搭子 · 核心纯函数层（core.js）
 * ------------------------------------------------------------
 * 不依赖 DOM / Supabase / localStorage，浏览器与 Node 测试共用。
 * 负责：数据规范化、快照校验、导入导出、冲突决策、重试策略。
 * 业务规则（营养估算、随机、统计口径）不在这里，仍在原 index.html 中。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FandaziCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SCHEMA_VERSION = 1;
  const MAX_DISHES = 60;
  const MAX_RECORDS = 500;
  const NAME_LIMIT = 16;
  const APP_TAG = 'fandazi';

  const CATEGORY_IDS = [
    'rice', 'noodle', 'hotpot', 'soup', 'snack',
    'wok', 'cold', 'breakfast', 'light', 'other'
  ];
  const KINDS = ['staple', 'meat', 'veg', 'soup', 'breakfast', 'other'];

  // 与 index.html 完全一致的分类关键词与猜测顺序
  const CATEGORY_KEYS = {
    rice: ['饭', '盖浇', '便当', '套餐', '煲仔'],
    noodle: ['面', '粉', '米线', '馄饨', '抄手', '意面'],
    hotpot: ['麻辣烫', '冒菜', '火锅', '香锅', '干锅', '串串', '麻辣拌'],
    soup: ['汤', '粥', '羹', '砂锅', '煲', '炖'],
    snack: ['包', '饼', '馒头', '花卷', '饺', '烧麦', '煎饼', '油条', '小吃'],
    wok: ['炒', '家常', '铁板', '干煸', '红烧', '卤', '鸡丁', '肉丝', '鱼香', '宫保'],
    cold: ['凉拌', '凉菜'],
    breakfast: [],
    light: ['沙拉', '轻食', '三明治', '水果', '酸奶', '杂粮'],
    other: []
  };
  const GUESS_ORDER = ['light', 'rice', 'noodle', 'hotpot', 'soup', 'snack', 'cold', 'wok'];

  function guessCategory(name) {
    const text = String(name || '');
    for (let i = 0; i < GUESS_ORDER.length; i += 1) {
      const id = GUESS_ORDER[i];
      const hit = (CATEGORY_KEYS[id] || []).some(function (key) {
        return text.indexOf(key) !== -1;
      });
      if (hit) return id;
    }
    return 'other';
  }

  const LEGACY_KEYS = {
    dishes: 'fandazi.dishes.v1',
    stats: 'fandazi.stats.v1',
    history: 'fandazi.history.v1'
  };

  const RETRY_DELAYS = [3000, 8000, 20000, 45000, 90000, 180000];

  function pad2(num) {
    return String(num).padStart(2, '0');
  }

  function dayKeyFromDate(date) {
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
  }

  function dayKey(ts) {
    const date = ts === undefined ? new Date() : new Date(Number(ts) || Date.now());
    return dayKeyFromDate(date);
  }

  function clone(value) {
    if (value === undefined) return undefined;
    return JSON.parse(JSON.stringify(value));
  }

  function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function clampInt(value, min, max) {
    const num = Math.floor(Number(value));
    if (!Number.isFinite(num)) return min;
    return Math.min(max, Math.max(min, num));
  }

  function makeLocalId(prefix) {
    return (prefix || 'x') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function makeDeviceId() {
    if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') {
      return 'web-' + crypto.randomUUID();
    }
    return 'web-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function isUuid(value) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value || ''));
  }

  function safeParse(raw, fallback) {
    if (raw === null || raw === undefined || raw === '') return fallback;
    if (typeof raw !== 'string') return raw;
    try {
      return JSON.parse(raw);
    } catch (error) {
      return fallback;
    }
  }

  /* ------------------------------------------------------------------
   * 规范化：与 index.html 现有 normalize* 保持完全一致的口径。
   * 任何“清洗”都只发生在读取/导入时，绝不改动统计规则。
   * ------------------------------------------------------------------ */

  function normalizeDishes(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const result = [];

    raw.forEach(function (item) {
      if (!item || typeof item !== 'object') return;
      const name = String(item.name || '').trim().slice(0, NAME_LIMIT);
      if (!name || seen.has(name)) return;
      seen.add(name);

      const priceNumber = Number(item.price);
      const price = item.price === null || item.price === undefined || item.price === ''
        ? null
        : (Number.isFinite(priceNumber) && priceNumber >= 0
          ? Math.round(priceNumber * 10) / 10
          : null);

      result.push({
        id: typeof item.id === 'string' && item.id ? item.id : makeLocalId('d'),
        name: name,
        price: price,
        category: CATEGORY_IDS.indexOf(item.category) !== -1 ? item.category : guessCategory(name),
        kind: KINDS.indexOf(item.kind) !== -1 ? item.kind : null
      });
    });

    return result.slice(0, MAX_DISHES);
  }

  function normalizeStats(raw, today) {
    const day = today || dayKey();
    const result = {};
    if (!isPlainObject(raw)) return result;

    Object.keys(raw).forEach(function (key) {
      const item = raw[key];
      if (!item || typeof item !== 'object') return;
      const isToday = item.day === day;
      result[key] = {
        total: clampInt(item.total, 0, 9999),
        today: isToday ? clampInt(item.today, 0, 9999) : 0,
        day: day
      };
    });

    return result;
  }

  function normalizeHistory(raw) {
    if (!Array.isArray(raw)) return [];
    const result = [];

    raw.forEach(function (record) {
      if (!record || typeof record !== 'object') return;
      if (!Array.isArray(record.items) || record.items.length === 0) return;

      const at = Number(record.at);
      if (!Number.isFinite(at) || at <= 0) return;

      const items = record.items
        .filter(function (item) { return item && typeof item.name === 'string' && item.name; })
        .map(function (item) {
          return {
            name: String(item.name).slice(0, NAME_LIMIT),
            kind: KINDS.indexOf(item.kind) !== -1 ? item.kind : 'other',
            category: CATEGORY_IDS.indexOf(item.category) !== -1 ? item.category : 'other',
            protein: clampInt(item.protein, 0, 999),
            fat: clampInt(item.fat, 0, 999),
            carbs: clampInt(item.carbs, 0, 999)
          };
        });

      if (items.length === 0) return;

      const date = new Date(at);
      result.push({
        id: typeof record.id === 'string' && record.id ? record.id : 'r' + at.toString(36),
        at: at,
        day: dayKeyFromDate(date),
        time: pad2(date.getHours()) + ':' + pad2(date.getMinutes()),
        hour: date.getHours(),
        source: record.source === 'combo' ? 'combo' : 'single',
        items: items
      });
    });

    result.sort(function (a, b) { return b.at - a.at; });
    return result.slice(0, MAX_RECORDS);
  }

  function normalizeSettings(raw) {
    const source = isPlainObject(raw) ? raw : {};
    const view = ['day', 'week', 'month', 'year'].indexOf(source.historyView) !== -1
      ? source.historyView
      : 'day';
    return { historyView: view };
  }

  function normalizeSnapshot(raw, options) {
    const source = isPlainObject(raw) ? raw : {};
    const today = options && options.today ? options.today : dayKey();
    return {
      schema: SCHEMA_VERSION,
      dishes: normalizeDishes(source.dishes),
      stats: normalizeStats(source.stats, today),
      history: normalizeHistory(source.history),
      settings: normalizeSettings(source.settings)
    };
  }

  function isSnapshotEmpty(snapshot) {
    const snap = normalizeSnapshot(snapshot);
    return snap.dishes.length === 0 &&
      snap.history.length === 0 &&
      Object.keys(snap.stats).length === 0;
  }

  function snapshotCounts(snapshot) {
    const snap = normalizeSnapshot(snapshot);
    const historyIds = new Set();
    let picks = 0;
    let itemCount = 0;
    snap.history.forEach(function (record) {
      historyIds.add(record.id);
      itemCount += record.items.length;
    });
    Object.keys(snap.stats).forEach(function (key) {
      picks += Number(snap.stats[key].total) || 0;
    });
    return {
      dishes: snap.dishes.length,
      records: snap.history.length,
      uniqueRecordIds: historyIds.size,
      statsKeys: Object.keys(snap.stats).length,
      picks: picks,
      items: itemCount,
      days: new Set(snap.history.map(function (record) { return record.day; })).size
    };
  }

  /* ------------------------------------------------------------------
   * 规范化 JSON：用于快照相等判断与哈希
   * ------------------------------------------------------------------ */
  function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (isPlainObject(value)) {
      const out = {};
      Object.keys(value).sort().forEach(function (key) {
        out[key] = canonicalize(value[key]);
      });
      return out;
    }
    return value;
  }

  function canonicalJson(value) {
    return JSON.stringify(canonicalize(value));
  }

  function snapshotsEqual(a, b) {
    return canonicalJson(normalizeSnapshot(a)) === canonicalJson(normalizeSnapshot(b));
  }

  function hashString(text) {
    let hash = 2166136261;
    const str = String(text);
    for (let i = 0; i < str.length; i += 1) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function snapshotHash(snapshot) {
    return hashString(canonicalJson(normalizeSnapshot(snapshot)));
  }

  /* ------------------------------------------------------------------
   * 导出 / 导入
   * ------------------------------------------------------------------ */

  function buildExport(snapshot, meta) {
    const snap = normalizeSnapshot(snapshot);
    const info = meta || {};
    return {
      app: APP_TAG,
      kind: 'fandazi-backup',
      schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      source: {
        userId: info.userId || null,
        userEmail: info.userEmail || null,
        cloudVersion: info.cloudVersion === null || info.cloudVersion === undefined ? null : Number(info.cloudVersion),
        lastSyncedAt: info.lastSyncedAt || null,
        origin: info.origin || null,
        deviceId: info.deviceId || null
      },
      counts: snapshotCounts(snap),
      data: snap
    };
  }

  function looksLikeSnapshot(value) {
    return isPlainObject(value) && (
      Array.isArray(value.dishes) ||
      Array.isArray(value.history) ||
      isPlainObject(value.stats)
    );
  }

  function hasSnapshotKeys(value) {
    return isPlainObject(value) && (
      Object.prototype.hasOwnProperty.call(value, 'dishes') ||
      Object.prototype.hasOwnProperty.call(value, 'history') ||
      Object.prototype.hasOwnProperty.call(value, 'stats')
    );
  }

  /**
   * 校验任意备份对象，返回 {ok, errors, snapshot, meta, counts, warnings}
   * 兼容三种输入：
   * 1) 本工具导出的 {app, kind, data:{...}}
   * 2) 裸快照 {dishes, stats, history}
   * 3) 旧版三键对象 {dishes, stats, history}
   */
  function validateBackup(payload) {
    const errors = [];
    const warnings = [];
    let root = payload;
    let meta = {};

    if (typeof payload === 'string') {
      try {
        root = JSON.parse(payload);
      } catch (error) {
        return { ok: false, errors: ['不是合法的 JSON 文本'], warnings: [], snapshot: null, meta: {}, counts: null };
      }
    }

    if (!isPlainObject(root)) {
      return { ok: false, errors: ['文件内容不是 JSON 对象'], warnings: [], snapshot: null, meta: {}, counts: null };
    }

    let data = root;
    if (isPlainObject(root.data) && looksLikeSnapshot(root.data)) {
      data = root.data;
      meta = {
        app: root.app || null,
        kind: root.kind || null,
        schemaVersion: root.schemaVersion === undefined ? null : Number(root.schemaVersion),
        exportedAt: root.exportedAt || null,
        source: isPlainObject(root.source) ? root.source : {},
        counts: isPlainObject(root.counts) ? root.counts : null
      };
    } else if (isPlainObject(root.data) && hasSnapshotKeys(root.data)) {
      data = root.data;
      meta = {
        app: root.app || null,
        kind: root.kind || null,
        schemaVersion: root.schemaVersion === undefined ? null : Number(root.schemaVersion),
        exportedAt: root.exportedAt || null,
        source: isPlainObject(root.source) ? root.source : {},
        counts: isPlainObject(root.counts) ? root.counts : null
      };
    } else if (hasSnapshotKeys(root)) {
      meta = { app: null, kind: 'raw-snapshot', schemaVersion: root.schema === undefined ? null : Number(root.schema) };
    } else {
      return { ok: false, errors: ['找不到 dishes / stats / history 数据'], warnings: [], snapshot: null, meta: {}, counts: null };
    }

    const declaredSchema = Number(data.schema === undefined ? meta.schemaVersion : data.schema);
    if (Number.isFinite(declaredSchema) && declaredSchema > SCHEMA_VERSION) {
      errors.push('备份版本 ' + declaredSchema + ' 高于当前程序支持的 ' + SCHEMA_VERSION + '，请先升级程序');
    }

    if (data.dishes !== undefined && !Array.isArray(data.dishes)) errors.push('dishes 必须是数组');
    if (data.history !== undefined && !Array.isArray(data.history)) errors.push('history 必须是数组');
    if (data.stats !== undefined && !isPlainObject(data.stats)) errors.push('stats 必须是对象');
    if (data.settings !== undefined && !isPlainObject(data.settings)) warnings.push('settings 不是对象，已忽略');

    if (errors.length > 0) {
      return { ok: false, errors, warnings, snapshot: null, meta, counts: null };
    }

    const snapshot = normalizeSnapshot(data);
    const counts = snapshotCounts(snapshot);

    const rawDishCount = Array.isArray(data.dishes) ? data.dishes.length : 0;
    const rawRecordCount = Array.isArray(data.history) ? data.history.length : 0;
    if (rawDishCount > 0 && counts.dishes === 0) errors.push('菜品数据全部无效');
    if (rawRecordCount > 0 && counts.records === 0) errors.push('历史记录全部无效');

    if (declaredSchema === 0 && !data.schema) {
      warnings.push('备份没有版本号，按当前版本 1 处理');
    }
    if (rawDishCount !== counts.dishes) {
      warnings.push('菜品原始 ' + rawDishCount + ' 条，清洗后 ' + counts.dishes + ' 条（重复名或无效项）');
    }
    if (rawRecordCount !== counts.records) {
      warnings.push('记录原始 ' + rawRecordCount + ' 条，清洗后 ' + counts.records + ' 条（无效或超出上限）');
    }
    if (counts.dishes === 0 && counts.records === 0 && counts.statsKeys === 0) {
      warnings.push('备份是空的，导入后会清空当前数据');
    }

    if (errors.length > 0) {
      return { ok: false, errors, warnings, snapshot: null, meta, counts: null };
    }

    return { ok: true, errors: [], warnings, snapshot, meta, counts };
  }

  /** 导入后完整性核对：菜品、记录、统计键、抽到总数、记录 id 集合。 */
  function diffImport(expectedSnapshot, actualSnapshot) {
    const expected = normalizeSnapshot(expectedSnapshot);
    const actual = normalizeSnapshot(actualSnapshot);
    const problems = [];

    if (expected.dishes.length !== actual.dishes.length) {
      problems.push('菜品数量不一致：期望 ' + expected.dishes.length + '，实际 ' + actual.dishes.length);
    }
    if (expected.history.length !== actual.history.length) {
      problems.push('记录数量不一致：期望 ' + expected.history.length + '，实际 ' + actual.history.length);
    }

    const expectedDishIds = new Set(expected.dishes.map(function (dish) { return dish.id; }));
    const actualDishIds = new Set(actual.dishes.map(function (dish) { return dish.id; }));
    const missingDishes = Array.from(expectedDishIds).filter(function (id) { return !actualDishIds.has(id); });
    if (missingDishes.length > 0) problems.push('缺少 ' + missingDishes.length + ' 道菜');

    const expectedRecordIds = new Set(expected.history.map(function (record) { return record.id; }));
    const actualRecordIds = new Set(actual.history.map(function (record) { return record.id; }));
    const missingRecords = Array.from(expectedRecordIds).filter(function (id) { return !actualRecordIds.has(id); });
    if (missingRecords.length > 0) problems.push('缺少 ' + missingRecords.length + ' 条记录');

    const expectedStatsKeys = Object.keys(expected.stats).sort();
    const actualStatsKeys = Object.keys(actual.stats).sort();
    if (expectedStatsKeys.join('|') !== actualStatsKeys.join('|')) {
      problems.push('统计键数量不一致：期望 ' + expectedStatsKeys.length + '，实际 ' + actualStatsKeys.length);
    }

    const expectedPicks = snapshotCounts(expected).picks;
    const actualPicks = snapshotCounts(actual).picks;
    if (expectedPicks !== actualPicks) {
      problems.push('累计抽到次数不一致：期望 ' + expectedPicks + '，实际 ' + actualPicks);
    }

    return { ok: problems.length === 0, problems: problems };
  }

  /* ------------------------------------------------------------------
   * 同步决策（纯函数，供 sync.js 与测试使用）
   * ------------------------------------------------------------------ */

  /**
   * 登录时如何同步。
   * @param {object} input
   *   cloud: null | {version:number, updated_at:string, data:object}
   *   pending: null | {baseVersion:number, dirtyAt:number, data:object}
   *   legacy: {hasData:boolean, migrated:boolean, counts?:object}
   *   scopedLocal: null | snapshot（该账号在本机的分命名空间数据）
   */
  function decideLoginSync(input) {
    const cloud = input && input.cloud ? input.cloud : null;
    const pending = input && input.pending ? input.pending : null;
    const legacy = (input && input.legacy) || { hasData: false, migrated: false };
    const scopedLocal = input && input.scopedLocal ? input.scopedLocal : null;

    if (!cloud) {
      if (pending && !isSnapshotEmpty(pending.data)) {
        return { action: 'create-from-pending', reason: '本机有未上传的修改' };
      }
      if (scopedLocal && !isSnapshotEmpty(scopedLocal)) {
        return { action: 'create-from-local', reason: '账号在本机已有数据' };
      }
      if (legacy.hasData && !legacy.migrated) {
        return { action: 'prompt-migration', reason: '检测到未迁移的本机旧数据' };
      }
      return { action: 'init-empty', reason: '新账号，初始化空数据' };
    }

    if (pending && !isSnapshotEmpty(pending.data)) {
      const base = Number(pending.baseVersion);
      const remote = Number(cloud.version);
      if (Number.isFinite(base) && base === remote) {
        return { action: 'push-pending', reason: '待上传修改基于最新版本' };
      }
      if (Number.isFinite(base) && base < remote) {
        return { action: 'conflict', reason: '云端版本更新', localVersion: base, cloudVersion: remote };
      }
      return { action: 'conflict', reason: '本地版本号异常', localVersion: base, cloudVersion: remote };
    }

    return { action: 'pull-cloud', reason: '使用云端数据' };
  }

  /** 上传结果判定：返回 'synced' | 'conflict' | 'retry' */
  function decidePushResult(result) {
    const res = result || {};
    if (res.error) {
      if (res.kind === 'network') return 'retry';
      if (res.kind === 'conflict') return 'conflict';
      return 'retry';
    }
    if (res.row && Number(res.row.version) > Number(res.baseVersion)) return 'synced';
    if (res.row && Number(res.row.version) === Number(res.baseVersion)) return 'conflict';
    return 'conflict';
  }

  function nextRetryDelay(attempt) {
    const index = Math.min(Math.max(Number(attempt) || 0, 0), RETRY_DELAYS.length - 1);
    return RETRY_DELAYS[index];
  }

  /* ------------------------------------------------------------------
   * 展示辅助
   * ------------------------------------------------------------------ */

  function formatClock(ts) {
    if (!ts) return '—';
    const date = new Date(Number(ts));
    if (Number.isNaN(date.getTime())) return '—';
    return pad2(date.getHours()) + ':' + pad2(date.getMinutes());
  }

  function formatDateTime(ts) {
    if (!ts) return '—';
    const date = new Date(Number(ts));
    if (Number.isNaN(date.getTime())) return '—';
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) +
      ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
  }

  function formatRelative(ts, now) {
    if (!ts) return '从未同步';
    const then = new Date(Number(ts));
    if (Number.isNaN(then.getTime())) return '从未同步';
    const current = now === undefined ? Date.now() : Number(now);
    const diff = Math.max(0, current - then.getTime());

    if (diff < 60 * 1000) return '刚刚';
    if (diff < 60 * 60 * 1000) return Math.floor(diff / 60000) + ' 分钟前';
    if (diff < 24 * 60 * 60 * 1000) return Math.floor(diff / 3600000) + ' 小时前';
    if (diff < 48 * 60 * 60 * 1000) return '昨天 ' + formatClock(then.getTime());
    return formatDateTime(then.getTime());
  }

  function summarizeSnapshot(snapshot) {
    const snap = normalizeSnapshot(snapshot);
    let kcal = 0;
    snap.history.forEach(function (record) {
      record.items.forEach(function (item) {
        kcal += item.protein * 4 + item.fat * 9 + item.carbs * 4;
      });
    });
    const counts = snapshotCounts(snap);
    return {
      dishes: counts.dishes,
      records: counts.records,
      picks: counts.picks,
      days: counts.days,
      kcal: Math.round(kcal)
    };
  }

  function migrateLegacy(raw) {
    const source = raw || {};
    const snapshot = normalizeSnapshot({
      dishes: source.dishes,
      stats: source.stats,
      history: source.history
    });
    return {
      snapshot: snapshot,
      counts: snapshotCounts(snapshot),
      hadData: !isSnapshotEmpty(snapshot)
    };
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    MAX_DISHES: MAX_DISHES,
    MAX_RECORDS: MAX_RECORDS,
    NAME_LIMIT: NAME_LIMIT,
    CATEGORY_IDS: CATEGORY_IDS,
    CATEGORY_KEYS: CATEGORY_KEYS,
    KINDS: KINDS,
    guessCategory: guessCategory,
    LEGACY_KEYS: LEGACY_KEYS,
    RETRY_DELAYS: RETRY_DELAYS,
    dayKey: dayKey,
    pad2: pad2,
    clone: clone,
    isPlainObject: isPlainObject,
    clampInt: clampInt,
    makeDeviceId: makeDeviceId,
    isUuid: isUuid,
    safeParse: safeParse,
    normalizeDishes: normalizeDishes,
    normalizeStats: normalizeStats,
    normalizeHistory: normalizeHistory,
    normalizeSettings: normalizeSettings,
    normalizeSnapshot: normalizeSnapshot,
    isSnapshotEmpty: isSnapshotEmpty,
    snapshotCounts: snapshotCounts,
    canonicalize: canonicalize,
    canonicalJson: canonicalJson,
    snapshotsEqual: snapshotsEqual,
    hashString: hashString,
    snapshotHash: snapshotHash,
    buildExport: buildExport,
    validateBackup: validateBackup,
    diffImport: diffImport,
    decideLoginSync: decideLoginSync,
    decidePushResult: decidePushResult,
    nextRetryDelay: nextRetryDelay,
    formatClock: formatClock,
    formatDateTime: formatDateTime,
    formatRelative: formatRelative,
    summarizeSnapshot: summarizeSnapshot,
    migrateLegacy: migrateLegacy
  };
});
