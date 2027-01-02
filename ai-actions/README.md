# ai-actions/ — AI 环节、对象动作与线程、订阅、权限

零依赖 Node ≥ 18，独立模块。没有出站网络代码；不调用语言模型，查询为词面检索加原文摘取。

```sh
node --test ai-actions/test/ai-actions.test.js
node --test ai-actions/test/object-layer.test.js   # 与仓内 ontology/ 联测；也可用 HELM_ONTOLOGY_DIR 指向别处
HELM_AI_DEMO_TOKEN=<自定> HELM_AI_DIR=<数据目录> node ai-actions/server.js   # 虚构数据，只监听 127.0.0.1:8794
```

| 路径 | 所需授权位 | 请求体 |
|---|---|---|
| `POST /api/query` | ai＋object | `{question}` |
| `POST /api/briefing` | ai＋overview | `{}` |
| `POST /api/compare` | ai＋group | `{groups:[≥2 个 group:…], metrics?}` |
| `GET /api/objects/{id}/panel`、`/timeline` | object（动作列表另需 actions） | — |
| `POST /api/actions/propose` | actions＋object | `{kind, target:<对象 id>, payload, idempotency_key, expires_at}` |
| `POST /api/actions/{id}/dry-run` | actions | `{content_hash}` |
| `POST /api/actions/{id}/revoke`、`/arm` | actions | —（`arm` 固定 403） |
| `GET /api/actions/{id}/receipt`、`/catalog`、`/audit` | actions | — |
| `GET`／`POST /api/subscriptions`，`POST …/{id}/remove` | object | `{type, spec?}` |
| `GET /api/inbox`，`POST /api/inbox/refresh`、`…/{id}/archive` | object（`search_feed` 另需 ai） | — |

**接入主服务**：`createHandler({ adapter, resolvePrincipal, actions, inbox, validateSet, now })` 返回 `(req, res) => Promise<boolean>`，`false` 表示不是本模块的路径；`/api/objects/{id}` 下只占用 `panel` 与 `timeline`，可与对象层的路由同端口挂载。`resolvePrincipal` 返回 `{id, faces, markings?, person_ref?}`，缺省时全部 401。同一数据目录只许一个进程写。

**对象模型**以对象层（`ontology/`）为准；`object-model.js` 是它的副本，联测会比对。对象 id 为 `<type>:<来源主键>`。

- 适配器就是对象层的适配器：`load()` 返回对象集。接入时把对象层的 `validateSet` 传进来；不传时按同一套白名单过滤，响应里的 `validated_by` 写明用的是哪一个。
- 对象模型没有的信息由可选的 `loadSignals()` 另给：可见标记、最近成功时点、节律、`last_status`、连续失败次数、报错与等待的开始时点、非目标类对象的期限、各段读取时点。字段见 `gateway.js` 文件头。没有给的，对应判定报「无法判定」，不算正常。
- 归组只看 `assigned_to`、`belongs_to` 指向组的边。属于两个组的对象，两组都计。「舰队」即全部组对象，「域」即组。
- 沟通事件只有编号、时点、类型与对象，不带正文；面板的线程也不返回正文。正文只在提交者提交时返回。
- 案件只来自 `case_line` 段，编号以 `case:` 开头。案件的事件同样封闭。其他记录提到案件或案件事件的编号即整件拒收；动作正文提到即拒绝提交。规则与对象层相同，包括有意从严的误拒（如 `use case:login`）。

**响应**与 `server/` 骨架同形：成功带 `ok: true`，失败为 `{ok: false, error, message}`；审计链是否完好另看 `chain_ok`。

**时点**：每个成功响应带 `served_at` 与 `source_read_at`；段龄按 `source_read_at` 计，超过该段 `max_age_seconds` 标为 `stale`，仍照常作答。

**异常四类**按 HELM-SUP-006 §三（经转达）。人员不参与判定。等待的开始时点取信号，没有信号则取该对象最近一次 `state_change`。无节律对象没有成功记录时，以最近活动代替；有节律的不代替。开始时点缺失的条目不产出，列入报差。

阈值与闭集都在 `policy.js`。机制稿：[docs/actions-writeback-mechanism.md](../docs/actions-writeback-mechanism.md)。
