# Sidecar 项目规则

- 每次把功能或修复交付到日用扩展或打包时更新 `VERSION`、`CHANGELOG.md` 和 `extension/manifest.json`。沿用 alpha 版本序列，规则见 [开发、测试与打包](README.md#开发测试与打包)。
- 打包前核对私有领域配置与数据隔离，重载后在 Chrome 中回读版本号。
