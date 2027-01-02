# 作战室读接口 v1（界面侧的读法）

- **状态**：界面线按此读取。`warroom-demo.json` 加浏览器内适配器给出同形回答；数据层在 checkpoint 接上。
- **开关**：`localStorage['helm.war.source']='http'` 改读同源 `/api/*`；不设则为 demo。service worker 不缓存 `/api/`。

## 1. 外壳

```json
{ "generated_at": "ISO 8601", "source_read_at": "ISO 8601",
  "sections": { "blockers": { "source_read_at": "…" }, "outputs": {}, "goals": {} }, "data": {} }
```

新鲜度只按 `source_read_at` 判：缺失、不可读、晚于本机 5 分钟以上，都按超龄变灰。`sections` 可给单块更细的时点，缺省用外壳的。

| 类 | 上限 | 用于 |
|---|---|---|
| 状态 | 3600 s | overview、anomalies、groups/:ref、events、组行（各自的 `source_read_at`）、类型为组的对象 |
| 目标跟踪 | 21600 s | 组页的目标、类型为 goal / track 的对象 |
| 目录 | 86400 s | groups 名册、search、人、交付物 |

## 2. 对象引用 `ref`

`id`（`type:…`，组为 `group:<ref>`）、`type`（group / goal / track / deliverable / person）、`name`、`state`（active / stalled / error / awaiting / overdue / approved / rejected / done / none）、`rev`、`comms`（`open` 或 `none`）、`restricted`、`category`、`priority`、`group{id,name}`、`owner{id,name}`、`since_at`、`due_at`、`updated_at`、`delivered_at`、`block`、`blocked_at`、`waiting_on{id,name}`。缺的字段显示「—」，不补 0。

## 3. 端点（全部 GET）

| 端点 | `data` |
|---|---|
| `/api/fleet/overview` | `anomalies{awaiting,overdue,error,stalled:{count,items[≤3]}}`、`census{groups,active,stalled,error,awaiting,goals,tracks,deliverables,people}`、`blockers[ref]`、`outputs_today[ref]` |
| `/api/groups` | `domains[{id,name}]`、`groups[ref + ref,domain,last_activity_at,source_read_at,anomaly_count,awaiting_count,health{ok,warn,bad}]` |
| `/api/groups/:ref` | `group`、`numbers[{label,value,unit}]`、`pending`、`blockers`、`outputs`、`goals`、`tracks`、`recent[event]` |
| `/api/objects/:id` | `object`（ref + `actions[]`、`ask`、`props[{key,label,value,prominent,hidden}]`）、`links[{rel,dir,object}]`、`links_total`、`edges[{from,to,rel}]` |
| `/api/events` | `events[{id,at,kind,object,text,actor,prop,from,to,role,action,thread}]`，`kind` 为 event / edit / action / comm / exec / receipt |
| `/api/search?q=` | `results[ref]`，空 `q` 返回全部 |
| `/api/anomalies` | `categories{awaiting,overdue,error,stalled:[ref]}` |

## 4. 服务端也必须守的两条

1. **案件线**（`restricted:true`）：只给 `id,type,name,state,since_at`，不给链接、事件、健康与计数。界面不渲染任何动作；服务端不应把多余字段发出来。
2. **付款类**（`category:"payment"`）：批准、驳回、指令、派单、催办不出现；只留批注与提问。界面会过滤，服务端仍须拒收。

## 5. 写侧缺口

界面产生的信封沿用 `helm.envelope.v1` 的字段，另带 `params{deadline,assignee}` 与 `baseline.rev`。**现有收件端不接受它们**：`object_ref.type` 不是 `queue` 时回 400；`kind:"directive"` 回 422；`verdict` 只有 `reject`。因此 http 模式下动作按钮停用并写明原因，不发任何请求。要接通，需要信封 v2（非 queue 对象、directive / approve / dispatch / remind、`params`、`baseline.rev`）和执行侧把 exec / receipt 写回 `/api/events`（`thread` = `envelope_id`）。
