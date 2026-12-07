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

export function pageHistory(ctx) {
  if (ctx.messages) return ctx.messages;
  return [ctx.parentText, ctx.text].filter(Boolean).map(text => ({role:"customer", text}));
}

export function availableScenes(catalog, adapter) {
  return catalog.filter(s => s.adapter === "any" || s.adapter === adapter);
}
