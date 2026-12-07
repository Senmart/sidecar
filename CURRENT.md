# Sidecar 当前真记忆

> Updated: 2026-12-07 (UTC+8) | Scope: sidecar | Limit: <=50 lines

## 在途推进
- 当前版本：`v0.1.0-alpha.0`（已从 `原项目` 拆出为独立可分发/可开源仓库 `~/sidecar`）。
- 推理通道采用「本机 `codex exec` 优先 + API Key 自动兜底」双模式；默认本机参数为 `gpt-6.2-sol` / 思考强度 `high` / 服务档位 `ultrafast`（超快），在扩展设置页明确标注且可调。
- 分层数据落盘于受 `.gitignore` 屏蔽的 `data/core/sidecar.sqlite3` 与 `data/domains/<domain>/`。

## 关键活事实
- 扩展入口：`extension/`（可经 `scripts/pack-extension.sh` 一键打包 `.zip` 发给同事）。
- 本机伴侣：`python3 bridge/server.py`（默认 `127.0.0.1:8791`，仅依赖 Python 标准库）。
- 开源主仓仅含通用中性人设与通用场景，公司/个人业务规则通过 `domains/` 外挂隔离。
