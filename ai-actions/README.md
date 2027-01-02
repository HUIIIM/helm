# ai-actions/ — AI 环节、Actions、告警判据、分面权限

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
| `POST /api/actions/propose` | actions＋object | `{kind, target:{type,id}, payload}` |
| `POST /api/actions/{id}/dry-run` | actions | `{content_hash}` |
| `POST /api/actions/{id}/revoke`、`/arm` | actions | —（`arm` 固定 403） |
| `GET /api/actions/catalog`、`/audit` | actions | — |

**接入主服务**：`createHandler({ adapter, resolvePrincipal, actions, objectValidator, now })` 返回 `(req, res) => Promise<boolean>`，`false` 表示不是本模块的路径。`adapter` 接口见 `gateway.js` 文件头。`resolvePrincipal` 缺省时全部 401。`objectValidator` 留给对象层的校验器，只能减不能增。

**案件线过滤**：在进入索引与计数之前就裁到四字段，出口再查一遍。未写明归属线的对象按案件线处理。普通对象的标题、摘要里若写了案件内容，本层识别不了。

阈值与闭集都在 `policy.js`；标 `PROVISIONAL` 的是本线默认值，待确认。机制稿：[docs/actions-writeback-mechanism.md](../docs/actions-writeback-mechanism.md)。
