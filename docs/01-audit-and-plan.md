# 饭搭子项目审计报告与改造计划

- 审计对象：`饭搭子(4).html`（2026-11-25 14:10，129,100 字节，UTF-8 无 BOM）
- 审计时间：2026-11-25
- 原始文件已原样保存：`original/饭搭子(4).html`（SHA-256 `03C69D64…DBBDB9D8`）
- 结论：**可以在不重写业务逻辑的前提下加装账号与云同步**；但必须先解决“数据只存在单一浏览器 localStorage”的丢失风险。

---

## 一、技术栈

| 项目 | 现状 | 说明 |
| --- | --- | --- |
| 页面 | 单文件 HTML5 | `index.html` 尚未存在，源文件名为 `饭搭子(4).html` |
| 样式 | Tailwind CSS 3 CDN（`cdn.tailwindcss.com`，运行时 JIT） | 另有约 180 行内联 `<style>`：页面切换、卡片动画、安全区、`prefers-reduced-motion` |
| 脚本 | 原生 JavaScript（ES2017+），单个 IIFE，约 2,200 行 | 无框架、无构建、无模块化、无第三方业务依赖 |
| 图片 | **0 张外部图片** | 全部为 emoji、内联 SVG、CSS 渐变；菜品插画按菜名哈希生成色相 |
| 网络依赖 | 仅 Tailwind CDN | 页面本身可离线渲染结构，但样式依赖 CDN |
| 路由 | 无 URL 路由，5 个 `.screen` 通过 `showScreen()` 切换 | 适合纯静态托管，无需 SPA 回退 |
| 数据 | `localStorage` 3 个键 | 详见第三节 |
| 测试 | 无 | 无自动化测试、无类型检查 |

源文件共 3,071 个物理行（CRLF；按读取器计 3,114 行），其中：

- `<style>`：第 25–201 行
- 页面骨架：第 204–901 行（设置页 / 首页 / 结果页 / 套餐页 / 历史页）
- 业务脚本：第 903–3111 行
- 无任何 `<img>`、`<link rel="stylesheet">`、字体文件或本地资源引用

## 二、文件与资源清单

| 类型 | 数量 | 位置 / 说明 |
| --- | --- | --- |
| HTML | 1 | 单文件，内含全部结构 |
| CSS | 2 | 内联 `<style>` + Tailwind CDN 运行时生成 |
| JS | 1 段内联 IIFE | 约 2,200 行 |
| 图片 | 0 | 无 |
| 字体 | 0 | 使用系统字体栈（PingFang / 微软雅黑 / Noto Sans SC） |
| 音频 / 视频 | 0 | 无 |
| manifest / favicon | 无 | 部署后会出现 favicon 404，可补 |

**可部署性**：结构上是“单页 + 静态资源”，可以直接放上 Cloudflare Pages；只需补 `index.html`、处理 CDN 依赖与安全响应头。

## 三、现有数据结构

### 3.1 菜品 `fandazi.dishes.v1`

```js
{
  id: string,          // 'd' + base36，本地生成
  name: string,        // 去空格，最长 16 字
  price: number|null,  // 0–999，一位小数；空为 null
  category: string,    // 10 个固定分类之一
  kind: string|null    // staple/meat/veg/soup/breakfast/other
}
```

- 上限 60 道（`MAX_DISHES`）；同名菜只保留第一条。
- 分类固定 10 类：盖饭、面/粉、麻辣烫/锅、汤/粥、包子/饼、小炒、凉菜、早餐、轻食、其他。
- 分类可由菜名关键词自动推断（`guessCategory`）。
- 菜品是“菜单”，也是随机推荐与荤素搭配的候选池。

### 3.2 抽到次数 `fandazi.stats.v1`

```js
{
  [dishId]: {
    total: number,  // 累计抽到次数
    today: number,  // 今日抽到次数
    day: string     // 'YYYY-MM-DD'，跨日时归零 today
  }
}
```

- 每次点击“AI 帮你选”或“换一个”都会 `bumpStat`；随机搭配会对套餐内每道菜各 +1。
- 保存菜单时会 `pruneStats`，删除已不存在菜品的计数。
- 该数据只用于结果页“累计抽到 N 次”、首页“累计抽到 N 次 / 今日 N 次”。

### 3.3 吃饭记录 `fandazi.history.v1`

```js
{
  id: string,          // 'r' + base36
  at: number,          // 毫秒时间戳
  day: string,         // 'YYYY-MM-DD'
  time: string,        // 'HH:mm'
  hour: number,        // 0–23
  source: 'single'|'combo',
  items: [{
    name: string,
    kind: string,
    category: string,
    protein: number,   // 克
    fat: number,
    carbs: number
  }]
}
```

- 上限 500 条，按 `at` 倒序；无 items 或时间非法的记录会在读取时被丢弃。
- 只有点击“就这个 / 就这个套餐”才会写入记录；抽到但未确认不写历史（只加 stats）。

### 3.4 个人设置

**当前不存在**。`historyView`、`anchorDate` 只是内存变量，刷新即回默认。云端版本会新增 `settings` 槽位（目前保存 `historyView`），不改变统计规则。

### 3.5 存储位置与读写入口

| 键 | 常量 | 读写位置 |
| --- | --- | --- |
| `fandazi.dishes.v1` | `KEY_DISHES` | `readStore/writeStore`，`startBtn`（第 2295 行）保存 |
| `fandazi.stats.v1` | `KEY_STATS` | `bumpStat`（1505）、`pruneStats`（1513） |
| `fandazi.history.v1` | `KEY_HISTORY` | `saveRecord`（1576）、启动加载（1496） |

`readStore/writeStore` 是全站唯一存储出入口，已做异常兜底（隐私模式降级到内存）。这是接入云端最理想的切入点。

## 四、统计功能的数据来源

| 功能 | 数据来源 | 计算位置 |
| --- | --- | --- |
| 结果页营养饼图 | 当前菜品 → `estimateMacros`（类别基数 + 菜名修正 + 稳定抖动） | 纯前端，`conic-gradient` |
| 套餐页饼图 / 合计价 | 套餐内菜品，价格求和 | 纯前端 |
| 历史页“膳食摄入”饼图 | 区间内 `history.items` 的蛋白/脂肪/碳水求和 | 纯前端 |
| 时间轴 | 区间内 `history` 按 `at` 倒序 | 纯前端 |
| 日/周/月/年柱状 | 区间内记录按 `day` 聚合 | 纯前端 |
| 餐次 / 天数 / 日均千卡 | 区间内记录数、不同 `day` 数、千卡/天数 | 纯前端 |
| 搭配建议 | 区间内记录种类、蔬菜占比 | 纯前端 |

**关键结论**：云端只需要原样保存 `dishes / stats / history`，所有图表都能在客户端重算；不要在上云时“重算统计”，否则会改变现有规则。因此采用 **单个 JSONB 快照**，而不是拆成多张业务表。

## 五、历史数据丢失风险（按严重度）

| # | 风险 | 触发场景 | 现状 | 改造对策 |
| --- | --- | --- | --- | --- |
| 1 | **源切换导致 localStorage 归零** | 从 `file://` 双击打开 → 改为 `https://xxx.pages.dev`；或换域名 | 不同 origin 的 localStorage 完全隔离，旧记录“消失” | 提供 JSON 导出；首次登录检测旧数据并确认导入；不删除旧键 |
| 2 | **清理浏览器 / 无痕模式** | 用户清缓存、iOS 长期未访问回收 | 数据直接丢失，无备份 | 云端 JSONB + 本机自动备份（保留最近 5 份） |
| 3 | **配额超限** | localStorage 约 5 MB；500 条记录通常 < 300 KB，风险低但存在 | `writeStore` 静默降级到内存，刷新即丢 | 云端兜底 + 同步失败显式提示 + 导出 |
| 4 | **多账号串数据** | 同一浏览器切换账号 | 单一组键，无法区分用户 | 登录后按 `uid` 分命名空间；退出恢复访客键；旧数据保留 |
| 5 | **旧设备覆盖新设备** | 手机离线修改，电脑已新增记录 | 无版本概念 | `version` 乐观锁 + 冲突弹窗，禁止静默覆盖 |
| 6 | **迁移时二次覆盖** | 登录后自动把旧数据推到云端 | 无云端逻辑 | 云端非空时**绝不自动导入**，只提示导出 |
| 7 | **读取时静默清洗** | 记录损坏、重复菜名、超 500 条 | `normalize*` 会丢弃 / 截断 | 导入前先备份；导入后核对数量；保留原文件 |
| 8 | **未确认抽到也计数** | 点“换一个”会重复累计 stats | 原有业务规则 | **保持原规则，不修改**；仅同步 |

## 六、与云端改造相关的代码耦合点

1. `readStore/writeStore` 是唯一存储入口，可加命名空间与变更通知。
2. 业务状态在 IIFE 闭包内（`dishes/stats/history`），外部无法直接读写；需要显式暴露 `getSnapshot / applySnapshot / refreshAll`。
3. 所有修改都落在 4 个点：保存菜单、`bumpStat`、`pruneStats`、`saveRecord`。在 `writeStore` 统一监听即可覆盖，无需逐个改业务函数。
4. 各页面渲染函数彼此独立；拉取云端后调用 `renderFilters + refreshHomeMeta + refreshHistoryBadge (+ renderHistory)` 即可整体刷新。
5. 页面文案多处写死“仅保存在本机”，登录后需要动态化，否则会误导用户。

## 七、改造方案（保持原栈，不做重写）

### 7.1 目录结构

```
fandazi-cloud/
  original/                 # 原始 HTML 只读备份（不参与部署）
  web/                      # Cloudflare Pages 部署根目录
    index.html              # 由原文件复制后最小改动
    js/config.js            # Supabase URL / anon key / 站点地址
    js/core.js              # 纯函数：规范化、校验、冲突决策、导入导出
    js/cloud.js             # Supabase Auth + REST 网关
    js/sync.js              # 同步引擎：缓存、队列、重试、冲突
    js/auth-ui.js            # 账号面板、迁移/冲突/导入导出 UI
    vendor/tailwind.css     # 本地编译的 Tailwind，去掉 CDN 依赖
    vendor/supabase.js      # 本地 supabase-js UMD
    _headers                # 安全响应头
    404.html
  supabase/schema.sql       # 建表 + 触发器 + RLS + 授权
  tests/                    # 单元 / 数据库 RLS / 浏览器 E2E
  docs/                     # 本报告与全部交付文档
```

### 7.2 数据流

```
用户操作
  → 原业务函数（完全不动）
  → writeStore()（加 uid 命名空间 + 变更通知）
  → 1.2s 防抖
  → 本地 pending 队列（localStorage，先落盘再上传）
  → Supabase REST：update ... where version = 上次版本
      ├─ 成功：version+1，更新缓存，状态“已同步”
      ├─ 网络失败：保留 pending，指数退避重试，状态“待同步/离线”
      └─ 0 行：拉取最新版本 → 冲突弹窗（使用云端 / 用本机覆盖 / 稍后）
```

- **先写本地、再写云端**：断网也不会丢修改。
- **版本由数据库触发器递增**，客户端不能用伪造的 version 绕过冲突检测。
- 登录拉取、修改上传、刷新恢复为第一阶段；另加“窗口重新可见时拉取 + 手动同步”，不实现实时协同。

### 7.3 数据库

单表 `public.fandazi_data`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `user_id` | uuid PK → `auth.users(id)` | 与 Auth 绑定，级联删除 |
| `data` | jsonb | `{schema, dishes, stats, history, settings}` 完整快照 |
| `version` | bigint | 触发器强制 +1，乐观锁 |
| `device_id` | text | 最后写入设备，冲突提示用 |
| `schema_version` | int | 数据结构版本，便于未来迁移 |
| `updated_at` / `created_at` | timestamptz | 展示最近同步时间 |

RLS：`ENABLE` + `FORCE`，SELECT / INSERT / UPDATE / DELETE 四条策略均校验 `auth.uid() = user_id`；`anon` 不授权，`authenticated` 仅四类 DML。前端只使用 anon/publishable key，**绝不出现 service_role**。

### 7.4 分阶段实施与验收

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| 0 审计 | 本报告 | 数据字段、风险、方案齐全 |
| 1 静态化 | 入口、资源本地化、`_headers`、404 | 本地 HTTPS/HTTP 可打开；UI 与原版一致 |
| 2 账号 | 注册/登录/验证/找回/改密/退出/持久化 | 刷新保持登录，邮箱可见，错误文案正确 |
| 3 数据库 | 建表、触发器、RLS | PGlite 实测四类策略与跨用户隔离 |
| 4 同步 | 拉取、上传、版本、重试、离线、状态 | 双设备双向同步；断网不丢；冲突有提示 |
| 5 迁移 | 导出、导入、首次检测、自动备份 | 云端空时可确认导入；云端非空不覆盖；数量核对 |
| 6 测试 | 单元 + RLS + E2E + 图表回归 | 见测试报告 |
| 7 交付 | 配置/部署/使用/备份/未完成清单 | 文档齐全，未实测项明确标注 |

### 7.5 明确不做的事

- 不重写页面、不换 UI 框架、不改配色与交互。
- 不改营养估算、统计口径、随机规则、上限（60 菜 / 500 记录）。
- 不删除原始文件、旧 localStorage 键、任何历史记录。
- 不购买域名/服务器；不创建付费资源。
- 不实现实时协同编辑、离线冲突自动合并（阶段一不要求）。

## 八、需要用户提供/确认的外部条件

1. Supabase 项目 URL 与 **anon/publishable** key（填入 `web/js/config.js`）。
2. 在 Supabase 控制台执行 `supabase/schema.sql`。
3. Auth 设置：开启 Email 登录；按需关闭/保留邮箱验证；Site URL 与 Redirect URLs 填 Pages 域名。
4. GitHub 仓库与 Cloudflare Pages 连接（本机无凭据，无法代为推送/部署）。
5. 中国大陆网络访问 Supabase 可能不稳定，建议自备可访问的域名/代理方案（文档中给出说明，不涉及付费操作）。

> 本报告先行输出，后续阶段严格按上表推进；每阶段完成后先跑测试，再进入下一阶段。
