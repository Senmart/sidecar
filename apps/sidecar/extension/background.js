chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error("sidePanel setup error:", err));

function buildPersonaPrompt(context, personas) {
  const activePersonas = (personas || []).filter((p) => p.enabled !== false);
  const personaSpec = activePersonas
    .map((p) => `### ${p.name}\n${p.profile}`)
    .join("\n\n");

  return `你正在运行 Sidecar「自然表达人设」核心引擎，只负责输出各人设的真实反应与推荐回复。

## 网页上下文
- 平台：${context.site}
- 页面标题：${context.title}
- 作者：${context.author}${context.authorUrl ? ` (${context.authorUrl})` : ""}
${context.parentText ? `- 引用的上文：${context.parentText}\n` : ""}- 当前内容：${context.text}

## 活跃人设（严格全第一人称「我」）
${personaSpec}

## 输出要求
1. 所有人设的 thought 与 action 必须严格使用第一人称（「我...」），绝不用第三人称旁白。
2. 允许且鼓励「直接划走」「点赞不回」；若 willReply 为 false，仍须填写 forcedReply（极简/克制，保持人设语气）。
3. 仅输出严格合法 JSON，不要 markdown 代码块或额外解释：
{
  "reactions": [
    {
      "persona": "人设名称",
      "thought": "第一人称真实内心独白与想做的行动",
      "action": "第一人称社交互动选择",
      "willReply": false,
      "reply": "",
      "forcedReply": ""
    }
  ]
}`;
}

function parseJsonLoose(raw) {
  const cleaned = (raw || "")
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "");
  return JSON.parse(cleaned);
}

async function callGemini(prompt, settings) {
  const model = settings.model || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.apiKey)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.7, responseMimeType: "application/json" }
    })
  });
  if (!res.ok) throw new Error(`Gemini API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return parseJsonLoose(data?.candidates?.[0]?.content?.parts?.[0]?.text || "");
}

async function callOpenAI(prompt, settings) {
  const base = (settings.baseUrl || "https://api.openai.com/v1").replace(/\/$/, "");
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${settings.apiKey}`
    },
    body: JSON.stringify({
      model: settings.model || "gpt-4o-mini",
      temperature: 0.7,
      response_format: { type: "json_object" },
      messages: [{ role: "user", content: prompt }]
    })
  });
  if (!res.ok) throw new Error(`OpenAI API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return parseJsonLoose(data?.choices?.[0]?.message?.content || "");
}

async function callLocalBridge(payload, settings) {
  const res = await fetch(settings.localBridgeUrl || "http://127.0.0.1:8787/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error(`本地桥接服务 ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return await res.json();
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "CONTEXT_DETECTED") {
    chrome.storage.session.set({ latestContext: { ...msg.payload, tabId: sender.tab?.id } }).catch(() => {});
    return false;
  }
  if (msg.type === "ANALYZE_CONTEXT") {
    (async () => {
      try {
        const { context, personas, settings } = msg.payload;
        if (settings.provider === "local") {
          sendResponse({ ok: true, data: await callLocalBridge({ context, personas }, settings) });
          return;
        }
        if (!settings.apiKey) {
          sendResponse({ ok: false, error: "请先在「设置」里填写 API Key，或切换至本地桥接模式。" });
          return;
        }
        const prompt = buildPersonaPrompt(context, personas);
        const data =
          settings.provider === "openai"
            ? await callOpenAI(prompt, settings)
            : await callGemini(prompt, settings);
        sendResponse({ ok: true, data });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();
    return true;
  }
  return false;
});