<div align="center">

# Sidecar

**Chrome 侧栏里的 AI 原生双语表达副驾与同屏陪逛伙伴**

*上半屏「我的分身」拟稿并实时学习你的说话风格，下半屏「同屏陪逛席」看名人视角吐槽与示范回法，一键「借这角度让我说」。*

[![Version](https://img.shields.io/badge/version-0.4.3-007aff?style=flat-square)](CHANGELOG.md)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3%20Side%20Panel-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](extension/manifest.json)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B%20Zero--Deps-3776AB?style=flat-square&logo=python&logoColor=white)](engine/bridge/server.py)
[![License: MIT](https://img.shields.io/badge/License-MIT-28cd41?style=flat-square)](LICENSE)

[稳定版 v0.4.3](https://github.com/Senmart/sidecar/releases/tag/v0.4.3) · [预发布入口](https://github.com/Senmart/sidecar/releases) · [快速上手](#快速上手) · [核心架构](#核心架构) · [版本历史](docs/history.md) · [变更日志](CHANGELOG.md)

</div>

---

<p align="center">
  <img src="docs/sidebar.png" width="320" alt="Sidecar 同屏辅助表达：上半屏我的分身草稿与下半屏名人陪逛席">
  &nbsp;&nbsp;
  <img src="docs/setup.png" width="320" alt="Sidecar 运行蓝图与双模式新手引导">
</p>

## 核心特性

- **同屏辅助表达（单次多角色联合推理）**：一次请求同步返回「我的分身」双语草稿、名人视角的侧栏吐槽（`roastZh`）与示范回法（`wouldReplyZh`），点击**「借这角度让我说」**即可把大佬切入点喂给分身按你的语气重写，避免本机并发排队。
- **实时风格闭环**：区分「单次改事」与「长期风格规则」，通过 `/style-rule` 实时落盘，下一句立即生效；他人视角严格锁定只读语料，不污染个人表达基线。
- **公域零感预热与角色识别**：DOM 层零成本区分「博主本人 / 路人」与回复指向；0ms 本地过滤水评，点开笔记看图即预热主帖与首屏热评并拎出高能评论切口，深滑仅对高价值楼层自动预取。
- **按站点独立自动策略**：顶栏一键切换并按域名记忆 **高价值自动 / 开页自动 / 仅手动** 三档。
- **双通道自动路由（本机优先 + 远端兜底）**：优先连接零依赖 Python 伴侣调用本机 `codex exec`（默认 `gpt-6.2-sol` / `low` / `ultrafast`）；离线时自动回落至 OpenAI 兼容接口或 Gemini API（支持轮播图片直传）。
- **四目录物理隔离**：`extension/`（通用扩展）、`engine/`（伴侣与表达引擎）、`local/`（受 `.gitignore` 保护的私人隔离区）、`docs/`（文档与快照）。

---

## 两种核心工作模式

| 维度 | 模式 1 · 公域同屏陪逛与辅助表达 | 模式 2 · 私域会话跟进（IM / 邮件 / 客服） |
| :--- | :--- | :--- |
| **适用场景** | 小红书、X (Twitter)、B 站、知乎等公开内容社区 | 一对一私聊 IM、商务邮件往来、客服会话工作台 |
| **上下文策略** | 识别博主/路人身份、0ms 过滤水评、开帖读图即预热 | **不做水评过滤**，完整保留时序消息、来信要点数与收发方向 |
| **同屏陪逛席** | 默认展开，1–3 位名人侧栏吐槽 +「借这角度让我说」 | 默认折叠专注出稿，遇到商务比价/博弈可一键展开参谋 |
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
│   ├── sidepanel.*         # 同屏工作台 UI、双模式新手引导与调度逻辑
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
4. 点击浏览器工具栏的 Sidecar 图标，按首次引导完成通道配置。

### 2. 打通推理通道（二选一）

- **方式 A · 本机优先（推荐，已登录 Codex CLI + Python 3.11+）**：
  ```sh
  python3 engine/bridge/server.py
  ```
  扩展自动连接 `127.0.0.1:8791`（默认 `gpt-6.2-sol` · `low` · `ultrafast`），支持本地 SQLite 记忆沉淀、`/style-rule` 长期风格落盘与 `local/domains/` 领域检索。
- **方式 B · 仅用远端 API（零本地进程）**：
  在引导页或齿轮设置的「远端兜底」中选择 **OpenAI 兼容接口** 或 **Gemini**，填入 API Key 即可开箱使用（密钥仅保存在当前 Chrome 扩展本地存储）。

### 3. 日常使用

- 刷新需要陪逛或回复的网页（新站点可点**「加入白名单」**，也可按侧栏引导复制内置提示词让 Agent 生成专属站点适配，详见 [定制个人站点指南](docs/SITE_ADAPTER_PROMPT.md)）。
- 顶栏右侧下拉可按站点单独切换 **高价值自动 / 开页自动 / 仅手动**。
- 填入回复框前由你核对并手动发送；需要微调时可直接使用底部快捷胶囊（`更短 / 去追问 / 加致歉 / 柔和点`）或输入一句中文要求重写。

---

## 开发、测试与打包

```sh
# 1. Python 伴侣与存储单测
python3 -m unittest discover -s engine/bridge -p 'test_*.py' -v

# 2. 扩展生命周期与统计单测
node --test engine/tests/*.test.mjs

# 3. 扩展 JS 语法检查
node --check extension/sidepanel.js extension/background.js extension/content.js extension/site-adapters.js extension/setup.mjs extension/conversation.mjs

# 4. 打包纯净扩展 ZIP 并执行私有资料防泄露校验
bash engine/scripts/pack-extension.sh
```

打包产物输出至 `engine/dist/sidecar-extension-v<VERSION>.zip`，脚本会自动校验 `VERSION`、`extension/manifest.json` 版本一致性及 `local/domains/` 私有隔离边界。

---

## 开源协议

基于 [MIT License](LICENSE) 开源。
