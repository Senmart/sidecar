# Sidecar 站点适配层（Sites · 可开发）

`local/sites/` 专门存放网页与会话站点的 DOM 抓取和回复框填入规则，与业务资料包（`local/domains/`）完全解耦。

## 组织约定

- 一站点一文件：`local/sites/<site_id>.json`。
- `local/sites/xiaohongshu.json` 为项目标配公域适配示例（已纳入版本管理，可作为定制新站点的模板）。
- 其他个人或私域站点（如知乎、公司客服/会话系统、自定义网页）默认受 `.gitignore` 严格隔离，不会进入公开仓库或扩展打包 ZIP。
- 想快速为新网站生成适配文件，可使用项目内置提示词 [SITE_ADAPTER_PROMPT.md](../../docs/SITE_ADAPTER_PROMPT.md)（或在扩展「加入白名单」引导卡片中一键复制）。

## 字段说明

每个站点 JSON 声明精确的 HTTP(S) `origin`、显示用 `label`、站点类型 `kind` 和抓取规则 `capture`：

- `kind: "web"`（公域内容/社区网页）：使用 `capture.blocks`。每个块声明 `target`，可选 `author`、`authorLink`、`title`、`body`、`images`（受 `capture.imageHosts` 限制）。配合 `scope`、`detailOnlyAuto`、`replyTrigger`、`authorBadge`、`replyTo`、`likeCount`、`commentSelector` 可自动区分博主与路人、0ms 过滤水评并支持开帖预热。设为 `activation: "whitelist"` 时随白名单启用。
- `kind: "chat"`（私域一对一会话/邮件系统，兼容旧值 `"desk-chat"`）：使用 `capture.views`。每种会话路径用 `pathPrefix` 和 `adapter` 标识，`rows`、`idAttribute`、`body`、`outgoing` 描述消息和方向，`composer` 匹配回复框。
- 若公开网站来源本身也出现在通用扩展中，可声明 `publicOrigin: true` 以跳过私有泄露拦截。

## 同站多页面

公域块的 `browseLabel` 描述用户正在看的对象，如笔记卡片或作者简介。停留后该块进入视角伴读。配置 `commentGroup` 可把楼中楼上下文限制在同一讨论串。`composer` 指定详情内的编辑器，支持用 `replyBanner`、`replyAuthor`、`replyExcerpt` 核对当前评论目标。

会话站也可用 `capture.browsePaths` 列出精确的列表路径，配合 `capture.blocks` 读取单张摘要卡。列表内容进入伴读，不产生收发记录。进入详情后由 `capture.views` 接管；仅供阅读的频道可设 `readOnly: true` 并省略编辑器。
