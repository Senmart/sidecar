// The browser outbox survives a panel close or a temporary cockpit disconnection.
export const outbox = "sidecar-feedback:";
const intents = "sidecar-outgoing:";
const storage = () => chrome.storage.local;
const keys = async prefix => {
  const area = storage();
  const all = area.getKeys ? await area.getKeys() : Object.keys(await area.get(null));
  return all.filter(k => k.startsWith(prefix));
};

export function threadOf(item) {
  if (item.context.threadKey) return item.context.threadKey;
  const url = new URL(item.context.url || item.reading.url);
  return url.origin + url.pathname;
}

export function snapshot(r) {
  return {...(Number.isSafeInteger(r.incomingPointCount) && r.incomingPointCount >= 0 ? {incomingPointCount:r.incomingPointCount} : {}),
    incomingZh:r.incomingZh,thoughtZh:r.thoughtZh,actionZh:r.actionZh,draftZh:r.draftZh,
    finalZh:r.finalZh,targetText:r.targetText,languageZh:r.languageZh,
    replyParts:r.replyParts || [],sentParts:r.sentParts || 0,styleLesson:r.styleLesson || ""};
}

export function eventFor(item,kind,r,extra = {}) {
  const h = r.history || {};
  return {id:crypto.randomUUID(),at:new Date().toISOString(),kind,thread:threadOf(item),
    domain:item.domains?.[0] || "general",
    scene:item.scene.id,persona:item.persona.id,slot:item.slot.id,contextId:item.cacheKey,
    traceId:h.traceId || item.cacheKey,versionId:h.versionId || item.cacheKey,
    generatedAt:h.generatedAt || null,parentVersionId:h.parentVersionId || "",requestId:h.requestId || "",instruction:h.instruction || "",
    revised:!!h.requestId,sourceText:item.messages.findLast(m=>m.role==="customer")?.text || "",
    draft:snapshot(r),...extra};
}

const secretField = /^(?:authorization|api[-_ ]?key|(?:access|refresh|remote)[-_ ]?token|token|password|secret|密码|令牌)$/i;

function scrubCredentials(value) {
  if (typeof value === "string") return value
    .replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi,"$1[已隐藏]")
    .replace(/\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}/g,"[已隐藏]")
    .replace(/((?:api[_ -]?key|(?:access|refresh|remote)[_ -]?token|password|密码|令牌)["\x27]?\s*[:=：]\s*["\x27]?)[^\s,，;；&"\x27]+/gi,"$1[已隐藏]");
  if (Array.isArray(value)) return value.map(scrubCredentials);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,secretField.test(k) ? "[已隐藏]" : scrubCredentials(v)]));
  return value;
}

export async function queueEvent(event,intent) {
  // Separate keys let the background finish a call while the panel is syncing its start.
  const phase = event?.kind === "model_call" ? (event.status === "started" ? ":started" : ":finished") : "";
  const items = event ? {[outbox + event.id + phase]:event} : {};
  if (intent) items[intents + intent.versionId + ":" + intent.part.index] = intent;
  await storage().set(scrubCredentials(items));
}

export async function flushEvents(post) {
  return navigator.locks.request("sidecar-feedback-flush", async()=>{
    const ids = await keys(outbox);
    if (!ids.length) return;
    const all = await storage().get(ids);
    let callSyncUnavailable = false;
    for (const [key,event] of Object.entries(all).sort(([,a],[,b])=>a.at.localeCompare(b.at))) {
      if (event.kind === "model_call") {
        // An older or offline companion must not consume queued call records.
        if (callSyncUnavailable) continue;
        try { await post("model-call",event); }
        catch { callSyncUnavailable = true; continue; }
      } else {
        await post("record",event);
      }
      await storage().remove(key);
    }
  });
}

export async function observeOutgoing(thread,messages) {
  if (!thread) return;
  await navigator.locks.request("sidecar-feedback-observe",async()=>{
    const ids = await keys(intents);
    if (!ids.length) return;
    const pending = Object.entries(await storage().get(ids));
    const used = new Set();
    for (const [key,intent] of pending.sort((a,b)=>b[1].at.localeCompare(a[1].at))) {
      if (Date.now()-Date.parse(intent.at)>86400000) { await storage().remove(key); continue; }
      if (intent.thread !== thread) continue;
      const newer = messages.filter(m=>Number(m.id)>intent.afterId);
      const inbound = newer.findIndex(m=>m.role==="customer");
      const scope = inbound === -1 ? newer : newer.slice(0,inbound);
      const match = scope.find(m=>m.role==="staff" && m.text.trim()===intent.part.target.trim());
      if (!match) {
        if (inbound !== -1) await storage().remove(key);
        continue;
      }
      if (!used.has(match.id)) {
        const event = {...intent,kind:"sent_observed",outgoingId:match.id,
          at:match.received_at && Number.isFinite(Date.parse(match.received_at)) ? new Date(match.received_at).toISOString() : new Date().toISOString()};
        await queueEvent(event);
        used.add(match.id);
      }
      await storage().remove(key);
    }
  });
}
