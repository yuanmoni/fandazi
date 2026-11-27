/**
 * 真实 Supabase 登录态 E2E：
 * - 使用已 Auto Confirm 的测试账号登录
 * - 云端初始化、新增菜品/记录、刷新/第二设备读取
 * - 第二个账号隔离，并用其 token 直接请求 A 的行应为空
 */
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';

const BASE = 'http://127.0.0.1:4173/';
const CDP = process.env.CDP_URL || 'http://127.0.0.1:9222';
const SUPABASE_URL = 'https://rszrghdtyuxrbdcmohaj.supabase.co';
const KEY = 'sb_publishable_ef_TvoSPlco7hX7JMIFzIQ_ePS_Ntti';
const A = { email: 'fandazi.e2e.20261125@example.com', password: 'FandaziE2E!2026' };
const B = { email: 'fandazi.e2e.b.20261125@example.com', password: 'FandaziE2E!2026' };

mkdirSync('tests/artifacts', { recursive: true });
const browser = await chromium.connectOverCDP(CDP);
const errors = [];

async function newPage() {
  const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
  const page = await context.newPage();
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', (error) => errors.push('PAGEERROR ' + error.message));
  page.setDefaultTimeout(25000);
  await page.goto(BASE, { waitUntil: 'networkidle' });
  return { context, page };
}

async function login(page, user) {
  const open = page.locator('[data-account-open]:visible');
  if (await open.count()) await open.first().click();
  else await page.locator('#accountBtn').click({ force: true });
  await page.locator('#accountOverlay').waitFor({ state: 'visible' });
  await page.click('[data-action="tab-signin"]');
  await page.fill('#authEmail', user.email);
  await page.fill('#authPassword', user.password);
  await page.click('#authForm button[type="submit"]');
  await page.waitForFunction(() => {
    const text = document.querySelector('#syncText')?.textContent || '';
    return text.includes('已同步') || text.includes('同步失败') || text.includes('待迁移');
  }, null, { timeout: 30000 });
  const info = await page.evaluate(() => window.FandaziCloudUI.engine().getInfo());
  return info;
}

async function addDish(page, name, price) {
  if (!(await page.locator('#setupScreen').isVisible())) {
    await page.click('#menuBtn');
    await page.locator('#setupScreen.is-active').waitFor();
  }
  await page.fill('#dishName', name);
  await page.fill('#dishPrice', price);
  await page.click('#submitDishBtn');
  await page.click('#startBtn');
  await page.locator('#homeScreen.is-active').waitFor();
}

async function waitSynced(page) {
  await page.waitForFunction(() => (document.querySelector('#syncText')?.textContent || '').includes('已同步'), null, { timeout: 30000 });
}

async function fetchRows(page, filter) {
  return page.evaluate(async ({ url, key, filter }) => {
    const { data: { session } } = await window.FandaziCloudUI.gateway().client.auth.getSession();
    const endpoint = url + '/rest/v1/fandazi_data?select=user_id,data,version' + (filter || '');
    const response = await fetch(endpoint, {
      headers: { apikey: key, Authorization: 'Bearer ' + session.access_token }
    });
    return { status: response.status, rows: await response.json(), uid: session.user.id };
  }, { url: SUPABASE_URL, key: KEY, filter: filter || '' });
}

const report = { pass: 0, fail: 0, failures: [] };
function ok(condition, label, detail) {
  if (condition) { report.pass += 1; console.log('  ✔ ' + label); }
  else { report.fail += 1; report.failures.push(label); console.log('  ✖ ' + label + (detail ? ' — ' + JSON.stringify(detail) : '')); }
}

const a = await newPage();
try {
  console.log('\n=== 真实 Supabase 登录态 E2E ===');
  const infoA = await login(a.page, A);
  console.log('A info:', infoA);
  ok(Boolean(infoA.userId), 'A 真实登录成功');
  ok(infoA.state === 'synced', 'A 云端初始化/同步成功', infoA);
  await a.page.locator('#accountCloseBtn').click();

  await addDish(a.page, '真实云端菜', '18');
  await waitSynced(a.page);
  ok(true, 'A 新增菜品并同步');

  await a.page.click('#pickBtn');
  await a.page.locator('#resultScreen.is-active').waitFor();
  await a.page.click('#acceptBtn');
  await waitSynced(a.page);
  ok(true, 'A 记录一餐并同步');

  const rowsA = await fetchRows(a.page);
  ok(rowsA.status === 200, 'A 用自己的 token 读取 REST 成功', rowsA);
  ok(rowsA.rows.length === 1 && rowsA.rows[0].user_id === rowsA.uid, 'A 只读到自己的行');
  ok(rowsA.rows[0].data.dishes.some((d) => d.name === '真实云端菜'), '云端 JSONB 含新增菜品');
  ok(rowsA.rows[0].data.history.length === 1, '云端 JSONB 含一条历史记录');
  const aUid = rowsA.uid;

  await a.page.reload({ waitUntil: 'networkidle' });
  await waitSynced(a.page);
  ok((await a.page.locator('#accountLabel').textContent()).includes(A.email), '刷新后保持 A 登录');
  ok((await a.page.locator('#menuCount').textContent()) === '1', '刷新后从云端恢复菜品');
  await a.page.screenshot({ path: 'tests/artifacts/live-real-a-home.png' });

  // 第二设备同一账号
  const a2 = await newPage();
  const infoA2 = await login(a2.page, A);
  ok(infoA2.state === 'synced' && infoA2.email === A.email, '第二设备登录同一账号');
  await a2.page.locator('#accountCloseBtn').click();
  ok((await a2.page.locator('#menuCount').textContent()) === '1', '第二设备读到同一菜品');
  ok((await a2.page.locator('#historyCount').textContent()) === '1', '第二设备读到同一记录');
  await a2.page.screenshot({ path: 'tests/artifacts/live-real-device2.png' });
  await a2.context.close();

  // 第二账号隔离
  const b = await newPage();
  const infoB = await login(b.page, B);
  ok(infoB.state === 'synced' && Boolean(infoB.userId), 'B 真实登录并初始化自己的空数据', infoB);
  await b.page.locator('#accountCloseBtn').click();
  ok((await b.page.locator('#menuCount').textContent()) === '0', 'B 看不到 A 的菜品');
  const rowsB = await fetchRows(b.page);
  ok(rowsB.status === 200 && rowsB.rows.length === 1 && rowsB.rows[0].user_id !== aUid, 'B 只读到自己一行');
  const cross = await fetchRows(b.page, '&user_id=eq.' + aUid);
  ok(cross.status === 200 && cross.rows.length === 0, 'B 的 token 无法读取 A 的行（RLS）', cross);
  ok(rowsB.rows[0].data.dishes.length === 0, 'B 的云端数据为空');
  await b.page.screenshot({ path: 'tests/artifacts/live-real-isolation.png' });
  await b.context.close();

  const unexpected = errors.filter((m) => !/status of 400/.test(m));
  ok(unexpected.length === 0, '浏览器控制台无未预期错误', unexpected);
} catch (error) {
  report.fail += 1;
  report.failures.push(error.message);
  console.error('\n[异常]', error);
  await a.page.screenshot({ path: 'tests/artifacts/live-real-failure.png', fullPage: true }).catch(() => {});
  console.log('页面片段:', (await a.page.locator('body').innerText().catch(() => '')).slice(0, 1000));
} finally {
  await a.context.close().catch(() => {});
  await browser.close().catch(() => {});
  console.log('\n结果：通过 ' + report.pass + '，失败 ' + report.fail);
  if (report.fail) { console.log(report.failures.join('\n')); process.exitCode = 1; }
}
