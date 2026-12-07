# Sidecar 当前真记忆

> Updated: 2026-12-07 (UTC+8) | Scope: sidecar | Limit: <=50 lines

## 在途推进
- 当前版本：`v0.1.0-alpha.1`（从 `原项目` 拆出的独立扩展）。
- 推理通道采用「本机 `codex exec` 优先 + API Key 自动兜底」双模式；默认本机参数为 `gpt-6.2-sol` / 思考强度 `high` / 服务档位 `ultrafast`（超快），在扩展设置页明确标注且可调。
- 分层数据落盘于受 `.gitignore` 屏蔽的 `data/core/sidecar.sqlite3` 与 `data/domains/<domain>/`。

## 关键活事实
- 扩展入口：`extension/`（可经 `scripts/pack-extension.sh` 一键打包 `.zip` 发给同事）。
- 本机伴侣：`python3 bridge/server.py`（默认 `127.0.0.1:8791`，仅依赖 Python 标准库）。
- 开源主仓仅含通用中性人设与通用场景，公司/个人业务规则通过 `domains/` 外挂隔离（`bridge/server.py` 自动发现 `domains/*/domain.json`，通过扩展专用 `/catalog` 列出，用户选择后接入场景与快捷微调，并在 `/reply` 时检索对应话术库与规则）。
- 已安装的私有领域包、可用资料及站点请在扩展「环境检查与引导」中查看。

## 三大功能规划
- 数字分身：拟真回复（当前已落地核心）。
- 视角伴读：刷社媒时同步看到其他角色或大佬的看法，目的是更新自己的认知，补齐思维方式。
- 自动巡航：以用户身份自动刷社媒，输出观点并记下有意思的内容。
