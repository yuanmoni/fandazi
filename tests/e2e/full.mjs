import { writeFileSync, readFileSync } from 'node:fs';
import {
  connect, makeDevice, openApp, openAccount, closeAccount, signUp, signIn,
  waitText, waitDialog, dialogButton, waitSync, waitStatus, addDish, addPresetToDraft,
  pickAndAccept, poll, assert, Reporter, createMockSupabase
} from './lib.mjs';

const report = new Reporter('多设备同步 / 数据隔离 / 冲突 / 离线 / 导入导出 / 图表回归');
const browser = await connect();
const mock = createMockSupabase({ autoConfirm: true });
const devices = [];

function deviceLabel(name) { return name; }

async function newDevice(name) {
  const device = await makeDevice(browser, mock);
  devices.push(device);
  device.name = name;
  return device;
}

function errorsUnexpected(device) {
  return device.errors.filter((message) => !/status of 400/.test(message));
}

async function engineInfo(page) {
  return page.evaluate(() => window.FandaziCloudUI.engine().getInfo());
}

async function backups(page) {
  return page.evaluate(() => JSON.parse(window.localStorage.getItem('fandazi.backup.index') || '[]'));
}

async function syncNow(page) {
  await openAccount(page);
  await page.click('[data-action="sync-now"]');
  await waitSync(page, 25000);
}

async function confirmLogout(page) {
  await openAccount(page);
  await page.click('[data-action="signout"]');
  await waitDialog(page, '退出登录');
  await dialogButton(page, '退出登录');
  await closeAccount(page);
}

try {
  /* ================================================================
   * A. 双设备双向同步 + 双用户隔离 + 退出/重新登录
   * ================================================================ */
  console.log('\n--- A. 双设备同步与隔离 ---');
  const a = await newDevice('A');
  await openApp(a.page);
  await addPresetToDraft(a.page, '卤肉拌饭');
  await a.page.click('#startBtn');
  await a.page.locator('#homeScreen.is-active').waitFor();
  await signUp(a.page, 'alice@example.com', 'alicepass1');
  await waitDialog(a.page, '发现本机旧数据');
  await dialogButton(a.page, '上传到云端');
  await waitSync(a.page);
  report.ok(true, 'A 注册并导入登录前本机数据');

  await closeAccount(a.page);
  await a.page.click('#syncStatusBtn');
  await a.page.locator('#accountOverlay').waitFor({ state: 'visible' });
  report.ok(true, '点击同步状态胶囊可打开账号面板');
  await closeAccount(a.page);

  await pickAndAccept(a.page);
  await waitSync(a.page);
  await poll(() => (mock.row('alice@example.com')?.data.history.length || 0) === 1);
  report.ok((mock.row('alice@example.com')?.data.history.length || 0) === 1, 'A 新增吃饭记录后自动上传云端');
  report.ok((mock.row('alice@example.com')?.data.dishes.length || 0) === 1, '云端菜品数量正确');

  const b = await newDevice('B');
  await openApp(b.page);
  await signIn(b.page, 'alice@example.com', 'alicepass1');
  await waitSync(b.page);
  await closeAccount(b.page);
  report.ok(Number(await b.page.locator('#menuCount').textContent()) === 1, 'B（另一设备）登录后读到同一份菜单');
  report.ok(Number(await b.page.locator('#historyCount').textContent()) === 1, 'B 读到同一条历史记录');
  report.ok((await b.page.locator('#accountLabel').textContent()).includes('alice@example.com'), 'B 显示当前用户邮箱');

  await addDish(b.page, '兰州拉面', '15');
  await waitSync(b.page);
  await poll(() => (mock.row('alice@example.com')?.data.dishes.length || 0) === 2);
  report.ok((mock.row('alice@example.com')?.data.dishes.length || 0) === 2, 'B 新增菜品后云端更新');

  await syncNow(a.page);
  await closeAccount(a.page);
  report.ok(Number(await a.page.locator('#menuCount').textContent()) === 2, 'A 手动同步后看到 B 新增的菜品');
  report.ok((await a.page.evaluate(() => window.FandaziApp.getSnapshot().dishes.map((d) => d.name))).includes('兰州拉面'), 'A 本地快照包含 B 的菜品');

  await pickAndAccept(a.page);
  await waitSync(a.page);
  await poll(() => (mock.row('alice@example.com')?.data.history.length || 0) === 2);
  await syncNow(b.page);
  await closeAccount(b.page);
  report.ok(Number(await b.page.locator('#historyCount').textContent()) === 2, 'B 同步后看到 A 新增的记录（双向同步）');

  // 用户 C：完全隔离
  const c = await newDevice('C');
  await openApp(c.page);
  await signUp(c.page, 'carol@example.com', 'carolpass1');
  await poll(() => Boolean(mock.row('carol@example.com')), 15000);
  await waitSync(c.page);
  await closeAccount(c.page);
  report.ok(Number(await c.page.locator('#menuCount').textContent()) === 0, '新用户 C 看不到 A 的菜单');
  report.ok(Number(await c.page.locator('#historyCount').textContent()) === 0, '新用户 C 看不到 A 的记录');
  await addDish(c.page, 'C的盖饭', '10');
  await waitSync(c.page);
  await poll(() => (mock.row('carol@example.com')?.data.dishes.length || 0) === 1);
  report.ok((mock.row('alice@example.com')?.data.dishes.length || 0) === 2, 'C 写入不影响 A 的云端数据');
  report.ok(mock.row('carol@example.com').user_id !== mock.row('alice@example.com').user_id, '两个用户各自独立数据行');

  // A 退出 / 重新登录
  await confirmLogout(a.page);
  await waitText(a.page, '#accountLabel', '本地模式');
  report.ok(Number(await a.page.locator('#menuCount').textContent()) === 1, '退出后回到本机访客数据（登录前的菜单）');
  report.ok((mock.row('alice@example.com')?.data.dishes.length || 0) === 2, '退出登录不会删除云端数据');

  await signIn(a.page, 'alice@example.com', 'alicepass1');
  await waitSync(a.page);
  await closeAccount(a.page);
  report.ok(Number(await a.page.locator('#menuCount').textContent()) === 2, '重新登录后恢复云端数据');
  await a.page.screenshot({ path: 'tests/artifacts/e2e-sync-home.png' });

  /* ================================================================
   * B. 离线不丢数据 + 版本冲突（使用云端 / 用本机覆盖）
   * ================================================================ */
  console.log('\n--- B. 离线与冲突 ---');
  const d = await newDevice('D');
  await openApp(d.page);
  await signUp(d.page, 'dave@example.com', 'davepass1');
  await waitSync(d.page);
  await closeAccount(d.page);
  const initial = mock.row('dave@example.com');
  report.ok(initial && initial.version === 1, 'D 首次登录初始化云端空数据');

  // 离线新增
  mock.failNetwork(true);
  await addDish(d.page, '离线菜', '13');
  await waitStatus(d.page, '待同步', 15000);
  report.ok(true, '断网修改后状态为“待同步/离线”');
  const pendingBefore = await d.page.evaluate(() => {
    const key = Object.keys(window.localStorage).find((item) => item.startsWith('fandazi.cloud.pending.'));
    return key ? JSON.parse(window.localStorage.getItem(key)) : null;
  });
  report.ok(pendingBefore && pendingBefore.data.dishes.some((item) => item.name === '离线菜'), '断网修改已写入本机待上传队列');
  report.ok(!mock.row('dave@example.com').data.dishes.some((item) => item.name === '离线菜'), '断网期间云端没有该修改');
  report.ok(!pendingBefore.data.dishes.some((item) => item.name === '离线菜') === false, '待上传队列保留了用户修改');

  mock.failNetwork(false);
  await waitSync(d.page, 15000);
  await closeAccount(d.page);
  report.ok(mock.row('dave@example.com').data.dishes.some((item) => item.name === '离线菜'), '恢复网络后自动重试并补传成功（未手动点击）');

  // 冲突一：使用云端
  mock.failNetwork(true);
  await addDish(d.page, '本机冲突菜', '14');
  await waitStatus(d.page, '待同步', 15000);
  const localRow = await d.page.evaluate(() => window.FandaziApp.getSnapshot());
  const remoteData = JSON.parse(JSON.stringify(mock.row('dave@example.com').data));
  remoteData.dishes.push({ id: 'cloud-1', name: '云端冲突菜', price: 18, category: 'rice', kind: 'staple' });
  remoteData.settings = { historyView: 'day' };
  mock.setRowData('dave@example.com', remoteData);
  mock.failNetwork(false);
  await openAccount(d.page);
  await d.page.click('[data-action="sync-now"]');
  await waitDialog(d.page, '云端数据有更新');
  report.ok(true, '旧设备上传时检测到云端已更新，弹出冲突提示（不静默覆盖）');
  report.ok((await d.page.locator('#dialogBody').innerText()).includes('本机待上传'), '冲突弹窗同时展示本机与云端数据量');
  await dialogButton(d.page, '使用云端数据');
  await waitSync(d.page);
  await closeAccount(d.page);
  const afterCloud = await d.page.evaluate(() => window.FandaziApp.getSnapshot());
  report.ok(afterCloud.dishes.some((item) => item.name === '云端冲突菜'), '选择“使用云端”后本地变为云端数据');
  report.ok(!afterCloud.dishes.some((item) => item.name === '本机冲突菜'), '本机冲突修改未覆盖云端');
  report.ok((await backups(d.page)).some((item) => item.reason === 'conflict-local'), '本机冲突修改已自动备份');

  // 冲突二：用本机覆盖
  mock.failNetwork(true);
  await addDish(d.page, '本机覆盖菜', '16');
  await waitStatus(d.page, '待同步', 15000);
  const remote2 = JSON.parse(JSON.stringify(mock.row('dave@example.com').data));
  remote2.dishes.push({ id: 'cloud-2', name: '云端再来菜', price: 20, category: 'rice', kind: 'staple' });
  mock.setRowData('dave@example.com', remote2);
  mock.failNetwork(false);
  await openAccount(d.page);
  await d.page.click('[data-action="sync-now"]');
  await waitDialog(d.page, '云端数据有更新');
  await dialogButton(d.page, '用本机覆盖云端');
  await poll(() => mock.row('dave@example.com').data.dishes.some((item) => item.name === '本机覆盖菜'), 15000);
  report.ok(mock.row('dave@example.com').data.dishes.some((item) => item.name === '本机覆盖菜'), '明确选择“用本机覆盖”后云端写入本机数据');
  report.ok((await backups(d.page)).some((item) => item.reason === 'conflict-cloud'), '覆盖前已自动备份云端数据');

  await closeAccount(d.page);
  await d.page.screenshot({ path: 'tests/artifacts/e2e-offline-synced.png' });

  /* ================================================================
   * C. 图表回归 + 导出 / 导入 / 备份恢复 + 找回 / 修改密码
   * ================================================================ */
  console.log('\n--- C. 统计、备份与密码 ---');
  const e = await newDevice('E');
  await openApp(e.page);
  await signUp(e.page, 'erin@example.com', 'erinpass1');
  await waitSync(e.page);
  await closeAccount(e.page);
  await addDish(e.page, '番茄炒蛋', '8');
  await waitSync(e.page);
  await pickAndAccept(e.page);
  await pickAndAccept(e.page);
  await pickAndAccept(e.page);
  await waitSync(e.page);
  await poll(() => (mock.row('erin@example.com')?.data.history.length || 0) === 3);
  report.ok((mock.row('erin@example.com')?.data.history.length || 0) === 3, '三次记录均已同步');

  // 图表
  await e.page.click('#historyBtn');
  await e.page.locator('#historyScreen.is-active').waitFor();
  const chart = await e.page.evaluate(() => {
    const snap = window.FandaziApp.getSnapshot();
    const today = new Date();
    const day = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
    const records = snap.history.filter((item) => item.day === day);
    let kcal = 0;
    records.forEach((record) => record.items.forEach((item) => {
      kcal += item.protein * 4 + item.fat * 9 + item.carbs * 4;
    }));
    return {
      records: records.length,
      kcal: Math.round(kcal),
      meals: document.querySelector('#statsMeals').textContent,
      kcalText: document.querySelector('#statsKcal').textContent,
      timeline: document.querySelectorAll('#timelineList li').length,
      pie: getComputedStyle(document.querySelector('#statsPie')).backgroundImage,
      bars: document.querySelectorAll('#periodBars [data-jump]').length
    };
  });
  const formatKcal = (value) => value >= 10000 ? (value / 10000).toFixed(1) + '万' : String(value);
  report.ok(chart.records === 3 && chart.meals === '3', '历史页“记录餐次”与原始数据一致');
  report.ok(chart.kcalText === formatKcal(chart.kcal), '统计饼图中心千卡与原始数据重算一致');
  report.ok(chart.timeline === 3, '时间轴条数与记录数一致');
  report.ok(chart.pie.includes('conic-gradient'), '膳食摄入饼图正常绘制');
  await e.page.screenshot({ path: 'tests/artifacts/e2e-history-chart.png', fullPage: true });
  await e.page.click('#historyBackBtn');

  // 导出
  await openAccount(e.page);
  const [download] = await Promise.all([
    e.page.waitForEvent('download'),
    e.page.click('[data-action="export"]')
  ]);
  const exportPath = await download.path();
  const exported = JSON.parse(readFileSync(exportPath, 'utf8'));
  report.ok(exported.app === 'fandazi' && exported.counts.records === 3, '导出的 JSON 包含完整记录与元信息');
  report.ok((exported.data.dishes || []).length === 1, '导出包含菜品与价格');
  report.ok((await backups(e.page)).length >= 1, '导出前自动留存本机备份');

  // 导入（增加一道菜）
  const importPayload = JSON.parse(JSON.stringify(exported));
  importPayload.data.dishes.push({ id: 'import-1', name: '导入菜', price: 9.5, category: 'wok', kind: 'veg' });
  importPayload.exportedAt = new Date().toISOString();
  const importPath = 'tests/artifacts/import-test.json';
  writeFileSync(importPath, JSON.stringify(importPayload, null, 2), 'utf8');
  await e.page.setInputFiles('#importFileInput', importPath);
  await waitDialog(e.page, '确认导入备份');
  report.ok((await e.page.locator('#dialogBody').innerText()).includes('菜品 2 道'), '导入前展示待导入数量');
  await dialogButton(e.page, '导入并上传云端');
  await waitSync(e.page);
  await closeAccount(e.page);
  const afterImport = await e.page.evaluate(() => window.FandaziApp.getSnapshot());
  report.ok(afterImport.dishes.some((item) => item.name === '导入菜'), 'JSON 导入后菜品生效');
  report.ok(afterImport.history.length === 3, 'JSON 导入后历史记录数量一致');
  report.ok((await backups(e.page)).some((item) => item.reason === 'before-import'), '导入前已自动备份当前数据');
  await poll(() => mock.row('erin@example.com').data.dishes.some((item) => item.name === '导入菜'), 15000);
  report.ok(mock.row('erin@example.com').data.dishes.some((item) => item.name === '导入菜'), '导入结果已同步云端');

  // 恢复备份（导入前）
  await openAccount(e.page);
  const importBackup = (await backups(e.page)).find((item) => item.reason === 'before-import');
  report.ok(Boolean(importBackup), '可以找到“导入前自动备份”');
  if (importBackup) {
    await e.page.locator('[data-action="restore-backup"][data-backup-id="' + importBackup.id + '"]').first().click();
    await waitDialog(e.page, '恢复这份备份');
    await dialogButton(e.page, '恢复');
    await e.page.waitForTimeout(800);
    const restored = await e.page.evaluate(() => window.FandaziApp.getSnapshot());
    report.ok(!restored.dishes.some((item) => item.name === '导入菜') && restored.history.length === 3, '恢复备份后回到导入前状态且记录完整');
  }

  // 修改密码
  await closeAccount(e.page);
  await openAccount(e.page);
  await e.page.locator('details summary', { hasText: '修改密码' }).click();
  await e.page.fill('#currentPassword', 'erinpass1');
  await e.page.fill('#newPassword', 'erinpass2');
  await e.page.fill('#newPassword2', 'erinpass2');
  await e.page.click('#changePasswordForm button[type="submit"]');
  await waitText(e.page, '#accountBody', '密码已更新');
  report.ok(true, '修改密码界面提示成功');
  report.ok(mock.user('erin@example.com').password === 'erinpass2', 'Supabase Auth 中的密码已更新');
  await closeAccount(e.page);

  await confirmLogout(e.page);
  await signIn(e.page, 'erin@example.com', 'erinpass1');
  await waitText(e.page, '#accountBody', '邮箱或密码不正确');
  report.ok(true, '旧密码登录被拒绝');
  await signIn(e.page, 'erin@example.com', 'erinpass2');
  await waitSync(e.page);
  await closeAccount(e.page);
  report.ok((await e.page.locator('#accountLabel').textContent()).includes('erin@example.com'), '新密码可以正常登录');

  // 找回密码邮件（退出后登录页才有入口）
  await confirmLogout(e.page);
  await openAccount(e.page);
  await e.page.click('[data-action="forgot"]');
  await e.page.fill('#forgotEmail', 'erin@example.com');
  await e.page.click('#forgotForm button[type="submit"]');
  await waitText(e.page, '#accountBody', '重置链接已发送');
  report.ok(mock.state.requests.some((item) => item.path === '/auth/v1/recover'), '找回密码请求已发送到 Supabase Auth');
  report.ok(true, '找回密码界面给出明确提示');
  await closeAccount(e.page);

  /* ================================================================
   * 汇总
   * ================================================================ */
  for (const device of devices) {
    const unexpected = errorsUnexpected(device);
    report.ok(unexpected.length === 0, device.name + ' 设备浏览器控制台无错误' + (unexpected.length ? '：' + unexpected.join(' | ') : ''));
    await device.context.close();
  }
} catch (error) {
  console.error('\n[异常]', error);
  report.failed += 1;
  report.failures.push(error.message);
  for (const device of devices) {
    await device.page.screenshot({ name: undefined, path: 'tests/artifacts/e2e-failure-' + device.name + '.png', fullPage: true }).catch(() => {});
  }
  console.log('mock 请求：', mock.state.requests.slice(-30));
  console.log('mock 错误：', mock.state.errorLog.slice(-5));
} finally {
  await browser.close().catch(() => {});
  const ok = report.summary();
  if (!ok) process.exitCode = 1;
}
