# 本机自定义隔离区（Local）

通用框架（`extension/` + `engine/`）不含任何私人业务或站点信息；本目录集中存放三层个人自定义能力（除说明文档与标配 `sites/xiaohongshu.json` 外，全部受 `.gitignore` 屏蔽）：

1. `sites/`：站点适配（可开发）——网页与会话站点的 DOM 抓取和回复框填入规则，一站点一文件（如 `xiaohongshu.json`、`zhihu.json`）。
2. `personas/`：人设风格（可微调）——个人数字分身与陪逛视角定义，一人设一文件。
3. `domains/`：业务资料包（可迭代）——业务话术库、规则、附件资料、默认生效站点（`defaultOrigins`），以及该业务自身的运行数据目录 `runtime/`（风格教训、实时价目表、优化记录等）。

另保留 `data/core/` 存放跨站点通用运行底库（`sidecar.sqlite3`、`insights.md`、`voice-prefs/` 等）。仅使用远端通道时，扩展的 API 配置和本地学习数据由浏览器保存。
