#!/usr/bin/env node
/**
 * 构建静态部署目录：
 *   1. 把 supabase-js UMD 复制到 web/vendor/
 *   2. 用本地 Tailwind 编译 web/vendor/tailwind.css（不依赖 CDN）
 *   3. 检查入口与关键资源，输出体积
 *
 * 用法：node scripts/build.mjs
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'web');
const vendor = join(web, 'vendor');

function fail(message) {
  console.error('\n[build] 失败：' + message);
  process.exit(1);
}

function size(file) {
  return (statSync(file).size / 1024).toFixed(1) + ' KB';
}

mkdirSync(vendor, { recursive: true });

// 1. Supabase UMD
const supabaseSource = join(root, 'node_modules', '@supabase', 'supabase-js', 'dist', 'umd', 'supabase.js');
if (!existsSync(supabaseSource)) fail('找不到 @supabase/supabase-js，请先执行 pnpm install');
copyFileSync(supabaseSource, join(vendor, 'supabase.js'));
console.log('[build] supabase.js  ' + size(join(vendor, 'supabase.js')));

// 2. Tailwind
const tailwindCli = join(root, 'node_modules', 'tailwindcss', 'lib', 'cli.js');
if (!existsSync(tailwindCli)) fail('找不到 tailwindcss，请先执行 pnpm install');

// pnpm 把依赖放在 .pnpm/tailwindcss@x.y.z/node_modules，CLI 需要这个 NODE_PATH
const pnpmRoot = join(root, 'node_modules', '.pnpm');
const tailwindVirtual = existsSync(pnpmRoot)
  ? readdirSync(pnpmRoot).find((name) => name.startsWith('tailwindcss@'))
  : null;
const tailwindDeps = tailwindVirtual
  ? join(pnpmRoot, tailwindVirtual, 'node_modules')
  : join(root, 'node_modules');

const result = spawnSync(process.execPath, [
  tailwindCli,
  '-c', join(root, 'tailwind.config.js'),
  '-i', join(root, 'scripts', 'tailwind.css'),
  '-o', join(vendor, 'tailwind.css'),
  '--minify'
], {
  cwd: root,
  stdio: 'inherit',
  env: Object.assign({}, process.env, { NODE_PATH: tailwindDeps })
});
if (result.status !== 0) fail('Tailwind 编译失败');
console.log('[build] tailwind.css  ' + size(join(vendor, 'tailwind.css')));

// 3. 校验入口与资源引用
const html = readFileSync(join(web, 'index.html'), 'utf8');
const required = [
  'js/config.js',
  'js/core.js',
  'js/cloud.js',
  'js/sync.js',
  'js/auth-ui.js',
  'vendor/supabase.js',
  'vendor/tailwind.css'
];
for (const asset of required) {
  if (!html.includes(asset)) fail('index.html 未引用 ' + asset);
  if (!existsSync(join(web, asset))) fail('缺少资源 ' + asset);
}
if (/cdn\.tailwindcss\.com/.test(html)) fail('index.html 仍然引用 Tailwind CDN');
if (/service_role\s*['":=]/.test(html)) fail('前端出现了 service_role 密钥赋值，请检查');

console.log('[build] index.html     ' + size(join(web, 'index.html')));
console.log('[build] 完成，可直接把 web/ 目录部署到 Cloudflare Pages。');
