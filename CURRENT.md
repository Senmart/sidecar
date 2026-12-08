# Sidecar 当前真记忆

> Updated: 2026-12-08 (UTC+8) | Scope: sidecar | Limit: <=50 lines

## 在途推进
- 当前版本：`v0.4.1`（`main`） / `dev` 分支已完成 4 顶层目录收拢与人设反应引擎重构。
- 顶层结构收拢为 4 个目录：`extension/`（Chrome 扩展）、`engine/`（`bridge / core / runner / config / scripts / tests / dist`）、`local/`（统一私人隔离区：`personas / domains / data`）、`docs/`。
- 推理通道采用「本机 `codex exec` 优先 + API Key 自动兜底」双模式；默认本机参数为 `gpt-6.2-sol` / 思考强度 `low` / 服务档位 `ultrafast`（超快）。

## 关键活事实
- 扩展入口：`extension/`（经 `bash engine/scripts/pack-extension.sh` 打包至 `engine/dist/`）。
- 本机伴侣：`python3 engine/bridge/server.py`（默认 `127.0.0.1:8791`，仅依赖 Python 标准库）。
- 统一核心：人设反应引擎（4 锚点 `attention / threshold / contextShift / samples + antiPatterns`，自动加载 `local/personas/*.json` 与 `local/domains/*/`）。
- 三大功能：1. 数字分身（拟真回复，单卡支持多领域胶囊并行检索）；2. 视角伴读（`lens` 模式与「记入认知库」落盘 `local/data/core/sidecar.sqlite3` + `insights.md`）；3. 自动巡航（`engine/runner/` + `cruise_findings` 表）。
