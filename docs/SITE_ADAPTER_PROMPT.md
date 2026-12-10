# 定制个人站点适配

在目标站打开 Sidecar，点击「复制定制提示词」，交给能读取 Sidecar 项目的 Agent。设置页的「站点适配与业务资料挂载」也提供这个入口。侧栏会填入站点来源，你可以再补充常用页面和希望陪逛席留意的内容。

比如，你想在搜索页比较几篇笔记，就让 Agent 先验证停留和换卡时，参谋看到的是哪篇笔记；你想在消息列表梳理待办，就让它从一张会话摘要进入详情，核对来信和我方回复。接入后，在设置页勾选站点并刷新网页。选择「仅手动」可以自己决定何时分析。

## 可复制的 Agent 提示词

请在 Sidecar 项目中为 {{SITE_HOST}} 定制站点适配。入口为 {{SITE_URL}}。我常用的子页面和想看的反应（可补充）：____。可使用旗舰模型和中等思考强度。

1. 从真实入口点进去。用独立无头浏览器观察常用路径，如推荐、搜索、作者主页、详情和楼中楼，或频道列表、会话及邮件。记录每页的关注对象、何时触发陪逛、能否填入。优先使用已安装的 Ego Lite 无头实例（ego lite --headless），按本机 ego-browser skill 连接。只提取结构和命中数，示例用虚构内容。遇到访问限制请标明未验证页面。
2. 对照 local/sites/xiaohongshu.json、extension/site-adapters.js、extension/content.js 和 extension/conversation.mjs，核对页面内容怎样进入侧栏及参谋请求。个人规则放 local/sites/<site_id>.json，声明精确 origin。人设和业务口径沿用独立的 personas、domains 配置。
3. 公域使用 kind=web、activation=whitelist 和 capture.blocks。对列表卡片、搜索结果、主页简介分别选取可见标题、作者和摘要，用 browseLabel 标明陪逛对象。详情用 scope 隔开背后的列表，按需配置图片来源、commentGroup、作者标记和回复对象。composer 限定为详情内的编辑器。列表也需要驻留时检查 detailOnlyAuto。
4. 私域使用 kind=chat 与 capture.views，按会话路由核实稳定消息 ID、收发方向、时序、正文与译文。引用、时间和按钮须从正文排除。无编辑器的视图设 readOnly。需要列表陪逛时，用 capture.browsePaths 列出确切列表路径，配合 blocks 只读取关注的摘要卡。验证列表、会话及切换后的目标各自独立。
5. 在扩展设置页连接本机伴侣，勾选站点并刷新目标网页。实测停留一张卡、换卡、进入详情、返回列表、切会话、回主帖。核对手动与自动策略、陪逛反应的依据、当前回复目标和已有草稿保护。用本地模拟消息验证实发观测，真实页面只读。交付已通过的页面、操作和仍需验证的情况。
