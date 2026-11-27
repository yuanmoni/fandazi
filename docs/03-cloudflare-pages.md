# Cloudflare Pages 部署说明

> 目标：把 `web/` 目录作为纯静态站点发布到 `https://<project>.pages.dev`，自动获得 HTTPS。
> 本项目不需要服务器、不需要数据库代理、不需要购买域名；Cloudflare Pages 免费额度足够个人使用。

---

## 0. 部署前确认

```bash
cd fandazi-cloud
pnpm install
pnpm build
pnpm serve
```

- 打开 <http://127.0.0.1:4173> 能正常显示原页面。
- `web/vendor/tailwind.css`、`web/vendor/supabase.js` 存在（构建产物）。
- `web/js/config.js` 已填入 Supabase URL / anon key（或先留空，上线后再补）。
- `web/index.html` 是唯一入口，没有绝对路径 `/Users/...` 之类的本地引用。

## 1. 推送到 GitHub

在 `fandazi-cloud/` 目录（**不是它的父目录**）执行：

```bash
git init
git add .
git commit -m "feat: 饭搭子云端版（Supabase 账号 + 多设备同步）"
git branch -M main
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

仓库根目录应直接看到 `web/`、`supabase/`、`docs/`、`package.json`。

`.gitignore` 已排除 `node_modules/`、`.edge-*/`、`tests/artifacts/`；`web/vendor/` 需要提交（否则 Pages 上没有 CSS/SDK）。

> 如果你还没有 GitHub 仓库：先在 GitHub 网页新建一个空仓库（不要勾选自动生成 README），再执行上面的 `git remote add` / `push`。

### 1.1 不走 GitHub：直接上传（最快）

如果只想先上线，可跳过 GitHub：

1. 在项目根目录生成只含 `web/` 内容的 zip（仓库已附带 `fandazi-web.zip`）：
   ```powershell
   Compress-Archive -Path .\web\* -DestinationPath ..\fandazi-web.zip -Force
   ```
2. Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Upload assets**。
3. 项目名填 `fandazi`，把 `fandazi-web.zip` 拖进去，点击 **Deploy site**。
4. 拿到 `https://<project>.pages.dev` 后，按第 3 节配置 Supabase Site URL / Redirect URLs。

> 直接上传的缺点是后续更新需要重新上传；长期维护建议用 Git 集成。两种方式部署的都是同一个 `web/` 目录。

## 2. 创建 Cloudflare Pages 项目
1. 登录 <https://dash.cloudflare.com/>。
2. 左侧 **Workers & Pages** → **Create** → **Pages** → **Connect to Git**。
3. 授权 GitHub，选择刚推送的仓库。
4. 填写构建配置：

| 配置项 | 值 |
| --- | --- |
| Project name | `fandazi`（可改，决定默认域名） |
| Production branch | `main` |
| Framework preset | `None` |
| Build command | 留空（推荐，资源已提交） |
| Build output directory | `web` |
| Root directory | 留空 |

5. 点击 **Save and Deploy**。

首次部署完成后，得到：

```
https://fandazi.pages.dev
```

（实际域名以 Cloudflare 显示为准；`fandazi` 可能已被占用，换一个即可。）

### 2.1 如果希望 Pages 端重新构建

也可以：

| 配置项 | 值 |
| --- | --- |
| Build command | `pnpm build` |
| Build output directory | `web` |
| 环境变量 | `NODE_VERSION=20` |

Cloudflare 会根据 `pnpm-lock.yaml` 自动安装依赖。构建命令只做两件事：编译 Tailwind、复制 supabase-js；失败时检查日志中的 `NODE_PATH` / Tailwind 版本。

## 3. 配置 Supabase 的回调地址

部署拿到正式域名后，回到 Supabase：

**Authentication → URL Configuration**

```
Site URL:
https://fandazi.pages.dev/

Redirect URLs:
https://fandazi.pages.dev
https://fandazi.pages.dev/**
```

同时把 [`../web/js/config.js`](../web/js/config.js) 的 `siteUrl` 改成正式域名（例如 `https://fandazi.pages.dev/`），避免验证/找回邮件跳回本地地址。

如果你在 `web/js/config.js` 里显式设置了 `siteUrl`，它必须与这里一致。

本地开发地址也保留：

```
http://127.0.0.1:4173
http://127.0.0.1:4173/**
```

## 4. 验证 HTTPS 与安全响应头

```bash
curl -I https://fandazi.pages.dev/
```

应看到：

- `HTTP/2 200`
- 自动跳转/证书正常（浏览器地址栏锁标）
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `X-Frame-Options: DENY`
- `Content-Security-Policy: ...`

`_headers` 由 Cloudflare Pages 在边缘应用；本地 `pnpm serve` 不会读取该文件，所以本地看不到这些头是正常的。

### 4.1 CSP 与 Supabase 域名

默认放行：

```
https://*.supabase.co  wss://*.supabase.co
https://*.supabase.in  wss://*.supabase.in
```

如果你使用自定义 Supabase 域名、代理域名，或换到其他区域后缀，请编辑 [`../web/_headers`](../web/_headers) 的 `connect-src`，否则浏览器会拦掉 Auth/PostgREST 请求（控制台会看到 CSP 报错）。

## 5. 上线后验收清单

- [ ] `https://<project>.pages.dev` 打开是饭搭子原 UI
- [ ] 未登录可以正常选菜、记录（仅本机）
- [ ] 注册 → 收到验证邮件 → 点链接回站点 → 登录成功
- [ ] 账号面板显示邮箱与“已同步”
- [ ] Supabase `fandazi_data` 出现该用户一行
- [ ] 手机浏览器登录同一账号，看到同一份菜单和记录
- [ ] 第二个账号看不到第一个账号的数据
- [ ] 退出登录后回到本机访客数据，云端数据仍在
- [ ] 导出 JSON 成功；导入回本站后数量一致
- [ ] 断网修改显示“待同步”，恢复网络后自动补传
- [ ] 修改密码 / 找回密码邮件可用
- [ ] `curl -I` 确认安全响应头存在

## 6. 自定义域名（可选，不强制）

如果已有域名：

1. Pages 项目 → **Custom domains** → **Set up a custom domain**。
2. 按提示在 DNS 添加 CNAME（或把域名托管到 Cloudflare）。
3. 等待证书签发（通常几分钟）。
4. 把 Supabase 的 Site URL / Redirect URLs 换成新域名。
5. 把 `web/js/config.js` 的 `siteUrl` 改成新域名并重新部署。

> 不要为了本项目专门购买域名；`*.pages.dev` 自带 HTTPS，完全够用。本项目没有执行任何购买操作。

## 7. 更新与回滚

- **更新**：向 `main` 推送新 commit，Pages 自动构建/部署。
- **回滚**：Pages 项目 → **Deployments** → 选择历史版本 → **Rollback**。
- **预览**：非 `main` 分支会生成 Preview URL；Preview 域名也要加入 Supabase Redirect URLs，否则该分支上的邮件链接会失败。

## 8. 备选：Wrangler 直接上传

不想接 GitHub 时，可在本地登录 Cloudflare 后直接上传：

```bash
npx wrangler pages deploy web --project-name fandazi
```

这会要求浏览器登录 Cloudflare 账号；本项目**没有**执行该操作。Git 集成更适合长期维护。

## 9. 常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 页面无样式 | `web/vendor/tailwind.css` 未提交/未构建 | 本地 `pnpm build` 后提交 `web/vendor/` |
| 页面空白、控制台 404 | 入口不在根目录 | Build output directory 必须是 `web` |
| 登录报 `Failed to fetch` | Supabase 域名被 CSP 拦 / 网络不可达 | 检查 `_headers` 的 `connect-src`；`curl` 测试 Supabase |
| 邮件链接跳到 localhost | Supabase Site URL 还是本地地址 | 改成 Pages 正式域名 |
| 邮件链接 `redirect_to` 不在白名单 | Redirect URLs 未加正式域名 | 添加 `https://域名/**` |
| 修改后不更新 | 浏览器缓存了 `index.html` | `_headers` 已设置 `max-age=0`；强制刷新或重新部署 |
| 部署后仍是旧版本 | 构建失败但保留了旧部署 | 看 Pages 构建日志；必要时 Rollback |

## 10. 成本说明

- Cloudflare Pages：免费计划包含静态托管与 HTTPS。
- Supabase：免费计划包含 Auth 与 Postgres（有额度限制）。
- 本项目没有购买域名、服务器、SMTP 或任何付费服务；如你后续自行开通，费用与配置由你负责。
