import {outbox} from "./feedback.mjs";

const dayMs = 86400000;
const recentKey = "sidecar-recent-reply-times";
const dailyKey = "sidecar-daily-reply-stats";

// Callers hold the same storage lock for recording and reading the daily snapshot.
export async function recordGeneration(storage, event) {
  const changes = {[outbox + event.id]:event};
  if (event.mode === "reply") {
    const saved = await storage.get([dailyKey,recentKey]);
    const cutoff = Date.parse(event.at) - dayMs;
    const recent = (saved[recentKey] || []).filter(row=>row.at > cutoff && row.id !== event.id);
    recent.push({id:event.id, at:Date.parse(event.at), durationMs:event.durationMs});
    changes[recentKey] = recent;
    if (saved[dailyKey]?.count === 0) changes[dailyKey] = null;
  }
  await storage.set(changes);
}

export async function dailyReplyStats(storage, loadDatabase, now = Date.now()) {
  const day = Math.floor((now + 8 * 3600000) / dayMs);
  const saved = await storage.get([dailyKey,recentKey]);
  if (saved[dailyKey]?.day === day) return saved[dailyKey];

  // Include recent browser measurements while offline or while the outbox is syncing.
  const samples = new Map();
  for (const sample of saved[recentKey] || []) {
    if (sample.at > now - dayMs && sample.at <= now) samples.set(sample.id,sample.durationMs);
  }
  const database = await loadDatabase(now).catch(()=>null);
  for (const sample of database?.samples || []) samples.set(sample.id,sample.durationMs);
  const count = samples.size;
  const sum = [...samples.values()].reduce((total,ms)=>total+ms,0);
  const stats = {day,asOf:now,count,meanMs:count ? sum / count : null};
  await storage.set({[dailyKey]:stats});
  return stats;
}
