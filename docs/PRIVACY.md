# Helm 数据处理 · Data handling

*EN:* Helm keeps its data in your browser. It has no server, no accounts and no analytics. Apart from its own site, it contacts only the snapshot and realtime addresses you enter.

| 数据 | 存在哪里 | 保留多久 |
|---|---|---|
| 日程、留言 | localStorage `fit.state.v1` | 直到在「我的」里点「清除」，或清除浏览器数据 |
| 收件箱决定记录（含理由） | localStorage `helm.decisions.v1` | 直到清除浏览器数据；可在界面导出 JSON |
| 快照地址；最近一份可用快照 | localStorage `fit.snapshot.url`、`fit.snapshot.cache.v1` | 清空快照地址时删除；缓存被新快照覆盖 |
| 实时通道地址 | localStorage `helm.realtime.stream.url`、`helm.realtime.exchange.url` | 清空地址，或清除浏览器数据 |
| 快照计数历史（最多 240 条） | localStorage `helm.history.v1` | 点「清除」，或换快照地址后被新记录覆盖 |
| 关系图布局 | localStorage `helm.graph.v1` | 点「清除」，或清除浏览器数据 |
| 主题偏好 | localStorage `helm.theme` | 直到清除浏览器数据 |
| 示例数据上的决定 | sessionStorage `helm.demo.decisions.v1` | 关闭标签页即丢弃，不进真实决定记录 |
| 实时通道令牌、短码 | 只在页面内存 | 刷新、过期（最长 12 小时）或被拒时丢弃 |
| 外壳文件 | Cache Storage `helm-shell-<版本>` | 换版本时删除旧缓存 |

- **「我的」里的清除按钮只清日程、留言、计数历史和关系图布局**。要删掉决定记录、快照缓存和通道地址，请在浏览器里清除本站数据。
- 快照只读取已脱敏的显示标题，不读取其他标题字段（README「Exposure rule」）。
- 本仓公开：不要把真实快照、令牌或个人数据放进 fixture、issue 或截图。
- 页面托管在 GitHub Pages；GitHub 对访问日志的处理见其隐私声明，Helm 不经手。
