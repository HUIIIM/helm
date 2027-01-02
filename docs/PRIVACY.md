# Helm 数据处理 · Data handling

*EN:* Helm keeps its data in your browser. It has no server of its own, no accounts and no analytics. Apart from its own site, it contacts only the snapshot, realtime and intake addresses you enter. What you submit on an item leaves the device only when you have entered an intake address and hold a token that allows writing; otherwise it stays in this browser.

| 数据 | 存在哪里 | 保留多久 |
|---|---|---|
| 日程、留言 | localStorage `fit.state.v1` | 直到在「我的」里点「清除」，或清除浏览器数据 |
| 收件箱决定记录（含理由） | localStorage `helm.decisions.v1` | 直到清除浏览器数据；可在界面导出 JSON |
| 快照地址；最近一份可用快照 | localStorage `fit.snapshot.url`、`fit.snapshot.cache.v1` | 清空快照地址时删除；缓存被新快照覆盖 |
| 在事项上提交的提问、批注、驳回（含原文、所引事项摘录与处理状态） | localStorage `helm.envelopes.v1`（本地发件箱） | 直到清除浏览器数据；随决定记录一起导出 JSON |
| 信封状态的已读标记 | localStorage `helm.envelope.seen.v1` | 直到清除浏览器数据 |
| 实时通道与收件地址 | localStorage `helm.realtime.stream.url`、`helm.realtime.exchange.url`、`helm.realtime.intake.url` | 清空地址，或清除浏览器数据 |
| 快照计数历史（最多 240 条） | localStorage `helm.history.v1` | 点「清除」，或换快照地址后被新记录覆盖 |
| 关系图布局 | localStorage `helm.graph.v1` | 点「清除」，或清除浏览器数据 |
| 主题偏好 | localStorage `helm.theme` | 直到清除浏览器数据 |
| 示例数据上的决定与提交 | sessionStorage `helm.demo.decisions.v1`、`helm.demo.envelopes.v1` | 关闭标签页即丢弃，不进真实记录，也不发送 |
| 实时通道令牌、短码 | 只在页面内存 | 刷新、过期（最长 12 小时）或被拒时丢弃 |
| 外壳文件 | Cache Storage `helm-shell-<版本>` | 换版本时删除旧缓存 |

- **「我的」里的清除按钮只清日程、留言、计数历史和关系图布局**。界面文字写「删除全部 Helm 数据」，与此不符。要删掉决定记录、发件箱、快照缓存和各个地址，请在浏览器里清除本站数据。
- **什么会离开设备**：填了收件地址、且令牌的作用域含 `write:envelope` 时，提交的信封（原文与事项摘录）会 POST 到该地址，此前积压在发件箱里的也会一并发出。收件端怎么保存由收件端决定，不在本页范围（[ADR-0004](adr/0004-uplink-envelope-channel.md)）。
- 快照只读取已脱敏的显示标题，不读取其他标题字段（README「Exposure rule」）。
- 本仓公开：不要把真实快照、令牌或个人数据放进 fixture、issue 或截图。
- 页面托管在 GitHub Pages；GitHub 对访问日志的处理见其隐私声明，Helm 不经手。
