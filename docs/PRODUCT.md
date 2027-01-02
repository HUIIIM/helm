# Helm：产品一页纸

> 状态：active · early · 版本：无标签，外壳版本见 `sw.js` · 更新：2027-01-02
> 所属：[vertciti](https://vertciti.com)

## 一句话
Miao 在手机和电脑上打开 Helm，看晨间简报、日程、AI 团队进展和等待本人决定的事项。

*One line (EN):* A one-person console for the morning briefing, schedule, AI team and pending decisions, on phone and desktop.

## 解决什么问题
- 痛点：一个人带一支 AI 团队时，进展、日程和待决事项散在不同地方，难以一眼看清哪些要自己决定。
- 现在的替代做法：在聊天记录和各仓库里逐个翻看。

## 给谁
- 首要用户：Miao 本人（N=1）。
- 不是给谁：其他用户。产品化是远期事项，未经 Miao 明示不开工。

## 怎么用（三步）
1. 打开 [huiiim.github.io/helm](https://huiiim.github.io/helm/)，可安装到手机主屏。
2. 需要公司数据时，在「我的」里填一个 https 快照地址；不填则显示标明「示例数据」的虚构公司。
3. 早上看简报，处理等待决定的事项；电脑上用 Wall 集中查看。

## 为什么是我们（差异化）
| 维度 | Helm | 直接翻聊天与仓库 |
|---|---|---|
| 数据新旧 | 数据超过 24 小时就不显示「已连接」 | 看不出来 |
| 缺失的数 | 显示未知，不补 0 | 容易误读 |
| 令牌 | 只在页面内存 | 取决于各工具 |

## 证据
- 测试：`node tests/node-check.js`、`node tests/contract-check.js` 与 `node --test hub/envelope-intake.test.js`，2027-01-02 本地通过（快捷键自测 161 例；8 个 fixture 全部符合预期）。
- 浏览器级测试在 `tests/live/`，不在 CI 中运行。
- 不能证明的：没有真实使用数据；公开页面默认显示的是示例数据，不代表真实快照已接入。

## 边界与风险
- 不做：账号、多用户、统计分析。
- 已知限制：静态托管，不能设置安全响应头；快照生成器与实时出口不在本仓；日程与留言没有备份。
- 安全与隐私：见 [PRIVACY.md](PRIVACY.md) 与 [SECURITY.md](../SECURITY.md)。

## 与其他 vertciti 产品的组合
- 与 Miao engine：实时事件层的来源，见 [ADR-0001](adr/0001-two-ends-and-snapshot-contract.md) 的术语对齐。

## 路线图
| 阶段 | 内容 | 退出标准 |
|---|---|---|
| Now | 简报接真实数据源 | 待补 |
| Next | 六个角色逐个接真实能力 | 待补 |
| Later | 语音晨报 | 待补 |

（内容取自 README 状态日志的待办；退出标准尚未定义。）

## 衡量指标
- 北极星：待补。
- 护栏：浏览器级测试零页面错误；过期数据从不显示为「已连接」。
