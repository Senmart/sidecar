# Sidecar 当前真记忆

> Updated: 2026-12-08 (UTC+8) | Scope: sidecar | Limit: <=50 lines

## 在途推进
- 当前版本：`v0.4.3`（同会话双轮分析与安全填入、微调暂存、身份关系与行动短语、参谋竖排及原生网页高亮）。
- 开发版 `v0.4.4-alpha.0` 增加本机与远端逐次调用日志，保存文本请求、分身与参谋的完整生成内容、状态、耗时及通道返回的用量。
- 顶层结构收拢为 4 个目录：`extension/`（Chrome 扩展）、`engine/`（`bridge / core / runner / config / scripts / tests / dist`）、`local/`（统一私人隔离区：`personas / domains / data`）、`docs/`。
- 推理通道采用「本机 `codex exec` 优先 + API Key 自动兜底」双模式；默认本机参数为 `gpt-6.2-sol` / 思考强度 `low` / 服务档位 `ultrafast`（超快）。

## 关键活事实
- 扩展入口：`extension/`（经 `bash engine/scripts/pack-extension.sh` 打包至 `engine/dist/`，含私有泄露校验）。
- 本机伴侣：`python3 engine/bridge/server.py`（默认 `127.0.0.1:8791`，仅依赖 Python 标准库）。
- 单次多角色联合推理：一次请求同步返回「我的分身」主稿（含 `emotionZh` 与 `attentionKeywords`）、`perspectiveReactions`（含情绪词、注意力关键词、只读吐槽与示范回法）与 `highValueHooks`（高能评论切口）；支持「借这角度让我说」由分身重写。
- 陪逛人设：`local/personas/*.json` 与 `extension/config/personas/*.json` 采用一人设一文件管理（含分身 `me.json`/`rational.json` 及 5 大特质分类名人视角）。
- 站点策略：公域（如小红书）区分博主/路人、0ms 过滤水评、开帖读图预热；会话页面保留独立会话状态机与防串窗填入，默认折叠陪逛席。
