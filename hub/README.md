# hub/ — 中枢侧信封收件端（参考实现）

`envelope-intake.js` 是 [envelope v1 契约](../docs/contract/envelope.v1.md)的可运行参考实现，授权依据是 [ADR-0004](../docs/adr/0004-uplink-envelope-channel.md)。零依赖 Node ≥ 18。

它做什么：收 Helm 客户端投递的信封（追问／批注／否决），逐封落成中枢可消费的队列文件、追加台账，并回写公开回执投影 `envelope-status.json`（只含状态＋脱敏摘要，**永不含信封原文**）。生产收件端由中枢侧按同一契约部署；本目录是验收与对接的参照，不是生产部署本身。

## 运行

```sh
# 令牌只存哈希：先算出令牌的 sha256
printf %s '你的令牌' | sha256sum

HELM_HUB_TOKEN_SHA256=<上面的哈希> HELM_HUB_DIR=/path/to/data node hub/envelope-intake.js serve
# 默认监听 127.0.0.1:8791（HELM_HUB_HOST / HELM_HUB_PORT 可改）
# HELM_HUB_ORIGIN 默认 https://huiiim.github.io（CORS 允许源，ADR-0002 §7 裁定 3）
```

数据目录内：`queue/<envelope_id>.json`（信封全量＋状态）、`ledger.jsonl`（只追加台账，不含原文）、`envelope-status.json`（回执投影，全量重算、勿手改）、可选的 `current-state.json`（`{queue_id: content_hash}`，运维侧维护，供基线冲突判定；缺失时只记 `baseline_unbound`、不判冲突）。

## 处理一封信封（负责线动作的参考形态）

```sh
HELM_HUB_DIR=/path/to/data node hub/envelope-intake.js process <envelope_id> dispatched
HELM_HUB_DIR=/path/to/data node hub/envelope-intake.js process <envelope_id> in_progress
HELM_HUB_DIR=/path/to/data node hub/envelope-intake.js process <envelope_id> done --summary "答复已回：……（脱敏摘要，将公开显示）"
HELM_HUB_DIR=/path/to/data node hub/envelope-intake.js status   # 打印当前回执投影
```

状态只许沿契约状态机推进（`received → dispatched → in_progress → done/rejected`，`conflict` 为收件时判定的终态）；`--summary` 是公开面文本，按脱敏摘要写，原文回读走中枢面。

## 测试

```sh
node hub/envelope-intake.test.js   # 黑盒：鉴权、校验、幂等、基线冲突、状态机、投影红线
```

已知与生产的差距（契约 §6）：参考实现的令牌同时带 `read` 与 `write:envelope` 两格作用域（生产按 ADR-0004 分开校验）；不限流（生产必备单令牌限流与异常投递告警）。
