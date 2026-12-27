/**
 * Per-round drafting session helpers:
 * - Background note normalization and conditional attachment (non-empty only)
 * - Focus-triggered cancellation of current-round automatic generation
 * - Late-arriving result guarding so cancelled/stale runs never overwrite UI state
 */

export function normalizeBackground(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function attachBackground(payload, rawBackground) {
  const next = { ...payload };
  const bg = normalizeBackground(rawBackground);
  if (bg) next.background = bg;
  else delete next.background;
  return next;
}

export function cacheKeyWithBackground(baseKey, rawBackground, forceReply = false) {
  if (!baseKey) return "";
  const bg = normalizeBackground(rawBackground);
  if (!bg && !forceReply) return baseKey;
  return forceReply ? JSON.stringify([baseKey, bg, "forceReply"]) : JSON.stringify([baseKey, bg]);
}

export function mergeInquiryAnswerIntoBackground(rawBackground, inquiry, rawAnswer) {
  const answer = normalizeBackground(rawAnswer);
  if (!answer) return normalizeBackground(rawBackground);
  const bg = normalizeBackground(rawBackground);
  const questions = Array.isArray(inquiry?.questions)
    ? inquiry.questions.map(q => String(q || "").trim()).filter(Boolean)
    : [];
  const prefix = questions.length
    ? `针对问询（${questions.join("；")}）补充：${answer}`
    : `补充确认：${answer}`;
  return bg ? `${bg}\n${prefix}` : prefix;
}

export function normalizeSuggestedRevisions(list, max = 6) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    let label = "";
    let prompt = "";
    if (item && typeof item === "object" && !Array.isArray(item)) {
      label = typeof item.label === "string" ? item.label.trim() : "";
      prompt = typeof item.prompt === "string" ? item.prompt.trim() : "";
    } else if (Array.isArray(item)) {
      label = typeof item[0] === "string" ? item[0].trim() : "";
      prompt = typeof item[1] === "string" ? item[1].trim() : "";
    } else if (typeof item === "string") {
      label = item.trim();
      prompt = label;
    }
    if (!label) continue;
    if (!prompt) prompt = label;
    if (seen.has(label)) continue;
    seen.add(label);
    out.push({ label: label.slice(0, 16), prompt: prompt.slice(0, 240) });
    if (out.length >= max) break;
  }
  return out;
}

export function beginCardJob(card, { key, automatic = false, background = "", previous = "", revision = "", change = null, providerSettings = null, siteAutoMode = "", forceReply = false }) {
  const token = (card.activeJobToken || 0) + 1;
  card.activeJobToken = token;
  const controller = new AbortController();
  return {
    token,
    key,
    card,
    previous,
    revision,
    automatic: Boolean(automatic),
    background: normalizeBackground(background),
    forceReply: Boolean(forceReply),
    change,
    providerSettings,
    siteAutoMode,
    controller,
    cancelled: false
  };
}

export function isStaleJob(job) {
  return Boolean(!job || job.cancelled || job.card?.activeJobToken !== job.token);
}

export function cancelAutoGeneration({
  cards = [],
  queue = [],
  inFlightJobs = [],
  activeJobs = null,
  isCurrent = () => true,
  onCardCancelled = () => {},
  onNextRoundCancelled = () => {}
} = {}) {
  const currentSet = new Set(cards);
  let cancelledQueued = 0;
  let cancelledInFlight = 0;

  for (const card of cards) {
    if (card.autoAt != null) {
      card.autoAt = null;
      if (!card.busy && !card.result) {
        card.attempted = true;
        onCardCancelled(card, "countdown");
      }
    }
  }

  for (let i = queue.length - 1; i >= 0; i--) {
    const job = queue[i];
    if (job?.automatic && (!currentSet.size || currentSet.has(job.card))) {
      queue.splice(i, 1);
      job.cancelled = true;
      job.controller?.abort();
      if (job.card.activeJobToken === job.token) {
        job.card.activeJobToken = (job.card.activeJobToken || 0) + 1;
      }
      if (activeJobs && activeJobs.get(job.key) === job.card) {
        activeJobs.delete(job.key);
      }
      job.card.busy = false;
      job.card.attempted = true;
      cancelledQueued++;
      if (isCurrent(job.card)) onCardCancelled(job.card, "queued");
    }
  }

  for (const job of inFlightJobs) {
    if (job?.automatic && !job.cancelled && (!currentSet.size || currentSet.has(job.card))) {
      job.cancelled = true;
      job.controller?.abort();
      if (job.card.activeJobToken === job.token) {
        job.card.activeJobToken = (job.card.activeJobToken || 0) + 1;
      }
      if (activeJobs && activeJobs.get(job.key) === job.card) {
        activeJobs.delete(job.key);
      }
      job.card.busy = false;
      job.card.pendingAnalysis = null;
      job.card.attempted = true;
      cancelledInFlight++;
      if (isCurrent(job.card)) onCardCancelled(job.card, "inflight");
    }
  }

  onNextRoundCancelled();
  return { cancelledQueued, cancelledInFlight };
}

export function needsPageTranslationWait({
  automatic = false,
  isChat = false,
  hasThread = false,
  text = "",
  zh = "",
  waitedMs = 0,
  maxWaitMs = 6000
} = {}) {
  if (!automatic) return false;
  if (!isChat && !hasThread) return false;
  if (typeof zh === "string" && zh.trim()) return false;
  if (waitedMs >= maxWaitMs) return false;
  const raw = typeof text === "string" ? text.trim() : "";
  if (!raw) return false;
  const stripped = raw
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ")
    .replace(/\S+@\S+\.\S+/g, " ");
  const letters = stripped.match(/\p{L}/gu) || [];
  if (letters.length < 4) return false;
  const cjk = stripped.match(/[\u4e00-\u9fff]/g) || [];
  const hasKanaOrHangul = /[\u3040-\u30ff\uac00-\ud7af]/.test(stripped);
  if (!hasKanaOrHangul && cjk.length >= 2 && cjk.length / letters.length >= 0.3) return false;
  return true;
}

export function formatMemoryReceipt({
  explicit = null,
  savedMemory = null,
  consolidationQueued = false,
  historyPending = false,
  fallbackRoute = "",
  fallbackLearned = false
} = {}) {
  const parts = [];
  if (explicit?.status === "saved") parts.push("已记住业务事实，下句生效");
  else if (explicit?.status === "exists") parts.push("这条业务事实之前已记过");
  else if (explicit?.status === "no_domain") parts.push("当前未匹配业务资料，未写入事实");
  else if (explicit?.status === "error") parts.push("业务事实保存失败，请检查本机伴侣");

  if (historyPending) {
    parts.push("修改记录待同步");
    return parts.join(" · ");
  }

  const route = String(savedMemory?.route || (fallbackLearned ? fallbackRoute : "")).trim();
  const skipDupFact = Boolean(explicit && (explicit.status === "saved" || explicit.status === "exists") && route === "domain_fact");
  if (route && !skipDupFact) {
    if (route === "domain_fact") {
      parts.push(savedMemory?.inserted === false ? "这条业务事实之前已记过" : "已记住业务事实，下句生效");
    } else if (route === "voice") {
      parts.push("已记住你的语气，下句生效");
    } else if (route === "domain_rule") {
      parts.push("已记住业务规则，下句生效");
    } else if (route === "source_patch") {
      parts.push("已生成话术更新建议");
    } else if (fallbackLearned) {
      parts.push("风格已记住，下句生效");
    }
  } else if (!explicit && consolidationQueued) {
    parts.push("已记录，后台整理中");
  }
  return parts.join(" · ");
}
