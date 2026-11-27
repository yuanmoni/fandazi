/**
 * 真实 Supabase 连通性冒烟（不创建用户、不写入数据）：
 * - 配置是否被前端识别
 * - Auth 登录错误路径能否穿过 CORS 到达 Supabase
 * - anon 直接被 RLS 拒绝
 */
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';

const BASE = 'http://127.0.0.1:4173/';
const CDP = process.env.CDP_URL || 'http://127.0.0.1:9222';
const SUPABASE_URL = 'https://rszrghdtyuxrbdcmohaj.supabase.co';
const KEY = 'sb_publishable_ef_TvoSPlco7hX7JMIFzIQ_ePS_Ntti';
mkdirSync('tests/artifacts', { recursive: true });

const browser = await chromium.connectOverCDP(CDP);
const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
const page = await context.newPage();
const errors = [];
page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
page.on('pageerror', (error) => errors.push('PAGEERROR ' + error.message));
page.setDefaultTimeout(20000);

await page.goto(BASE, { waitUntil: 'networkidle' });
const config = await page.evaluate(() => ({
  url: window.FANDAZI_CONFIG.supabaseUrl,
  hasKey: Boolean(window.FANDAZI_CONFIG.supabaseAnonKey),
  configured: window.FANDAZI_CONFIG.isConfigured()
}));
console.log('config:', config);
console.log('context ok:', config.url === SUPABASE_URL && config.hasKey && config.configured);

await page.locator('[data-account-open]:visible').first().click();
await page.locator('#accountOverlay').waitFor({ state: 'visible' });
const panel = await page.locator('#accountBody').innerText();
console.log('panel has login form:', panel.includes('登录') && !panel.includes('还差一步'));
console.log('panel excerpt:', panel.slice(0, 300).replace(/\n/g, ' | '));

// 本地校验：非法邮箱不发请求
await page.fill('#authEmail', 'not-an-email');
await page.fill('#authPassword', 'password123');
await page.click('#authForm button[type="submit"]');
const validation = await page.locator('#accountBody').innerText();
console.log('invalid email blocked locally:', validation.includes('请输入正确的邮箱地址'));

// 真实 Auth：错误凭据（不会创建用户）
await page.fill('#authEmail', 'definitely-not-a-user-20261125@example.invalid');
await page.fill('#authPassword', 'nottherightpassword');
await page.click('#authForm button[type="submit"]');
await page.waitForFunction(() => document.querySelector('#accountBody').textContent.includes('邮箱或密码不正确'), null, { timeout: 25000 });
console.log('real auth error path:', true);

const rest = await page.evaluate(async ({ url, key }) => {
  const response = await fetch(url + '/rest/v1/fandazi_data?select=user_id&limit=1', {
    headers: { apikey: key, Authorization: 'Bearer ' + key }
  });
  return { status: response.status, body: await response.text() };
}, { url: SUPABASE_URL, key: KEY });
console.log('anon REST status:', rest.status);
console.log('anon REST body:', rest.body.slice(0, 300));
console.log('RLS blocks anon:', rest.status === 401 && /permission denied|42501/.test(rest.body));

const health = await page.evaluate(async ({ url, key }) => {
  const response = await fetch(url + '/auth/v1/health', { headers: { apikey: key } });
  return { status: response.status, body: await response.text() };
}, { url: SUPABASE_URL, key: KEY });
console.log('auth health:', health.status, health.body.slice(0, 120));

const unexpected = errors.filter((message) => !/status of 400/.test(message));
console.log('console errors (expected 400 filtered):', unexpected);
console.log('console errors raw:', errors);
await page.screenshot({ path: 'tests/artifacts/live-supabase-panel.png' });
await browser.close();
