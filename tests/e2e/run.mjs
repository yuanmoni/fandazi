/**
 * 顺序执行两组浏览器 E2E。
 * 运行前需要：静态服务器已启动 + 无头 Edge 已开启 CDP（推荐用 scripts/test-e2e.ps1）。
 */
console.log('E2E 目标：' + (process.env.BASE_URL || 'http://127.0.0.1:4173') + '，CDP：' + (process.env.CDP_URL || 'http://127.0.0.1:9222'));
await import('./auth-smoke.mjs');
await import('./full.mjs');
await import('./guest-mode.mjs');
