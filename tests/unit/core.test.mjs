import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../../web/js/core.js');

const TODAY = '2026-11-25';

function dish(name, extra) {
  return Object.assign({ id: 'd-' + name, name, price: 12, category: 'rice', kind: 'staple' }, extra || {});
}

function record(id, at, items) {
  return {
    id,
    at,
    day: '2026-11-25',
    time: '12:00',
    hour: 12,
    source: 'single',
    items: items || [{ name: '卤肉拌饭', kind: 'staple', category: 'rice', protein: 20, fat: 10, carbs: 60 }]
  };
}

test('normalizeDishes：去重、价格与分类回退、上限', () => {
  const raw = [
    dish('卤肉拌饭', { price: 12.34 }),
    dish('卤肉拌饭', { price: 99 }),
    dish('炒饭', { price: '', category: 'not-a-category' }),
    { name: '  面条  ', price: -3 },
    { name: '', price: 10 },
    null
  ];
  const list = core.normalizeDishes(raw);
  assert.equal(list.length, 3);
  assert.equal(list[0].name, '卤肉拌饭');
  assert.equal(list[0].price, 12.3);
  assert.equal(list[1].name, '炒饭');
  assert.equal(list[1].price, null);
  assert.equal(list[1].category, 'rice');
  assert.equal(list[2].name, '面条');
  assert.equal(list[2].price, null);
  assert.equal(list[2].category, 'noodle');

  const many = Array.from({ length: 80 }, (_, index) => dish('菜' + index));
  assert.equal(core.normalizeDishes(many).length, 60);
});

test('normalizeStats：非今日 today 归零，非法值夹紧', () => {
  const stats = core.normalizeStats({
    a: { total: 12, today: 3, day: TODAY },
    b: { total: -5, today: 99, day: '2026-11-24' },
    c: 'bad',
    d: { total: 1.9, today: 2.9, day: TODAY }
  }, TODAY);
  assert.deepEqual(stats.a, { total: 12, today: 3, day: TODAY });
  assert.deepEqual(stats.b, { total: 0, today: 0, day: TODAY });
  assert.deepEqual(stats.d, { total: 1, today: 2, day: TODAY });
  assert.equal(stats.c, undefined);
});

test('normalizeHistory：清洗无效记录、重算日期时间、倒序与上限', () => {
  const at = new Date(2026, 10, 25, 18, 5).getTime();
  const list = core.normalizeHistory([
    { id: 'r1', at, items: [{ name: '红烧排骨', protein: 20, fat: 12, carbs: 8, kind: 'meat', category: 'wok' }], source: 'combo' },
    { id: 'r2', at: at - 1000, items: [] },
    { id: 'r3', at: 0, items: [{ name: 'x' }] },
    { id: 'r4', at: at + 1000, items: [{ name: '米饭', protein: 3, fat: 1, carbs: 40 }] }
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'r4');
  assert.equal(list[1].source, 'combo');
  assert.equal(list[1].day, '2026-11-25');
  assert.equal(list[1].time, '18:05');
  assert.equal(list[1].items[0].kind, 'meat');
});

test('snapshot 计数与摘要', () => {
  const snapshot = core.normalizeSnapshot({
    dishes: [dish('卤肉拌饭'), dish('红烧排骨', { category: 'wok', kind: 'meat' })],
    stats: { 'd-卤肉拌饭': { total: 4, today: 1, day: TODAY }, 'd-红烧排骨': { total: 2, today: 0, day: TODAY } },
    history: [record('r1', Date.now())]
  }, { today: TODAY });
  const counts = core.snapshotCounts(snapshot);
  assert.deepEqual(counts, {
    dishes: 2,
    records: 1,
    uniqueRecordIds: 1,
    statsKeys: 2,
    picks: 6,
    items: 1,
    days: 1
  });
  const summary = core.summarizeSnapshot(snapshot);
  assert.equal(summary.kcal, 20 * 4 + 10 * 9 + 60 * 4);
});

test('导出与导入往返一致', () => {
  const snapshot = core.normalizeSnapshot({
    dishes: [dish('卤肉拌饭')],
    stats: { 'd-卤肉拌饭': { total: 3, today: 1, day: TODAY } },
    history: [record('r1', Date.now())],
    settings: { historyView: 'week' }
  }, { today: TODAY });

  const exported = core.buildExport(snapshot, {
    userId: 'u1',
    userEmail: 'a@example.com',
    cloudVersion: 7,
    origin: 'https://demo.pages.dev'
  });
  assert.equal(exported.app, 'fandazi');
  assert.equal(exported.counts.dishes, 1);
  assert.equal(exported.data.settings.historyView, 'week');

  const parsed = core.validateBackup(JSON.stringify(exported));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.errors, []);
  assert.ok(core.snapshotsEqual(parsed.snapshot, snapshot));
  assert.deepEqual(core.diffImport(snapshot, parsed.snapshot), { ok: true, problems: [] });
});

test('validateBackup：拒绝坏 JSON、未来版本、错误类型', () => {
  assert.equal(core.validateBackup('{oops').ok, false);
  assert.equal(core.validateBackup({ hello: 1 }).ok, false);
  const future = core.validateBackup({ schema: 99, dishes: [], stats: {}, history: [] });
  assert.equal(future.ok, false);
  assert.match(future.errors.join(' '), /高于当前程序/);
  const badTypes = core.validateBackup({ dishes: {}, history: 'x', stats: [] });
  assert.equal(badTypes.ok, false);
  assert.equal(badTypes.errors.length, 3);
});

test('validateBackup：兼容裸快照并给出清洗警告', () => {
  const result = core.validateBackup({
    dishes: [dish('卤肉拌饭'), dish('卤肉拌饭')],
    stats: {},
    history: [record('r1', Date.now())]
  });
  assert.equal(result.ok, true);
  assert.equal(result.counts.dishes, 1);
  assert.ok(result.warnings.some((warning) => warning.includes('清洗后')));
});

test('diffImport：数量或 id 不一致时报告问题', () => {
  const expected = core.normalizeSnapshot({
    dishes: [dish('卤肉拌饭')],
    stats: {},
    history: [record('r1', Date.now())]
  }, { today: TODAY });
  const missingRecord = core.normalizeSnapshot({ dishes: expected.dishes, stats: expected.stats, history: [] }, { today: TODAY });
  const diff = core.diffImport(expected, missingRecord);
  assert.equal(diff.ok, false);
  assert.ok(diff.problems.some((problem) => problem.includes('记录数量')));
});

test('decideLoginSync：云端为空时的四种分支', () => {
  assert.equal(core.decideLoginSync({ cloud: null }).action, 'init-empty');
  assert.equal(core.decideLoginSync({ cloud: null, pending: { baseVersion: 0, data: { dishes: [dish('a')] } } }).action, 'create-from-pending');
  assert.equal(core.decideLoginSync({ cloud: null, scopedLocal: { dishes: [dish('a')] } }).action, 'create-from-local');
  assert.equal(core.decideLoginSync({
    cloud: null,
    legacy: { hasData: true, migrated: false }
  }).action, 'prompt-migration');
  assert.equal(core.decideLoginSync({
    cloud: null,
    legacy: { hasData: true, migrated: true }
  }).action, 'init-empty');
});

test('decideLoginSync：冲突与拉取', () => {
  const cloud = { version: 5, data: { dishes: [] } };
  assert.equal(core.decideLoginSync({ cloud }).action, 'pull-cloud');
  assert.equal(core.decideLoginSync({
    cloud,
    pending: { baseVersion: 5, data: { dishes: [dish('a')] } }
  }).action, 'push-pending');
  const conflict = core.decideLoginSync({
    cloud,
    pending: { baseVersion: 4, data: { dishes: [dish('a')] } }
  });
  assert.equal(conflict.action, 'conflict');
  assert.equal(conflict.localVersion, 4);
  assert.equal(conflict.cloudVersion, 5);
});

test('decidePushResult / 重试退避', () => {
  assert.equal(core.decidePushResult({ row: { version: 3 }, baseVersion: 2 }), 'synced');
  assert.equal(core.decidePushResult({ row: null, baseVersion: 2 }), 'conflict');
  assert.equal(core.decidePushResult({ error: new Error('x'), kind: 'network' }), 'retry');
  assert.equal(core.decidePushResult({ error: new Error('x'), kind: 'conflict' }), 'conflict');

  const delays = [0, 1, 2, 3, 4, 5, 99].map(core.nextRetryDelay);
  assert.deepEqual(delays, [3000, 8000, 20000, 45000, 90000, 180000, 180000]);
});

test('migrateLegacy：三键旧数据可迁移并计数', () => {
  const legacy = core.migrateLegacy({
    dishes: [dish('卤肉拌饭')],
    stats: { 'd-卤肉拌饭': { total: 2, today: 1, day: TODAY } },
    history: [record('r1', Date.now())]
  });
  assert.equal(legacy.hadData, true);
  assert.equal(legacy.counts.dishes, 1);
  assert.equal(legacy.counts.records, 1);
  assert.equal(legacy.counts.picks, 2);
  assert.deepEqual(core.migrateLegacy({}).hadData, false);
});

test('时间格式化稳定', () => {
  const ts = new Date(2026, 10, 25, 9, 7).getTime();
  assert.equal(core.formatClock(ts), '09:07');
  assert.equal(core.formatDateTime(ts), '2026-11-25 09:07');
  assert.equal(core.formatRelative(ts, ts + 30 * 1000), '刚刚');
  assert.equal(core.formatRelative(ts, ts + 5 * 60 * 1000), '5 分钟前');
});

test('规范 JSON 与哈希不受键顺序影响', () => {
  const a = { schema: 1, dishes: [], stats: {}, history: [], settings: { historyView: 'day' } };
  const b = { settings: { historyView: 'day' }, history: [], stats: {}, dishes: [], schema: 1 };
  assert.equal(core.canonicalJson(a), core.canonicalJson(b));
  assert.equal(core.snapshotHash(a), core.snapshotHash(b));
});
