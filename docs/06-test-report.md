# 测试报告

- 测试日期：2026-11-25
- 测试环境：Windows（Lenovo 笔记本）、Node.js v24.21.0、Microsoft Edge 158.0.4370.33（headless + CDP）、PGlite 0.2.17、Tailwind 3.4.19、supabase-js 2.x
- 测试对象：`fandazi-cloud/web/` 静态站点 + `supabase/schema.sql`
- 测试方式：纯函数单元测试、PostgreSQL（WASM）RLS 实测、真实 Chromium 浏览器 E2E（本地 Mock Supabase）
- **结论：134 项断言全部通过**（115 项自动化 + 19 项真实 Supabase 登录态）；真实邮件点击、Cloudflare 域名、真实手机仍不在本机可测范围，详见第 8 节。

> 原始 E2E 输出：[`../tests/artifacts/e2e-output.txt`](../tests/artifacts/e2e-output.txt)
> 截图：[`../tests/artifacts/`](../tests/artifacts/)

---

## 1. 总览

| 层级 | 用例数 | 通过 | 失败 | 说明 |
| --- | ---: | ---: | ---: | --- |
| 纯函数单元测试 | 14 | 14 | 0 | 规范化、校验、导入导出、冲突决策、重试 |
| 数据库 RLS / 触发器 | 24 | 24 | 0 | 两个 authenticated + anon，四类策略与版本防伪 |
| 浏览器 E2E（账号/迁移） | 13 | 13 | 0 | 注册、验证、登录、旧数据迁移、刷新恢复 |
| 浏览器 E2E（同步/冲突/备份/图表） | 57 | 57 | 0 | 双设备、隔离、离线重试、冲突、导入导出、统计回归、改密 |
| 浏览器 E2E（未配置纯本机） | 7 | 7 | 0 | 无 Supabase 配置时的降级、面板、导出 |
| **真实 Supabase 登录态 E2E** | **19** | **19** | **0** | 真实账号登录、JSONB 写入、刷新、第二设备、双账号 RLS |
| **合计** | **134** | **134** | **0** | — |

浏览器控制台错误：0（仅负向登录测试产生预期的 HTTP 400 资源日志，已在断言中排除）。

## 2. 单元测试（14/14）

命令：

```bash
node tests/unit/core.test.mjs
```

覆盖：

1. `normalizeDishes`：同名去重、价格 0.1 精度与非法值、类别自动猜测、60 上限。
2. `normalizeStats`：非今日 `today` 归零、负数/超限夹紧、非法项丢弃。
3. `normalizeHistory`：空 items/非法时间丢弃、日期时间重算、倒序、500 上限、`source` 归一。
4. `snapshotCounts` / `summarizeSnapshot`：菜品、记录、统计键、抽到次数、天数、千卡。
5. `buildExport` + `validateBackup` 往返：包含 settings，计数与元信息一致。
6. 坏 JSON、未来 schema、错误字段类型：正确拒绝。
7. 裸快照兼容与清洗警告（重复菜名）。
8. `diffImport`：记录数量/id 缺失时报告问题。
9. `decideLoginSync`：空云端四分支（初始化/本机草稿/账号本机数据/旧数据迁移）。
10. `decideLoginSync`：云端有数据时的拉取、推送、冲突分支。
11. `decidePushResult` 与指数退避（3s→8s→20s→45s→90s→180s）。
12. `migrateLegacy`：旧三键结构与计数。
13. 时间格式化：`HH:mm`、`YYYY-MM-DD HH:mm`、刚刚/分钟前。
14. 规范 JSON / 快照哈希不受键顺序影响。

## 3. 数据库 RLS 与触发器（24/24）

命令：

```bash
node tests/db/rls.test.mjs
```

使用 PGlite 执行 `supabase/schema.sql`，并用 `auth.users`、`auth.uid()`、`anon`/`authenticated` 角色模拟 Supabase 环境。

### 3.1 结构与权限（5 项）

- RLS 已启用；
- RLS 为 `FORCE`（表 owner 也不能绕过）；
- SELECT / INSERT / UPDATE / DELETE 四条策略齐备；
- `anon` 没有任何表权限；
- `authenticated` 恰好拥有四类 DML。

### 3.2 跨用户隔离（12 项）

- 用户 A 插入自己的行成功，version=1；
- A 伪造 B 的 `user_id` → 触发器改回 A；
- A 只能 SELECT 到自己 1 行；
- B 只能 SELECT 到自己 1 行；
- A UPDATE B 的行 → 0 行；
- A UPDATE 自己的行 → 成功，version=2；
- 客户端伪造 `version=999` → 触发器仍只 +1（变为 3）；
- UPDATE 不能把 `user_id` 转让给 B；
- 过期 version=0 条件更新 → 0 行（乐观锁）；
- A DELETE B 的行 → 0 行；
- B 的数据仍在；
- 删除 Auth 用户后，其 `fandazi_data` 级联删除。

### 3.3 anon / 约束（3 项）

- anon SELECT 被拒绝；
- anon INSERT 被拒绝；
- `data` 为 JSON 数组时被 CHECK 约束拒绝。

> 该测试验证的是 SQL 语义与策略本身；真实 Supabase 的 JWT/网关行为仍需在项目里复测（见第 8 节）。

## 4. 浏览器 E2E：账号与迁移（13/13）

命令（需 Edge + 本地服务器）：`scripts/test-e2e.ps1` 中的 `tests/e2e/auth-smoke.mjs`。

| # | 场景 | 结果 |
| --- | --- | --- |
| 1 | 首次访问进入“准备菜单” | ✅ |
| 2 | 未登录可建立本机菜单 | ✅ |
| 3 | 注册后账号为未验证状态 | ✅ |
| 4 | 界面显示待验证邮箱 | ✅ |
| 5 | 未验证邮箱登录被拒绝并提示 | ✅ |
| 6 | 首次登录检测到旧数据并请求确认 | ✅ |
| 7 | 用户确认前不写云端 | ✅ |
| 8 | 确认后旧菜单上传成功 | ✅ |
| 9 | 云端初始版本为 1 | ✅ |
| 10 | 刷新后直接回首页（不卡在首次设置） | ✅ |
| 11 | 刷新后菜单从云端恢复 | ✅ |
| 12 | 刷新后保持登录并显示邮箱 | ✅ |
| 13 | 控制台无错误 | ✅ |

截图：`tests/artifacts/e2e-auth-home.png`、`e2e-auth-failure.png`（失败时自动留证，本次未产生）。

### 4.1 未配置 Supabase 的纯本机模式（7/7）

| # | 场景 | 结果 |
| --- | --- | --- |
| 1 | 未配置时仍可进入本机模式 | ✅ |
| 2 | 状态显示“仅本机” | ✅ |
| 3 | 账号面板提示连接 Supabase | ✅ |
| 4 | 连接配置表单只有一个（无重复 id） | ✅ |
| 5 | 未登录不显示“上传本机旧数据” | ✅ |
| 6 | 未登录也能导出完整 JSON | ✅ |
| 7 | 控制台无错误 | ✅ |

截图：[`e2e-guest-config.png`](../tests/artifacts/e2e-guest-config.png)。

## 5. 浏览器 E2E：同步、冲突、备份、图表（57/57）

命令对应 `tests/e2e/full.mjs`。

### A. 双设备与隔离（18 项）

- A 注册并导入登录前数据；
- A 新增记录自动上传；
- 云端菜品数量正确；
- B（独立浏览器上下文，模拟另一设备）登录后读到同一菜单；
- B 读到同一记录；
- B 显示当前用户邮箱；
- B 新增菜品后云端更新；
- A 手动同步后看到 B 的菜品；
- A 本地快照包含该菜品；
- B 同步后看到 A 新增的记录（双向）；
- 新用户 C 看不到 A 的菜单；
- C 看不到 A 的记录；
- C 写入不影响 A 的云端数据；
- 两个用户 user_id / 数据行独立；
- A 退出后回到本机访客数据；
- 退出不删除云端；
- 重新登录恢复云端数据。

### B. 离线与冲突（13 项）

- D 首次登录初始化空云端；
- 断网修改后状态“待同步/离线”；
- 断网修改写入待上传队列；
- 断网期间云端无该修改；
- 待上传队列保留修改；
- 恢复网络后**自动重试**补传成功（未手动点击）；
- 云端版本被其他设备推进后，旧设备上传弹出冲突；
- 冲突弹窗展示本机与云端数据量；
- 选择“使用云端”后本地切到云端；
- 本机冲突数据未覆盖云端；
- 本机修改已自动备份（`conflict-local`）；
- 明确选择“用本机覆盖”后云端写入本机数据；
- 覆盖前已自动备份云端（`conflict-cloud`）。

### C. 统计、备份、密码（26 项）

- 三条记录均同步；
- 历史页“记录餐次”与原始数据一致；
- 统计饼图中心千卡与原始数据重算一致；
- 时间轴条数与记录数一致；
- 膳食摄入饼图正常绘制（`conic-gradient`）；
- 导出 JSON 含完整记录与元信息；
- 导出包含菜品与价格；
- 导出前自动备份；
- 导入前展示待导入数量；
- 导入后菜品生效；
- 导入后历史数量一致；
- 导入前自动备份（`before-import`）；
- 导入结果同步云端；
- 可以找到“导入前自动备份”；
- 恢复备份后回到导入前状态且记录完整；
- 修改密码界面提示成功；
- Supabase Auth 中密码已更新；
- 旧密码登录被拒绝；
- 新密码可以登录；
- 找回密码请求已发送；
- 找回密码界面提示明确；
- 5 台模拟设备控制台均无错误。

截图：

- [`e2e-sync-home.png`](../tests/artifacts/e2e-sync-home.png)：登录后首页（账号与同步状态）
- [`e2e-history-chart.png`](../tests/artifacts/e2e-history-chart.png)：历史页饼图/时间轴/统计
- [`e2e-offline-synced.png`](../tests/artifacts/e2e-offline-synced.png)：离线补传后的状态

![历史页图表](../tests/artifacts/e2e-history-chart.png)

## 5.1 真实 Supabase 连通性验证（2026-11-25 17:10）

用户提供了 publishable key 后，使用真实项目 `https://rszrghdtyuxrbdcmohaj.supabase.co` 做了一次**不创建用户、不写入数据**的连通性验证：

| 检查 | 结果 |
| --- | --- |
| 前端识别配置（URL/key/isConfigured） | ✅ true |
| 账号面板显示登录/注册（不再提示“还差一步”） | ✅ |
| 本地非法邮箱校验（不发网络请求） | ✅ 提示“请输入正确的邮箱地址” |
| 真实 Auth 错误登录 | ✅ HTTP 400 `invalid_credentials`，前端显示“邮箱或密码不正确” |
| 真实 Auth 健康检查 | ✅ HTTP 200，GoTrue v2.198.0 |
| anon 直接读 `fandazi_data` | ✅ HTTP 401，`42501 permission denied for table fandazi_data` |
| 浏览器控制台 | 仅预期的 400/401 资源日志，无 JS 错误 |

截图：[`live-supabase-panel.png`](../tests/artifacts/live-supabase-panel.png)。

### 5.2 SQL Editor 实际执行与自检

在 Supabase Dashboard 的 SQL Editor 中实际执行了 `supabase/schema.sql`，结果 `Success. No rows returned`；随后自检：

| 检查 | 结果 |
| --- | --- |
| `rls_enabled` | true |
| `rls_forced` | true |
| `policy_count` | 4 |
| `anon_grants` | 0 |

## 5.3 真实 Supabase 登录态 E2E（19/19）

在 Supabase Dashboard 中创建两个 **Auto Confirm** 测试账号（仅用于测试，测试后已删除并级联清理数据）：

- A：`fandazi.e2e.20261125@example.com`
- B：`fandazi.e2e.b.20261125@example.com`

使用真实 Supabase（非 Mock）运行 `tests/live-real.mjs`：

| # | 场景 | 结果 |
| --- | --- | --- |
| 1 | A 真实邮箱密码登录 | ✅ |
| 2 | 云端初始化并同步 | ✅ |
| 3 | 新增菜品自动上传 | ✅ |
| 4 | 记录一餐自动上传 | ✅ |
| 5 | A 用自己的 token 读取 REST | ✅ |
| 6 | A 只读到自己的行 | ✅ |
| 7 | 云端 JSONB 含新增菜品 | ✅ |
| 8 | 云端 JSONB 含一条历史记录 | ✅ |
| 9 | 刷新后保持登录 | ✅ |
| 10 | 刷新后从云端恢复菜品 | ✅ |
| 11 | 第二设备登录同一账号 | ✅ |
| 12 | 第二设备读到同一菜品 | ✅ |
| 13 | 第二设备读到同一记录 | ✅ |
| 14 | B 真实登录并初始化自己的空数据 | ✅ |
| 15 | B 看不到 A 的菜品 | ✅ |
| 16 | B 只读到自己一行 | ✅ |
| 17 | B 的 token 无法读取 A 的行（RLS） | ✅ |
| 18 | B 的云端数据为空 | ✅ |
| 19 | 浏览器无未预期错误 | ✅ |

截图：[`live-real-a-home.png`](../tests/artifacts/live-real-a-home.png)、[`live-real-device2.png`](../tests/artifacts/live-real-device2.png)、[`live-real-isolation.png`](../tests/artifacts/live-real-isolation.png)。

> 测试账号与数据已通过 Dashboard 删除；`fandazi_data` 的 `user_id` 外键为 `ON DELETE CASCADE`，删除用户会同步清理其数据。

## 6. 需求覆盖对照

| 需求 | 验证方式 | 结果 |
| --- | --- | --- |
| 邮箱注册 / 登录 / 验证提示 | E2E 1–9 | ✅ |
| 退出登录 | E2E A | ✅ |
| 密码找回 / 修改密码 | E2E C | ✅（真实邮件点击除外） |
| 登录状态持久化 / 刷新恢复 | E2E 10–12 | ✅ |
| 显示当前邮箱 | E2E 12 / B | ✅ |
| 未登录不能读他人数据 | RLS 3 / E2E C | ✅ |
| JSONB 保存菜品/价格/分类/历史/统计/设置 | 单元 + E2E | ✅ |
| RLS 四策略 | DB 5 + 12 | ✅ |
| 前端无 service_role | 代码审查 + 构建检查 | ✅ |
| 登录拉取 / 修改上传 / 刷新同步 | E2E A | ✅ |
| 云端不存在初始化 | E2E D | ✅ |
| 本地缓存 / 最近同步时间 / 状态 | E2E + 截图 | ✅ |
| 网络异常不丢修改 / 重试 | E2E B | ✅ |
| 版本检测 / 不静默覆盖 | E2E B + DB | ✅ |
| JSON 导出 / 导入 | E2E C | ✅ |
| 首次登录旧数据检测 | E2E 6–8 | ✅ |
| 云端非空不自动覆盖 | E2E 6 / 用户指南 | ✅ |
| 导入前备份 / 导入后核对 | E2E C | ✅ |
| 饼图/时间轴/统计回归 | E2E C | ✅ |
| 双设备双向同步 | E2E A | ✅ |
| 双用户隔离 | E2E A + DB | ✅ |

## 7. 测试中发现并修复的问题

| # | 问题 | 处理 |
| --- | --- | --- |
| 1 | 新设备登录后，页面可能停在“首次准备菜单”而看不到云端菜品 | `applySnapshot` 在首次启动且已有菜品时自动回到首页；E2E 10 回归 |
| 2 | Tailwind 从 CDN 改为本地构建时，pnpm 虚拟目录导致 CLI 找不到依赖 | 构建脚本动态定位 `.pnpm/tailwindcss@*` 并设置 `NODE_PATH` |
| 3 | 数据库脚本不必要的 `pgcrypto` 在 PGlite 中不可用 | 移除扩展依赖（主键/版本不依赖它），Supabase 仍可执行 |
| 4 | E2E Mock 的 PostgREST 路径带 `/mock-supabase` 前缀导致 404 | 测试后端按子路径匹配；非产品 bug |
| 5 | “伪造 version”测试预期错误（B 的当前版本就是 1） | 修正为过期版本 0；产品逻辑不变 |
| 6 | PowerShell 执行策略阻止一键 E2E | 文档/脚本使用 `-ExecutionPolicy Bypass`（仅当前进程） |

## 8. 未在本机验证的部分（不计入通过）

| 项目 | 原因 | 上线前必须做 |
| --- | --- | --- |
| 真实邮箱验证 / 找回密码点击 | 需要真实 SMTP 与收件箱；本轮用 Auto Confirm 测试账号 | 注册后点邮件链接；测试过期/重发 |
| `PASSWORD_RECOVERY` 真实链接 | 同上 | 走完整找回流程，确认打开“设置新密码” |
| Cloudflare Pages 线上 HTTPS / 响应头 | 需要 GitHub/Cloudflare 账号，本机未登录 | 按 03 文档部署，`curl -I` 验证 |
| 真实手机 / iOS Safari | 本机只有 Edge（Chromium），手机用 430×932 视图模拟 | 用 iPhone/Android 各登录一次 |
| 真实双物理设备同时在线 | 真实云端已用两个隔离浏览器上下文验证；仍非实体手机 | 手机 + 电脑同时操作 |
| 实时协同编辑 | 阶段一不要求 | 不需要 |
| 生产级压力/并发 | 未做 | 个人使用量级通常无需 |

## 9. 复现方式

```bash
cd fandazi-cloud
pnpm install
pnpm build
pnpm test          # 14
pnpm test:db       # 24
pnpm test:e2e      # 77（Windows + Edge）
```

E2E 说明：

- `scripts/test-e2e.ps1` 会自动启动本地静态服务器（若未运行）和无头 Edge（CDP），依次执行账号/迁移、同步/冲突/备份/图表、纯本机三组 Mock 测试后清理。
- 若系统禁止脚本执行，使用：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-e2e.ps1
  ```
- 若 Node 不在 PATH，可先设置 `NODE_BIN` 指向 `node.exe`。
- Mock E2E 使用 `tests/e2e/mock-supabase.mjs`，不会写入任何真实数据。
- 真实登录态测试：先在 Supabase Dashboard 创建两个 **Auto Confirm** 测试账号，填入 `tests/live-real.mjs` 顶部常量，再运行：
  ```bash
  node tests/live-real.mjs
  ```
  本轮测试账号已删除；该脚本默认账号也会因此失效，复跑前需重新创建。
- 截图与原始输出位于 `tests/artifacts/`，随项目一起交付，也可在测试报告中直接查看。

## 10. 结论

- 纯前端逻辑、SQL 权限、浏览器端账号/同步/迁移/备份/图表均通过自动化验证。
- 真实 Supabase 已完成：Schema/RLS 实际执行与自检、真实登录、JSONB 写入、刷新恢复、第二设备读取、双账号 RLS 隔离（19/19）。
- 代码已满足“第一阶段：登录拉取、修改上传、刷新同步、冲突提示、离线保留、导入导出”的目标。
- **仍未完成**：真实邮件点击、Cloudflare Pages 线上部署、真实手机/Safari。详见 [`07-unfinished.md`](07-unfinished.md)。

