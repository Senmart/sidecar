# Changelog

All notable changes to Sidecar are documented in this file in chronological order.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.2-alpha.2] - 2026-12-08

- 侧栏重构为「我的分身 + 同屏陪逛席」同屏辅助表达布局：单次多角色联合推理同步返回分身回复与名人视角吐槽/「如果是我，我会怎么回」，支持一键「借这角度让我说」由分身按本人语气重写。
- 重设 5 大普适特质分类陪逛人设（系统破局 · Elon Musk、商业逆向 · 查理·芒格、高情商表达 · 蔡康永、个体杠杆 · Naval Ravikant、常识底线 · 罗翔），并同步更新新手引导的公域同屏伴读与私域会话跟进双模式说明。
- 小红书支持 DOM 零成本区分「博主本人 / 路人」与回复指向、0ms 本地水评过滤、开帖读图即预热以及高价值评论自动预取；顶栏支持按站点单独记忆「高价值自动 / 开页自动 / 仅手动」三档策略。
- 会话页面保持独立会话状态机与防串窗校验（不做公域水评过滤），日常默认折叠陪逛席，遇到商务博弈可一键展开谈判参谋。

## [0.4.2-alpha.1] - 2026-12-08

- 侧栏重构为「我的分身 / 多元视角」双模式：自动感知当前网页与会话渠道，移除顶栏场景下拉与 `+ 新增人设` 按钮。
- 清洗纯站点抓取域的冗余知识胶囊；中文场景隐藏重复的「目标语 · 中文」折叠块。
- 「我的分身」支持区分单次改事与长期风格规则并新增 `/style-rule` 实时落盘接口，下一句立即生效；「多元视角」锁定只读事实语料驱动。
- 小红书支持详情弹窗防误触与评论区点击「回复」焦点联动（「回主帖」一键切回）；本机领域检索支持按需读取实时价目表 `*-models.json`。

## [0.4.2-alpha.0] - 2026-12-08

- 本机领域包可配置站点抓取。扩展按规则读取公开网页正文、评论及会话。
- 笔记分析支持把轮播图片与网页文字提交给所选模型。
- 打包前校验项目版本、Chrome 更新版本和侧栏展示版本。

## [0.4.1] - 2026-12-07

- 首次打开侧栏会展示读取网页、AI 拟稿和人工填入的流程。引导先检查本机伴侣或配置远端 API，再按需添加站点、启用本机领域包或导入资料。
- 伴侣启动说明用 `pwd` 查看当前位置，用 `cd` 进入自己的源码目录。领域包清单展示目录及各文件用途，站点适配按选中的来源启用。
- ZIP 使用明确的扩展文件清单；打包时核对本机领域包文件及私有站点标记。

## [0.4.0] - 2026-12-07

### Added
- **独立仓库初始化**：将 Sidecar 从个人执行系统 `原项目` 中正式拆出为独立可分发、可开源仓库，剥离个人隐私人设与私有业务数据，内置 3 个中性通用默认人设与 3 类通用沟通场景（公开交流 / 私聊 IM / 邮件沟通）。
- **双通道自动路由（本机优先 + 远端自动兜底）**：新增零依赖 Python 伴侣服务 `bridge/server.py`（默认 `127.0.0.1:8791`），扩展优先探测并调用本机 `codex exec`（设置页明确标注并可调：默认模型 `gpt-6.2-sol`、思考强度 `high`、服务档位 `ultrafast` 超快）；未检测到本机环境时自动无缝回落至设置中的 OpenAI 兼容接口或 Gemini 通道。
- **分层本地存储**：新增 `bridge/store.py`，落盘通用核心库 `data/core/sidecar.sqlite3`（`style_samples`、`contacts`、`action_journal` 三表）与按业务隔离的 `data/domains/<domain>/` 目录。
- **一键打包分发**：新增 `scripts/pack-extension.sh`，支持一键生成纯净 `.zip` 扩展分发包给同事开箱即用。

### Changed
- **AI 原生侧栏重构**：采用紧凑单行顶栏（站点状态点 + 场景切换 + 后台任务计数 + 刷新 + 设置齿轮），将「最终话术 + 复制/填入」前置为主视觉区，辅助思考默认折叠至下方单行摘要，底部常驻单行修订输入条与「更短 / 去追问 / 加致歉 / 柔和点」一键微调胶囊，并对齐 Apple HIG Liquid Glass / Spatial Glass 浅深双色规范与等宽读秒（`tabular-nums`）。

## [0.0.x · 孵化期历史（原项目 内演进）] - 2026-11-21 至 2026-12-07

[孵化期逐次提交与原标签](docs/history.md)覆盖 Sidecar 应用和后端引擎。以下按里程碑概括。

### 2026-12-07（AI 原生拟稿、缓存与多会话并行）
- 切换会话或浏览器标签页后继续在后台完成原会话的分析与修订，切回相同消息恢复进度或草稿。
- 本机 `codex exec` 推理切换至 `gpt-6.2-sol` + `high` 推理强度 + `ultrafast` 超快档，复用已有中文译文，逐秒显示纯数字耗时。
- 支持自动分析等待时长（`0–15s`，含 `0s` 立即触发与即时保存）、24 小时本地结果缓存、连续来信保留当前审稿草稿与「分析最新消息」提示。
- 新增双语分段回复接口（`replyParts`）与出站进度追踪、修订与复制采用过程记录回流、对方消息默认三行并在第三行右端展开全文。
- 恢复 Chrome 原生侧栏，顶层场景选择共享至所有人设卡，首张人设卡常驻且支持动态增删多张人设卡独立修订。

### 2026-12-03（免微调纯文本表达内核）
- 新增 `core/` 纯文本表达内核（`memory.mjs`、`ingest.mjs`、`postprocess.mjs`、`engine.mjs`），支持真实语料动态 Few-shot、话题世界书关键词触发、联系人记忆节点与去 AI 腔后处理。

### 2026-11-21（初代雏形落地）
- 建立 Chrome MV3 陪逛侧栏扩展（`manifest.json`、`background.js`、`content.js`、`analysis.mjs`、`sidepanel.*`），支持白名单站点感知、第一人称反应卡片与一键填入回复框。
- 确立 `PersonaExpressionSkill` / `TextExpressionCore` 模块解耦契约。

[0.4.2-alpha.0]: https://github.com/Senmart/sidecar/tree/v0.4.2-alpha.0
[0.4.2-alpha.1]: https://github.com/Senmart/sidecar/tree/v0.4.2-alpha.1
[0.4.2-alpha.2]: https://github.com/Senmart/sidecar/tree/v0.4.2-alpha.2
[0.4.2-alpha.3]: https://github.com/Senmart/sidecar/releases/tag/v0.4.2-alpha.3
