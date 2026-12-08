import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicUrl, tidy } from '../../extension/analysis.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const SIDECAR_ROOT = resolve(__dirname, '../..');
export const SCENARIOS_PATH = resolve(SIDECAR_ROOT, 'engine/config/scenarios.json');
export const LOCAL_PERSONAS_DIR = resolve(SIDECAR_ROOT, 'local/personas');
export const BUNDLED_PERSONAS_DIR = resolve(SIDECAR_ROOT, 'extension/config/personas');
export const PERSONAS_PATH = LOCAL_PERSONAS_DIR;
export const CONTRACTS_PATH = resolve(SIDECAR_ROOT, 'engine/config/contracts.json');
export const LEADS_PATH = process.env.SIDECAR_LEADS_PATH || resolve(SIDECAR_ROOT, 'local/data/core/leads.json');

export function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

export function writeJsonAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, filePath);
}

export function loadScenarios() {
  return readJson(SCENARIOS_PATH);
}

function readPersonasDir(dirPath) {
  if (!existsSync(dirPath)) return [];
  const files = readdirSync(dirPath)
    .filter((name) => name.endsWith('.json') && !name.startsWith('.') && name !== 'index.json')
    .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
  const list = [];
  const seen = new Set();
  for (const name of files) {
    const raw = readJson(resolve(dirPath, name));
    const rows = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
    for (const row of rows) {
      if (row && typeof row.id === 'string' && row.id && !seen.has(row.id)) {
        seen.add(row.id);
        list.push(row);
      }
    }
  }
  return list;
}

export function loadPersonas() {
  const local = readPersonasDir(LOCAL_PERSONAS_DIR);
  if (local.length) return local;
  return readPersonasDir(BUNDLED_PERSONAS_DIR);
}

export function loadLeadsStore(filePath = LEADS_PATH) {
  if (!existsSync(filePath)) {
    return { version: '1.0', updatedAt: null, visitedUrls: [], leads: [] };
  }
  const raw = readJson(filePath);
  return {
    version: raw.version || '1.0',
    updatedAt: raw.updatedAt || null,
    visitedUrls: Array.isArray(raw.visitedUrls) ? raw.visitedUrls : [],
    leads: Array.isArray(raw.leads) ? raw.leads : []
  };
}

export function saveLeadsStore(store, filePath = LEADS_PATH) {
  const next = {
    version: store.version || '1.0',
    updatedAt: new Date().toISOString(),
    visitedUrls: Array.from(new Set((store.visitedUrls || []).map((u) => publicUrl(u) || tidy(u, 500)).filter(Boolean))),
    leads: Array.isArray(store.leads) ? store.leads : []
  };
  writeJsonAtomic(filePath, next);
  return next;
}

export function getTargetProfile(scenarios, profileId) {
  const targetId = profileId || scenarios.activeTargetProfileId || 'xhs-lead';
  const found = (scenarios.targetProfiles || []).find((p) => p.id === targetId);
  if (!found) {
    const ids = (scenarios.targetProfiles || []).map((p) => p.id).join(', ');
    throw new Error(`未找到目标画像 "${targetId}"，可用画像：${ids}`);
  }
  return found;
}

export function normalizeAuthorKey(author, authorUrl) {
  const cleanUrl = publicUrl(authorUrl || '');
  if (cleanUrl) return cleanUrl.toLowerCase();
  return tidy(author || '', 120).toLowerCase();
}

export function isAuthorOnCooldown(leads, author, authorUrl, cooldownDays = 30, nowMs = Date.now()) {
  const targetKey = normalizeAuthorKey(author, authorUrl);
  if (!targetKey) return false;
  const windowMs = cooldownDays * 24 * 60 * 60 * 1000;
  return leads.some((item) => {
    if (item.status !== 'contacted' || !item.contactedAt) return false;
    const key = normalizeAuthorKey(item.author, item.authorUrl);
    if (key !== targetKey) return false;
    const contactedMs = Date.parse(item.contactedAt);
    return Number.isFinite(contactedMs) && nowMs - contactedMs < windowMs;
  });
}

export function makeLeadId(existingLeads) {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `xhs-${datePart}-`;
  let seq = 1;
  const existing = new Set((existingLeads || []).map((l) => l.id));
  while (existing.has(`${prefix}${String(seq).padStart(3, '0')}`)) {
    seq += 1;
  }
  return `${prefix}${String(seq).padStart(3, '0')}`;
}

export function appendLeadRecords(newRecords, { visitedUrls = [], filePath = LEADS_PATH } = {}) {
  const store = loadLeadsStore(filePath);
  const visitedSet = new Set(store.visitedUrls.map((u) => publicUrl(u) || u));
  const existingPostUrls = new Set(store.leads.map((l) => publicUrl(l.postUrl) || l.postUrl));

  for (const url of visitedUrls) {
    const norm = publicUrl(url) || tidy(url, 500);
    if (norm) visitedSet.add(norm);
  }

  const added = [];
  for (const record of newRecords) {
    const normPost = publicUrl(record.postUrl) || tidy(record.postUrl, 500);
    if (!normPost || existingPostUrls.has(normPost)) continue;
    const id = record.id || makeLeadId([...store.leads, ...added]);
    const leadRecord = {
      id,
      status: record.status || 'pending_review',
      profileId: record.profileId,
      site: record.site || 'xiaohongshu',
      postUrl: normPost,
      author: tidy(record.author, 120),
      authorUrl: publicUrl(record.authorUrl) || tidy(record.authorUrl, 500),
      excerpt: tidy(record.excerpt, 400),
      score: Math.round(Math.max(0, Math.min(100, Number(record.score) || 0))),
      reason: tidy(record.reason, 400),
      extracted: record.extracted && typeof record.extracted === 'object' ? record.extracted : {},
      recommendedReply: tidy(record.recommendedReply, 500),
      createdAt: record.createdAt || new Date().toISOString(),
      contactedAt: record.contactedAt || null
    };
    store.leads.push(leadRecord);
    existingPostUrls.add(normPost);
    visitedSet.add(normPost);
    added.push(leadRecord);
  }

  store.visitedUrls = Array.from(visitedSet);
  const saved = saveLeadsStore(store, filePath);
  return { added, store: saved };
}
