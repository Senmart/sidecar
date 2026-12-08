# Sidecar × ego(lite) 核心功能运行规范

Sidecar 采用三层解耦架构，各模块互不干扰，仅通过 `config/contracts.json` 定义的标准 JSON 契约对接：

1. **核心 Skill（自然表达人设）**：定义于 `config/personas.json` 与 `roleplay` skill，只负责把任意上下文转化为严格第一人称三行反应与推荐回复。
2. **核心功能（ego-lite 自动找线索）**：独立负责在隔离 Space 中自动搜索、拟人浏览、按目标画像打分筛选，并调用核心 Skill 生成推荐回复，写入 `data/leads.json` 暂存（`pending_review`）。
3. **可选执行模块（ego-lite 自动触达）**：默认关闭，仅在显式授权时消费 `data/leads.json` 中的推荐回复执行自动回复，不侵入找线索与人设逻辑。

---

## 模块一：自动找线索（核心功能，默认只看不发）

1. 读取 `config/scenarios.json` 的目标画像（默认 `xhs-lead`，可切换 `xhs-partner` / `xhs-dating`）、`config/personas.json` 以及 `data/leads.json` 的 `visitedUrls` 去重表。
2. 在 ego(lite) 隔离 Space 打开小红书搜索结果页，按 `4–9` 秒随机间隔拟人滚动，单次上限 `20` 条，跳过已访问链接或作者。
3. 打开笔记提取标题、正文、作者名、作者主页链接与前 10 条评论，按目标画像打分（`>= 75` 命中）并提取结构化字段。
4. 对命中内容按 `PersonaExpressionSkill` 契约调用核心人设 Skill（取「我」的推荐回复，不冒充他人），拼装为 `LeadRecord` 追加写入 `data/leads.json`（状态 `pending_review`），不执行点赞、评论或私信。

## 模块二：自动触达（可选挂接模块）

1. 仅在用户明确启用时运行，读取 `data/leads.json` 中 `status === "approved"`（或本次高分 `>= 80`）的记录，生成 `OutreachTask`。
2. 打开目标笔记或作者页，按 `6–14` 秒随机间隔执行点赞、评论或私信自动回复，单次任务硬上限 `5` 次互动。
3. 发送成功后更新 `status = "contacted"` 与 `contactedAt`，同一作者 `30` 天内严禁重复触达。

## 硬性风控停机护栏

- 出现滑块验证码、安全校验、登录失效或频控提示时立刻停止任务，保留已写入的 `data/leads.json` 交回人工接管。
- 严禁在自动回复中包含外链、微信号或模板化推销语。
