const VOICE_PREFS_KEY = "sidecar-remote-voice-prefs";
const STYLE_SAMPLES_KEY = "sidecar-remote-style-samples";
const PREFS_VERSION_KEY = "sidecar-remote-prefs-version";
const MAX_VOICE_LINES = 15;
const MAX_STYLE_SAMPLES = 80;

function stripPrefix(line) {
  const trimmed = String(line || "").trim();
  if (trimmed.startsWith("- [") && trimmed.includes("] ")) {
    return trimmed.slice(trimmed.indexOf("] ") + 2).trim();
  }
  return trimmed.replace(/^[-•*\s]+/, "").trim();
}

export function normalizePrefLines(text, maxLines = MAX_VOICE_LINES) {
  const out = [];
  const seen = new Set();
  for (const raw of String(text || "").split(/\r?\n/)) {
    const item = stripPrefix(raw).replace(/\s+/g, " ").slice(0, 240);
    if (!item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`- ${item}`);
  }
  return out.slice(-maxLines);
}

function quickHash(text) {
  let h = 2166136261;
  const s = String(text || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function safePersonaId(personaId) {
  return String(personaId || "me").trim().replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 64) || "me";
}

function bigrams(text) {
  const clean = String(text || "").toLowerCase().replace(/[\s\W_]+/g, "");
  const set = new Set();
  for (let i = 0; i < clean.length - 1; i++) set.add(clean.slice(i, i + 2));
  return set;
}

export async function readRemoteVoicePrefs(storage, personaId = "me") {
  const pid = safePersonaId(personaId);
  const stored = await storage.get([VOICE_PREFS_KEY, PREFS_VERSION_KEY]);
  const map = stored?.[VOICE_PREFS_KEY] && typeof stored[VOICE_PREFS_KEY] === "object" ? stored[VOICE_PREFS_KEY] : {};
  const lines = normalizePrefLines(Array.isArray(map[pid]) ? map[pid].join("\n") : String(map[pid] || ""));
  const voicePrefs = lines.join("\n").trim();
  const prefsVersion = String(stored?.[PREFS_VERSION_KEY] || (voicePrefs ? `r-${quickHash(voicePrefs)}` : ""));
  return { voicePrefs, lines, prefsVersion };
}

export async function writeRemoteVoiceSlot(storage, personaId = "me", updatedSlotText = "") {
  const pid = safePersonaId(personaId);
  const lines = normalizePrefLines(updatedSlotText, MAX_VOICE_LINES);
  const stored = await storage.get(VOICE_PREFS_KEY);
  const map = stored?.[VOICE_PREFS_KEY] && typeof stored[VOICE_PREFS_KEY] === "object" ? { ...stored[VOICE_PREFS_KEY] } : {};
  map[pid] = lines;
  const prefsVersion = `r-${quickHash(JSON.stringify(map))}`;
  await storage.set({ [VOICE_PREFS_KEY]: map, [PREFS_VERSION_KEY]: prefsVersion });
  return { lines, voicePrefs: lines.join("\n").trim(), prefsVersion };
}

export async function mergeRemoteVoiceRule(storage, personaId = "me", ruleText = "") {
  const clean = stripPrefix(ruleText).replace(/\s+/g, " ").slice(0, 240);
  if (!clean) {
    const cur = await readRemoteVoicePrefs(storage, personaId);
    return { changed: false, ...cur };
  }
  const cur = await readRemoteVoicePrefs(storage, personaId);
  if (cur.lines.some(line => stripPrefix(line).toLowerCase() === clean.toLowerCase())) {
    return { changed: false, ...cur };
  }
  const merged = [...cur.lines, `- ${clean}`].slice(-MAX_VOICE_LINES).join("\n");
  const written = await writeRemoteVoiceSlot(storage, personaId, merged);
  return { changed: true, ...written };
}

export async function addRemoteStyleSample(storage, sample) {
  const reply = String(sample?.reply || "").trim();
  if (reply.length < 4) return { inserted: false, count: 0 };
  const pid = safePersonaId(sample?.personaId || "me");
  const stored = await storage.get(STYLE_SAMPLES_KEY);
  const list = Array.isArray(stored?.[STYLE_SAMPLES_KEY]) ? [...stored[STYLE_SAMPLES_KEY]] : [];
  if (list.some(row => row?.personaId === pid && String(row?.reply || "").trim() === reply)) {
    return { inserted: false, count: list.length };
  }
  list.unshift({
    id: String(sample?.id || crypto.randomUUID()),
    personaId: pid,
    channel: String(sample?.channel || "comment"),
    context: String(sample?.context || "").trim().slice(0, 400),
    reply: reply.slice(0, 800),
    source: String(sample?.source || "sent"),
    createdAt: String(sample?.createdAt || new Date().toISOString())
  });
  const trimmed = list.slice(0, MAX_STYLE_SAMPLES);
  await storage.set({ [STYLE_SAMPLES_KEY]: trimmed });
  return { inserted: true, count: trimmed.length };
}

export async function retrieveRemoteStyleSamples(storage, { personaId = "me", channel = "comment", query = "", limit = 4 } = {}) {
  const pid = safePersonaId(personaId);
  const stored = await storage.get(STYLE_SAMPLES_KEY);
  const list = Array.isArray(stored?.[STYLE_SAMPLES_KEY]) ? stored[STYLE_SAMPLES_KEY] : [];
  const scoped = list.filter(row => row?.personaId === pid && String(row?.reply || "").trim());
  if (!scoped.length) return [];
  const qGrams = bigrams(query);
  const scored = scoped.map((sample, idx) => {
    let score = 0;
    const sCh = sample.channel || "comment";
    if (sCh === channel) score += 10;
    else if ((sCh === "comment" && channel === "im") || (sCh === "im" && channel === "comment")) score += 3;
    if (qGrams.size) {
      const sGrams = bigrams(`${sample.context || ""} ${sample.reply || ""}`);
      let overlap = 0;
      for (const g of qGrams) if (sGrams.has(g)) overlap++;
      score += Math.min(overlap, 12);
    }
    return { score, idx, sample };
  });
  scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
  return scored.slice(0, limit).map(({ sample }) => ({
    channel: sample.channel || "",
    context: sample.context || "",
    reply: sample.reply || ""
  }));
}

export function buildBootstrapPersonaPrompt(rawSamples, basePersona = {}) {
  const text = String(rawSamples || "").trim().slice(0, 6000);
  return [
    "你是 Sidecar 数字分身冷启动建档器。根据用户提供的 3–5 条真实历史回复、评论或表达片段，提炼出贴近本人真实说话习惯的数字分身配置。",
    "严禁套用空泛鸡汤或过度拔高，严格依据样本中的句式长度、用词克制感、情绪温度、信息密度与互动边界来归纳。",
    "只返回 JSON 对象，字段如下：",
    "{\"tagline\":\"2-6字高密度风格标签如直白克制/冷幽默/务实快刀\",\"profile\":\"1-2句描述本人的真实表达底色与句式习惯\",\"attention\":\"1句描述本人第一眼最关注什么、忽略什么\",\"threshold\":\"1句描述什么情况值得出手回复、什么情况直接划走或等待\",\"contextShift\":\"1-2句描述公域短评与私聊沟通的语气切换\",\"samples\":[\"从用户原话中挑出2-5句最具代表性的真实原句，保留原貌\"],\"antiPatterns\":[\"3-6个本人绝对不会用的AI腔套话或油腻词\"]}",
    "基础底稿参考（保留角色定位，风格完全以用户真实样本为准）：",
    JSON.stringify({
      id: basePersona?.id || "rational",
      tagline: basePersona?.tagline || "",
      profile: basePersona?.profile || ""
    }),
    "用户提供的真实表达样本：",
    text
  ].join("\n");
}

export function normalizeBootstrappedPersona(raw, basePersona = {}) {
  if (!raw || typeof raw !== "object") throw new Error("分身建档返回格式无效。");
  const profile = String(raw.profile || "").trim();
  if (!profile) throw new Error("未提炼出有效的分身底色（profile），请多贴几句真实表达后重试。");
  const tagline = String(raw.tagline || "").trim().slice(0, 12) || String(basePersona?.tagline || "我的风格");
  const cleanList = (arr, max) => Array.isArray(arr)
    ? [...new Set(arr.map(x => String(x || "").trim()).filter(Boolean))].slice(0, max)
    : [];
  const samples = cleanList(raw.samples, 6);
  const antiPatterns = cleanList(raw.antiPatterns, 8);
  return {
    ...basePersona,
    id: String(basePersona?.id || "rational").trim() || "rational",
    role: "self",
    enabled: true,
    color: basePersona?.color || "#3b82f6",
    tagline,
    name: `我的分身·${tagline}`,
    profile,
    attention: String(raw.attention || basePersona?.attention || "").trim(),
    threshold: String(raw.threshold || basePersona?.threshold || "").trim(),
    contextShift: String(raw.contextShift || basePersona?.contextShift || "").trim(),
    domains: Array.isArray(basePersona?.domains) ? basePersona.domains : [],
    samples: samples.length ? samples : (Array.isArray(basePersona?.samples) ? basePersona.samples : []),
    antiPatterns: antiPatterns.length ? antiPatterns : (Array.isArray(basePersona?.antiPatterns) ? basePersona.antiPatterns : [])
  };
}

export function buildRemoteConsolidatePrompt(event, currentVoicePrefs = "") {
  const draft = event?.draft && typeof event.draft === "object" ? event.draft : {};
  const payload = {
    eventKind: String(event?.kind || ""),
    unassisted: Boolean(event?.unassisted),
    manuallyEdited: Boolean(event?.manuallyEdited),
    sourceText: String(event?.sourceText || "").slice(0, 600),
    initialDraft: String(draft.targetText || draft.finalZh || "").slice(0, 600),
    finalSent: String(event?.sentText || draft.finalZh || "").slice(0, 600),
    customerReplyText: String(event?.customerReplyText || "").slice(0, 500),
    instruction: String(event?.instruction || "").slice(0, 300),
    candidateLesson: String(draft.styleLesson || "").slice(0, 240),
    currentVoicePrefs: String(currentVoicePrefs || "")
  };
  return [
    "你是 Sidecar 远端轻量 RSI 整理器，只负责让「我的分身外壳（voice）」越用越像本人。",
    "根据输入中的对方原问、AI 原稿、用户改稿指令或用户真实发出稿（含用户未用草稿自行发出的自然回复 unassisted=true）以及当前 voicePrefs，判断是否提取出跨场景可复用的个人语气、句式节奏、克制感或去 AI 腔禁忌。",
    "1）若仅为一次性事实、具体业务细节或常规寒暄，route 填 ephemeral，updatedSlotText 留空。",
    "2）若有明确可复用的个人表达习惯，route 填 voice，将新洞察与 currentVoicePrefs 合并精炼为 updatedSlotText（每行以 '- ' 开头，去重合并，冲突以新为准，最多 15 条）。",
    "只返回 JSON 对象：{\"route\":\"voice|ephemeral\",\"summary\":\"一句简短中文说明\",\"updatedSlotText\":\"合并后的多行文本或空串\"}。",
    JSON.stringify(payload)
  ].join("\n");
}
