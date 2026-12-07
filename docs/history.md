# Sidecar 孵化期开发记录

这里收录 2026-11-21 至 2026-12-07 的 38 次开发提交和 37 个原标签。归档保留原作者、提交时间与标签时间。
仓库中的历史快照保留经过审查的 Sidecar 源码。

[当前独立版安装包](https://github.com/Senmart/sidecar/releases/tag/v0.1.0-alpha.1) · [查看孵化期源码](https://github.com/Senmart/sidecar/tree/archive/incubation)

## 归档预发布

同一基础版本合并到该组最后一个 Sidecar alpha。发布说明记载原标签时间，GitHub 界面显示补发时间。

| 原基础版本 | 原标签日期 | 归档预发布 |
| --- | --- | --- |
| v0.3.22 | 2026-12-07 | [v0.3.22-alpha.0](https://github.com/Senmart/sidecar/releases/tag/v0.3.22-alpha.0) |
| v0.3.19 | 2026-12-07 | [v0.3.19-alpha.3](https://github.com/Senmart/sidecar/releases/tag/v0.3.19-alpha.3) |
| v0.3.18 | 2026-12-07 | [v0.3.18-alpha.13](https://github.com/Senmart/sidecar/releases/tag/v0.3.18-alpha.13) |
| v0.3.17 | 2026-12-07 | [v0.3.17-alpha.0](https://github.com/Senmart/sidecar/releases/tag/v0.3.17-alpha.0) |
| v0.3.16 | 2026-12-07 | [v0.3.16-alpha.0](https://github.com/Senmart/sidecar/releases/tag/v0.3.16-alpha.0) |
| v0.3.15 | 2026-12-07 | [v0.3.15-alpha.0](https://github.com/Senmart/sidecar/releases/tag/v0.3.15-alpha.0) |
| v0.3.14 | 2026-12-07 | [v0.3.14-alpha.1](https://github.com/Senmart/sidecar/releases/tag/v0.3.14-alpha.1) |
| v0.3.13 | 2026-12-07 | [v0.3.13-alpha.0](https://github.com/Senmart/sidecar/releases/tag/v0.3.13-alpha.0) |
| v0.3.3 | 2026-12-04 | [v0.3.3-alpha.0](https://github.com/Senmart/sidecar/releases/tag/v0.3.3-alpha.0) |
| v0.3.1 | 2026-12-03 | [v0.3.1-alpha.2](https://github.com/Senmart/sidecar/releases/tag/v0.3.1-alpha.2) |
| v0.3.0 | 2026-12-03 | [v0.3.0-alpha.2](https://github.com/Senmart/sidecar/releases/tag/v0.3.0-alpha.2) |
| v0.1.2 | 2026-11-21 | [v0.1.2-alpha.3](https://github.com/Senmart/sidecar/releases/tag/v0.1.2-alpha.3) |
| v0.1.1 | 2026-11-21 | [v0.1.1-alpha.2](https://github.com/Senmart/sidecar/releases/tag/v0.1.1-alpha.2) |

## 逐次提交

| 原提交日期 | Sidecar 标签 | 开发记录 |
| --- | --- | --- |
| 2026-12-07 | [v0.3.22-alpha.0](https://github.com/Senmart/sidecar/tree/v0.3.22-alpha.0) | [feat(sidecar): 以 AI 原生习惯重构侧栏布局、话术主次与快捷微调交互](https://github.com/Senmart/sidecar/commits/v0.3.22-alpha.0) |
| 2026-12-07 | [v0.3.19-alpha.3](https://github.com/Senmart/sidecar/tree/v0.3.19-alpha.3) | [chore(sidecar): 移除已废弃的 extension/config/scenarios.json 并统一单真源](https://github.com/Senmart/sidecar/commits/v0.3.19-alpha.3) |
| 2026-12-07 | [v0.3.19-alpha.2](https://github.com/Senmart/sidecar/tree/v0.3.19-alpha.2) | [chore(monorepo): 清理驾驶舱与 Sidecar 废弃文件及路由并对齐文档](https://github.com/Senmart/sidecar/commits/v0.3.19-alpha.2) |
| 2026-12-07 | [v0.3.19-alpha.1](https://github.com/Senmart/sidecar/tree/v0.3.19-alpha.1) | [fix(sidecar): 切页后继续分析并恢复原会话草稿](https://github.com/Senmart/sidecar/commits/v0.3.19-alpha.1) |
| 2026-12-07 | [v0.3.19-alpha.0](https://github.com/Senmart/sidecar/tree/v0.3.19-alpha.0) | [feat(sidecar): 隔离拟稿配置并接入按需报价查询](https://github.com/Senmart/sidecar/commits/v0.3.19-alpha.0) |
| 2026-12-07 | [v0.3.18-alpha.13](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.13) | [fix(sidecar): 允许已回复提示在现有操作行内折行](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.13) |
| 2026-12-07 | [v0.3.18-alpha.12](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.12) | [perf(sidecar): 缩短拟稿等待，修订显示读秒并将已回复提示移入操作行](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.12) |
| 2026-12-07 | [v0.3.18-alpha.11](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.11) | [fix(sidecar): 核对完账号数据再生成回复，查询失败时停稿](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.11) |
| 2026-12-07 | [v0.3.18-alpha.10](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.10) | [fix(sidecar): 区分收发消息并保留连续来信前的审稿现场](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.10) |
| 2026-12-07 | [v0.3.18-alpha.9](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.9) | [feat(sidecar): 邮件复用对话场景、已有译文与工作流说明](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.9) |
| 2026-12-07 | [v0.3.18-alpha.8](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.8) | [fix(sidecar): 分析按钮区分当前对话和恢复的结果](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.8) |
| 2026-12-07 | [v0.3.18-alpha.7](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.7) | [feat(sidecar): 正在分析时逐秒显示纯数字耗时](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.7) |
| 2026-12-07 | [v0.3.18-alpha.6](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.6) | [fix(sidecar): 单独即时保存分析等待时间，避免切换对话后回到三秒](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.6) |
| 2026-12-07 | [v0.3.18-alpha.5](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.5) | [perf(sidecar): 拟回复切换到 Sol 并传递超快服务档位](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.5) |
| 2026-12-07 | [v0.3.18-alpha.4](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.4) | [feat(sidecar): 结合收发时间和实际等待方判断迟复致歉](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.4) |
| 2026-12-07 | [v0.3.18-alpha.3](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.3) | [feat(sidecar): 在拟稿前核对账号状态](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.3) |
| 2026-12-07 | [v0.3.18-alpha.2](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.2) | [fix(sidecar): 让自动分析按已保存的等待时长触发并支持零秒](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.2) |
| 2026-12-07 | [v0.3.18-alpha.1](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.1) | [fix(sidecar): 明确指定 Astra 高推理和快速服务档位](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.1) |
| 2026-12-07 | [v0.3.18-alpha.0](https://github.com/Senmart/sidecar/tree/v0.3.18-alpha.0) | [feat(sidecar): 每日更新官网目录并按客户所问给出简短报价](https://github.com/Senmart/sidecar/commits/v0.3.18-alpha.0) |
| 2026-12-07 | [v0.3.17-alpha.0](https://github.com/Senmart/sidecar/tree/v0.3.17-alpha.0) | [feat(sidecar): 记录话术修订与复制采用并在生成时读取优化文档](https://github.com/Senmart/sidecar/commits/v0.3.17-alpha.0) |
| 2026-12-07 | [v0.3.16-alpha.0](https://github.com/Senmart/sidecar/tree/v0.3.16-alpha.0) | [feat(sidecar): 为人设表达预留双语分段回复接口](https://github.com/Senmart/sidecar/commits/v0.3.16-alpha.0) |
| 2026-12-07 | [v0.3.15-alpha.0](https://github.com/Senmart/sidecar/tree/v0.3.15-alpha.0) | [fix(sidecar): 保留修订稿并按完整私聊历史复用分析结果](https://github.com/Senmart/sidecar/commits/v0.3.15-alpha.0) |
| 2026-12-07 | [v0.3.14-alpha.1](https://github.com/Senmart/sidecar/tree/v0.3.14-alpha.1) | [fix(sidecar): 恢复原生侧栏并让多个人设共用顶部场景](https://github.com/Senmart/sidecar/commits/v0.3.14-alpha.1) |
| 2026-12-07 | [v0.3.14-alpha.0](https://github.com/Senmart/sidecar/tree/v0.3.14-alpha.0) | [feat(sidecar): 用页内窄栏承载可增减的人设卡和中文工作流](https://github.com/Senmart/sidecar/commits/v0.3.14-alpha.0) |
| 2026-12-07 | [v0.3.13-alpha.0](https://github.com/Senmart/sidecar/tree/v0.3.13-alpha.0) | [feat(sidecar): 接入本机 Codex 起草与修订 Telegram 回复](https://github.com/Senmart/sidecar/commits/v0.3.13-alpha.0) |
| 2026-12-06 | [v0.3.10-alpha.0](https://github.com/Senmart/sidecar/tree/v0.3.10-alpha.0) | [chore(sidecar): 补充 Sidecar 的驾驶舱适配](https://github.com/Senmart/sidecar/commits/v0.3.10-alpha.0) |
| 2026-12-04 | [v0.3.3-alpha.0](https://github.com/Senmart/sidecar/tree/v0.3.3-alpha.0) | [feat(sidecar): add multi-channel pure-text expression core](https://github.com/Senmart/sidecar/commits/v0.3.3-alpha.0) |
| 2026-12-03 | [v0.3.1-alpha.2](https://github.com/Senmart/sidecar/tree/v0.3.1-alpha.2) | [feat(monorepo): 收拢 apps/ + packages/ + data/ 单仓多模块架构并统一全仓时间序版本轴](https://github.com/Senmart/sidecar/commits/v0.3.1-alpha.2) |
| 2026-12-03 | [v0.3.1-alpha.0](https://github.com/Senmart/sidecar/tree/v0.3.1-alpha.0) | [refactor(sidecar): 迁入单仓 apps/sidecar 并对接根部统一数据层 data/sidecar](https://github.com/Senmart/sidecar/commits/v0.3.1-alpha.0) |
| 2026-12-03 | [v0.3.0-alpha.2](https://github.com/Senmart/sidecar/tree/v0.3.0-alpha.2) | [chore(cockpit): 补齐模块 README、去除硬编码路径与失效迁移脚本并规范化变更日志](https://github.com/Senmart/sidecar/commits/v0.3.0-alpha.2) |
| 2026-12-03 | [v0.3.0-alpha.1](https://github.com/Senmart/sidecar/tree/v0.3.0-alpha.1) | [feat(cockpit): 补齐 /api/version 只读接口、左上角版本徽章与旧版静态前端归档索引](https://github.com/Senmart/sidecar/commits/v0.3.0-alpha.1) |
| 2026-12-03 | [v0.3.0-alpha.0](https://github.com/Senmart/sidecar/tree/v0.3.0-alpha.0) | [refactor(cockpit)!: 架构换代至三层物理边界解耦驾驶舱（端口 8790）](https://github.com/Senmart/sidecar/commits/v0.3.0-alpha.0) |
| 2026-11-21 | [v0.1.2-alpha.3](https://github.com/Senmart/sidecar/tree/v0.1.2-alpha.3) | [docs(sidecar): 补齐架构总览、模块目录树与三步快速上手文档](https://github.com/Senmart/sidecar/commits/v0.1.2-alpha.3) |
| 2026-11-21 | [v0.1.2-alpha.1](https://github.com/Senmart/sidecar/tree/v0.1.2-alpha.1) | [feat(sidecar): 将表达人设整理为单一配置源](https://github.com/Senmart/sidecar/commits/v0.1.2-alpha.1) |
| 2026-11-21 | [v0.1.2-alpha.0](https://github.com/Senmart/sidecar/tree/v0.1.2-alpha.0) | [feat(sidecar): 上线 ego-lite 自动找线索与受控触达 CLI 运行器](https://github.com/Senmart/sidecar/commits/v0.1.2-alpha.0) |
| 2026-11-21 | [v0.1.1-alpha.2](https://github.com/Senmart/sidecar/tree/v0.1.1-alpha.2) | [feat(sidecar): 完成陪逛侧边栏三行第一人称反应卡片与一键填框交互](https://github.com/Senmart/sidecar/commits/v0.1.1-alpha.2) |
| 2026-11-21 | [v0.1.1-alpha.1](https://github.com/Senmart/sidecar/tree/v0.1.1-alpha.1) | [refactor(sidecar): 抽离三层解耦 JSON 接口契约与 ego 自动巡航规范](https://github.com/Senmart/sidecar/commits/v0.1.1-alpha.1) |
| 2026-11-21 | [v0.1.1-alpha.0](https://github.com/Senmart/sidecar/tree/v0.1.1-alpha.0) | [feat(sidecar): 初始化 Chrome MV3 白名单陪逛内容感知与侧边栏样式](https://github.com/Senmart/sidecar/commits/v0.1.1-alpha.0) |
