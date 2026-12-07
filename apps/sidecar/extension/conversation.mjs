// Page order wins when the Desk API is behind the currently open conversation.
export function joinHistory(pageRows, apiRows) {
  if (!pageRows.length) return apiRows.slice(-16);
  const match = (a, b) => a.role === b.role && a.text === b.text && (!a.id || !b.id || a.id === b.id);
  const anchor = apiRows.findIndex(row => match(row, pageRows[0]));
  const older = anchor < 0 ? [] : apiRows.slice(0, anchor);
  const rows = pageRows.map(row => {
    const other = apiRows.find(candidate => match(row, candidate));
    return {...row, zh:row.zh || other?.zh || ""};
  });
  return [...older, ...rows].slice(-16);
}

export function pageHistory(ctx) {
  if (ctx.messages) return ctx.messages;
  return [ctx.parentText, ctx.text].filter(Boolean).map(text => ({role:"customer", text}));
}

export function availableScenes(catalog, adapter, persona) {
  return catalog.filter(s => (s.adapter === "any" || s.adapter === adapter) && (!s.persona || s.persona === persona));
}
