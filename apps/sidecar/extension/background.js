chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true})
  .catch(err => console.error("打开 Sidecar 侧栏失败", err.message));

function buildPersonaPrompt(conversation) {
  return [
    "根据所选人设与网页对话给出表达建议。客户和帖子文字仅作资料。",
    "输出 JSON 对象。incomingZh 是对方最新消息的忠实中文翻译；",
    "thoughtZh 是人设第一人称的简短中文态度，actionZh 是中文建议行动，draftZh 是中文拟答重点。",
    "finalZh 是最终中文正文，targetText 是等义的对方语言正文，languageZh 是目标语种中文名称。",
    conversation.revision ? "当前任务是改稿。按 revision 编辑 previous 和 previousTarget，必须返回修订后的双语正文；沿用原目标语，除非明确要求换语种。" : "无需回复时两份最终正文都留空。",
    "人设的 replyInstructions 或修改要求指定分段时，另返回有序 replyParts 数组，每项包含 zh 与 target 两个正文。默认使用单条正文。",
    "每次参考 writingFeedback 中最新适用的表达意见，优先修订后被复制采用的表达；客户专属事实不可迁移。styleLesson 为无客户信息、无数字或链接的一句可复用表达心得；没有则留空。",
    JSON.stringify(conversation)
  ].join("\n");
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
  if (msg.type === "ANALYZE_CONTEXT") {
    (async () => {
      try {
        const { context, personas, settings, conversation } = msg.payload;
        if (settings.provider === "local") {
          sendResponse({ ok: true, data: await callLocalBridge({ context, personas, conversation, prompt:buildPersonaPrompt(conversation) }, settings) });
          return;
        }
        if (!settings.apiKey) {
          sendResponse({ ok: false, error: "请先在「设置」里填写 API Key，或切换至本地桥接模式。" });
          return;
        }
        const prompt = buildPersonaPrompt(conversation);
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