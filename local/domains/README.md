# Sidecar 业务领域插件包（Domains）

`local/domains/` 用于挂载特定业务或团队的场景包（例如公司客服、外贸销售、私域社群），与开源主仓严格隔离。

## 组织约定

- `local/domains/xiaohongshu/domain.json` 为项目标配公域适配示例（已纳入版本管理，可直接作为定制新站点的参考）。
- 其他个人或业务私密领域包（例如公司客服、外贸销售、私域社群、个人站点）独占一个子目录 `local/domains/<domain>/`，默认受 `.gitignore` 严格隔离，不会进入公开仓库或扩展 ZIP。
- 运行期数据统一落盘至 `local/data/domains/<domain>/`，与通用底座 `local/data/core/sidecar.sqlite3` 物理隔离。
- 业务插件可提供：
  1. 专属场景定义（注入到 `scenes.json`）
  2. 专属话术参考库或只读查询工具（在 `bridge/` 中挂载）
  3. 专属快捷微调胶囊预设
- 想快速为新网站生成适配文件，可使用项目内置提示词 [SITE_ADAPTER_PROMPT.md](../../docs/SITE_ADAPTER_PROMPT.md)（或在扩展「加入白名单」引导卡片中一键复制）。


## 站点抓取

在 `domain.json` 中声明 `sites` 数组，每项提供精确的 HTTP(S) `origin`、显示用 `label` 和抓取规则 `capture`。本机伴侣将规则交给扩展，扩展用 CSS 选择器读取当前页面。

- `kind: "web"` 使用 `capture.blocks`。每个块声明 `target`，可选 `author`、`authorLink`、`title`、`body`。可选的 `images` 指定随分析发给模型的图片，来源受 `capture.imageHosts` 限制。设置 `capture.scope` 可以在详情打开时把抓取范围限制在详情容器内；配合 `detailOnlyAuto`、`replyTrigger`、`authorBadge`、`replyTo`、`likeCount` 与 `commentSelector` 可自动区分博主与路人、过滤水评并支持开帖预热。设为 `activation: "whitelist"` 的网页站点随已有白名单启用，也可在领域设置中关闭精准抓取。
- `kind: "desk-chat"` 使用 `capture.views`。每种会话路径用 `pathPrefix` 和 `adapter` 标识，`rows`、`idAttribute`、`body`、`outgoing` 描述消息和方向，`composer` 匹配回复框。会话站点在引导页勾选领域与站点之后启用。
- 打包会检查精确站点来源和领域文件。公开网站来源本身也出现在通用扩展中时，可为该项声明 `publicOrigin: true`，领域文件仍存放在本机。
