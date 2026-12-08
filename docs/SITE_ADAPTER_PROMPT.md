# 定制个人站点适配 · Agent 提示词指南

除了开箱即用的「加入白名单」（通用选区/正文读取）与项目标配的 `local/sites/xiaohongshu.json` 示例外，你可以让自己的 Coding Agent 为任意常用网站生成专属的独立「站点适配」配置，实现精准正文、评论、博主/路人角色识别、轮播图直传或私域会话抓取。

- **推荐模型档位**：旗舰模型 + 中等思考强度（`medium`）。
- **省 Token 技巧（可选）**：让 Agent 使用 `ego lite --headless`（`ego-browser` 无头模式）直接抓取精简 DOM 结构，避免把整页冗余 HTML 喂给上下文。
- **隐私与仓库隔离**：个人站点写在 `local/sites/<site_id>.json`，默认受 `.gitignore` 严格屏蔽，不会进入公开仓库或扩展打包 ZIP；业务资料包单独维护在 `local/domains/`。

---

## 一键复制提示词

将下面方框中的内容复制给你的 Agent，并把 `{{SITE_HOST}}`、`{{SITE_URL}}` 替换为目标站点域名与示例页链接（扩展「加入白名单」引导卡片中会自动为你填好当前页面信息）：

```markdown
请帮我为 Sidecar 定制个人站点「{{SITE_HOST}}」（示例页：{{SITE_URL}}）的独立站点适配文件 `local/sites/<site_id>.json`。

> 推荐 Agent 配置：旗舰模型 + 中等思考强度（medium）。

### 1. 先读架构与标配示例
1. 阅读 `README.md` 与 `local/sites/README.md`，了解通用框架与 `local/` 三层自定义结构（`sites/` 站点适配、`personas/` 人设风格、`domains/` 业务资料包）。
2. 阅读 `extension/site-adapters.js`，掌握 `kind: "web"` 与 `kind: "chat"` 的字段校验及 CSS 选择器解析规则。
3. 阅读 `engine/bridge/store.py` 中的 `list_site_adapters`，确认 `origin`、`kind`、`activation` 的后端校验规则。
4. 参考项目标配公域示例 `local/sites/xiaohongshu.json`（包含博主/路人识别、0ms 水评过滤与开帖读图预热）。

### 2. 抓取目标网页结构（可选，更节约 Token）
- 优先使用 `ego lite --headless`（`ego-browser` 无头模式）打开 `{{SITE_URL}}`，用精简脚本提取目标区域的 DOM 结构、关键类名/属性、图片域名与回复框特征（需要登录的站点可沿用已有登录态或从 Chrome 增量导入）。
- 若本机未安装 ego lite，可在浏览器 DevTools 中复制关键容器 HTML 片段作为结构依据。

### 3. 生成站点适配文件
- 仅新增或更新 `local/sites/<site_id>.json`（个人站点文件受 `.gitignore` 自动隔离，禁止修改 `extension/` 通用源码，也不要把站点抓取混进 `local/domains/`）。
- **公域内容/社区站点（`kind: "web"`）**：
  - 设置 `"activation": "whitelist"`，声明精确 `origin`（如 `https://{{SITE_HOST}}`）。
  - 在 `capture.blocks` 中配置 `target`、`author`、`authorLink`、`title`、`body`、可选 `images` 与 `imageHosts`；如有详情弹窗/抽屉，补充 `scope`、`detailOnlyAuto`、`commentSelector`、`includeScope`、`authorBadge`、`replyTo`、`likeCount`、`replyTrigger`。
- **私域会话站点（`kind: "chat"`）**：
  - 在 `capture.views` 中配置 `pathPrefix`、`adapter`、`label`、`rows`、`idAttribute`、`body`、`outgoing`、`composer` 等。

### 4. 验证与启用
1. 在无头浏览器或真实页面逐一验证所有 CSS 选择器均可稳定命中且无误匹配。
2. 重启本机伴侣 `python3 engine/bridge/server.py`，打开 Sidecar 引导页，在「本机站点适配」中勾选启用该站点适配并实测读取效果。
```
