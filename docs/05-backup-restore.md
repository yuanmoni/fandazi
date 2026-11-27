# 数据备份、恢复与旧数据迁移

> 核心原则：**先导出、再迁移、后验证；没有备份不删除任何数据。**
> localStorage 按“协议 + 域名 + 端口”隔离，从 `file://` 换到 `https://`、或换域名，旧数据不会自动出现。

---

## 1. 什么情况下必须备份

- 从本地 `file://` 双击打开，改为 HTTPS 网站；
- 从旧域名换到 `*.pages.dev` 或自定义域名；
- 清理浏览器缓存/站点数据之前；
- 换电脑、换手机、重装系统；
- 大规模导入/恢复之前（系统也会自动备份）；
- 账号冲突、准备“用本机覆盖云端”之前。

## 2. 导出 JSON（推荐方式）

1. 打开新版站点。
2. 账号入口 → 账号与同步面板 → 数据 → **导出 JSON**。
3. 浏览器下载 `fandazi-backup-YYYYMMDD-HHmm.json`。
4. 把文件保存到网盘/电脑，不要只留在下载目录。

导出文件结构：

```json
{
  "app": "fandazi",
  "kind": "fandazi-backup",
  "schemaVersion": 1,
  "exportedAt": "2026-11-25T08:30:00.000Z",
  "source": {
    "userId": "…",
    "userEmail": "you@example.com",
    "cloudVersion": 12,
    "lastSyncedAt": "2026-11-25T08:29:50.000Z",
    "origin": "https://fandazi.pages.dev",
    "deviceId": "web-…"
  },
  "counts": { "dishes": 8, "records": 36, "statsKeys": 8, "picks": 52, "items": 44, "days": 12 },
  "data": {
    "schema": 1,
    "dishes": [
      { "id": "d…", "name": "卤肉拌饭", "price": 12, "category": "rice", "kind": "staple" }
    ],
    "stats": {
      "d…": { "total": 10, "today": 1, "day": "2026-11-25" }
    },
    "history": [
      {
        "id": "r…",
        "at": 1795593600000,
        "day": "2026-11-25",
        "time": "12:00",
        "hour": 12,
        "source": "single",
        "items": [
          { "name": "卤肉拌饭", "kind": "staple", "category": "rice", "protein": 20, "fat": 12, "carbs": 60 }
        ]
      }
    ],
    "settings": { "historyView": "day" }
  }
}
```

包含：菜品、价格、分类、抽到次数、完整历史记录（含每道菜的营养估算）、个人设置。

## 3. 从旧版单文件页面提取数据

如果旧站点还没有“导出 JSON”按钮（例如直接双击 `饭搭子(4).html`）：

1. **不要清理浏览器数据**。
2. 用原来的方式打开旧页面（原来的 `file://` 路径或旧域名）。
3. 按 F12 打开开发者工具 → Console，执行：

```js
(() => {
  const read = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback)); }
    catch (e) { return fallback; }
  };
  const data = {
    schema: 1,
    dishes: read('fandazi.dishes.v1', []),
    stats: read('fandazi.stats.v1', {}),
    history: read('fandazi.history.v1', []),
    settings: { historyView: 'day' }
  };
  const counts = {
    dishes: data.dishes.length,
    records: data.history.length,
    statsKeys: Object.keys(data.stats).length
  };
  const payload = {
    app: 'fandazi',
    kind: 'fandazi-backup',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    source: { origin: location.origin, exportedBy: 'console' },
    counts,
    data
  };
  const text = JSON.stringify(payload, null, 2);
  console.log('菜品', counts.dishes, '记录', counts.records);
  // Chrome/Edge DevTools 支持 copy()，直接复制到剪贴板
  if (typeof copy === 'function') copy(text);
  else console.log(text);
})();
```

4. 把剪贴板内容粘贴到文本编辑器，保存为 `fandazi-old-backup.json`。
5. 在旧页面再执行一次，确认 `菜品/记录` 数量与页面显示一致。

> 如果 `localStorage` 里没有数据，说明当前打开的 origin 不对（例如原来用 `file://`，现在却打开了 `http://`）。必须回到**当初产生数据的那个地址**。

## 4. 导入 JSON

1. 打开新版站点。
2. 账号面板 → 数据 → **导入 JSON**。
3. 选择备份文件。
4. 预览弹窗会显示：菜品数、记录数、有记录天数、累计抽到、导出时间、清洗警告。
5. 确认后：
   - 未登录：导入到本机访客数据；
   - 已登录：**导入并上传云端**（不会静默合并；先备份当前数据）。
6. 导入后系统做完整性核对：
   - 菜品数量、记录数量、记录 id 集合、统计键、累计抽到次数；
   - 任一不一致 → 自动回滚到导入前备份，并提示原因。

### 建议的迁移顺序（换域名 / 换 HTTPS）

1. 旧站点导出 JSON，确认数量。
2. 新站点先不要急着登录：以访客状态导入 JSON，检查菜单、历史、饼图、时间轴。
3. 登录账号：
   - 云端为空 → 会提示“发现本机旧数据”，确认上传；
   - 云端已有数据 → 不会自动覆盖，可选择“上传本机旧数据”（有冲突保护）或保持云端。
4. 用手机登录同一账号，核对数量。
5. 保留旧浏览器数据/旧 JSON 至少一周，确认无误后再清理。

## 5. 本机自动备份

系统在以下操作前自动写一份本机备份（最多保留 5 份）：

| reason | 触发时机 |
| --- | --- |
| `before-import` | 导入 JSON 前 |
| `before-migration` | 首次登录导入旧数据前 |
| `before-restore` | 恢复备份前 |
| `before-upload-local` | 手动上传本机旧数据前 |
| `conflict-local` | 冲突时选择“使用云端”，备份本机修改 |
| `conflict-cloud` | 冲突时选择“用本机覆盖”，备份云端数据 |
| `export` | 导出时顺带备份 |
| `manual` | 预留 |

查看与操作：

- 账号面板 → 数据 → 本机自动备份；
- **恢复**：先备份当前数据，再应用该备份；登录状态下会上传；
- **下载**：导出为标准 JSON，可长期保存。

注意：

- 自动备份只在本机 localStorage（`fandazi.backup.index` + `fandazi.backup.<id>`），**不会同步到云端**；换设备不会带过去。
- 清理站点数据会同时清掉自动备份，所以重要节点请下载 JSON。
- localStorage 约 5MB；文件过大时系统会先删最旧备份再写入。记录上限本身是 500 条，正常远小于上限。

## 6. 恢复备份的校验

恢复后系统会检查：

- 菜品数量是否一致；
- 历史记录数量是否一致；
- 记录 id 是否齐全；
- 统计键与累计抽到次数是否一致。

若不一致会提示；当前数据在恢复前已自动备份。可再次恢复“恢复前备份”回到操作前状态。

## 7. 云端数据的额外保障

- 每次上传前，客户端保留待上传快照；上传成功才清空。
- 冲突覆盖前，自动备份被覆盖的一方（本机或云端）。
- 数据库触发器强制版本递增，旧设备无法用旧版本号直接覆盖。
- 如需数据库级备份：Supabase Dashboard → Database → Backups（免费计划策略以 Supabase 为准）；本项目不依赖付费备份功能。

## 8. 常见问题

**Q：导入后数量少了？**
A：预览/结果会提示清洗原因（重复菜名、无效记录、超过 500 条上限）。原始数据仍在你的 JSON 文件里；可修正后重试。

**Q：导入失败/回滚了？**
A：说明导入后校验与文件不一致；系统已恢复导入前数据。请保留文件并查看提示中的具体问题。

**Q：恢复备份后云端被覆盖了吗？**
A：登录状态下恢复会作为一次正常上传，并受版本冲突保护；如果云端已被其他设备更新，会先弹冲突，不会静默覆盖。

**Q：换手机后本机自动备份没了？**
A：自动备份只在本机；请用“导出 JSON”长期保存，或让旧设备先同步云端。

**Q：可以只导出某一个时间段吗？**
A：当前版本导出完整快照；不支持按时间段裁剪。历史页可按日/周/月/年查看。

**Q：JSON 文件可以手动改吗？**
A：可以，但必须保持结构合法；建议只改菜名/价格等字段，改完先在访客状态导入验证。系统会做规范化与数量校验。
