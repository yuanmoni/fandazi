import {
  connect, makeDevice, openApp, signUp, signIn, closeAccount,
  waitText, waitDialog, dialogButton, waitSync, poll, assert, Reporter,
  createMockSupabase
} from './lib.mjs';

const report = new Reporter('账号注册 / 邮箱验证 / 登录 / 旧数据迁移');
const browser = await connect();
const mock = createMockSupabase();
const device = await makeDevice(browser, mock);

try {
  await openApp(device.page);
  report.ok(await device.page.locator('#setupScreen').isVisible(), '首次访问进入“准备菜单”');

  // 选一道预设菜，制造“登录前旧数据”
  await device.page.locator('[data-preset-name="卤肉拌饭"]').click();
  await device.page.click('#startBtn');
  await device.page.locator('#homeScreen.is-active').waitFor();
  report.ok(Number(await device.page.locator('#menuCount').textContent()) === 1, '未登录时可正常建立本机菜单');

  const email = 'migrate@example.com';
  const password = 'password123';

  await signUp(device.page, email, password);
  await waitText(device.page, '#accountBody', '验证邮件已发送');
  report.ok(mock.user(email) && mock.user(email).confirmed === false, '注册后账号处于未验证状态');
  report.ok((await device.page.locator('#accountBody').textContent()).includes(email), '界面显示待验证邮箱');

  // 未验证直接登录应被拒绝
  await device.page.click('[data-action="dismiss-verify"]');
  await signIn(device.page, email, password);
  await waitText(device.page, '#accountBody', '邮箱还没有验证');
  report.ok(true, '未验证邮箱登录被拒绝并给出提示');

  // 模拟用户点击邮件链接
  mock.confirmUser(email);
  await signIn(device.page, email, password);
  await waitDialog(device.page, '发现本机旧数据');
  report.ok(true, '首次登录检测到本机旧数据并请求确认');
  report.ok(!mock.row(email), '用户确认前不会写入云端');

  await dialogButton(device.page, '上传到云端');
  await waitSync(device.page);
  await poll(() => Boolean(mock.row(email)), 10000);
  const row = mock.row(email);
  assert(row, '云端应创建数据行');
  report.ok(row.data.dishes.length === 1 && row.data.dishes[0].name === '卤肉拌饭', '旧菜单已上传云端');
  report.ok(row.version === 1, '云端初始版本为 1');

  await closeAccount(device.page);
  await device.page.screenshot({ path: 'tests/artifacts/e2e-auth-home.png', fullPage: true });

  // 刷新恢复登录与数据
  await device.page.reload({ waitUntil: 'networkidle' });
  await waitSync(device.page, 20000);
  report.ok(await device.page.locator('#homeScreen.is-active').isVisible(), '刷新后直接回到首页（未被首次设置页卡住）');
  report.ok(Number(await device.page.locator('#menuCount').textContent()) === 1, '刷新后菜单从云端恢复');
  const label = await device.page.locator('#accountLabel').textContent();
  report.ok(label.includes(email), '刷新后登录状态保持并显示邮箱');

  report.ok(device.errors.filter((message) => !/status of 400/.test(message)).length === 0,
    '浏览器控制台无错误（已忽略负向登录测试预期的 400）' +
    (device.errors.length ? '：' + device.errors.join(' | ') : ''));
  await device.context.close();
} catch (error) {
  console.error('\n[异常]', error);
  report.failed += 1;
  report.failures.push(error.message);
  await device.page.screenshot({ path: 'tests/artifacts/e2e-auth-failure.png', fullPage: true }).catch(() => {});
  console.log('页面文本片段：', (await device.page.locator('body').innerText().catch(() => '')).slice(0, 1200));
  console.log('mock 请求：', mock.state.requests.slice(-20));
  console.log('mock 错误：', mock.state.errorLog.slice(-3));
} finally {
  await browser.close().catch(() => {});
  const ok = report.summary();
  if (!ok) process.exitCode = 1;
}
