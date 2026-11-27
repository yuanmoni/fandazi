# Supabase 配置说明

> 当前交付的 [`../web/js/config.js`](../web/js/config.js) 已预填发布密钥对应的项目
> `https://rszrghdtyuxrbdcmohaj.supabase.co`。如果你要换成自己的项目，按本文替换 URL 与 anon/publishable key 即可。
> 2026-11-25 已在真实项目执行 `schema.sql` 并通过自检：RLS enabled/forced、4 条策略、anon 0 权限；真实登录态 E2E 19/19 通过。
> 当前 `siteUrl` 指定为 `http://fandazi.yyy`；Supabase Site URL 同为该地址，Redirect URLs 已同时加入 `http://fandazi.yyy`、`http://fandazi.yyy/**`、`https://fandazi.yyy`、`https://fandazi.yyy/**`。该域名目前无法解析 DNS，必须先在 DNS 中配置，验证/找回邮件才能回跳。正式环境建议改为 HTTPS。
> 注意：`http://fandazi.yyy` 无法解析，不能作为 Supabase 项目 URL；自定义域名必须是可解析的 HTTPS 地址。

> 目标：创建一个免费 Supabase 项目，执行一次 SQL，开启邮箱登录，拿到 **Project URL** 和 **anon/publishable key**，填进 `web/js/config.js`。
> 不需要购买任何资源；不要在前端使用 service_role。

---

## 1. 创建项目

1. 打开 <https://supabase.com/dashboard>，注册/登录。
2. **New project**：
   - Name：`fandazi`（随意）
   - Database Password：生成一个强密码并自己保存（网页不使用它，只用于数据库管理）
   - Region：建议 **Northeast Asia (Tokyo)** 或 **Southeast Asia (Singapore)**，离中国大陆相对近
   - Plan：Free
3. 等待项目初始化完成（约 1–2 分钟）。

> 网络提示：Supabase 在中国大陆的可达性不稳定。若你的用户主要在中国大陆，上线前务必用目标网络实测；必要时使用自定义域名/代理方案。本项目不包含任何付费代理或翻墙配置。

## 2. 执行数据库 SQL

1. 左侧 **SQL Editor** → **New query**。
2. 打开本项目的 [`../supabase/schema.sql`](../supabase/schema.sql)，**整段复制**到编辑器。
3. 点击 **Run**。脚本可重复执行（`drop policy if exists` / `create ... if not exists`）。
4. 看到 `Success. No rows returned` 即成功。

脚本会创建：

| 对象 | 作用 |
| --- | --- |
| `public.fandazi_data` | 每个用户一行完整 JSONB 快照 |
| `fandazi_data_before_write()` + 触发器 | 强制 `user_id`、`version+1`、刷新 `updated_at` |
| 4 条 RLS 策略 | SELECT / INSERT / UPDATE / DELETE 各自只允许本人 |
| 授权 | `anon` 无权限；`authenticated` 仅四类 DML |

### 2.1 自检 SQL

在 SQL Editor 执行：

```sql
-- 应为 t / t
select relrowsecurity as rls_enabled, relforcerowsecurity as rls_forced
from pg_class where oid = 'public.fandazi_data'::regclass;

-- 应为 4 行：DELETE / INSERT / SELECT / UPDATE
select policyname, cmd, roles
from pg_policies
where schemaname = 'public' and tablename = 'fandazi_data'
order by cmd;

-- 应为 0 行（anon 没有任何 grant）
select grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public'
  and table_name = 'fandazi_data'
  and grantee = 'anon';
```

> 在 Supabase Dashboard 的 Table Editor 里可能“看不到别人的数据”，这是 RLS/FORCE 的正常表现；不要因此关闭 RLS。

## 3. 开启邮箱认证

左侧 **Authentication**：

### 3.1 Providers → Email

- **Enable Email provider**：开启
- **Confirm email**：建议开启（满足“邮箱验证”要求）
- **Secure email change**：按需开启
- 其他（Magic Link、OTP）不需要

> 如果只想先快速联调，可以暂时关闭 Confirm email；但正式环境应保持开启，否则任何人都能用未验证邮箱注册。

### 3.2 URL Configuration

- **Site URL**：填你的正式站点，例如
  `https://fandazi.pages.dev`
- **Redirect URLs**（每条一行）：
  ```
  https://fandazi.pages.dev
  https://fandazi.pages.dev/**
  http://127.0.0.1:4173
  http://127.0.0.1:4173/**
  http://localhost:4173
  http://localhost:4173/**
  ```
  把 `fandazi.pages.dev` 换成你的实际 Pages 域名。使用自定义域名时，把自定义域名也加进去。

> 验证邮件 / 找回密码邮件里的链接会跳回 **Site URL**，并在 URL hash 中带上 token。本站用 `detectSessionInUrl` 自动识别；如果 Redirect URL 不在白名单，Supabase 会拒绝跳转。

### 3.3 邮件模板（可选，建议中文化）

**Authentication → Email Templates**：

- Confirm signup：主题如“确认你的饭搭子邮箱”，正文保留 `{{ .ConfirmationURL }}`
- Reset password：主题如“重置饭搭子密码”，正文保留 `{{ .ConfirmationURL }}`

默认 SMTP 有较低的发信频率限制。正式使用建议在 **Authentication → SMTP Settings** 配置自己的 SMTP（如 Resend、SendGrid、阿里云邮件推送等，是否收费由你自行决定）。本项目不代购、不绑定任何付费服务。

### 3.4 速率限制（可选）

**Authentication → Rate Limits**：默认值通常够个人使用。若测试时频繁注册触发限制，可临时调高，上线前再恢复合理值。

## 4. 获取密钥

左侧 **Project Settings → API**：

| 字段 | 用途 | 是否可公开 |
| --- | --- | --- |
| Project URL | `https://xxxx.supabase.co` | 是 |
| `anon` public key / `publishable` key | 前端 `apikey` + Authorization | **是**（受 RLS 保护） |
| `service_role` secret | 绕过 RLS 的管理密钥 | **绝对不可以**放前端/仓库 |

> 本项目只需要 Project URL 与 anon/publishable key。`service_role` 一旦进入前端或 Git 历史，必须立刻在 Supabase 轮换。

## 5. 填入前端配置

编辑 [`../web/js/config.js`](../web/js/config.js)：

```js
var defaults = {
  supabaseUrl: 'https://abcdefghijklmn.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9....', // 或 sb_publishable_...
  siteUrl: '',        // 留空自动取当前站点根路径；也可显式填 https://fandazi.pages.dev/
  table: 'fandazi_data',
  allowGuest: true,
  pollIntervalMs: 0,
  requestTimeoutMs: 20000
};
```

- `supabaseUrl` 不要带结尾 `/`。
- `siteUrl` 留空时取 `location.origin + 路径目录`，通常正确；如果部署在子路径或自定义域名，建议显式填写。
- 不要把 `service_role` 填进去。

### 5.1 临时在浏览器里试配置（可选）

不想改文件时，可在控制台执行后刷新：

```js
localStorage.setItem('fandazi.cloud.override', JSON.stringify({
  supabaseUrl: 'https://xxxx.supabase.co',
  supabaseAnonKey: 'sb_publishable_xxx'
}));
location.reload();
```

这只影响当前浏览器；正式部署仍应修改 `config.js`，否则每个访客都要自己填。

## 6. 本地联调步骤

```bash
cd fandazi-cloud
pnpm install
pnpm build
pnpm serve
```

打开 <http://127.0.0.1:4173>：

1. 右上角/首页账号入口 → 注册一个邮箱。
2. 如果开启 Confirm email：去邮箱点确认链接（本地地址需已在 Redirect URLs 白名单）。
3. 登录后，账号面板应显示“已同步”，Supabase Table Editor → `fandazi_data` 出现一行。
4. 手机浏览器打开同一地址，登录同一账号，应看到同一份菜单与记录。
5. 用另一个邮箱注册，确认看不到第一个账号的数据。

### 6.1 用 curl 做基础连通性检查

```bash
# 200 表示 URL 与 key 基本可用（不同版本返回体略有差异）
curl -i "https://xxxx.supabase.co/auth/v1/health" \
  -H "apikey: YOUR_ANON_KEY"

# 用 anon 直接读表应被拒绝（401/403），这是 RLS 生效的表现
curl -i "https://xxxx.supabase.co/rest/v1/fandazi_data?select=user_id&limit=1" \
  -H "apikey: YOUR_ANON_KEY" \
  -H "Authorization: Bearer YOUR_ANON_KEY"
```

## 7. 常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 页面提示“云端还没有 fandazi_data 表” | 未执行 SQL 或执行到错误项目 | 在目标项目 SQL Editor 重跑 `schema.sql` |
| `Invalid API key` | URL / key 填错，或复制了 service_role 的部分 | 重新复制 anon/publishable key |
| `new row violates row-level security policy` | 登录用户与 `user_id` 不一致，或策略被改 | 确认使用 `schema.sql` 原版策略，不要加 `using(true)` |
| `permission denied for table fandazi_data` | 没有给 `authenticated` grant，或用了 anon | 重跑 SQL 的 grant 部分 |
| 注册后登录提示“邮箱还没有验证” | Confirm email 开启且未点邮件 | 去邮箱确认，或在账号面板重发验证邮件 |
| 邮件里的链接 404 / 跳转失败 | Site URL / Redirect URLs 未配置 | 在 Authentication → URL Configuration 添加 |
| 一直“连不上 Supabase” | 网络不可达、URL 错误、CORS 被 CSP 拦 | 先 curl 测试；检查 `_headers` 的 `connect-src` 是否包含你的 Supabase 域名 |
| 修改密码后其他设备被登出 | Supabase 的预期行为 | 重新登录即可，数据不受影响 |
| 表格里看不到数据 | RLS + FORCE，Dashboard 当前角色无对应 JWT | 属正常；用应用登录查看，或使用 service_role 管理查询（不要放前端） |

## 8. 安全清单（上线前逐项打勾）

- [ ] `schema.sql` 已在**生产项目**执行
- [ ] RLS enabled + forced，四条策略存在
- [ ] `anon` 无表权限，`authenticated` 仅有四类 DML
- [ ] 前端只出现 anon/publishable key
- [ ] 仓库与 Git 历史中没有 service_role
- [ ] Confirm email 已开启（或明确接受风险）
- [ ] Site URL / Redirect URLs 使用正式 HTTPS 域名
- [ ] 已用两个账号实测数据隔离
- [ ] 已实际导出一次 JSON 并成功导入
