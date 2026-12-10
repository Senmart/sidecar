// The scoped API supplies the full thread. Rendered bubbles may include more recent edits.
export function joinHistory(pageRows, apiRows) {
  if (!apiRows.length) return [];
  const messages = new Map(apiRows.map(row => [row.id,row]));
  // During navigation, the previous thread can still be painted under the new URL.
  if (!pageRows.some(row => {
    const api = messages.get(row.id);
    return api && api.role === row.role && (api.text === row.text || api.text.startsWith(row.text));
  })) return apiRows;
  for (const row of pageRows) {
    const match = row.id ? messages.get(row.id) : apiRows.find(a=>a.role === row.role && a.text === row.text);
    if (!match && !row.id) continue;
    if (!match) { messages.set(row.id,row); continue; }
    // Older content scripts can still send truncated excerpts. Retain the full API body.
    const text = match.text.startsWith(row.text) ? match.text : row.text;
    messages.set(match.id,{...match,text,zh:row.zh || (text === match.text ? match.zh : "") || ""});
  }
  return [...messages.values()].sort((a,b)=>Number(a.id)-Number(b.id));
}

// Email roles and full bodies come from the scoped API. The bilingual page splits
// paragraphs into columns and may omit older mail or be repainting another thread.
export function emailHistory(pageRows, apiRows) {
  const byId = new Map(pageRows.map(row => [row.id, row]));
  const normalize = text => text.trim().replace(/\s+/g, " ");
  return apiRows.map(message => {
    const row = byId.get(message.id);
    if (message.zh || !row?.zh || !row.text || normalize(row.text) !== normalize(message.text)) return message;
    return {...message, zh: row.zh};
  });
}

export function pageHistory(ctx) {
  if (ctx.messages) return ctx.messages;
  if (ctx.browseLabel) return [{role:"customer", text:`[陪逛 · ${ctx.browseLabel}] ${ctx.author && ctx.author !== "未知作者" ? "@" + ctx.author + " " : ""}${ctx.text}`}];
  if (ctx.focusKind === "comment") {
    const rows = [];
    if (ctx.parentText) {
      const op = ctx.postAuthor ? ` @${ctx.postAuthor}` : "";
      rows.push({role: "customer", text: `[博主主帖${op}] ${ctx.parentText}`});
    }
    for (const item of ctx.aboveComments || []) {
      const label = item.roleLabel || (item.speakerRole === "op" ? "博主本人" : "路人");
      rows.push({role: "customer", text: `[${label}${item.author ? " @" + item.author : ""}] ${item.text}`});
    }
    const focusLabel = ctx.roleLabel || (ctx.speakerRole === "op" ? "博主本人" : "路人");
    const who = ctx.author ? ` @${ctx.author}` : "";
    rows.push({role: "customer", text: `<当前焦点> [${focusLabel}${who}] ${ctx.text}`});
    return rows;
  }
  if (ctx.focusKind === "post") {
    const op = ctx.postAuthor || ctx.author;
    return [{role: "customer", text: `[博主主帖${op ? " @" + op : ""}] ${ctx.text}`}];
  }
  return [ctx.parentText, ctx.text].filter(Boolean).map(text => ({role:"customer", text}));
}

export function awaitingReply(threadKey, messages) {
  return !threadKey || messages.at(-1)?.role === "customer";
}

// History may gain metadata or lose a deleted message while a draft is open.
export function sameReading(a, b) {
  const signature = item => JSON.stringify([item.contactName, item.registration,
    item.messages.map(({zh, ...message}) => message)]);
  return signature(a) === signature(b);
}

export function holdReading(reading, cards, pending) {
  return Boolean(pending || reading.translating ||
    Array.from(cards).some(card => card.busy || card.result || card.attempted));
}

export function availableScenes(catalog, adapter) {
  return catalog.filter(s => s.adapter === "any" || s.adapter === adapter || s.adapters?.includes(adapter));
}

/** Segmentation is supplied by the persona. Old single-message drafts are one part. */
export function replyParts(result) {
  const parts = result.replyParts;
  if (parts === undefined || (Array.isArray(parts) && !parts.length)) {
    return result.finalZh && result.targetText ? [{zh:result.finalZh,target:result.targetText}] : [];
  }
  if (!Array.isArray(parts) || parts.some(p => !p || typeof p.zh !== "string" || !p.zh.trim() ||
      typeof p.target !== "string" || !p.target.trim())) throw new Error("分段话术缺少配对的中文或目标语正文。");
  return parts.map(p=>({zh:p.zh.trim(),target:p.target.trim()}));
}

/** A fill/copy is not delivery. Advance only on matching new outgoing messages. */
export function continuedReply(before, after, result) {
  const parts = replyParts(result);
  const sent = result.sentParts || 0;
  const added = after.slice(before.length);
  if (parts.length < 2 || !added.length || sent + added.length > parts.length) return null;
  if (!before.every((m,i)=>m.id === after[i]?.id && m.role === after[i]?.role && m.text === after[i]?.text)) return null;
  if (!added.every((m,i)=>m.role === "staff" && m.text.trim() === parts[sent+i].target)) return null;
  return {...result,sentParts:sent+added.length};
}
