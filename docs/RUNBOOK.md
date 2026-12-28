# Helm 运行手册 · Runbook

只写仓库能证实的步骤；其余标「待补」。

## 部署
1. 改动走 PR，合入默认分支 `主要`。
2. GitHub Pages 从默认分支发布（Actions 里的 `pages build and deployment`）。
3. 改了 `index.html` 或 `sw.js`：`sw.js` 的 `SW_VERSION` 与 `index.html` 的 `SHELL_VERSION` 一起加一，否则已安装的设备继续用旧外壳。
4. 改了内联脚本：运行 `node tests/node-check.js --fix-csp` 更新 CSP 哈希，再跑 `node tests/node-check.js`。

核对：`curl -s https://huiiim.github.io/helm/sw.js | grep SW_VERSION` 的版本号与默认分支一致。

## 回滚
1. 在默认分支上 revert 出问题的合并，走 PR。
2. `SW_VERSION` 与 `SHELL_VERSION` 继续加一，不要改回旧号：缓存名由版本号决定，新号才会让设备换缓存。
3. 按上面的方法核对。

回滚演练记录：待补（仓库内没有记录）。

## 备份与恢复
- 代码：git 历史即备份。
- 用户数据：只在浏览器 localStorage 里，服务端没有副本。收件箱决定可在界面导出 JSON；日程与留言没有备份功能，清除浏览器数据后无法恢复。
- 快照：可从快照地址重新拉取；生成端的备份不在本仓，待补。

## 密钥轮换
本仓不含密钥。实时通道令牌只在页面内存里，刷新即失效；令牌的签发与吊销在出口侧，步骤待补。

## 故障处理
| 现象 | 先看 |
|---|---|
| 设备一直显示旧界面 | `SW_VERSION` 是否已加一；关闭已打开的页面再打开 |
| 快照显示「较旧」 | 快照的 `generated_at` 是否超过 24 小时；问题多半在生成端 |
| 快照被拒 | 地址须为 https；正文不超过 512 KB；10 秒内返回 |
| 页面空白 | 运行 `node tests/node-check.js`，看 CSP 哈希与语法 |
