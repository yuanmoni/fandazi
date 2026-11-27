# 同步与数据设计说明（维护者）

> 面向后续开发者，解释“为什么这样拆、状态怎么流转、哪些地方不能改”。

## 1. 分层

```
index.html（原业务，IIFE）
  ├─ 业务状态：dishes / stats / history / settings
  ├─ readStore / writeStore（按 uid 命名空间 + 变更通知）
  └─ window.FandaziApp
        getSnapshot() / applySnapshot() / setScope() / reloadFromStore()

js/core.js        纯函数：规范化、校验、导入导出、冲突决策（可在 Node 测试）
js/cloud.js       Supabase 网关：Auth + PostgREST，错误分类
js/sync.js        同步引擎：缓存、pending、版本、重试、冲突、备份
js/auth-ui.js     账号面板、迁移/冲突/导入导出 UI（不碰业务规则）
js/config.js      URL / anon key / 站点地址
```

### 为什么把状态留在原 IIFE

原站所有随机、营养、统计函数都依赖闭包内的 `dishes/stats/history`。重写成模块会引入大量回归风险。因此只暴露“取快照/应用快照/切换命名空间”，其余逻辑原样保留。

`writeStore` 是唯一写入点，在这里挂 `FandaziStoreChanged` 回调，能覆盖所有业务修改（保存菜单、bumpStat、pruneStats、saveRecord），无需逐个改业务函数。

## 2. 数据契约

```ts
type Snapshot = {
  schema: 1;
  dishes: Array<{
    id: string;                 // 本地 id，不要求 UUID
    name: string;               // ≤16 字，同名去重
    price: number | null;       // 0–999，一位小数
    category: string;           // 10 个固定分类
    kind: string | null;        // staple/meat/veg/soup/breakfast/other
  }>;
  stats: Record<string, {       // key = dish.id
    total: number;              // 0–9999
    today: number;              // 0–9999，跨日归零
    day: string;                // 'YYYY-MM-DD'（设备本地日期）
  }>;
  history: Array<{
    id: string;
    at: number;                 // 毫秒时间戳
    day: string;                // 由 at 重算
    time: string;               // HH:mm
    hour: number;
    source: 'single' | 'combo';
    items: Array<{
      name: string; kind: string; category: string;
      protein: number; fat: number; carbs: number;
    }>;
  }>;
  settings: {
    historyView: 'day' | 'week' | 'month' | 'year';
  };
};
```

限制：`MAX_DISHES=60`、`MAX_RECORDS=500`、`NAME_LIMIT=16`。`core.normalizeSnapshot` 与页面内 `normalize*` 必须保持一致；改动上限或字段时两边同步修改并更新测试。

## 3. 存储键

| 键 | 作用 | 何时清理 |
| --- | --- | --- |
| `fandazi.dishes.v1` / `stats` / `history` | 访客数据（未登录） | 永不自动删除 |
| `fandazi.u.<uid>.dishes.v1` 等 | 某账号的本机缓存 | 退出保留；云端拉取覆盖 |
| `fandazi.cloud.pending.<uid>` | 待上传快照（含 baseVersion） | 上传成功或冲突解决后 |
| `fandazi.cloud.cache.<uid>` | 版本/更新时间/设备元数据（不含数据本体） | 保留 |
| `fandazi.cloud.migrated.<uid>` | 是否已处理过旧数据迁移 | 保留 |
| `fandazi.backup.index` | 本机备份索引（≤5） | 超限淘汰最旧 |
| `fandazi.backup.<id>` | 备份快照 | 同上 |
| `fandazi.device.id` | 设备标识 | 保留 |
| `fandazi.cloud.override` | 浏览器临时 Supabase 配置 | 用户可清除 |

> 账号数据本体放在 `fandazi.u.<uid>.*`，`cache` 只存元数据，避免同一份数据存两遍导致配额紧张。

## 4. 登录同步决策

`core.decideLoginSync(input)`：

| 云端 | 本机 pending | 账号本机缓存 | 访客旧数据 | 动作 |
| --- | --- | --- | --- | --- |
| 无 | 有 | — | — | `create-from-pending`：先创建云端行 |
| 无 | 无 | 有 | — | `create-from-local`：把账号本机缓存初始化到云端 |
| 无 | 无 | 空 | 有且未迁移 | `prompt-migration`：弹窗确认 |
| 无 | 无 | 空 | 无/已迁移 | `init-empty`：创建空行 |
| 有 | 有且 base==cloud.version | — | — | `push-pending` |
| 有 | 有且 base<cloud.version | — | — | `conflict` |
| 有 | 无 | — | — | `pull-cloud`（云端优先） |

关键：**云端存在时，访客旧数据绝不自动导入**；只有云端为空才提示迁移。

## 5. 上传与乐观锁

1. 本地任意写入 → `onLocalChange` → 1.2s 防抖生成 pending。
2. pending 记录 `{data, baseVersion, dirtyAt, deviceId}`，先落盘。
3. `UPDATE ... SET data=... WHERE user_id=uid AND version=baseVersion`。
4. Supabase 触发器强制 `version = version + 1`，客户端传的 version 不生效。
5. 返回 1 行 → 成功；返回 0 行 → 拉最新行：
   - 版本仍等于 baseVersion：极端竞态，重试一次；
   - 版本不同：冲突。
6. 上传成功但期间又产生新修改：pending 不丢，baseVersion 更新为最新版本，继续上传。

## 6. 重试

- 网络错误：状态 `offline`，保留 pending。
- 退避：3s → 8s → 20s → 45s → 90s → 180s（封顶）。
- `online` 事件立即触发；成功后重置计数。
- 认证失效：状态 `error`，提示重新登录；pending 保留。
- 表不存在/权限不足：状态 `error`，给具体修复提示，不无限重试。

## 7. 冲突

触发条件：

- 登录时 pending.baseVersion < cloud.version；
- 上传返回 0 行且最新 version != baseVersion；
- 拉取时发现本地 pending 与云端版本不匹配。

弹窗只提供：

- 用云端（备份本机 pending → `conflict-local`）；
- 用本机覆盖（备份云端 → `conflict-cloud`，以最新 version 为 base 上传）；
- 稍后（保持 conflict，不上传）。

**不做自动 merge**：合并 stats/history 会改变统计口径，也无法判断“删除”与“新增”的意图。明确让用户选择，符合“不允许旧数据无提示覆盖”的要求。

## 8. 旧数据迁移

- `prompt-migration` 只读取访客三键，不写入、不删除。
- 选择上传：`saveBackup(before-migration)` → 创建云端行（version=1）→ `applySnapshot`。
- 选择空白：创建空行，旧键保留，`migrated=true`。
- 稍后：保持登录，状态 `migration`；可再触发。
- 云端已存在：不提示迁移；账号面板提供“上传本机旧数据”（显式覆盖，带冲突保护与备份）。

## 9. 导入/导出

- 导出：`core.buildExport(snapshot, meta)`，包含 `counts` 与 `source`，便于核对来源。
- 导入：`validateBackup` → 预览 → `saveBackup(before-import)` → 应用 → `diffImport`（数量/id/统计/抽到总数）→ 失败自动 `restoreBackup`。
- 打开文件上限 5MB；数据本身受 60/500 限制。
- 已登录导入会立即上传（受版本冲突保护）；未登录只写本机。

## 10. 数据库设计

```sql
public.fandazi_data (
  user_id uuid PK → auth.users(id) ON DELETE CASCADE,
  data jsonb NOT NULL,
  version bigint NOT NULL,
  schema_version int NOT NULL,
  device_id text,
  created_at timestamptz,
  updated_at timestamptz
)
```

- 触发器 `before insert or update`：
  - INSERT：`user_id = auth.uid()`（有登录态时），version=1；
  - UPDATE：`user_id/created_at` 不可改，version=old+1，updated_at=now()。
- RLS：ENABLE + FORCE；四条策略 `auth.uid() = user_id`。
- 权限：回收 `public/anon`，只给 `authenticated` 四类 DML。
- 约束：version>0、schema_version>0、data 为 object、`pg_column_size(data) <= 4MB`。

### 为什么不用多张表

原站数据是一个整体快照：菜单、每道菜的统计、历史记录互相引用。拆表会引入跨表事务、部分写入、版本一致性问题，且统计需要 join 重算。单行 JSONB 在个人数据规模下更简单、原子、易迁移；所有图表仍由前端按原规则计算。

## 11. 安全

- 前端只持有 anon/publishable key；无 service_role。
- RLS 是唯一数据边界；`FORCE` 防止 owner 误读。
- 触发器二次校验 user_id 与 version，即使 RLS 配置失误也不能伪造归属/版本。
- 密码由 Supabase Auth 管理；前端不存明文。
- CSP 限制脚本/连接来源；`_headers` 禁止被 iframe 嵌入、MIME 嗅探。
- 导出 JSON 含隐私数据，用户需自行保管。

## 12. 边界与已知行为

| 场景 | 行为 |
| --- | --- |
| 跨时区/跨日 | `stats.today` 按设备本地日期归零；`total` 不变 |
| 浏览器清数据 | 未上传 pending、自动备份、本机缓存全部丢失；云端仍在，登录可拉回已上传部分 |
| localStorage 满 | 写入降级到内存并提示；请导出并清理 |
| 同一账号多标签页 | 各自维护内存状态；后写者可能触发冲突，不会静默丢数据 |
| 退出时有 pending | pending 按键保留；下次登录同一账号继续上传 |
| 云端行被删除 | 下次上传/拉取检测到无行，重新初始化（数据仍在 pending） |
| 版本被外部改成非数字 | DB 约束/触发器拒绝；客户端按冲突/错误提示 |
| 离线打开站点 | 本地静态资源可用；云端请求失败，显示离线；已登录有缓存可看 |
| 浏览器时间不准 | `version` 由数据库递增，不依赖设备时间；`updated_at` 仅展示 |
| 500 条上限 | 新记录插入后截断最旧；与原站规则一致 |

## 13. 扩展建议

- 实时协同：Supabase Realtime 订阅 `fandazi_data`，在无 pending 时拉取；仍需版本冲突。
- 账号删除：增加 RPC `delete_my_data()` + Auth 删除账号流程（需服务端/Edge Function）。
- 数据合并：如需，新增显式“合并”工具，按记录 id 并集 + stats 取 max，并在 UI 明示规则。
- 审计：增加 `fandazi_data_history` 表保存版本快照（注意存储与 RLS）。
- PWA：加 manifest + service worker，缓存静态资源；不要缓存 Supabase 响应。
- 更强 CSP：将内联脚本外置或加 hash/nonce，移除 `unsafe-inline`。
