# Sidecar 项目规则

- 交付日用构建时递增 alpha 版本，同步 `VERSION`、`extension/manifest.json` 和 `CHANGELOG.md`。打包前核对安装包的显示版本和私有资料边界，重载后回读 Chrome 显示版本。
- 发布或补发后，核对 `README.md` 的稳定版、预发布入口和启动命令，更新 `docs/history.md` 的标签、Release 和安装包链接。同一基础版本的预发布指向最高 alpha。
