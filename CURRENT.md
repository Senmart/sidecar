# Sidecar 开源版

> Updated: 2026-12-28 (UTC+8) | Scope: sidecar | Limit: <=50 lines

## 版本与功能
- 开源源码止于 [v0.4.5-alpha.2](https://github.com/Senmart/sidecar/releases/tag/v0.4.5-alpha.2)。稳定版为 `v0.4.4`，GitHub Release 附扩展 ZIP。 [发布页](https://github.com/Senmart/sidecar/releases/tag/v0.4.4)
- 设置页提供首次建档、站点与资料管理、历史记录和伴侣重启。拟稿可先问询，陪逛可读取列表卡片和作者简介。
- 顶层结构：`extension/`（通用 Chrome 扩展）、`engine/`（通用伴侣与引擎）、`local/`（三层自定义：`sites / personas / domains` + `data/core`）、`docs/`。
- 推理通道采用「本机 `codex exec` 优先 + API Key 自动兜底」双模式；默认本机参数为 `gpt-6.2-sol` / 思考强度 `low` / 服务档位 `ultrafast`（超快）。

## 关键活事实
- 扩展入口：`extension/`（经 `bash engine/scripts/pack-extension.sh` 打包至 `engine/dist/`，含 `local/sites` 与 `local/domains` 双重私有泄露校验）。
- 本机伴侣：`python3 engine/bridge/server.py`（默认 `127.0.0.1:8791`，仅依赖 Python 标准库）。
- `local/` 三层自定义结构：
  - `local/sites/`（可开发）：一站点一文件，仅管 DOM 抓取与填入（`xiaohongshu.json` 为标配公开示例，个人/私域站点如 `zhihu.json`、`demo-desk.json` 受 `.gitignore` 隔离）。
  - `local/personas/`（可微调）：一人设一文件，管理个人分身与陪逛视角。
  - `local/domains/`（可迭代）：纯业务资料包（话术、规则、附件、`defaultOrigins` 默认关联站点），且每个业务的运行数据（如业务口径、待审修订和风格记录）直接沉淀在 `local/domains/<domain>/runtime/` 中。
- 单次多角色联合推理：同步返回分身主稿、参谋反应与高能评论切口，支持跨站点按需挂载任意业务资料包。
