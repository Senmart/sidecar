import { setupGuide, validPersonas } from "./setup.mjs";
import { bridgeRequest, fetchCompanionStatus } from "./bridge.mjs";
import { dailyReplyStats } from "./generation-stats.mjs";
import { validateBaseUrl } from "./remote-url.mjs";
import { addRemoteStyleSample } from "./remote-rsi.mjs";

const $ = id => document.getElementById(id);
const DEFAULT_BASE_URL = $("baseUrlInput")?.placeholder || "";
const DEFAULT_LOCAL_MODEL = $("localModel")?.value || "";
const DEFAULTS = {
  fallbackProvider: "openai",
  baseUrl: DEFAULT_BASE_URL,
  remoteModel: "",
  localModel: DEFAULT_LOCAL_MODEL,
  reasoning: "low",
  tier: "ultrafast",
  autoAnalyze: false,
  dwellMs: 3000,
  whitelist: [],
  siteModes: {},
  siteAutoModes: {},
  siteCompanionOpen: {},
  perspectiveIds: []
};

let settings = { ...DEFAULTS };
let basePersonas = [];
let localPersonas = [];
let personas = [];
let calibrationLog = [];
let dwellMs = 3000;
let token = "";
let sitePromptTemplate = "";
let setup = null;
let ready = false;

function buildSiteAdapterPrompt(host) {
  const safeHost = (host || "").trim() || "<目标站点域名，如 zhihu.com>";
  const safeUrl = host ? `https://${safeHost}` : "<目标页面示例链接>";
  return (sitePromptTemplate || "")
    .replaceAll("{{SITE_HOST}}", safeHost)
    .replaceAll("{{SITE_URL}}", safeUrl)
    .trim();
}

function mergeLocalPersonas(list = []) {
  localPersonas = Array.isArray(list) ? list : [];
  const byId = new Map(basePersonas.map(p => [p.id, p]));
  for (const p of localPersonas) {
    if (p?.id && p?.name && typeof p.profile === "string") byId.set(p.id, p);
  }
  personas = [...byId.values()];
}

function updatePresetButtons(ms) {
  const sec = ms / 1000;
  for (const btn of document.querySelectorAll(".preset-btn[data-delay]")) {
    const val = Number(btn.dataset.delay);
    btn.classList.toggle("active", Math.abs(val - sec) < 0.01);
  }
}

function syncFormFields() {
  if ($("localModel")) $("localModel").value = settings.localModel || DEFAULTS.localModel;
  if ($("reasoning")) $("reasoning").value = settings.reasoning || DEFAULTS.reasoning;
  if ($("tier")) $("tier").value = settings.tier || DEFAULTS.tier;
  if ($("providerSelect")) $("providerSelect").value = settings.fallbackProvider || "openai";
  if ($("apiKeyInput")) $("apiKeyInput").value = token || "";
  if ($("baseUrlInput")) $("baseUrlInput").value = settings.baseUrl || DEFAULTS.baseUrl;
  if ($("baseUrlGroup")) $("baseUrlGroup").classList.toggle("hidden", $("providerSelect")?.value === "gemini");
  if ($("modelInput")) $("modelInput").value = settings.remoteModel || "";
  if ($("dwellSecInput")) $("dwellSecInput").value = String(dwellMs / 1000);
  updatePresetButtons(dwellMs);
  if ($("whitelistInput")) $("whitelistInput").value = (settings.whitelist || []).join("\n");
  if ($("personasJsonInput")) $("personasJsonInput").value = JSON.stringify(basePersonas, null, 2);
}

async function showReplyStats() {
  const el = $("replyTimeStats");
  if (!el) return;
  try {
    const stats = await dailyReplyStats(chrome.storage.local, now =>
      bridgeRequest("generation-times", { since: now - 86400000 }, 3000)
    );
    if (stats?.count > 0 && Number.isFinite(stats.meanMs)) {
      el.textContent = `近 24h 生成 ${stats.count} 次 · 均耗时 ${(stats.meanMs / 1000).toFixed(1)}s`;
    } else {
      el.textContent = "";
    }
  } catch {
    el.textContent = "";
  }
}

function renderPendingPatches(patches = []) {
  const card = $("pendingPatchesCard");
  const list = $("pendingPatchesList");
  const count = $("pendingPatchesCount");
  const msg = $("pendingPatchesMsg");
  if (!card || !list) return;
  const rows = Array.isArray(patches) ? patches : [];
  if (count) count.textContent = String(rows.length);
  card.classList.toggle("hidden", rows.length === 0);
  if (!rows.length) {
    list.replaceChildren();
    return;
  }
  const nodes = rows.map(patch => {
    const row = document.createElement("div");
    row.className = "env-row patch-row";
    const meta = document.createElement("div");
    meta.className = "env-meta";
    const title = document.createElement("div");
    title.className = "env-title";
    title.textContent = `${patch.domain || "general"}${patch.targetFile ? ` · ${patch.targetFile}` : ""}`;
    const desc = document.createElement("div");
    desc.className = "env-desc";
    desc.textContent = patch.oldText ? `${patch.oldText} → ${patch.newText}` : (patch.newText || "");
    meta.append(title, desc);
    if (patch.reason && patch.reason !== patch.newText) {
      const reason = document.createElement("div");
      reason.className = "env-desc";
      reason.textContent = `触发：${patch.reason}`;
      meta.append(reason);
    }
    const actions = document.createElement("div");
    actions.className = "import-btns";
    const runAction = async action => {
      applyBtn.disabled = dismissBtn.disabled = true;
      if (msg) msg.textContent = action === "apply" ? "正在写入源文档…" : "正在忽略…";
      try {
        const res = await bridgeRequest("patches/resolve", {
          id: patch.id,
          domain: patch.domain || "",
          action
        });
        renderPendingPatches(res.patches || []);
        if (msg) msg.textContent = action === "apply" ? `已写入 ${res.patch?.appliedTo || "文档"}` : "已忽略";
      } catch (err) {
        applyBtn.disabled = dismissBtn.disabled = false;
        if (msg) msg.textContent = err.message || "操作失败";
      }
    };
    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "btn-chip btn-primary-xs";
    applyBtn.textContent = "写入文档";
    applyBtn.onclick = () => runAction("apply");
    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "btn-chip";
    dismissBtn.textContent = "忽略";
    dismissBtn.onclick = () => runAction("dismiss");
    actions.append(applyBtn, dismissBtn);
    row.append(meta, actions);
    return row;
  });
  list.replaceChildren(...nodes);
}

async function refreshPendingPatches() {
  try {
    const res = await bridgeRequest("patches", {}, 3000);
    renderPendingPatches(res?.patches || []);
  } catch {
    renderPendingPatches([]);
  }
}

const HISTORY_PAGE_SIZE = 30;
const SIDECAR_REPO_URL = "https://github.com/Senmart/sidecar";
let historyState = {
  items: [],
  total: 0,
  offset: 0,
  loading: false,
  companionOnline: false,
  query: "",
  mode: "",
  status: "",
  domain: "",
};
let historySearchTimer = null;

function formatHistoryTime(iso) {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso).slice(0, 19).replace("T", " ");
  const pad = n => String(n).padStart(2, "0");
  return `${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
}

function formatHistoryDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function historyModeLabel(mode) {
  const map = { reply: "拟回复", translate: "翻译", perspectives: "陪逛视角", lens: "只读视角", consolidate: "记忆整理" };
  return map[mode] || mode || "调用";
}
function historyRouteLabel(route) {
  const map = { domain_fact: "业务事实", domain_rule: "业务口径", voice: "个人语气", source_patch: "待审修订", ephemeral: "仅限本轮" };
  return map[route] || route || "";
}

function historyStatusLabel(status) {
  const map = { succeeded: "成功", failed: "失败", timeout: "超时", started: "进行中" };
  return map[status] || status || "未知";
}

function makeEl(tag, text, cls) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

function makeHistoryBlock(label, text) {
  const wrap = makeEl("div", "", "history-block");
  wrap.append(makeEl("div", label, "history-block-label"), makeEl("pre", text, "history-block-text"));
  return wrap;
}

function renderHistoryStats(stats) {
  const bar = $("historyStatsBar");
  if (!bar) return;
  if (!historyState.companionOnline) {
    bar.textContent = "本机服务未连接（127.0.0.1:8791），启动后可查看完整历史记录。";
    return;
  }
  const total = stats?.total || 0;
  if (!total) {
    bar.textContent = "当前筛选下暂无调用记录";
    return;
  }
  const rate = Math.round(((stats.succeeded || 0) / total) * 100);
  const avg = formatHistoryDuration(stats.avgDurationMs);
  const inTok = stats.totalInputTokens || 0;
  const cachedTok = stats.totalCachedTokens || 0;
  const outTok = stats.totalOutputTokens || 0;
  const tokPart = inTok || outTok
    ? ` · Token 入 ${inTok.toLocaleString()}（缓存 ${cachedTok.toLocaleString()}）/ 出 ${outTok.toLocaleString()}`
    : "";
  bar.textContent = `共 ${total} 次 · 成功率 ${rate}% · 均耗时 ${avg}${tokPart}`;
}

function syncHistoryDomainOptions(domains = []) {
  const sel = $("historyDomainSelect");
  if (!sel) return;
  const current = historyState.domain;
  const opts = [new Option("全部领域", "")];
  for (const d of domains) opts.push(new Option(d, d));
  sel.replaceChildren(...opts);
  if (domains.includes(current)) sel.value = current;
}

function renderHistoryList() {
  const list = $("historyList");
  const footer = $("historyFooter");
  const hint = $("historyCountHint");
  const moreBtn = $("loadMoreHistoryBtn");
  if (!list) return;

  if (!historyState.companionOnline) {
    list.replaceChildren(makeEl("div", "本机服务未启动，暂时无法读取 local/data/core/sidecar.sqlite3 中的历史记录。", "history-empty"));
    footer?.classList.add("hidden");
    return;
  }
  if (!historyState.items.length) {
    list.replaceChildren(makeEl("div", "暂无匹配的历史记录。", "history-empty"));
    footer?.classList.add("hidden");
    return;
  }

  const nodes = historyState.items.map(item => {
    const details = document.createElement("details");
    details.className = "history-item";

    const summary = document.createElement("summary");
    summary.className = "history-summary";

    const top = makeEl("div", "", "history-row-top");
    const left = makeEl("div", "", "history-meta-left");
    left.append(makeEl("span", formatHistoryTime(item.at), "history-time"));
    left.append(makeEl("span", historyModeLabel(item.mode), "tag"));
    left.append(makeEl("span", historyStatusLabel(item.status), `history-status ${item.status || ""}`));
    if (item.domain && item.domain !== "general") left.append(makeEl("span", item.domain, "tag"));
    if (item.relationZh) left.append(makeEl("span", item.relationZh, "relation-badge"));
    if (item.emotionZh) left.append(makeEl("span", item.emotionZh, "emotion-badge"));

    const right = makeEl("div", "", "history-meta-right tabular");
    const rightParts = [
      item.model,
      formatHistoryDuration(item.durationMs),
      item.usage ? `${(item.usage.inputTokens || 0).toLocaleString()}→${(item.usage.outputTokens || 0).toLocaleString()} tok` : "",
    ].filter(Boolean);
    right.textContent = rightParts.join(" · ");
    top.append(left, right);
    summary.append(top);

    const consolidateSnippet = item.mode === "consolidate" ? [historyRouteLabel(item.lessonRoute), item.styleLesson || item.incomingText].filter(Boolean).join(" · ") : "";
    const snippetText = (consolidateSnippet || item.incomingZh || item.incomingText || item.finalZh || item.error || "（无正文摘要）").replace(/\s+/g, " ").trim();
    summary.append(makeEl("div", snippetText, "history-snippet"));

    if (Array.isArray(item.attentionKeywords) && item.attentionKeywords.length) {
      const attnRow = makeEl("div", "", "history-attn-row");
      for (const kw of item.attentionKeywords) attnRow.append(makeEl("span", kw, "history-attn-chip"));
      summary.append(attnRow);
    }
    details.append(summary);

    const body = makeEl("div", "", "history-detail");
    if (item.error) {
      body.append(makeEl("div", `错误${item.errorType ? `（${item.errorType}）` : ""}：${item.error}`, "history-error-box"));
    }
    if (item.incomingText) body.append(makeHistoryBlock("对方原文 / 触发内容", item.incomingText));
    if (item.incomingZh && item.incomingZh !== item.incomingText) body.append(makeHistoryBlock("中文理解 / 译文", item.incomingZh));
    if (item.background) body.append(makeHistoryBlock("本轮补充背景", item.background));
    if (item.revision) body.append(makeHistoryBlock("微调指令", item.revision));
    if (item.finalZh) body.append(makeHistoryBlock("中文草稿", item.finalZh));
    if (item.targetText && item.targetText !== item.finalZh) {
      body.append(makeHistoryBlock(`目标语成稿${item.languageZh ? `（${item.languageZh}）` : ""}`, item.targetText));
    }
    if (item.inquiry) {
      const parts = [
        item.inquiry.reasonZh ? `原因：${item.inquiry.reasonZh}` : "",
        ...(item.inquiry.questions || []).map((q, i) => `问题 ${i + 1}：${q}`),
        item.inquiry.handoffZh ? `转交建议：${item.inquiry.handoffZh}` : "",
      ].filter(Boolean);
      if (parts.length) body.append(makeHistoryBlock("需要确认 / 转交", parts.join("\n")));
    }
    if (item.thoughtZh || item.actionZh || item.draftZh) {
      const thinkLines = [
        item.thoughtZh ? `内心判断：${item.thoughtZh}` : "",
        item.actionZh ? `建议行动：${item.actionZh}` : "",
        item.draftZh ? `编排思路：${item.draftZh}` : "",
      ].filter(Boolean);
      body.append(makeHistoryBlock("思考与编排", thinkLines.join("\n")));
    }
    if (item.lessonRoute || item.styleLesson) {
      const label = historyRouteLabel(item.lessonRoute);
      body.append(makeHistoryBlock("记忆归档结果", [label ? `归属：${label}` : "", item.styleLesson].filter(Boolean).join("\n")));
    }
    if (Array.isArray(item.perspectiveReactions) && item.perspectiveReactions.length) {
      const lines = item.perspectiveReactions.map(pr => {
        const head = `${pr.name || pr.id}${pr.emotionZh ? ` [${pr.emotionZh}]` : ""}`;
        const kw = pr.attentionKeywords?.length ? `（关注：${pr.attentionKeywords.join("、")}）` : "";
        const reply = pr.wouldReplyTarget
          ? `\n  原文：${pr.wouldReplyTarget}` + (pr.wouldReplyZh && pr.wouldReplyZh !== pr.wouldReplyTarget ? `\n  中文：${pr.wouldReplyZh}` : "")
          : pr.wouldReplyZh ? `\n  会回：${pr.wouldReplyZh}` : "";
        return `${head}${kw}：${pr.roastZh || pr.insightZh || ""}${reply}`;
      });
      body.append(makeHistoryBlock(`其他视角（${item.perspectiveReactions.length} 位）`, lines.join("\n\n")));
    }

    const tech = makeEl("div", "", "history-tech-line tabular");
    const techBits = [
      item.channel ? `通道 ${item.channel}` : "",
      item.model ? `模型 ${item.model}` : "",
      item.reasoning ? `思考 ${item.reasoning}` : "",
      item.tier ? `档位 ${item.tier}` : "",
      item.scene ? `场景 ${item.scene}` : "",
      item.responseMode ? `分流 ${item.responseMode}` : "",
      item.imageCount ? `附图 ${item.imageCount} 张` : "",
      item.usage ? `Token ${item.usage.inputTokens}/${item.usage.cachedInputTokens}缓存/${item.usage.outputTokens}` : "",
    ].filter(Boolean);
    tech.textContent = techBits.join(" · ");
    body.append(tech);
    details.append(body);
    return details;
  });
  list.replaceChildren(...nodes);

  if (footer) {
    const hasMore = historyState.items.length < historyState.total;
    footer.classList.toggle("hidden", historyState.total === 0);
    if (hint) hint.textContent = `已显示 ${historyState.items.length} / ${historyState.total} 条`;
    if (moreBtn) {
      moreBtn.classList.toggle("hidden", !hasMore);
      moreBtn.disabled = historyState.loading;
    }
  }
}

async function loadModelCallHistory({ append = false } = {}) {
  if (historyState.loading) return;
  historyState.loading = true;
  if ($("loadMoreHistoryBtn")) $("loadMoreHistoryBtn").disabled = true;
  try {
    const offset = append ? historyState.items.length : 0;
    const res = await bridgeRequest("model-calls", {
      limit: HISTORY_PAGE_SIZE,
      offset,
      status: historyState.status,
      mode: historyState.mode,
      domain: historyState.domain,
      query: historyState.query,
    }, 5000);
    historyState.companionOnline = true;
    historyState.total = res?.total || 0;
    historyState.items = append ? [...historyState.items, ...(res?.items || [])] : (res?.items || []);
    syncHistoryDomainOptions(res?.facets?.domains || []);
    renderHistoryStats(res?.stats);
    renderHistoryList();
  } catch {
    historyState.companionOnline = false;
    historyState.items = [];
    historyState.total = 0;
    renderHistoryStats(null);
    renderHistoryList();
  } finally {
    historyState.loading = false;
    if ($("loadMoreHistoryBtn")) $("loadMoreHistoryBtn").disabled = false;
  }
}

async function checkEnvironment() {
  const status = await fetchCompanionStatus();
  setup?.environment(status, Boolean(token));
  mergeLocalPersonas(status?.personas || []);
  if ($("restartBridgeBtn")) {
    $("restartBridgeBtn").classList.toggle("hidden", !status);
  }
  if (status) {
    await setup?.reconcile();
    await refreshPendingPatches();
    await loadModelCallHistory({ append: false });
  } else {
    renderPendingPatches([]);
    historyState.companionOnline = false;
    historyState.items = [];
    historyState.total = 0;
    renderHistoryStats(null);
    renderHistoryList();
  }
  if ($("bridgeStatusText")) {
    $("bridgeStatusText").textContent = status?.codex
      ? `本机 Codex CLI 可用（${settings.localModel} · ${settings.reasoning}）`
      : status
        ? "本机服务已连接，但未检测到 Codex CLI，可改用备用 API"
        : "本机服务未连接（127.0.0.1:8791），可改用备用 API";
  }
  await showReplyStats();
  return Boolean(status?.codex);
}

async function restartCompanion() {
  const btn = $("restartBridgeBtn");
  const statusEl = $("bridgeStatusText");
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  btn.textContent = "正在重启服务…";
  if (statusEl) statusEl.textContent = "正在重启本机服务…";
  try {
    try {
      await bridgeRequest("restart", {}, 3000);
    } catch (err) {
      if (String(err?.message || "").includes("404")) {
        throw new Error("当前运行的是旧版服务，请先在终端手动重启一次。");
      }
      // 伴侣快速退出时可能触发连接重置，继续轮询等待新进程就绪
    }
    await new Promise(r => setTimeout(r, 600));
    let back = null;
    for (let i = 0; i < 6; i++) {
      back = await fetchCompanionStatus();
      if (back) break;
      await new Promise(r => setTimeout(r, 400));
    }
    await checkEnvironment();
    if (!back && statusEl) {
      statusEl.textContent = "重启超时：请检查终端窗口，或手动重新运行 python3 engine/bridge/server.py";
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = err?.message || "重启失败，请检查本机服务状态。";
    await checkEnvironment();
  } finally {
    btn.disabled = false;
    btn.textContent = "重启本机服务";
  }
}

async function saveRemoteConfig({ provider, key, baseUrl, model }) {
  const cleanProvider = provider === "gemini" ? "gemini" : "openai";
  const cleanBaseUrl = cleanProvider === "gemini"
    ? (settings.baseUrl || DEFAULTS.baseUrl)
    : validateBaseUrl(baseUrl || DEFAULTS.baseUrl);
  token = (key || "").trim();
  settings.fallbackProvider = cleanProvider;
  settings.baseUrl = cleanBaseUrl;
  settings.remoteModel = (model || "").trim();
  try {
    if (token) localStorage.setItem("sidecar-remote-key", token);
    else localStorage.removeItem("sidecar-remote-key");
  } catch {
    /* ignore storage errors */
  }
  await chrome.storage.local.set({ settings, remoteToken: token });
  syncFormFields();
  await checkEnvironment();
}

function renderBootstrapPreview(persona, channelLabel) {
  const box = $("bootstrapPersonaPreview");
  if (!box || !persona) return;
  const head = makeEl("div", "", "bootstrap-preview-head");
  head.append(
    makeEl("span", persona.name || `我的分身·${persona.tagline || "定制"}`, "bootstrap-preview-title"),
    makeEl("span", `已启用并同步侧栏 · ${channelLabel}`, "bp-meta-pill")
  );
  const rows = [head];
  const addLine = (label, value) => {
    if (!value) return;
    const p = makeEl("div", "", "bootstrap-preview-line");
    const b = document.createElement("strong");
    b.textContent = `${label}：`;
    p.append(b, document.createTextNode(value));
    rows.push(p);
  };
  addLine("表达底色", persona.profile);
  addLine("注意力锚点", persona.attention);
  addLine("出手门槛", persona.threshold);
  if (Array.isArray(persona.antiPatterns) && persona.antiPatterns.length) {
    addLine("反感禁区", persona.antiPatterns.join("、"));
  }
  box.replaceChildren(...rows);
  box.classList.remove("hidden");
}

async function runBootstrapPersona() {
  const btn = $("bootstrapPersonaBtn");
  const msg = $("bootstrapPersonaMsg");
  const rawSamples = ($("bootstrapSamplesInput")?.value || "").trim();
  const customTagline = ($("bootstrapTaglineInput")?.value || "").trim();
  if (rawSamples.length < 12) {
    if (msg) msg.textContent = "请先贴入至少 12 个字的真实发言样本（推荐 3–5 条）。";
    return;
  }
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  btn.textContent = "正在分析风格…";
  if (msg) msg.textContent = "正在分析你的句长节奏、口癖与表达边界…";
  try {
    const primarySelf = basePersonas.find(p => p.role === "self") || basePersonas[0] || {
      id: "rational",
      role: "self",
      enabled: true,
      color: "#3b82f6",
      tagline: "理性克制"
    };
    const basePersona = customTagline ? { ...primarySelf, tagline: customTagline } : { ...primarySelf };
    let generated = null;
    let channelLabel = "本机服务";
    try {
      const localRes = await bridgeRequest("bootstrap-persona", {
        rawSamples,
        basePersona,
        model: settings.localModel || DEFAULTS.localModel,
        reasoning: settings.reasoning || DEFAULTS.reasoning,
        tier: settings.tier || DEFAULTS.tier
      }, 90000);
      if (localRes?.persona) generated = localRes.persona;
    } catch {
      /* fallback to remote API when local companion/Codex is unavailable */
    }
    if (!generated) {
      if (!token) {
        throw new Error("本机服务未连接，也没填备用 API Key，请先完成第 1 步。");
      }
      channelLabel = settings.fallbackProvider === "gemini" ? "远端 Gemini" : "远端 API";
      const remoteRes = await chrome.runtime.sendMessage({
        type: "REMOTE_BOOTSTRAP_PERSONA",
        payload: {
          rawSamples,
          basePersona,
          settings: {
            remoteToken: token,
            fallbackProvider: settings.fallbackProvider,
            remoteModel: settings.remoteModel,
            baseUrl: settings.baseUrl
          }
        }
      });
      if (!remoteRes?.ok || !remoteRes?.persona) {
        throw new Error(remoteRes?.error || "生成失败，请检查 API 配置。");
      }
      generated = remoteRes.persona;
    }
    if (customTagline) {
      generated = { ...generated, tagline: customTagline.slice(0, 12), name: `我的分身·${customTagline.slice(0, 12)}` };
    }
    const targetId = generated.id || primarySelf.id || "rational";
    const nextBase = basePersonas.some(p => p.id === targetId)
      ? basePersonas.map(p => (p.id === targetId ? { ...p, ...generated, id: targetId, role: "self", enabled: true } : p))
      : [{ ...generated, id: targetId, role: "self", enabled: true }, ...basePersonas];
    basePersonas = nextBase;
    mergeLocalPersonas(localPersonas);
    await chrome.storage.local.set({ personas: basePersonas });
    const sampleLines = rawSamples
      .split(/\n\s*\n|\n/)
      .map(s => s.replace(/^\s*(?:例\s*\d+[:：.]?|\d+[.、)）]|[-•*])\s*/, "").trim())
      .filter(s => s.length >= 4)
      .slice(0, 8);
    for (const sample of sampleLines) {
      await addRemoteStyleSample(chrome.storage.local, {
        personaId: targetId,
        channel: "general",
        context: "",
        reply: sample,
        source: "bootstrap"
      }).catch(() => {});
    }
    syncFormFields();
    renderBootstrapPreview(generated, channelLabel);
    if (msg) msg.textContent = `已完成，存了 ${sampleLines.length} 条语气样本并同步到侧栏。`;
  } catch (err) {
    if (msg) msg.textContent = err?.message || "生成失败，请重试。";
  } finally {
    btn.disabled = false;
    btn.textContent = "生成我的语气风格";
  }
}

async function persistDwellMs(nextMs) {
  const clamped = Math.max(0, Math.min(15000, Math.round(nextMs / 500) * 500));
  dwellMs = clamped;
  settings.dwellMs = clamped;
  if ($("dwellSecInput")) $("dwellSecInput").value = String(clamped / 1000);
  updatePresetButtons(clamped);
  await chrome.storage.local.set({ dwellMs: clamped, settings });
}

async function saveAllConfig() {
  const msgEl = $("configMsg");
  try {
    const provider = $("providerSelect").value === "gemini" ? "gemini" : "openai";
    const baseUrlRaw = $("baseUrlInput").value.trim() || DEFAULTS.baseUrl;
    const validatedUrl = provider === "gemini" ? (settings.baseUrl || DEFAULTS.baseUrl) : validateBaseUrl(baseUrlRaw);
    const parsedPersonas = JSON.parse($("personasJsonInput").value);
    if (!validPersonas(parsedPersonas)) {
      throw new Error("人设 JSON 需要唯一 ID、名称、profile，以及至少一个启用的人设。");
    }
    const whitelist = [...new Set(
      $("whitelistInput").value
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean)
    )];
    const sec = Number($("dwellSecInput").value);
    const nextDwell = Number.isFinite(sec) ? Math.max(0, Math.min(15000, Math.round(sec * 1000))) : dwellMs;

    settings = {
      ...settings,
      localModel: $("localModel").value.trim() || DEFAULTS.localModel,
      reasoning: $("reasoning").value || DEFAULTS.reasoning,
      tier: $("tier").value || DEFAULTS.tier,
      fallbackProvider: provider,
      baseUrl: validatedUrl,
      remoteModel: $("modelInput").value.trim(),
      dwellMs: nextDwell,
      whitelist
    };
    dwellMs = nextDwell;
    token = $("apiKeyInput").value.trim();
    basePersonas = parsedPersonas;
    mergeLocalPersonas(localPersonas);

    try {
      if (token) localStorage.setItem("sidecar-remote-key", token);
      else localStorage.removeItem("sidecar-remote-key");
    } catch {
      /* ignore storage errors */
    }

    await chrome.storage.local.set({
      settings,
      personas: basePersonas,
      dwellMs,
      remoteToken: token
    });
    syncFormFields();
    await checkEnvironment();
    if (msgEl) msgEl.textContent = "已保存并同步到侧栏。";
  } catch (err) {
    if (msgEl) msgEl.textContent = err.message || "保存失败，请检查配置。";
  }
}

function exportCalibrationLog() {
  const msgEl = $("configMsg");
  if (!calibrationLog.length) {
    if (msgEl) msgEl.textContent = "暂无校准日志可导出。";
    return;
  }
  const lines = ["# Sidecar 校准日志", ""];
  for (const row of calibrationLog) {
    lines.push(`## ${row.timestamp || ""} · ${row.persona || ""} (${row.verdict || ""})`);
    if (row.context) lines.push(`- 上下文：${row.context}`);
    if (row.reaction?.thought) lines.push(`- 内心：${row.reaction.thought}`);
    if (row.reaction?.action) lines.push(`- 动作：${row.reaction.action}`);
    if (row.reaction?.reply) lines.push(`- 回复：${row.reaction.reply}`);
    lines.push("");
  }
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `sidecar-calibration-${new Date().toISOString().slice(0, 10)}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function initSectionNav() {
  const links = [...document.querySelectorAll(".nav-link[data-section]")];
  const sections = [...document.querySelectorAll(".opt-section")];
  const setActive = id => {
    for (const link of links) {
      link.classList.toggle("active", link.dataset.section === id);
    }
  };
  for (const link of links) {
    link.addEventListener("click", () => setActive(link.dataset.section));
  }
  if (!sections.length || typeof IntersectionObserver === "undefined") return;
  const observer = new IntersectionObserver(entries => {
    const visible = entries
      .filter(e => e.isIntersecting)
      .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
    if (visible[0]?.target?.id) setActive(visible[0].target.id);
  }, { rootMargin: "-15% 0px -65% 0px", threshold: [0.1, 0.4] });
  for (const sec of sections) observer.observe(sec);
}

function bindEvents() {
  $("providerSelect")?.addEventListener("change", () => {
    $("baseUrlGroup")?.classList.toggle("hidden", $("providerSelect").value === "gemini");
  });
  for (const btn of document.querySelectorAll(".preset-btn[data-delay]")) {
    btn.addEventListener("click", () => {
      const ms = Math.round(Number(btn.dataset.delay) * 1000);
      persistDwellMs(ms).catch(() => {});
    });
  }
  $("dwellSecInput")?.addEventListener("change", () => {
    const sec = Number($("dwellSecInput").value);
    if (Number.isFinite(sec)) persistDwellMs(sec * 1000).catch(() => {});
  });
  $("saveConfigBtn")?.addEventListener("click", () => {
    saveAllConfig();
  });
  $("exportCalibBtn")?.addEventListener("click", () => {
    exportCalibrationLog();
  });
  $("restartBridgeBtn")?.addEventListener("click", () => {
    restartCompanion();
  });
  $("bootstrapPersonaBtn")?.addEventListener("click", () => {
    runBootstrapPersona();
  });
  $("refreshHistoryBtn")?.addEventListener("click", () => {
    loadModelCallHistory({ append: false });
  });
  $("loadMoreHistoryBtn")?.addEventListener("click", () => {
    loadModelCallHistory({ append: true });
  });
  $("historyModeSelect")?.addEventListener("change", e => {
    historyState.mode = e.target.value;
    loadModelCallHistory({ append: false });
  });
  $("historyStatusSelect")?.addEventListener("change", e => {
    historyState.status = e.target.value;
    loadModelCallHistory({ append: false });
  });
  $("historyDomainSelect")?.addEventListener("change", e => {
    historyState.domain = e.target.value;
    loadModelCallHistory({ append: false });
  });
  $("historyQueryInput")?.addEventListener("input", e => {
    clearTimeout(historySearchTimer);
    historyState.query = e.target.value.trim();
    historySearchTimer = setTimeout(() => loadModelCallHistory({ append: false }), 220);
  });
  $("copyRepoUrlBtn")?.addEventListener("click", async () => {
    const btn = $("copyRepoUrlBtn");
    try {
      await navigator.clipboard.writeText(SIDECAR_REPO_URL);
      if (btn) {
        btn.textContent = "已复制 ✓";
        setTimeout(() => { btn.textContent = "复制链接"; }, 1600);
      }
    } catch { /* ignore clipboard errors */ }
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (!ready || area !== "local") return;
  let dirty = false;
  if (changes.settings?.newValue) {
    settings = { ...DEFAULTS, ...changes.settings.newValue };
    dirty = true;
  }
  if (changes.personas?.newValue) {
    basePersonas = changes.personas.newValue;
    mergeLocalPersonas(localPersonas);
    dirty = true;
  }
  if (changes.calibrationLog?.newValue) {
    calibrationLog = changes.calibrationLog.newValue;
  }
  if (Number.isFinite(changes.dwellMs?.newValue)) {
    dwellMs = changes.dwellMs.newValue;
    dirty = true;
  }
  if (changes.remoteToken) {
    token = changes.remoteToken.newValue || "";
    dirty = true;
  }
  if (dirty) syncFormFields();
});

async function init() {
  const manifest = chrome.runtime.getManifest();
  const verLabel = "v" + (manifest.version_name || manifest.version || "0.4");
  if ($("extVersion")) $("extVersion").textContent = verLabel;
  if ($("aboutExtVersion")) $("aboutExtVersion").textContent = verLabel;
  if (location.hash) {
    const sec = location.hash.replace(/^#/, "");
    const link = document.querySelector(`.nav-link[data-section="${sec}"]`);
    if (link) {
      for (const item of document.querySelectorAll(".nav-link[data-section]")) {
        item.classList.toggle("active", item === link);
      }
    }
  }

  const stored = await chrome.storage.local.get([
    "settings",
    "personas",
    "calibrationLog",
    "dwellMs",
    "setupState",
    "remoteToken"
  ]);
  token = stored.remoteToken ?? localStorage.getItem("sidecar-remote-key") ?? "";
  settings = { ...DEFAULTS, ...stored.settings };
  dwellMs = stored.dwellMs ?? settings.dwellMs ?? DEFAULTS.dwellMs;
  calibrationLog = stored.calibrationLog || [];

  const loadJson = path => fetch(chrome.runtime.getURL("config/" + path + ".json")).then(r => r.json());
  const files = await loadJson("personas/index");
  const bundledRows = await Promise.all(
    files.map(name => fetch(chrome.runtime.getURL("config/personas/" + name)).then(r => r.json()))
  );
  const bundledPersonas = bundledRows.flatMap(item => (Array.isArray(item) ? item : [item]));
  basePersonas = stored.personas?.map(saved => ({
    ...bundledPersonas.find(p => p.id === saved.id),
    ...saved
  })) || bundledPersonas;
  personas = [...basePersonas];

  sitePromptTemplate = await fetch(chrome.runtime.getURL("config/site-adapter-prompt.md"))
    .then(r => r.text())
    .catch(() => "");

  const defaultSites = Array.isArray(settings.whitelist) && settings.whitelist.length
    ? [...settings.whitelist]
    : [];

  setup = setupGuide({
    settings,
    defaultSites,
    getPersonas: () => basePersonas,
    setPersonas: next => {
      basePersonas = next;
      mergeLocalPersonas(localPersonas);
      syncFormFields();
    },
    getRemoteConfig: () => ({
      provider: settings.fallbackProvider,
      key: token,
      baseUrl: settings.baseUrl,
      model: settings.remoteModel
    }),
    saveRemoteConfig,
    getSitePrompt: buildSiteAdapterPrompt,
    apply: async () => {
      syncFormFields();
    },
    check: checkEnvironment,
    navigate: () => {}
  });
  setup.restore(stored.setupState);

  bindEvents();
  initSectionNav();
  syncFormFields();
  ready = true;
  await checkEnvironment();
}

init().catch(err => {
  if ($("configMsg")) $("configMsg").textContent = err.message || "初始化失败。";
});
