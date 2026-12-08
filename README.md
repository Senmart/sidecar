# Sidecar

Chrome 侧栏里的双语表达助手。选一段网页内容，按评论、私聊或邮件场景生成草稿，核对中文含义和目标语言，再复制或填入网页。可以要求「更短」「去追问」，也可以直接写修改意见。

[下载独立版](https://github.com/Senmart/sidecar/releases/tag/v0.4.1) · [开发历史](docs/history.md) · [版本日志](CHANGELOG.md) · [MIT 许可](LICENSE)

<img src="docs/sidebar.png" width="280" alt="Sidecar 在窄侧栏显示示例回复、填入按钮和快捷修订操作">

## 安装

1. 从 Releases 下载扩展 ZIP 并解压。在 Chrome 的 `chrome://extensions` 开启开发者模式，选择「加载已解压的扩展程序」，选中含 `manifest.json` 的文件夹。
2. 刷新需要使用的网页，点击工具栏 Sidecar 图标。新站点可在侧栏点「加入白名单」。
3. 选择场景和人设，选中原文或点刷新，然后点「分析当前对话」。填入后由你核对并发送。翻译和拟稿都会把本次内容交给所选推理通道处理。

### 本机优先

装有 Python 3.11+ 和已登录的 Codex CLI 时，在本仓库根目录运行以下命令，并保持进程运行。

```sh
python3 bridge/server.py
```

扩展自动检查 `127.0.0.1:8791`。设置页可查看或修改本机模型（默认 `gpt-6.2-sol`）、思考强度（默认 `low`）和服务档位（默认 `ultrafast`）。可用模型和档位取决于本机 Codex 账号与服务商。

### 仅用 API

在齿轮设置的「远端兜底」中选择 OpenAI 兼容接口或 Gemini，填写你自己的 API Key 和模型名。兼容接口的地址填到 API 根路径，例如 `https://api.openai.com/v1`。本机伴侣或 CLI 缺席时自动使用这个通道；本机已开始生成时发生的错误会显示在原卡片上。密钥保存在此 Chrome 配置的扩展本地存储中。

## 数据与 原项目

开发版提供公开交流、私聊、邮件与视角伴读四个场景。每张人设卡可选多个已启用的领域；伴读卡片可保存到本机认知库。扩展负责读取当前页，本机伴侣加载领域包提供的站点规则、推理和表达资料。草稿缓存保留 24 小时。伴侣运行时会接收积压的修订、复制等过程记录，存到 `data/core/sidecar.sqlite3`；语料和表达心得使用同目录的 JSON 与 Markdown。可用 `SIDECAR_DATA_DIR` 指定数据根目录。

首次打开侧栏会显示环境检查，可选择本机领域包、其中的资料和站点适配，或手动导入文本及人设 JSON。使用 API 时，选入拟稿的材料会随请求发送。私有站点配置来自本机伴侣，ZIP 仅包含通用扩展文件。

独立版可单独运行。本机领域包可按网站来源配置正文、评论或会话的 DOM 抓取，也可声明会话回复框。规则写在 `local/domains/<领域>/domain.json` 的 `sites[].capture`，由本机伴侣加载。领域包的目录及启用方式见 [domains](local/domains/README.md)。

## 开发与打包

每次交付供使用的开发更新时，同步更新根目录 `VERSION`、`CHANGELOG.md` 和扩展的 `manifest.json`。开发版显示 `0.Y.Z-alpha.N`，同一基础版本按 alpha 号递增。Chrome 的数值版本使用 `0.Y.Z.(N+1)`，例如 `0.4.2-alpha.0` 对应 `0.4.2.1`。打包会校验两种格式，侧栏读取清单中的显示版本。重载后回读 Chrome 中的版本号。

```sh
python3 -m unittest discover -s bridge -p 'test_*.py' -v
node --check extension/sidepanel.js
node --check extension/background.js
bash scripts/pack-extension.sh
```

扩展 ZIP 位于 `dist/`，包含 Chrome 扩展文件。本机伴侣和测试随源码提供。
