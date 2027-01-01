# 变更记录 · Changelog

格式参照 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。本仓没有版本标签，条目按合入日期整理自 `git log`；
2026-12-27 之前的条目为事后补记，细节见 README 各小节。
No release tags yet. Entries before 2026-12-27 were reconstructed from `git log`.

## [Unreleased]

### Added
- 标准基线：CODEOWNERS、`.editorconfig`、Dependabot、gitleaks、依赖审查、OpenSSF Scorecard；PR 上运行 `node-check` 与 `contract-check`。
- 产品一页纸、架构入口、运行手册、数据处理说明；README 增加事实表与快速开始。

## 2026-12

- 本体操作台、可交互关系图、默认浅色主题与 SIGNAL 配色；未配置快照地址时显示标明的示例数据（合入 12-31，外壳 v24 至 v31）。
- 专有许可证入仓，README 写明（12-15）。
- 每次构建归档 CycloneDX SBOM（合入 12-19）。
- 任何金额的付款都需要本人签字（12-11）。
- 快捷键读取改为词法级检查，登记表加载后冻结（合入 12-01）。

## 2026-11

- 快捷键登记表、`?` 速查页与 `G` 序列；快照拉取的时间与大小上限；输入法组合期间不触发快捷键；事件序号带纪元（ADR-0003）；加载与缺数如实显示（合入 11-29 至 11-30）。
- 实时通道接入，令牌只在页面内存（ADR-0002）；内容安全策略；快照契约 v2 的 JSON Schema 与校验器（11-28 至 11-29）。
- 新鲜度改按 `generated_at` 判定；双端架构与快照契约成文（ADR-0001）（11-27）。
- 待决事项收件箱与理由门（11-18）；快照地址只接受 https（11-13）。
- 更名为 Helm；手机驾驶舱、桌面 Wall、视觉规范落地（11-10 至 11-11）。
- 首版静态 PWA 骨架，模拟数据（11-07）。
