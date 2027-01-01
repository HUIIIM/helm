# envelope v1 契约：Helm 上行信封与中枢回执投影

- **状态**：v1 定版，随 ADR-0004 与 Helm 沟通回路 v1 同 PR 落仓。
- **授权**：ADR-0004（写作用域扩一格、只收信封、不直改对象状态）。
- **读者**：Helm 客户端实现、中枢侧收件端实现（生产部署在仓外，本仓 `hub/envelope-intake.js` 是可运行参考实现）。

## 1. 信封（客户端 → 中枢收件端）

一封信封是一个 JSON 对象，字段定死如下（未知字段收件端可忽略，但不得据此放行）：

| 字段 | 类型 | 语义 |
|---|---|---|
| `schema` | string | 恒为 `"helm.envelope.v1"` |
| `envelope_id` | string | 客户端生成，全局唯一，**幂等键** |
| `object_ref` | object | `{type, id}`。v1 只收 `type: "queue"`，`id` 为快照 id 空间中的 `queue_id` |
| `kind` | string | v1：`question`（追问）／`annotation`（批注）／`verdict`（否决）。`directive` 为 v2 保留值，v1 收件端收到应回 `422` |
| `action` | string \| null | 仅 `verdict` 有值，v1 恒为 `"reject"`；其余 kind 恒为 `null` |
| `body` | string | 董事长原话，不改写。必填、非空，最长 4000 字符。`verdict` 的 body 即否决理由（沿用收件箱提交条件 oC2：理由必填、阻断） |
| `quote` | string \| null | 被点中的原文引用（队列件为其 effect 摘要文本），可空，最长 500 字符 |
| `baseline` | object | `{content_hash, generation_seq}`：发送时刻该对象的 `content_hash` 与快照 `generation_seq`。`content_hash` 可为 null（对象本身无哈希时），此时基线校验降级为只记不判（收件端不得因 null 拒绝，但须在状态中显名 `baseline_unbound: true`） |
| `route` | string | 负责方标识。v1 恒为 `"hub"`（中枢收件后按其内部映射表分发；映射表在中枢侧维护，不在本契约内） |
| `actor` | string | v1 恒为 `"chairman"`（N=1，仍显式落字段，为审计留形） |
| `created_at` | string | ISO 8601，客户端提交时刻 |

提交条件（客户端发送前与收件端入账前各查一遍，任一不过不入账）：
- `object_ref.type === "queue"` 且对象存在于发送方当前快照；
- `verdict` 仅当对象 `state === "pending"` 可发（与收件箱 oC1 同口径）；
- `body` 非空（空白不算）；
- 客户端侧另有基线自检：打开弹框时捕获的 `content_hash` 与发送时刻不一致 → 客户端阻断发送并提示复核，根本不发。

## 2. 收件 API（中枢收件端）

收件地址是一个 https URL（Helm 设置面第三个可持久化地址）。两个方法：

### POST /（投递信封）

- 请求头：`Authorization: Bearer <令牌>`（作用域须含 `write:envelope`）、`Content-Type: application/json`。
- 响应：
  - `200 {envelope_id, status}` — 已入账（或同 id 同内容重投，返回现状态）。`status` 为入账后的当前状态（通常 `received`；基线冲突时为 `conflict`）。
  - `400` — 契约校验不过（字段缺失、kind 不在 v1 集、body 为空或超长）。
  - `401` — 无令牌或令牌无效／已吊销。`403` — 令牌作用域不含 `write:envelope`。
  - `409` — 同 `envelope_id` 已存在但内容不同（幂等键冲突）。
- 基线判定：收件端持有对象现行 `content_hash` 时，与 `baseline.content_hash` 比对：不同 → 入账且状态置 `conflict`（响应仍为 `200`，`status: "conflict"`）；相同或任一侧无哈希 → 正常入账 `received`。

### GET /（回执投影）

- 请求头：`Authorization: Bearer <令牌>`（作用域含 `read` 即可）。
- 响应 `200`：`helm.envelope-status.v1` 投影（§4）。这是**公开投影**：它会被公开托管的 Helm 客户端读取并渲染，内容按公开面标准脱敏。

## 3. 状态机（中枢侧，单向推进）

```
received ──→ dispatched ──→ in_progress ──→ done
     │             │              │
     │             └──────────────┴──→ rejected
     └──→ conflict（终态：基线不符，不分发、不落正本）
```

- `received` 已收：收件端已落队列文件并记台账。
- `dispatched` 已分发：已按 route 交到负责线待办。
- `in_progress` 处理中：负责线已接手。
- `done` 已办结：已执行／已答复。回执投影的 `summary` 应有值（答复的脱敏摘要）。
- `rejected` 已驳回：负责线判定不办，`summary` 应有值（理由的脱敏摘要）。
- `conflict` 基线冲突：终态。董事长复核后如需重发，须以新 `envelope_id` 对新基线重发；旧信封不复活。
- 状态只许沿箭头推进（`conflict` 仅从 `received` 进入）；回退或跳态由收件端拒绝（处理 CLI 与生产实现同口径）。

## 4. 回执投影（中枢 → 客户端，公开面）

```json
{
  "schema": "helm.envelope-status.v1",
  "generated_at": "2027-01-01T22:30:00Z",
  "threads": {
    "<queue_id>": [
      {
        "envelope_id": "…",
        "kind": "question",
        "status": "done",
        "route": "hub",
        "created_at": "…",
        "updated_at": "…",
        "summary": "答复已回：延期因上游裁定未落，详见中枢面。"
      }
    ]
  }
}
```

红线（投影过滤，收件端与客户端各守一道）：
- 投影条目**只许**出现上表七个字段（`envelope_id`、`kind`、`status`、`route`、`created_at`、`updated_at`、`summary`）。
- **`body` 原文永不进投影**；`quote`、基线哈希同样不回投影。`summary` 由中枢侧在处理时填写，填写者须知其为公开面文本（脱敏摘要，不是答复原文；原文回读走中枢面）。
- 客户端收到投影后按同一白名单清洗再渲染：白名单外字段一律丢弃，不渲染、不落盘。投影的 `summary` 只存内存，不写 localStorage。

## 5. 客户端记账（两列分开）

- 本地发件箱（localStorage `helm.envelopes.v1`，schema `helm.envelope-log.v1`，只追加）：信封全量＋`local_status`（`stored` 暂存／`sent` 已投出待响应／`received` 中枢已回执入账／`conflict` 中枢判基线冲突／`failed` 投递失败待补发）。
- 中枢处理态（`hub_status`）只从回执投影更新，本机不自造。界面用词与两态纪律一致：「已提交 · 待回执」≠「已送达中枢」≠「已办结」。
- 无写通道时信封停在 `stored`，并入决策日志导出 JSON 的 `envelopes` 数组（过渡案）；取得写令牌后自动补发。
- 已读水位（localStorage `helm.envelope.seen.v1`）：`{queue_id: 已读到的最大 updated_at}`，只存 id 与时刻。

## 6. 收件端运维要求（生产部署项，参考实现注记其覆盖范围）

- 令牌只存哈希（沿用 ADR-0002 §4.3 第 4 条）；吊销即时生效。
- 单令牌投递限流与异常投递告警（参考实现未含限流，生产部署必备）。
- 队列文件与台账只追加；状态文件（投影）由队列文件全量重算，不手工编辑。
- CORS：只对 Helm 页面源（`https://huiiim.github.io`）返回 `Access-Control-Allow-Origin`，允许请求头 `Authorization` 与 `Content-Type`，不返回 `Access-Control-Allow-Credentials`（沿用 ADR-0002 §4.4）。
