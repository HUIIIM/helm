# Helm 架构 · Architecture

单文件静态 PWA，托管在 GitHub Pages，零依赖、无服务端。决策与理由以 [ADR](adr/README.md) 为准，本页只作入口。
*EN:* a single-file static PWA on GitHub Pages with no dependencies and no server. The ADRs are authoritative.

```
index.html（界面与全部逻辑） ──GET，仅 https──▶ 快照地址（用户在「我的」里配置，可空）
      │                       ──SSE，可选──────▶ 实时通道（令牌只在页面内存）
      │                       ──POST / GET，可选▶ 收件地址（上行信封与回执状态）
      ├─ demo-snapshot.json：没有配置快照地址时读取的同源示例数据
      ├─ localStorage：本机状态、快照地址、最近一份可用快照、决定记录、信封发件箱、计数历史
      └─ sw.js：只缓存外壳文件；不碰跨源请求、带 Authorization 的请求和 .json
```

| 部分 | 说明 | 依据 |
|---|---|---|
| 双端 | 手机驾驶舱与桌面 Wall，同一页面 | [ADR-0001](adr/0001-two-ends-and-snapshot-contract.md) |
| 快照契约 | `projection_version` 2，结构见 [JSON Schema](contract/snapshot.v2.schema.json)；快照不是正本 | ADR-0001 |
| 实时通道 | 事件只触发重新拉取快照，不在客户端套用增量 | [ADR-0002](adr/0002-realtime-channel-auth.md) |
| 事件序号 | `<epoch>:<seq>`；缺号或换纪元立即全量重取 | [ADR-0003](adr/0003-event-sequence.md) |
| 上行信封 | 只收提问、批注、驳回三类信封，不直接改对象状态；先落本地发件箱再发送。参考收件端在 [`hub/`](../hub/README.md) | [ADR-0004](adr/0004-uplink-envelope-channel.md) |
| 脚本安全 | meta CSP 只放行唯一内联脚本的哈希；`node tests/node-check.js` 校验 | README「Content Security Policy」 |

快照生成器与实时出口不在本仓；收件端只有参考实现。`frame-ancestors`、`X-Content-Type-Options`、`Referrer-Policy` 需要响应头，GitHub Pages 不能设置。
