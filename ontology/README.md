# ontology/ — 对象层

七类对象（组/席、人、目标、跟踪项、交付物、任务、事件）的模型、暴露校验、时间线、搜索与只读端点。零依赖，Node ≥ 18。不依赖任何 server；仓内只带虚构的 demo 数据。

| 文件 | 内容 |
|---|---|
| `model.js` | 类型、状态、关系等闭集，`makeId`，各类型 schema。它是 [JSON Schema](../docs/contract/ontology.v1.schema.json) 的来源，改后运行 `node ontology/write-schema.js` |
| `validate.js` | 暴露校验；`validateSet` 校验整个对象集 |
| `events.js` | 按对象、按时段过滤，排序，事件转对象 |
| `search.js` | 本地索引与查询 |
| `routes.js` | 四个 GET 端点 |
| `demo-adapter.js`、`fixtures/`、`demo-server.js` | demo 数据、适配器与本机自测服务 |

## 校验规则

- 白名单外字段出现即整件拒绝，不剥字段放行。报告只写字段名与规则，不写原值；端点只给出被拒件数 `rejected`。
- 状态、事件 `kind`、`source` 越界归 `unknown`；关系类型越界则拒绝。
- **组**：除身份字段（`id`、`type`、`source`、`edges`）外，只许 `state`、`age_days`、`counts`（键也是闭集）。组没有名称字段，界面以 `id` 显示。
- **案件线**：只许 `ref`、`display_name`、`state`、`last_activity_at`。它不是七类对象之一，单列在 `case_line`，经 `?type=case` 读取。其他记录只要提到案件 `ref`，也整件拒绝；唯一例外是案件事件的 `object_refs`。
  - **会误拒的普通文字**：`case:` 后面紧跟 ASCII 字母或数字，且前面不紧接 ASCII 字母、数字、`.`、`_`、`-` 时，算提到案件（不分大小写与全半角），整件被拒并计入 `rejected`，例如 `use case:login`、`用例case:login`。
    不算的例子：`use_case:login`、`use-case:login`、`showcase:x`、`edge case: x`（冒号后有空格）。
    例外：文字里只要含有 `case_line` 中出现过的 `ref`，不论前面是什么都拒；若 `case:login` 是其中之一，`use_case:login` 也会被拒。
    这是有意从严；接真实数据前，先查来源文字里有没有这种写法。
- **案件事件**：只许 `state_change`，不带 `summary`，且不得与其他对象同列一条事件。案件事件本身也按案件对待：不开放沟通动作，其他记录不得以线程、边、事件或文字提到它的 id。
- **沟通动作**：`ACTIONS` 定义每类对象可用的沟通动作，案件恒为空；`validateActions` 与 `validateThread` 都硬性拒绝案件（`CASE_ACTION_EXCLUDED`）。判断某个对象可用哪些动作，**只许调用 `availableActions(record)`**（`validate.js`），或读详情端点的 `actions`，两者同源；不得直接读 `ACTIONS.event` 等表项，否则会在案件事件上开放沟通动作。
  - 事件要传**对象形式**，即 `/api/objects?type=event` 的条目或详情端点的 `object`。`/api/events` 的原始事件没有 `type`，直接传入一律得到空数组，正常动作会被误藏。
- **`awaiting_chairman`**：只用于任务与跟踪项，且必须带 `gate`，值为 `payment_click`（付款点按）或 `physical_gate`（真物理闸）。

id 为 `<type>:<来源主键>`，只由类型与来源主键得出，不含名称、状态或代号，所以跨代不变。

## 沟通线程

线程记录 `{ thread_id, object_ref, author, kind, body, created_at, status, receipt_ref }` 一条即一次发言，同一 `object_ref` 的记录构成该对象的线程。

- `kind`：`annotate`、`question`、`instruct`、`approve`、`reject`；越界拒绝。
- `status`：沿用 [envelope v1](../docs/contract/envelope.v1.md) §3 的状态，另加 `submitted`（已提交、待回执）；越界归 `unknown`。未有回执时 `receipt_ref` 为 `null`。
- 每条记录派生一个 `communication` 事件（`events.fromThread`），进入同一事件流。
- `body` 只存在于记录中。按 envelope v1 §4，端点与派生事件都不输出原文；详情端点给出其余字段（`thread`）与可用动作（`actions`）。

## 挂载

```js
const { createRoutes, createHandler } = require('./ontology/routes');
createRoutes({ adapter });   // [{ method, path, handler }]，handler({ params, query }) → { status, body }
createHandler({ adapter });  // (req, res) → Promise<boolean>，false 表示不是本模块的路径
```

适配器只需实现 `load()`，返回 `{ source, generated_at?, objects, events, case_line, threads? }`；端点每次请求都会校验它的输出。响应体与 `server/` 骨架同形：成功带 `ok: true`，失败为 `{ ok: false, error }`。鉴权、CORS 与限流由宿主 server 负责，必须挂在其后；宿主先用 `res.setHeader` 设好的响应头会保留。

`/api/events` 接受 `object`、`from`、`to`、`limit`；时段含 `from` 不含 `to`，时间须带时区，`+08:00` 的 `+` 在 URL 里要写成 `%2B`。

## 自测

CI（`.github/workflows/build.yml` 的 `ontology` 任务）在每个 PR 与默认分支推送时运行下面第一条。

```sh
node --test ontology/ontology.test.js
node ontology/demo-server.js   # 127.0.0.1:8793，无鉴权，不可部署
```
