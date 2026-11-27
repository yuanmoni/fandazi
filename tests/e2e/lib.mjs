/**
 * E2E 公共工具：CDP 连接、Mock 路由、账号面板操作、等待条件。
 */
import { chromium } from 'playwright-core';
import { createMockSupabase } from './mock-supabase.mjs';
import { mkdirSync } from 'node:fs';

export const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173';
export const CDP = process.env.CDP_URL || 'http://127.0.0.1:9222';
export const MOCK_URL = BASE + '/mock-supabase';
export const ARTIFACTS = 'tests/artifacts';
mkdirSync(ARTIFACTS, { recursive: true });

export async function connect() {
  return chromium.connectOverCDP(CDP);
}

export async function makeDevice(browser, mock, options = {}) {
  const context = await browser.newContext({
    viewport: options.viewport || { width: 430, height: 932 },
    deviceScaleFactor: 1,
    acceptDownloads: true
  });
  await context.addInitScript((url) => {
    try {
      window.localStorage.setItem('fandazi.cloud.override', JSON.stringify({
        supabaseUrl: url,
        supabaseAnonKey: 'sb_publishable_mock_12345678901234567890'
      }));
    } catch (error) { /* ignore */ }
  }, MOCK_URL);
  await context.route('**/mock-supabase/**', mock.handler);
  const page = await context.newPage();
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push('PAGEERROR ' + error.message));
  page.setDefaultTimeout(15000);
  return { context, page, errors };
}

export async function openApp(page) {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(250);
}

export async function openAccount(page) {
  if (!(await page.locator('#accountOverlay').isVisible())) {
    const visible = page.locator('[data-account-open]:visible');
    if (await visible.count()) {
      await visible.first().click();
    } else {
      await page.locator('#accountBtn').click({ force: true });
    }
    await page.locator('#accountOverlay').waitFor({ state: 'visible' });
  }
}

export async function closeAccount(page) {
  if (await page.locator('#accountOverlay').isVisible()) {
    await page.click('#accountCloseBtn');
    await page.locator('#accountOverlay').waitFor({ state: 'hidden' });
  }
}

export async function switchTab(page, tab) {
  const action = tab === 'signup' ? 'tab-signup' : 'tab-signin';
  const button = page.locator('[data-action="' + action + '"]');
  if (await button.count()) await button.click();
}

export async function fillAuth(page, email, password, signup) {
  await page.fill('#authEmail', email);
  await page.fill('#authPassword', password);
  if (signup) await page.fill('#authPassword2', password);
}

export async function signUp(page, email, password) {
  await openAccount(page);
  await switchTab(page, 'signup');
  await fillAuth(page, email, password, true);
  await page.click('#authForm button[type="submit"]');
}

export async function signIn(page, email, password) {
  await openAccount(page);
  await switchTab(page, 'signin');
  await fillAuth(page, email, password, false);
  await page.click('#authForm button[type="submit"]');
}

export async function waitText(page, selector, text, timeout = 20000) {
  await page.waitForFunction(([sel, expected]) => {
    const element = document.querySelector(sel);
    return element && element.textContent.indexOf(expected) !== -1;
  }, [selector, text], { timeout });
}

export async function waitSync(page, timeout = 20000) {
  await page.waitForFunction(() => {
    const element = document.querySelector('#syncText');
    return element && element.textContent.indexOf('已同步') !== -1;
  }, null, { timeout });
}

export async function waitStatus(page, text, timeout = 20000) {
  await page.waitForFunction((expected) => {
    const element = document.querySelector('#syncText');
    return element && element.textContent.indexOf(expected) !== -1;
  }, text, { timeout });
}

export async function addDish(page, name, price = '12') {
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

export async function addPresetToDraft(page, name) {
  const button = page.locator('[data-preset-name="' + name + '"]');
  if (!(await button.isVisible())) {
    // 展开对应分组：直接点分组标题不会展开自定义目标，逐个尝试“展开全部”
    const toggle = page.locator('#presetToggleAllBtn');
    if (await toggle.isVisible()) await toggle.click();
  }
  await button.click();
}

export async function startWithPreset(page, name) {
  await addPresetToDraft(page, name);
  await page.click('#startBtn');
  await page.locator('#homeScreen.is-active').waitFor();
}

export async function pickAndAccept(page) {
  await page.click('#pickBtn');
  await page.locator('#resultScreen.is-active').waitFor();
  const before = Number(await page.locator('#historyCount').textContent());
  await page.click('#acceptBtn');
  await page.locator('#homeScreen.is-active').waitFor();
  await page.waitForFunction((expected) => {
    const element = document.querySelector('#historyCount');
    return element && Number(element.textContent) === expected;
  }, before + 1);
  return before + 1;
}

export async function dialogButton(page, text) {
  const button = page.locator('#dialogActions button').filter({ hasText: text });
  await button.first().click();
}

export async function waitDialog(page, titlePart) {
  await page.locator('#dialogOverlay').waitFor({ state: 'visible' });
  if (titlePart) await waitText(page, '#dialogTitle', titlePart);
}

export async function snapshot(page) {
  return page.evaluate(() => window.FandaziApp.getSnapshot());
}

export async function cloudPageSnapshot(page) {
  return page.evaluate(() => window.FandaziApp.getSnapshot());
}

export async function poll(check, timeout = 15000, interval = 200) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  return false;
}

export function assert(condition, message) {
  if (!condition) throw new Error('断言失败：' + message);
}

export class Reporter {
  constructor(name) {
    this.name = name;
    this.passed = 0;
    this.failed = 0;
    this.failures = [];
    this.start = Date.now();
    console.log('\n=== ' + name + ' ===');
  }
  ok(condition, message) {
    if (condition) {
      this.passed += 1;
      console.log('  ✔ ' + message);
    } else {
      this.failed += 1;
      this.failures.push(message);
      console.log('  ✖ ' + message);
    }
    return condition;
  }
  async step(name, fn) {
    try {
      await fn();
    } catch (error) {
      this.failed += 1;
      this.failures.push(name + '：' + error.message);
      console.log('  ✖ ' + name + ' — ' + error.message);
      throw error;
    }
  }
  summary() {
    const seconds = ((Date.now() - this.start) / 1000).toFixed(1);
    console.log('\n结果：通过 ' + this.passed + '，失败 ' + this.failed + '，耗时 ' + seconds + 's');
    if (this.failed) console.log(this.failures.join('\n'));
    return this.failed === 0;
  }
}

export { createMockSupabase };
