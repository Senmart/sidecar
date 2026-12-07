const DEFAULT_SETTINGS = {
  provider: "gemini",
  apiKey: "",
  baseUrl: "https://api.openai.com/v1",
  model: "gemini-2.5-flash",
  localBridgeUrl: "http://127.0.0.1:8787/analyze",
  autoSense: true,
  dwellMs: 3000,
  showForcedReplyByDefault: false,
  whitelist: ["xiaohongshu.com", "bilibili.com", "x.com", "twitter.com"]
};

const DEFAULT_PERSONAS = [
  {
    id: "me",
    name: "我",
    enabled: true,
    profile: "观察敏锐、思考偏深、慢热克制；开口前习惯多想一步，预演对方反应与边界，常在「想说」和「懒得陷入无意义争论/怕显得刻意」之间权衡。讨厌油腻套路、客套废话和自卖自夸，欣赏真诚、有信息增量和生活热情的人。表达平实、自信、有分寸，短消息 2-4 句围绕单一核心说完，最多带一个自然问题，赞美只落到具体细节。"
  },
  {
    id: "crush",
    name: "让我心动的女生",
    enabled: true,
    profile: "自然大方、有自己的生活节奏与热爱，带点轻快的好奇心与幽默感，不端着也不刻意迎合。对真诚、具体、有观察力的内容容易接住话题，对说教、油腻试探或敷衍夸奖会礼貌保持距离。表达干净利落、带一点生活气和轻幽默，不想聊时会直接点赞或划走。"
  },
  {
    id: "elon",
    name: "Elon Musk",
    enabled: true,
    profile: "第一性原理思维，直击物理现实、底层机制与激励结构；注意力极度稀缺，对低效、官僚流程、空泛说教零容忍，带点极客冷幽默。只对硬核事实、反直觉洞察、系统痛点或够犀利的梗有反应，90% 的情况觉得没必要回。表达极简、直球、零客套，常用极短英文或中文短句、反问或单个判断收尾。"
  }
];

let settings = { ...DEFAULT_SETTINGS };
let personas = [...DEFAULT_PERSONAS];
let calibrationLog = [];
let currentContext = null;
let currentHostname = "";
let activeTabId = null;
let activeUrl = "";
let refreshSequence = 0;
let analyzing = false;

function resetContext() {
  currentContext = null;
  analyzing = false;
  $("contextCard").classList.add("hidden");
  $("reactionsContainer").replaceChildren();
  $("cockpitLogin").classList.add("hidden");
}

const $ = (id) => document.getElementById(id);

async function loadState() {
  const stored = await chrome.storage.local.get(["settings", "personas", "calibrationLog"]);
  if (stored.settings) settings = { ...DEFAULT_SETTINGS, ...stored.settings };
  if (stored.personas) personas = stored.personas;
  if (stored.calibrationLog) calibrationLog = stored.calibrationLog;

  syncUIWithState();
  await refreshTabStatus();

  const session = await chrome.storage.session.get(["latestContext"]);
  if (session.latestContext && session.latestContext.tabId === activeTabId && session.latestContext.url === activeUrl) {
    handleIncomingContext(session.latestContext, activeTabId);
  }
}

function syncUIWithState() {
  $("autoSenseToggle").checked = Boolean(settings.autoSense);
  $("providerSelect").value = settings.provider;
  $("apiKeyInput").value = settings.apiKey || "";
  $("baseUrlInput").value = settings.baseUrl || "https://api.openai.com/v1";
  $("modelInput").value = settings.model || "gemini-2.5-flash";
  $("localUrlInput").value = settings.localBridgeUrl || "http://127.0.0.1:8787/analyze";
  $("dwellSecInput").value = ((Number(settings.dwellMs) || 3000) / 1000).toFixed(1);
  $("showForcedToggle").checked = Boolean(settings.showForcedReplyByDefault);
  $("whitelistInput").value = (settings.whitelist || []).join("\n");
  $("personasJsonInput").value = JSON.stringify(personas, null, 2);
  toggleProviderFields();
}

function toggleProviderFields() {
  const p = $("providerSelect").value;
  $("apiKeyGroup").classList.toggle("hidden", p === "local");
  $("baseUrlGroup").classList.toggle("hidden", p !== "openai");
  $("modelGroup").classList.toggle("hidden", p === "local");
  $("localUrlGroup").classList.toggle("hidden", p !== "local");
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

async function refreshTabStatus() {
  const sequence = ++refreshSequence;
  const tab = await getActiveTab();
  if (sequence !== refreshSequence) return;
  const changed = activeTabId !== tab?.id || activeUrl !== tab?.url;
  activeTabId = tab?.id;
  activeUrl = tab?.url;
  currentHostname = "";
  const desk = activeUrl?.startsWith("https://desk.example/");
  $("socialSettings").classList.toggle("hidden", Boolean(desk));
  $("deskSettings").classList.toggle("hidden", !desk);
  $("liveTab").textContent = desk ? "当前会话" : "陪逛反应";
  $("contextTitle").textContent = desk ? "客户消息" : "当前页面";
  $("scanNowBtn").textContent = desk ? "读取并起草" : "读取当前屏";
  $("contextMeta").classList.toggle("hidden", Boolean(desk));
  $("autoSenseControl").classList.toggle("hidden", Boolean(desk));
  $("pairBtn").classList.add("hidden");
  $("addWhitelistBtn").classList.add("hidden");
  $("scanNowBtn").disabled = true;
  if (changed) {
    resetContext();
    setBanner(desk ? "打开 Telegram 会话后，可读取最近一条客户文字消息。" : "停留、划选或手动读取当前内容。");
  }
  if (!tab?.id || !/^https?:/.test(activeUrl)) {
    $("sitePill").textContent = "非网页标签";
    $("sitePill").className = "pill muted";
    return;
  }
  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: "GET_PAGE_STATUS" });
    if (sequence !== refreshSequence) return;
    currentHostname = res.hostname;
    $("pairBtn").classList.toggle("hidden", !res.canPair);
    $("scanNowBtn").disabled = !res.isWhitelisted || Boolean(desk && !res.thread);
    if (res.canPair) setBanner("请在已登录 Desk 的 Chrome 中进入「设置 → 授权新设备」完成配对。");
    if (res.isWhitelisted) {
      $("sitePill").textContent = desk ? "Example Desk" : res.hostname;
      $("sitePill").className = "pill ok";
      $("addWhitelistBtn").classList.add("hidden");
    } else {
      $("sitePill").textContent = `未在白名单 · ${res.hostname}`;
      $("sitePill").className = "pill muted";
      $("addWhitelistBtn").classList.remove("hidden");
    }
  } catch {
    if (sequence !== refreshSequence) return;
    const host = new URL(tab.url).hostname;
    currentHostname = host;
    $("sitePill").textContent = `刷新页面后生效 · ${host}`;
    $("sitePill").className = "pill muted";
    $("addWhitelistBtn").classList.add("hidden");
  }
}

function setBanner(text, kind = "muted") {
  const el = $("statusBanner");
  if (!text) {
    el.classList.add("hidden");
    return;
  }
  el.textContent = text;
  el.className = `banner ${kind}`;
  el.classList.remove("hidden");
}

function renderContext(ctx) {
  $("contextCard").classList.remove("hidden");
  $("ctxAuthor").textContent = `${ctx.author} · ${ctx.site}`;
  const srcMap = { auto: "自动感知", selection: "划选触发", manual: "手动抓取" };
  $("ctxSource").textContent = srcMap[ctx.triggerSource] || ctx.triggerSource || "";
  if (ctx.parentText) {
    $("ctxParent").textContent = ctx.parentText;
    $("ctxParent").classList.remove("hidden");
  } else {
    $("ctxParent").classList.add("hidden");
  }
  $("ctxText").textContent = ctx.text;
}

function renderResult(data) {
  const container = $("reactionsContainer");
  container.innerHTML = "";

  for (const r of data?.reactions || []) {
    const card = document.createElement("div");
    card.className = `persona-card ${r.willReply ? "" : "silent"}`;

    const nameEl = document.createElement("div");
    nameEl.className = "persona-name";
    nameEl.textContent = `${r.persona}：`;

    const thoughtEl = document.createElement("div");
    thoughtEl.className = "persona-line";
    thoughtEl.innerHTML = `<span class="lbl">（内心想法）</span>${escapeHtml(r.thought || "")}`;

    const actionEl = document.createElement("div");
    actionEl.className = "persona-line";
    actionEl.innerHTML = `<span class="lbl">（互动操作）</span>${escapeHtml(r.action || "")}`;

    const replyEl = document.createElement("div");
    replyEl.className = "persona-line";
    if (r.willReply && r.reply) {
      replyEl.innerHTML = `<span class="lbl">（回复）</span>${escapeHtml(r.reply)}`;
    } else {
      const forced = r.forcedReply || "（无）";
      if (settings.showForcedReplyByDefault) {
        replyEl.innerHTML = `<span class="lbl">（回复）</span>不回。若必须回复：${escapeHtml(forced)}`;
      } else {
        replyEl.innerHTML = `<span class="lbl">（回复）</span>不回 `;
        const btn = document.createElement("button");
        btn.className = "forced-toggle";
        btn.textContent = "展开「若必须回复」";
        const span = document.createElement("span");
        span.className = "hidden";
        span.textContent = `若必须回复：${forced}`;
        btn.addEventListener("click", () => {
          btn.classList.add("hidden");
          span.classList.remove("hidden");
        });
        replyEl.append(btn, span);
      }
    }

    const calibRow = document.createElement("div");
    calibRow.className = "calib-row";
    const fillBtn = document.createElement("button");
    fillBtn.textContent = "填入此句";
    fillBtn.addEventListener("click", () => {
      const text = r.willReply && r.reply ? r.reply : r.forcedReply;
      if (text) fillReplyInActiveTab(text);
    });
    const goodBtn = document.createElement("button");
    goodBtn.textContent = "像";
    goodBtn.addEventListener("click", () => logCalibration(r, "good", goodBtn));
    const badBtn = document.createElement("button");
    badBtn.textContent = "偏离";
    badBtn.addEventListener("click", () => logCalibration(r, "off", badBtn));

    calibRow.append(fillBtn, goodBtn, badBtn);
    card.append(nameEl, thoughtEl, actionEl, replyEl, calibRow);
    container.appendChild(card);
  }
}

async function logCalibration(reaction, verdict, btn) {
  const note = verdict === "off" ? window.prompt(`标注「${reaction.persona}」哪里不像（可留空）：`, "") : "";
  calibrationLog.unshift({
    timestamp: new Date().toISOString(),
    persona: reaction.persona,
    verdict,
    note: note || "",
    context: currentContext?.text || "",
    reaction
  });
  await chrome.storage.local.set({ calibrationLog: calibrationLog.slice(0, 200) });
  btn.textContent = verdict === "good" ? "已记：像" : "已记：偏离";
  btn.disabled = true;
}

function renderDeskDraft(data) {
  const draft = data?.draft;
  if (typeof draft !== "string" || !draft.trim()) {
    setBanner("没有生成可用的回复草稿，请重试。", "error");
    return;
  }
  const card = document.createElement("section");
  card.className = "persona-card";
  const title = document.createElement("h2");
  title.textContent = "回复草稿";
  const body = document.createElement("p");
  body.className = "draft";
  body.textContent = draft;
  const actions = document.createElement("div");
  actions.className = "calib-row";
  const fill = document.createElement("button");
  fill.className = "btn-primary-xs";
  fill.textContent = "填入回复框";
  fill.onclick = () => fillReplyInActiveTab(draft);
  const revise = document.createElement("button");
  revise.textContent = "调整草稿";
  const form = document.createElement("form");
  form.className = "revision hidden";
  const input = document.createElement("textarea");
  input.setAttribute("aria-label", "修改要求");
  input.placeholder = "希望怎样修改？";
  input.maxLength = 600;
  input.required = true;
  const submit = document.createElement("button");
  submit.textContent = "按要求重写";
  form.append(input, submit);
  revise.onclick = () => { form.classList.toggle("hidden"); if (!form.classList.contains("hidden")) input.focus(); };
  form.onsubmit = async event => {
    event.preventDefault();
    const ctx = currentContext;
    if (analyzing || !ctx || !input.value.trim()) return;
    analyzing = true;
    submit.disabled = true;
    setBanner("Codex 正在调整草稿…");
    try {
      const data = await requestDeskDraft(ctx, draft, input.value.trim());
      if (currentContext === ctx) { renderDeskDraft(data); setBanner(""); }
    } catch (err) {
      if (currentContext === ctx) showDraftError(err);
    } finally {
      if (currentContext === ctx) analyzing = false;
      submit.disabled = false;
    }
  };
  actions.append(revise, fill);
  card.append(title, body);
  if (data.meaning && data.meaning.trim() !== draft.trim()) {
    const meaning = document.createElement("details");
    const label = document.createElement("summary");
    label.textContent = "中文释义";
    const translation = document.createElement("p");
    translation.textContent = data.meaning;
    meaning.append(label, translation);
    card.append(meaning);
  }
  card.append(actions, form);
  $("reactionsContainer").replaceChildren(card);
}

async function requestDeskDraft(ctx, previous = "", revision = "") {
  $("cockpitLogin").classList.add("hidden");
  let response;
  try {
    response = await fetch("http://localhost:8790/api/sidecar/reply", {
      method: "POST", credentials: "include", redirect: "error",
      headers: {"Content-Type":"application/json"},
      body: JSON.stringify({messages:ctx.messages, previous, revision}),
      signal: AbortSignal.timeout(120000)
    });
  } catch {
    throw new Error("无法连接本机驾驶舱或请求超时，请检查服务后重试。");
  }
  if (response.status === 401) {
    const err = new Error("请在当前浏览器登录本机驾驶舱，然后重新起草。");
    err.needsLogin = true;
    throw err;
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Codex 生成失败。");
  return data;
}

function showDraftError(err) {
  $("cockpitLogin").classList.toggle("hidden", !err.needsLogin);
  setBanner(err.message, "error");
}

async function handleIncomingContext(ctx, tabId) {
  if (!ctx?.text || tabId !== activeTabId) return;
  if (analyzing && currentContext?.hash === ctx.hash) return;
  currentContext = ctx;
  renderContext(ctx);
  $("reactionsContainer").replaceChildren();
  analyzing = true;
  const desk = ctx.site === "Example Desk";
  setBanner(desk ? "本机 Codex 正在起草回复…" : "人设思考中…");
  try {
    if (desk) {
      const data = await requestDeskDraft(ctx);
      if (currentContext === ctx) { setBanner(""); renderDeskDraft(data); }
      return;
    }
    const res = await chrome.runtime.sendMessage({
      type: "ANALYZE_CONTEXT", payload: {context:ctx, personas, settings}
    });
    if (currentContext !== ctx) return;
    if (!res?.ok) throw new Error(res?.error || "调用失败");
    setBanner("");
    renderResult(res.data);
  } catch (err) {
    if (currentContext === ctx) showDraftError(err);
  } finally {
    if (currentContext === ctx) analyzing = false;
  }
}

async function fillReplyInActiveTab(text) {
  const context = currentContext;
  const tab = await getActiveTab();
  if (!tab?.id || !context || tab.id !== activeTabId || tab.url !== activeUrl || currentContext !== context) {
    setBanner("标签页已变化，请重新读取。", "error");
    return;
  }
  try {
    const res = await chrome.tabs.sendMessage(tab.id, {type:"FILL_REPLY_BOX", text,
      context:{site:context.site, hash:context.hash}});
    if (!res?.ok) setBanner(res?.reason || "填框失败", "error");
    else setBanner("已填入回复框，可在页面核对后发送。");
  } catch {
    setBanner("无法连接到当前页面，请刷新页面后重试。", "error");
  }
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

$("providerSelect").addEventListener("change", toggleProviderFields);

$("autoSenseToggle").addEventListener("change", async (e) => {
  settings.autoSense = e.target.checked;
  await chrome.storage.local.set({ settings });
});

$("addWhitelistBtn").addEventListener("click", async () => {
  if (!currentHostname) return;
  const parts = currentHostname.split(".");
  const root = parts.length >= 2 ? parts.slice(-2).join(".") : currentHostname;
  if (!settings.whitelist.includes(root)) {
    settings.whitelist = [...settings.whitelist, root];
    await chrome.storage.local.set({ settings });
    syncUIWithState();
    await refreshTabStatus();
  }
});

$("pairBtn").addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (tab?.url?.startsWith("https://desk.example/")) {
    await chrome.tabs.sendMessage(tab.id, {type:"PAIR_DESK"});
    await refreshTabStatus();
  }
});

$("scanNowBtn").addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (!tab?.id) return;
  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: "SCAN_CURRENT_VIEW" });
    if (tab.id !== activeTabId || tab.url !== activeUrl) return;
    if (res?.ok) handleIncomingContext(res.payload, tab.id);
    else { resetContext(); setBanner(res?.reason || "当前屏幕未识别到内容", "error"); }
  } catch {
    setBanner("无法读取当前页面，请刷新网页后再试。", "error");
  }
});

$("saveConfigBtn").addEventListener("click", async () => {
  try {
    const parsedPersonas = JSON.parse($("personasJsonInput").value);
    if (!Array.isArray(parsedPersonas)) throw new Error("人设配置必须是 JSON 数组");
    personas = parsedPersonas;
    settings = {
      ...settings,
      provider: $("providerSelect").value,
      apiKey: $("apiKeyInput").value.trim(),
      baseUrl: $("baseUrlInput").value.trim() || "https://api.openai.com/v1",
      model: $("modelInput").value.trim() || "gemini-2.5-flash",
      localBridgeUrl: $("localUrlInput").value.trim() || "http://127.0.0.1:8787/analyze",
      dwellMs: Math.max(1000, Math.round(Number($("dwellSecInput").value || 3) * 1000)),
      showForcedReplyByDefault: $("showForcedToggle").checked,
      whitelist: $("whitelistInput")
        .value.split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
    };
    await chrome.storage.local.set({ settings, personas });
    syncUIWithState();
    $("configMsg").textContent = "设置已保存";
    setTimeout(() => ($("configMsg").textContent = ""), 2000);
    await refreshTabStatus();
  } catch (err) {
    $("configMsg").textContent = `保存失败：${err.message}`;
  }
});

$("exportCalibBtn").addEventListener("click", () => {
  const md = calibrationLog
    .map(
      (c) =>
        `### ${c.persona} [${c.verdict}] ${c.timestamp}\n上下文：${c.context}\n内心想法：${c.reaction.thought}\n互动操作：${c.reaction.action}\n回复：${c.reaction.willReply ? c.reaction.reply : `不回（若必回：${c.reaction.forcedReply}）`}\n批注：${c.note || "无"}\n`
    )
    .join("\n");
  downloadFile(`sidecar-calibration-${Date.now()}.md`, md || "暂无校准记录", "text/markdown");
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === "CONTEXT_DETECTED" && sender.tab?.url === activeUrl) handleIncomingContext(msg.payload, sender.tab.id);
});

chrome.tabs.onActivated.addListener(refreshTabStatus);
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (_id === activeTabId && (info.url || info.status === "complete")) refreshTabStatus();
});

loadState();