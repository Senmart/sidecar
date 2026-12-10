// The browser outbox survives a panel close or a temporary cockpit disconnection.
export const outbox = "sidecar-feedback:";
const intents = "sidecar-outgoing:";
const outcomes = "sidecar-outcome:";
const seenStaffPrefix = "sidecar-seen-staff:";
const OUTCOME_TTL_MS = 72 * 3600 * 1000;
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
    responseMode:r.responseMode || "",
    ...(r.inquiry && (r.inquiry.reasonZh || r.inquiry.questions?.length || r.inquiry.handoffZh) ? {inquiry:r.inquiry} : {}),
    replyParts:r.replyParts || [],sentParts:r.sentParts || 0,
    styleLesson:r.styleLesson || "",lessonRoute:r.lessonRoute || "",patchTarget:r.patchTarget || ""};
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
    if (!ids.length) return null;
    const all = await storage().get(ids);
    let callSyncUnavailable = false;
    let lastMeta = null;
    for (const [key,event] of Object.entries(all).sort(([,a],[,b])=>a.at.localeCompare(b.at))) {
      if (event.kind === "model_call") {
        // An older or offline companion must not consume queued call records.
        if (callSyncUnavailable) continue;
        try { await post("model-call",event); }
        catch { callSyncUnavailable = true; continue; }
      } else {
        const res = await post("record",event);
        if (res && typeof res === "object") lastMeta = res;
      }
      await storage().remove(key);
    }
    return lastMeta;
  });
}

export async function observeOutgoing(thread,messages,meta = {}) {
  if (!thread) return [];
  return navigator.locks.request("sidecar-feedback-observe",async()=>{
    const emitted = [];
    const ids = await keys(intents);
    const pending = Object.entries(await storage().get(ids));
    const used = new Set();
    const newWatchers = {};
    for (const [key,intent] of pending.sort((a,b)=>b[1].at.localeCompare(a[1].at))) {
      if (Date.now()-Date.parse(intent.at)>86400000) { await storage().remove(key); continue; }
      if (intent.thread !== thread) continue;
      const newer = messages.filter(m=>Number(m.id)>intent.afterId);
      const inbound = newer.findIndex(m=>m.role==="customer");
      const scope = inbound === -1 ? newer : newer.slice(0,inbound);
      const expected = String(intent.part?.target || "").trim();
      const exact = scope.find(m=>m.role==="staff" && String(m.text || "").trim() === expected);
      const match = exact || scope.find(m=>m.role==="staff" && String(m.text || "").trim() && !used.has(m.id));
      if (!match) {
        if (inbound !== -1) await storage().remove(key);
        continue;
      }
      if (!used.has(match.id)) {
        const sentText = String(match.text || "").trim();
        const sentAt = match.received_at && Number.isFinite(Date.parse(match.received_at))
          ? new Date(match.received_at).toISOString()
          : new Date().toISOString();
        const event = {...intent,kind:"sent_observed",outgoingId:match.id,
          sentText,manuallyEdited:Boolean(expected && sentText && sentText !== expected),
          at:sentAt};
        await queueEvent(event);
        emitted.push(event);
        newWatchers[outcomes + (intent.versionId || intent.id) + ":" + match.id] = {
          thread,domain:intent.domain || "general",scene:intent.scene || "",
          persona:intent.persona || "me",slot:intent.slot || "",
          traceId:intent.traceId || "",versionId:intent.versionId || "",
          outgoingId:match.id,sentAt,sentText,
          sourceText:intent.sourceText || "",
          draft:intent.draft || {}
        };
        used.add(match.id);
      }
      await storage().remove(key);
    }
    if (Object.keys(newWatchers).length) {
      await storage().set(scrubCredentials(newWatchers));
    }

    // Passive unassisted capture: record new natural staff replies sent without Sidecar copy/fill.
    const staffMsgs = (Array.isArray(messages) ? messages : [])
      .filter(m => m && m.role === "staff" && Number.isFinite(Number(m.id)) && String(m.text || "").trim());
    const maxStaffId = staffMsgs.reduce((acc, m) => Math.max(acc, Number(m.id)), 0);
    const seenKey = seenStaffPrefix + thread;
    const seenStored = await storage().get([seenKey]);
    const hasWatermark = typeof seenStored?.[seenKey] === "number" && Number.isFinite(seenStored[seenKey]);
    if (hasWatermark) {
      const watermark = seenStored[seenKey];
      for (const m of staffMsgs) {
        const mid = Number(m.id);
        if (mid <= watermark || used.has(m.id)) continue;
        const sentText = String(m.text || "").trim();
        if (sentText.length < 4) continue;
        const precedingCustomer = messages
          .filter(row => row && row.role === "customer" && Number(row.id) < mid && String(row.text || "").trim())
          .at(-1);
        const sentAt = m.received_at && Number.isFinite(Date.parse(m.received_at))
          ? new Date(m.received_at).toISOString()
          : new Date().toISOString();
        const event = {
          id: crypto.randomUUID(),
          at: sentAt,
          kind: "sent_observed",
          thread,
          domain: meta.domain || "general",
          scene: meta.scene || "",
          channel: meta.channel || "im",
          persona: meta.persona || "rational",
          slot: meta.slot || "slot-0",
          outgoingId: m.id,
          sourceText: String(precedingCustomer?.text || "").trim(),
          sentText,
          manuallyEdited: false,
          unassisted: true,
          revised: false,
          draft: {}
        };
        await queueEvent(event);
        emitted.push(event);
        used.add(m.id);
      }
    }
    if (!hasWatermark || maxStaffId > seenStored[seenKey]) {
      await storage().set({ [seenKey]: maxStaffId });
    }

    const outcomeIds = await keys(outcomes);
    if (!outcomeIds.length) return emitted;
    const watching = Object.entries(await storage().get(outcomeIds));
    for (const [key,watcher] of watching) {
      if (!watcher || Date.now() - Date.parse(watcher.sentAt || 0) > OUTCOME_TTL_MS) {
        await storage().remove(key);
        continue;
      }
      if (watcher.thread !== thread) continue;
      const reply = messages.find(m => m.role === "customer" && Number(m.id) > Number(watcher.outgoingId) && String(m.text || "").trim());
      if (!reply) continue;
      const customerReplyText = String(reply.text || "").trim();
      const replyMs = reply.received_at && Number.isFinite(Date.parse(reply.received_at))
        ? Date.parse(reply.received_at)
        : Date.now();
      const sentMs = Date.parse(watcher.sentAt || "");
      const replyLatencyMs = Number.isFinite(sentMs) && replyMs >= sentMs ? replyMs - sentMs : null;
      const outcomeEvent = {
        id:crypto.randomUUID(),
        at:new Date(replyMs).toISOString(),
        kind:"outcome_observed",
        thread:watcher.thread,
        domain:watcher.domain,
        scene:watcher.scene,
        persona:watcher.persona,
        slot:watcher.slot,
        traceId:watcher.traceId,
        versionId:watcher.versionId,
        outgoingId:watcher.outgoingId,
        replyMessageId:reply.id,
        sourceText:watcher.sourceText,
        sentText:watcher.sentText,
        customerReplyText,
        replyLatencyMs,
        draft:watcher.draft
      };
      await queueEvent(outcomeEvent);
      emitted.push(outcomeEvent);
      await storage().remove(key);
    }
    return emitted;
  });
}
