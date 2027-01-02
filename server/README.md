# server/ — Helm 实时数据服务（骨架）

前端在请求时向它取数；快照只作降级兜底。只读，Node ≥ 18，只用标准库，无需安装。

```sh
node server/index.js        # 默认 http://127.0.0.1:8792
node server/server.test.js  # 测试
```

| 端点 | 返回 |
|---|---|
| `GET /health` | `{"ok":true}`，只说明进程在跑，不检查数据源 |
| `GET /api/fleet/overview` | 舰队总览计数；所有数据源都从未读成功时为 503 `{"ok":false,"error":"source_unavailable"}` |

| 环境变量 | 默认 | 作用 |
|---|---|---|
| `HELM_API_HOST` / `HELM_API_PORT` | `127.0.0.1` / `8792` | 监听地址 |
| `HELM_API_ORIGINS` | 空 | 允许跨源读取的页面来源，逗号分隔；空＝只许同源 |
| `HELM_API_SOURCE` | `file` | 数据源适配器 |
| `HELM_API_FILE` | `server/data/fleet-overview.seed.json` | `file` 适配器读取的文件 |

## 时间口径

- `generated_at`：数据在源头被读出的时间，每一面（`surfaces.*`）各带一个；顶层取其中最旧的。**不是**响应时间。
- `read_at`：适配器给出的读取时间原文。`served_at`：本次响应时间。
- 种子数据是一次真实读数（2027-01-02 01:04 ET），不会自己更新，所以前端会按阈值把它标成「超龄」。这是正确行为。

## 计数口径

源头没有的计数返回 `null`，前端显示「未接入」，不写成 0。`anomalies` 的待点按、超期、停滞三项目前都没有数据源，因此是 `null`；报错一类由前端取 `active_chats.errored` 与 `enabled_jobs.cf_ge1`。

## 读取失败不等于对象消失

由 [`reconcile.js`](reconcile.js) 对所有适配器统一执行：

- 任一源整源读取失败（抛错、超时 8 秒、格式不合、未声明 `complete: true`）：该源各面保留上次的值和原来的 `generated_at`，标 `read_ok: false`，前端显灰；从未读成功的显示「未知」。**不产生任何移除记录**，其他源不受影响。
- 只有整源读取成功后仍缺失的对象才记为移除，并在 `diff.removed` 里逐个写明（`object`、`source`、`since`），`diff.removed_count` 为件数；对象重新出现后该记录撤下。
- 对照基准只在进程内存里。服务重启后没有基准，缺失的对象是 `null`（未知），不算移除。

## 换成实时数据源

接口定义与切换点在 [`adapters/index.js`](adapters/index.js)：新增一个适配器文件、登记一行、设 `HELM_API_SOURCE`，服务端其余部分和前端都不用改。

**对外开放前必须先加鉴权**：现在没有鉴权，所以默认只监听本机。
