# Sidecar

Chrome 侧栏里的双语表达助手。选一段网页内容，按评论、私聊或邮件场景生成草稿，核对中文含义和目标语言，再复制或填入网页。可以要求「更短」「去追问」，也可以直接写修改意见。

[稳定版 v0.4.1](https://github.com/Senmart/sidecar/releases/tag/v0.4.1) · [预发布 v0.4.2-alpha.3](https://github.com/Senmart/sidecar/releases/tag/v0.4.2-alpha.3) · [版本历史](docs/history.md) · [变更日志](CHANGELOG.md) · [MIT 许可](LICENSE)

<img src="docs/sidebar.png" width="280" alt="Sidecar 在窄侧栏显示示例回复、填入按钮和快捷修订操作">

## 安装

1. 从对应的 Release 下载扩展 ZIP 并解压。日常使用可选稳定版，体验新功能可选预发布。在 Chrome 的 `chrome://extensions` 开启开发者模式，选择「加载已解压的扩展程序」，选中含 `manifest.json` 的文件夹。
2. 刷新需要使用的网页，点击工具栏 Sidecar 图标。新站点可在侧栏点「加入白名单」。
3. 选择场景和人设，选中原文或点刷新，然后点「分析当前对话」。填入后由你核对并发送。翻译和拟稿都会把本次内容交给所选推理通道处理。

### 本机优先

装有 Python 3.11+ 和已登录的 Codex CLI 时，下载与你选用的扩展版本对应的源码。在源码根目录启动伴侣并保持进程运行。

稳定版 `v0.4.1`

```sh
python3 bridge/server.py
```

预发布 `v0.4.2-alpha.3`

```sh
python3 engine/bridge/server.py
```

扩展自动检查 `127.0.0.1:8791`。两个版本默认使用 `gpt-6.2-sol` 和 `ultrafast`，稳定版默认思考强度为 `high`，预发布默认 `low`。可在侧栏设置中调整。

### 仅用 API

在齿轮设置的「远端兜底」中选择 OpenAI 兼容接口或 Gemini，填写你自己的 API Key 和模型名。兼容接口的地址填到 API 根路径，例如 `https://api.openai.com/v1`。本机伴侣或 CLI 缺席时自动使用这个通道；本机已开始生成时发生的错误会显示在原卡片上。密钥保存在此 Chrome 配置的扩展本地存储中。

## 0.4.2 预发布

- 人设卡支持多领域，视角伴读可保存认知卡片。
- 领域包可以提供网页、评论及会话的抓取规则。启用图片抓取的站点会在分析时把笔记图片和配文交给所选模型。
- 侧栏显示最近来信的要点数，首次引导页展示近 24 小时的生成耗时统计。

同一条预发布提供四个 alpha 安装包。`alpha.0` 至 `alpha.2` 是历史扩展快照，`alpha.3` 提供扩展安装包和本机伴侣源码。 [四个安装包与各自标签](docs/history.md#042-alpha-安装包)

## 数据与 原项目

稳定版提供三个通用场景和三个人设。网页适配在扩展中，推理及本地表达资料由伴侣处理。草稿缓存保留 24 小时。伴侣运行时会接收积压的修订、复制等过程记录，存到 `data/core/sidecar.sqlite3`；语料和表达心得使用同目录的 JSON 与 Markdown。可用 `SIDECAR_DATA_DIR` 指定数据根目录。

首次打开侧栏会显示环境检查，可选择本机领域包、其中的资料和站点适配，或手动导入文本及人设 JSON。使用 API 时，选入拟稿的材料会随请求发送。私有站点配置来自本机伴侣，ZIP 仅包含通用扩展文件。

独立版不需要运行 原项目。本机领域包可以为指定站点启用 Telegram / 邮件页面识别和精准填框；两套运行数据目前各自保存。团队领域包的目录约定见 [domains](domains/README.md)。当前通用版读取可见网页内容，专用 Desk 历史、报价与账号核验仍由原集成提供。

## 开发与打包

稳定版 `v0.4.1`

```sh
python3 -m unittest discover -s bridge -p 'test_*.py' -v
node --check extension/sidepanel.js
node --check extension/background.js
bash scripts/pack-extension.sh
```

稳定版扩展 ZIP 位于 `dist/`。

预发布 `v0.4.2-alpha.3`

```sh
python3 -m unittest discover -s engine/bridge -p 'test_*.py' -v
node --test engine/tests/*.test.mjs engine/runner/test-*.mjs
bash engine/scripts/pack-extension.sh
```

预发布扩展 ZIP 位于 `engine/dist/`。开发交付同步递增 `VERSION`、Chrome 清单和变更日志。同一基础版本的预发布指向最高 alpha。
