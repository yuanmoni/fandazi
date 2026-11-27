import { readFileSync } from 'node:fs';
import { connect, openApp, openAccount, closeAccount, Reporter } from './lib.mjs';

const report = new Reporter('未配置 Supabase 的纯本机模式');
const browser = await connect();
const context = await browser.newContext({ viewport: { width: 430, height: 932 }, acceptDownloads: true });
const page = await context.newPage();
const errors = [];
page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
page.on('pageerror', (error) => errors.push('PAGEERROR ' + error.message));
page.setDefaultTimeout(15000);

try {
  await openApp(page);
  report.ok(await page.locator('#setupScreen').isVisible(), '未配置时仍可进入本机模式');
  report.ok((await page.locator('#accountLabel').textContent()).includes('仅本机'), '账号状态显示“仅本机”');

  await openAccount(page);
  report.ok((await page.locator('#accountBody').innerText()).includes('还差一步'), '账号面板提示连接 Supabase');
  report.ok(await page.locator('#configForm').count() === 1, '连接配置表单只有一个（无重复 id）');
  report.ok(!(await page.locator('[data-action="upload-legacy"]').count()), '未登录时不显示“上传本机旧数据”');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('[data-action="export"]')
  ]);
  const payload = JSON.parse(readFileSync(await download.path(), 'utf8'));
  report.ok(payload.app === 'fandazi' && payload.counts.dishes === 0, '未登录也能导出完整 JSON 备份');

  await closeAccount(page);
  report.ok(errors.length === 0, '控制台无错误' + (errors.length ? '：' + errors.join(' | ') : ''));
  await page.screenshot({ path: 'tests/artifacts/e2e-guest-config.png' });
} catch (error) {
  report.failed += 1;
  report.failures.push(error.message);
  console.error('[异常]', error);
  await page.screenshot({ path: 'tests/artifacts/e2e-guest-failure.png' }).catch(() => {});
} finally {
  await context.close();
  await browser.close().catch(() => {});
  if (!report.summary()) process.exitCode = 1;
}
