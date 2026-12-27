const prefix = "sidecar-result-v1:";
export const resultLifetime = 24 * 60 * 60 * 1000;

// Preserve routing and content selectors, including query-based IDs and fragments.
export function resultUrl(value) {
  if (!value) return value;
  let url;
  try { url = new URL(value); } catch { return value; }
  const tracking = [...url.searchParams.keys()].filter(name =>
    /^utm_/i.test(name) || (/(^|\.)xiaohongshu\.com$/i.test(url.hostname) &&
      ["xsec_token", "xsec_source"].includes(name)));
  if (!tracking.length) return value;
  for (const name of tracking) url.searchParams.delete(name);
  return url.href;
}

export async function resultKey(identity) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return prefix + Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}
export async function readResult(storage,key,now = Date.now()) {
  const entry = (await storage.get(key))[key];
  if (!entry) return null;
  if (entry.expiresAt > now) return entry.result;
  await storage.remove(key);
  return null;
}
export async function pruneResults(storage,now = Date.now()) {
  const keys = storage.getKeys ? await storage.getKeys() : Object.keys(await storage.get(null));
  const ours = keys.filter(key=>key.startsWith(prefix));
  if (!ours.length) return;
  const entries = await storage.get(ours);
  const expired = ours.filter(key=>!(entries[key]?.expiresAt > now));
  if (expired.length) await storage.remove(expired);
}
export async function writeResult(storage,key,result) {
  await storage.set({[key]:{result,expiresAt:Date.now()+resultLifetime}});
}
