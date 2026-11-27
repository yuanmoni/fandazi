# 饭搭子 · 云端版

> 在原单文件网页的基础上，增加 **Supabase 邮箱账号、云端 JSONB 数据、PostgreSQL RLS、多设备同步和旧数据迁移**。
> 原页面结构、Tailwind 配色、随机规则、营养估算、饼图/时间轴统计口径全部保留；原始 HTML 只读备份在 `original/`。

## 当前状态

| 模块 | 状态 |
| --- | --- |
| 静态页面 / 本地 Tailwind / 入口 `index.html` | ✅ 已完成并测试 |
| 邮箱注册、登录、验证提示、退出、找回、改密、会话持久化 | ✅ 代码与浏览器 E2E 测试完成 |
| 数据库建表、版本触发器、RLS 四策略 | ✅ SQL 已在真实项目执行；PGlite 24 项 + 真实自检（true/true/4/0）通过 |
| 多设备同步、本地缓存、待上传队列、自动重试、版本冲突 | ✅ 浏览器双设备/断网 E2E + 真实云端第二设备通过 |
| JSON 导出 / 导入 / 导入前备份 / 数量校验 / 恢复 | ✅ E2E 通过 |
| 真实 Supabase 项目联调 | ✅ 真实登录、JSONB 写入、刷新恢复、双设备读取、双账号 RLS 隔离 19/19；测试账号与数据已删除 |
| Cloudflare Pages 部署结构 | ⏸ 结构/上传包就绪；账号邮箱验证卡住，未创建项目、未上线 |
| 真实邮件点击、真实手机双端 | ⏳ 未完成（需要你的收件箱与设备） |

## 一分钟本地运行

```bash
cd fandazi-cloud
pnpm install
pnpm build          # 编译本地 Tailwind + 复制 supabase-js
pnpm serve          # http://127.0.0.1:4173
```

配置已预填；如果清空 `web/js/config.js` 的两项，页面会进入“仅本机”模式，原有功能仍全部可用。
当前 [`web/js/config.js`](web/js/config.js) 已填入发布密钥对应的项目；如果要换成自己的项目，替换 `supabaseUrl` 与 `supabaseAnonKey` 后重新打开页面。

> 当前 `siteUrl` 设为 `http://fandazi.yyy`（按你的指定）。该域名目前无法解析 DNS，只影响验证邮件/找回密码的回跳；登录与同步仍使用上面的 Supabase 项目 URL。上线前请把 `siteUrl` 改成实际可访问的 HTTPS 域名，并加入 Supabase 的 Redirect URLs。

## 交付物索引

| 文档 | 内容 |
| --- | --- |
| [`docs/01-audit-and-plan.md`](docs/01-audit-and-plan.md) | 项目审计报告与改造计划 |
| [`docs/02-supabase-setup.md`](docs/02-supabase-setup.md) | Supabase 建库、Auth、邮件、RLS 配置 |
| [`docs/03-cloudflare-pages.md`](docs/03-cloudflare-pages.md) | GitHub + Cloudflare Pages 部署 |
| [`docs/04-user-guide.md`](docs/04-user-guide.md) | 注册登录、同步状态、冲突处理、迁移 |
| [`docs/05-backup-restore.md`](docs/05-backup-restore.md) | JSON 备份、导入、旧域名数据迁移 |
| [`docs/06-test-report.md`](docs/06-test-report.md) | 单元 / 数据库 RLS / 浏览器 E2E 测试报告 |
| [`docs/07-unfinished.md`](docs/07-unfinished.md) | 未完成事项与需要你操作的部分 |
| [`docs/08-sync-design.md`](docs/08-sync-design.md) | 同步状态机、数据模型、冲突判定与边界情况 |

## 目录结构

```
fandazi-cloud/
├─ original/                 # 原始 HTML 只读备份（不部署）
├─ web/                      # Cloudflare Pages 部署根目录
│  ├─ index.html             # 原页面 + 账号/同步入口（最小改动）
│  ├─ js/
│  │  ├─ config.js           # Supabase URL / anon key
│  │  ├─ core.js             # 纯函数：规范化、校验、导入导出、冲突决策
│  │  ├─ cloud.js            # Supabase Auth + PostgREST 网关
│  │  ├─ sync.js             # 同步引擎：待上传队列、版本、重试、冲突
│  │  └─ auth-ui.js          # 账号面板、迁移/冲突/导入导出 UI
│  ├─ vendor/                # 本地 tailwind.css + supabase.js（构建产物）
│  ├─ _headers               # Cloudflare Pages 安全响应头
│  ├─ 404.html
│  └─ robots.txt
├─ supabase/schema.sql       # 建表 + 触发器 + RLS + 授权（可重复执行）
├─ tests/                    # unit / db / e2e
├─ scripts/                  # build / serve / test-e2e
└─ docs/
```

## 关键设计

- **不重写业务**：原 `index.html` 的业务函数、随机、营养估算、统计全部保留；只把 `readStore/writeStore` 做成按 `user_id` 分命名空间，并暴露 `FandaziApp` 快照接口。
- **单个 JSONB 快照**：`{schema, dishes, stats, history, settings}` 原样保存，图表在客户端重算，不改变任何统计口径。
- **乐观锁**：数据库触发器强制 `version = version + 1`，上传时 `where version = 上次版本`；版本不一致弹出冲突，绝不静默覆盖。
- **先本地后云端**：所有修改先写 localStorage 待上传队列，再 1.2 秒防抖上传；断网保留并指数退避重试。
- **账号隔离**：登录后使用 `fandazi.u.<uid>.*` 键；退出恢复访客数据；旧键永不删除。
- **只使用 anon/publishable key**：service_role 不进入前端，数据安全靠 RLS。

## 测试

```bash
pnpm test         # 14 项纯函数单元测试
pnpm test:db      # 24 项 PostgreSQL RLS / 触发器测试（PGlite）
pnpm test:e2e     # 77 项浏览器 E2E（Windows + Edge + 本地 Mock Supabase）
node tests/live-real.mjs  # 19 项真实 Supabase 登录态 E2E（需先创建 Auto Confirm 测试账号）
```

E2E 结果与截图见 [`docs/06-test-report.md`](docs/06-test-report.md)；原始输出在 `tests/artifacts/e2e-output.txt`。
真实 Supabase 已完成连通性、Schema/RLS 自检、真实登录、JSONB 写入、第二设备与双账号隔离；测试账号已删除。

## 安全底线

- 前端只使用公开的 publishable key（已预填在 `web/js/config.js`）；仓库没有 service_role。
- `anon` 没有任何表权限；`authenticated` 只能对自己的行做四类 DML。
- 密码全部由 Supabase Auth 处理，前端不保存明文密码。
- 前端上传前会做快照规范化与版本检查；数据库再次用触发器兜底。

## 未完成事项

真实邮件点击、Cloudflare Pages 上线、真实手机双端测试仍需要你的环境；真实登录与云端同步已完成。详见 [`docs/07-unfinished.md`](docs/07-unfinished.md)。

