# Sidecar 业务资料包（Domains · 可迭代）

`local/domains/` 专门存放特定业务或团队的知识资料与运行迭代数据（例如公司客服、外贸销售、私域社群），与开源主仓及站点适配（`local/sites/`）完全解耦。

## 组织约定

- 每个业务独占一个子目录 `local/domains/<domain>/`，默认受 `.gitignore` 严格隔离，不会进入公开仓库或扩展 ZIP。
- 业务包内部结构：
  1. `domain.json`：声明业务名称、`replyLibrary`、`rulesFile`、`links`、`scenes`、`quickRevisions`，以及松耦合的 `defaultOrigins`（进入对应站点时自动默认挂载，其他站点也可按需手动勾选）。
  2. 静态参考资料：标准话术库、业务规则与 `assets/` 附件（勾选后参与拟稿检索）。
  3. `runtime/`：该业务专属的运行迭代数据（如 `domain-prefs.md` 业务口径、`pending-patches.jsonl` 待审修订、话术过程记录与风格规则），自动排除在静态参考文件列表外，随业务一起持续迭代。
- 站点 DOM 抓取与填入规则已独立迁至 `local/sites/`，不再写入业务资料包。
