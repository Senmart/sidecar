# 本机人设（Personas）

本目录用于存放你的私人人设与大佬思维透镜（所有 `*.json` 与子目录均被 `.gitignore` 屏蔽，不会进入开源仓库）。

建议每个人设使用独立的 `.json` 文件（如 `me.json`、`systems_musk.json`），便于单独增删改查。连上本机伴侣 `python3 engine/bridge/server.py` 后，`/catalog` 会自动发现本目录下的所有 `*.json` 文件并加载到扩展中（与内置通用人设按 `id` 合并，同 `id` 时以本机版本为准）。

## 单人设 JSON 结构

```json
{
  "id": "me",
  "name": "我",
  "tagline": "INTP 逻辑拆解",
  "role": "self",
  "color": "#3b82f6",
  "enabled": true,
  "profile": "一句核心底色：逻辑清晰、平实克制、重事实与信息增量。",
  "attention": "第一眼抓真实问题、核心约束与二阶影响；忽略情绪宣泄和营销套话。",
  "threshold": "没有信息增量或真实共鸣时直接划走或等待；不为了回复而回复。",
  "contextShift": "公域评论 2-4 句直击细节；私聊短句推进一件事；客户沟通直给结论与公开口径。",
  "domains": ["exampleco"],
  "samples": [
    "看场景，别盲目追新，先算迁移成本。"
  ],
  "antiPatterns": ["总而言之", "非常感谢您的反馈", "祝您生活愉快"]
}
```

- `tagline`：分身特征简介，当 `role` 为 `self` 时，侧栏界面会显示为 `我的分身·<tagline>`。
- `color`：注意力关键词高亮底色主色（十六进制，如 `#3b82f6`），用于网页与侧栏区分不同人设的关注点。
- `domains`：该人设默认关联的领域包 ID 列表（可填多个，空数组表示纯通用）。
- `samples` 与 `antiPatterns`：示范戏与反例，少量真实样例通常比堆砌几十条规则更有效。
