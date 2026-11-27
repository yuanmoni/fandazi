/**
 * 冒烟测试：通过 CDP 连接已启动的 Edge，加载页面、收集错误、截图。
 * 用法：node tests/smoke.mjs
 */
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';

const URL = process.env.BASE_URL || 'http://127.0.0.1:4173/';
mkdirSync('tests/artifacts', { recursive: true });

const browser = await chromium.connectOverCDP(process.env.CDP_URL || 'http://127.0.0.1:9222');
const context = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await context.newPage();
const errors = [];
page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
page.on('pageerror', (error) => errors.push('PAGEERROR ' + error.message));

await page.goto(URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(500);
console.log('title:', await page.title());
console.log('setup visible:', await page.locator('#setupScreen').isVisible());
console.log('account label:', await page.locator('#accountLabel').textContent());
console.log('sync text:', await page.locator('#syncText').textContent());
console.log('home title font-size:', await page.locator('#homeTitle').evaluate((el) => getComputedStyle(el).fontSize));
console.log('css loaded:', await page.evaluate(() => Array.from(document.styleSheets).map((s) => s.href)));
console.log('errors:', errors);
await page.screenshot({ path: 'tests/artifacts/smoke-setup.png', fullPage: true });
await browser.close();
if (errors.length) process.exitCode = 1;
