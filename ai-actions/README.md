# ai-actions/ — AI 环节、对象动作与线程、订阅、权限

零依赖 Node ≥ 18，独立模块。没有出站网络代码；不调用语言模型，查询为词面检索加原文摘取。

```sh
node --test ai-actions/test/ai-actions.test.js
HELM_AI_DEMO_TOKEN=<自定> HELM_AI_DIR=<数据目录> node ai-actions/server.js   # 虚构数据，只监听 127.0.0.1:8792
```

| 路径 | 所需授权位 | 请求体 |
|---|---|---|
| `POST /api/query` | ai＋object | `{question}` |
| `POST /api/briefing` | ai＋overview | `{}` |
| `POST /api/compare` | ai＋group | `{groups:[≥2], metrics?}` |
| `GET /api/objects/{type}/{id}/panel`、`/timeline` | object（动作列表另需 actions） | — |
| `POST /api/actions/propose` | actions＋object | `{kind, target:{type,id}, payload, idempotency_key, expires_at}` |
| `POST /api/actions/{id}/dry-run` | actions | `{content_hash}` |
| `POST /api/actions/{id}/revoke`、`/arm` | actions | —（`arm` 固定 403） |
| `GET /api/actions/{id}/receipt`、`/catalog`、`/audit` | actions | — |
| `GET`／`POST /api/subscriptions`，`POST …/{id}/remove` | object | `{type, spec?}` |
| `GET /api/inbox`，`POST /api/inbox/refresh`、`…/{id}/archive` | object（`search_feed` 另需 ai） | — |

**接入主服务**：`createHandler({ adapter, resolvePrincipal, actions, inbox, objectValidator, now })` 返回 `(req, res) => Promise<boolean>`，`false` 表示不是本模块的路径；`/api/objects` 下只占用 `panel` 与 `timeline`。数据源接口见 `gateway.js` 文件头。`resolvePrincipal` 返回 `{id, faces, markings?}`，缺省时全部 401。同一数据目录只许一个进程写。

**时点**：每个成功响应带 `served_at` 与 `source_read_at`；段龄按 `source_read_at` 计，超过该段 `max_age_seconds` 标为 `stale`，仍照常作答。

**异常四类**按 HELM-SUP-006 §三（经转达）。无节律对象没有成功记录时，以最近活动代替；有节律的不代替。开始时点缺失的条目不产出，列入报差。

阈值与闭集都在 `policy.js`。机制稿：[docs/actions-writeback-mechanism.md](../docs/actions-writeback-mechanism.md)。
