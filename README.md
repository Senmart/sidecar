<div align="center">

# Sidecar

**Chrome 侧栏里的 AI 原生双语表达副驾与同屏陪逛伙伴**

*上半屏「我的分身」拟稿并实时学习你的说话风格，下半屏「同屏陪逛席」看名人视角吐槽与示范回法，一键「借这角度让我说」。*

[![Version](https://img.shields.io/badge/version-0.4.5--alpha.2-007aff?style=flat-square)](CHANGELOG.md)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3%20Side%20Panel-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](extension/manifest.json)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B%20Zero--Deps-3776AB?style=flat-square&logo=python&logoColor=white)](engine/bridge/server.py)
[![License: MIT](https://img.shields.io/badge/License-MIT-28cd41?style=flat-square)](LICENSE)

[稳定版 v0.4.4](https://github.com/Senmart/sidecar/releases/tag/v0.4.4) · [预发布入口](https://github.com/Senmart/sidecar/releases) · [快速上手](#快速上手) · [核心架构](#核心架构) · [版本历史](docs/history.md) · [变更日志](CHANGELOG.md)

</div>

**开源版止于 [v0.4.5-alpha.2](https://github.com/Senmart/sidecar/releases/tag/v0.4.5-alpha.2)**，采用 [MIT 许可证](LICENSE)。后续版本不再开源。需要稳定版请使用 [v0.4.4](https://github.com/Senmart/sidecar/releases/tag/v0.4.4)。

扩展和本机伴侣请使用本仓库的同一版本。公开版使用独立的 Chrome 扩展 ID，首次加载需重新配置。历史安装包与提交已经脱敏，部分旧版截图使用通用示例。

---

<p align="center">
  <img src="docs/sidebar.png" width="320" alt="Sidecar 同屏辅助表达：上半屏我的分身草稿与下半屏名人陪逛席">
  &nbsp;&nbsp;
  <img src="docs/setup.png" width="320" alt="Sidecar v0.4.4 上手指南与设置">
</p>

## 核心特性

- **辅助拟稿与参谋视角**。按当前网页或会话起草双语回复，相关时同步给出参谋视角。缺少关键信息时先提问，可以补充背景、标记转交或直接拟稿。
- **个人语气与业务口径**。用 3–5 条真实回复建立人设，随后从微调和实际发送的回复中积累风格。快捷改写建议随当前草稿变化，话术和规则修订可在设置页审阅。
- **网页陪逛与会话跟进**。支持驻留阅读列表卡片和作者简介，小红书楼中楼按讨论串读取。会话保留消息顺序与收发方向，填入前核对目标。
- **按站点选择自动策略**。可切换高价值自动、开页自动和仅手动。站点适配、人设与业务资料可独立配置，同一套业务资料可用于多个站点。
- **本机与远端推理**。本机伴侣优先，配置后可回落到 OpenAI 兼容接口或 Gemini。设置页可重启伴侣、查看历史调用状态、生成内容和服务返回的用量。

---

## 两种核心工作模式

| 维度 | 模式 1 · 公域同屏陪逛与辅助表达 | 模式 2 · 私域会话跟进（IM / 邮件 / 客服） |
| :--- | :--- | :--- |
| **适用场景** | 小红书及已配置适配的内容社区 | 已配置适配的一对一私聊、邮件和客服会话 |
| **上下文策略** | 读取笔记、列表卡片、作者简介和讨论串 | **不做水评过滤**，完整保留时序消息、来信要点数与收发方向 |
| **同屏陪逛席** | 按相关度显示陪逛视角，可借用视角改写 | 按相关度给出参谋建议，也可以手动点名 |
| **填入与风控** | 点击评论「回复」自动联动焦点，「回主帖」一键切回 | 校验会话路径与最新消息哈希防串窗，支持分段话术追踪 |

---

## 内置陪逛阵容（5 大特质分类 × 真实名人参考）

> 所有陪逛视角均基于公开言行与思维模型基线构建，**只读不可改**，支持勾选 0–3 位同屏参谋，并可一键将洞察记入认知库（`insights.md` + SQLite）。

| 特质分类 | 参考人物 | 思维底色与适用场景 |
| :--- | :--- | :--- |
| **系统破局** | Elon Musk | 第一性原理、物理瓶颈与激励结构拆解；适合科技、产品、效率讨论 |
| **商业逆向** | 查理·芒格 | 逆向避坑、安全边际与长期复利；适合商业决策与**商务谈判参谋** |
| **高情商表达** | 蔡康永 | 情绪体察、给对方留台阶同时守住立场；适合评论接话与人际沟通 |
| **个体杠杆** | Naval Ravikant | 特定知识、代码/媒体杠杆与长期主义；适合个人成长与创作思考 |
| **常识底线** | 罗翔 | 常识理性、程序边界与具体情境类比；适合争议帖降温与稳重表达 |

---

## 核心架构

```mermaid
flowchart LR
  Web["网页 / 会话 DOM<br/>(content.js + site-adapters.js)"] -->|"角色标注 / 0ms 初筛 / 读图预热"| Panel["Chrome Side Panel<br/>(sidepanel.js + 24h 缓存)"]
  Panel -->|"单次多角色联合请求"| Router{"推理路由"}
  Router -->|"本机优先 (127.0.0.1:8791)"| Bridge["Python 伴侣 (engine/bridge/server.py)<br/>Codex CLI + SQLite / 领域检索"]
  Router -->|"远端兜底 (background.js)"| Remote["OpenAI 兼容 / Gemini API"]
  Bridge -->|"主分身草稿 + perspectiveReactions + highValueHooks"| Panel
  Local["local/ 三层自定义隔离区<br/>(sites / personas / domains)"] -.->|"按需挂载（.gitignore 隔离）"| Bridge
```

### 目录结构

```text
sidecar/
├── extension/              # 通用 Chrome MV3 扩展（零私人业务与站点硬编码）
│   ├── config/             # 内置默认分身、5 类名人视角、通用场景与站点定制提示词
│   ├── sidepanel.*         # 同屏工作台和拟稿交互
│   ├── options.*           # 上手指南、站点与资料管理、模型设置和历史记录
│   ├── site-adapters.js    # 通用抓取解释器（公域 web / 私域 chat）
│   └── content.js          # 开帖预热、驻留高价值自动触发与防串窗填入
├── engine/                 # 通用本机伴侣与表达引擎
│   ├── bridge/             # 零依赖 HTTP 服务（server.py）、SQLite 存储（store.py）与单测
│   ├── core/               # 纯文本表达内核（记忆、摄取、去 AI 腔后处理）
│   ├── runner/             # 受控自动巡航运行器与脚本
│   ├── scripts/            # 打包与私有泄露校验脚本（pack-extension.sh）
│   └── dist/               # 打包输出的纯净扩展 ZIP（.gitignore）
├── local/                  # 三层个人自定义隔离区（除标配小红书示例外全受 .gitignore 屏蔽）
│   ├── sites/              # 站点适配（可开发）：一站点一文件，含标配 xiaohongshu.json
│   ├── personas/           # 人设风格（可微调）：个人数字分身与定制视角
│   ├── domains/            # 业务资料包（可迭代）：话术/规则/默认关联站点 + runtime/ 运行数据
│   └── data/core/          # 通用运行底库（sidecar.sqlite3、全局认知卡片与风格规则）
└── docs/                   # 界面预览、版本历史、定制站点提示词与工作流文档
```

---

## 快速上手

### 1. 加载 Chrome 扩展

1. 从 [Releases](https://github.com/Senmart/sidecar/releases) 下载对应版本的扩展 ZIP 并解压（或直接克隆本仓库）。
2. 打开 `chrome://extensions`，开启右上角**开发者模式**。
3. 点击**「加载已解压的扩展程序」**，选择解压目录或仓库中的 `extension/` 文件夹。
4. 点击浏览器工具栏的 Sidecar 图标，点侧栏齿轮打开「上手指南与设置」。

### 2. 打通推理通道（二选一）

- **方式 A · 本机优先（推荐，已登录 Codex CLI + Python 3.11+）**：
  ```sh
  python3 engine/bridge/server.py
  ```
  扩展自动连接 `127.0.0.1:8791`（默认 `gpt-6.2-sol` · `low`，实时拟稿用极速档，后台反馈整理用标准档），支持本地 SQLite 记忆沉淀、`/style-rule` 长期风格落盘与 `local/domains/` 领域检索。
- **方式 B · 仅用远端 API（零本地进程）**：
  在引导页或齿轮设置的「远端兜底」中选择 **OpenAI 兼容接口** 或 **Gemini**，填入 API Key 即可开箱使用（密钥仅保存在当前 Chrome 扩展本地存储）。

### 3. 建立人设并开始使用

- 在「快速上手与检测」粘贴 3–5 条真实回复，点「生成我的语气风格」。在「站点与资料管理」配置站点、人设和业务资料。详见 [本机资料目录说明](local/README.md)。

- 刷新需要陪逛或回复的网页（新站点可点**「加入白名单」**，也可按侧栏引导复制内置提示词让 Agent 生成专属站点适配，详见 [定制个人站点指南](docs/SITE_ADAPTER_PROMPT.md)）。
- 顶栏右侧下拉可按站点单独切换 **高价值自动 / 开页自动 / 仅手动**。
- 填入回复框前由你核对并手动发送；需要微调时可使用当前草稿的快捷改写建议，或输入一句中文要求重写。

---

### 更新已装扩展

解压新版 ZIP，将新版文件同步到当前扩展目录，在 Chrome 扩展管理页重载并刷新目标网页。打开 Sidecar 设置页核对版本。使用本机伴侣时，将仓库更新到同一版本后重启伴侣。

## 开发、测试与打包

```sh
# 1. Python 伴侣与存储单测
python3 -m unittest discover -s engine/bridge -p 'test_*.py' -v

# 2. 扩展生命周期与统计单测
node --test engine/tests/*.test.mjs engine/runner/test-runner.mjs

# 3. 扩展 JS 语法检查
for file in extension/*.js extension/*.mjs; do node --input-type=module --check < "$file" || exit; done

# 4. 打包纯净扩展 ZIP 并执行私有资料防泄露校验
bash engine/scripts/pack-extension.sh
```

打包产物输出至 `engine/dist/sidecar-extension-v<VERSION>.zip`，脚本会自动校验 `VERSION`、`extension/manifest.json` 版本一致性及 站点与业务资料的隔离边界。

---

## 开源协议

基于 [MIT License](LICENSE) 开源。
