# Sidecar 业务领域插件包（Domains）

`domains/` 用于挂载特定业务或团队的场景包（例如公司客服、外贸销售、私域社群），与开源主仓严格隔离。

## 组织约定

- 每个业务独占一个子目录：`domains/<domain>/`（私有业务目录可加入本地 `.gitignore`）。
- 运行期数据统一落盘至 `data/domains/<domain>/`，与通用底座 `data/core/sidecar.sqlite3` 物理隔离。
- 业务插件可提供：
  1. 专属场景定义（注入到 `scenes.json`）
  2. 专属话术参考库或只读查询工具（在 `bridge/` 中挂载）
  3. 专属快捷微调胶囊预设
