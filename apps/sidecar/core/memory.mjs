import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const SIDECAR_ROOT = resolve(__dirname, '..');
export const REPO_ROOT = resolve(SIDECAR_ROOT, '../..');
export const DEFAULT_DATA_DIR = process.env.SIDECAR_DATA_DIR || resolve(REPO_ROOT, 'data/sidecar');

export function getMemoryPaths(baseDir = DEFAULT_DATA_DIR) {
  return {
    dataDir: baseDir,
    styleCorpusPath: resolve(baseDir, 'style-corpus.json'),
    lorebookPath: resolve(baseDir, 'lorebook.json'),
    contactsPath: resolve(baseDir, 'contacts.json')
  };
}

function readJsonSafe(filePath, fallback) {
  if (!existsSync(filePath)) return fallback;
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function writeJsonAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, filePath);
}

export function defaultStyleCorpus() {
  return {
    version: '1.0',
    updatedAt: null,
    antiPatterns: [
      '值得注意的是',
      '总而言之',
      '综上所述',
      '希望这对你有帮助',
      '如果你有任何问题随时告诉我',
      '作为一个AI'
    ],
    samples: []
  };
}

export function defaultLorebook() {
  return {
    version: '1.0',
    updatedAt: null,
    entries: []
  };
}

export function defaultContacts() {
  return {
    version: '1.0',
    updatedAt: null,
    contacts: []
  };
}

export function initMemoryStore({ baseDir = DEFAULT_DATA_DIR, overwrite = false } = {}) {
  const paths = getMemoryPaths(baseDir);
  const created = [];
  const skipped = [];

  const specs = [
    ['styleCorpusPath', defaultStyleCorpus()],
    ['lorebookPath', defaultLorebook()],
    ['contactsPath', defaultContacts()]
  ];

  for (const [key, template] of specs) {
    const filePath = paths[key];
    if (!overwrite && existsSync(filePath)) {
      skipped.push(filePath);
      continue;
    }
    writeJsonAtomic(filePath, { ...template, updatedAt: new Date().toISOString() });
    created.push(filePath);
  }

  return { paths, created, skipped };
}

export function loadStyleCorpus(filePath = getMemoryPaths().styleCorpusPath) {
  const raw = readJsonSafe(filePath, defaultStyleCorpus());
  return {
    version: raw.version || '1.0',
    updatedAt: raw.updatedAt || null,
    antiPatterns: Array.isArray(raw.antiPatterns) ? raw.antiPatterns : defaultStyleCorpus().antiPatterns,
    samples: Array.isArray(raw.samples) ? raw.samples : []
  };
}

export function saveStyleCorpus(store, filePath = getMemoryPaths().styleCorpusPath) {
  const next = {
    version: store.version || '1.0',
    updatedAt: new Date().toISOString(),
    antiPatterns: Array.isArray(store.antiPatterns) ? store.antiPatterns : [],
    samples: Array.isArray(store.samples) ? store.samples : []
  };
  writeJsonAtomic(filePath, next);
  return next;
}

export function loadLorebook(filePath = getMemoryPaths().lorebookPath) {
  const raw = readJsonSafe(filePath, defaultLorebook());
  return {
    version: raw.version || '1.0',
    updatedAt: raw.updatedAt || null,
    entries: Array.isArray(raw.entries) ? raw.entries : []
  };
}

export function saveLorebook(store, filePath = getMemoryPaths().lorebookPath) {
  const next = {
    version: store.version || '1.0',
    updatedAt: new Date().toISOString(),
    entries: Array.isArray(store.entries) ? store.entries : []
  };
  writeJsonAtomic(filePath, next);
  return next;
}

export function loadContacts(filePath = getMemoryPaths().contactsPath) {
  const raw = readJsonSafe(filePath, defaultContacts());
  return {
    version: raw.version || '1.0',
    updatedAt: raw.updatedAt || null,
    contacts: Array.isArray(raw.contacts) ? raw.contacts : []
  };
}

export function saveContacts(store, filePath = getMemoryPaths().contactsPath) {
  const next = {
    version: store.version || '1.0',
    updatedAt: new Date().toISOString(),
    contacts: Array.isArray(store.contacts) ? store.contacts : []
  };
  writeJsonAtomic(filePath, next);
  return next;
}

export function loadAllMemory(baseDir = DEFAULT_DATA_DIR) {
  const paths = getMemoryPaths(baseDir);
  return {
    paths,
    styleCorpus: loadStyleCorpus(paths.styleCorpusPath),
    lorebook: loadLorebook(paths.lorebookPath),
    contacts: loadContacts(paths.contactsPath)
  };
}

function normalizeForMatch(value) {
  return typeof value === 'string' ? value.toLowerCase().trim() : '';
}

function extractBigrams(text) {
  const clean = normalizeForMatch(text).replace(/[\s\p{P}\p{S}]+/gu, '');
  const set = new Set();
  for (let i = 0; i < clean.length - 1; i += 1) {
    set.add(clean.slice(i, i + 2));
  }
  return set;
}

export function matchLorebookEntries(entries, { text = '', channel = '', limit = 4 } = {}) {
  const haystack = normalizeForMatch(text);
  if (!haystack || !Array.isArray(entries) || !entries.length) return [];

  const scored = [];
  for (const entry of entries) {
    if (!entry || entry.enabled === false) continue;
    if (Array.isArray(entry.channels) && entry.channels.length && channel && !entry.channels.includes(channel)) {
      continue;
    }
    const keywords = Array.isArray(entry.keywords) ? entry.keywords : [];
    let hits = 0;
    for (const kw of keywords) {
      const normKw = normalizeForMatch(kw);
      if (normKw && haystack.includes(normKw)) hits += 1;
    }
    const normTitle = normalizeForMatch(entry.title);
    if (normTitle && haystack.includes(normTitle)) hits += 1;

    if (hits > 0) {
      scored.push({
        entry,
        hits,
        priority: Number.isFinite(entry.priority) ? entry.priority : 0
      });
    }
  }

  scored.sort((a, b) => b.hits - a.hits || b.priority - a.priority);
  return scored.slice(0, limit).map((item) => item.entry);
}

export function selectStyleSamples(samples, { text = '', channel = 'comment', limit = 5 } = {}) {
  if (!Array.isArray(samples) || !samples.length) return [];
  const queryBigrams = extractBigrams(text);

  const scored = samples
    .filter((sample) => sample && typeof sample.reply === 'string' && sample.reply.trim())
    .map((sample, index) => {
      let score = 0;
      if (sample.channel === channel) score += 10;
      else if (
        (channel === 'comment' && sample.channel === 'im') ||
        (channel === 'im' && sample.channel === 'comment')
      ) {
        score += 3;
      }

      if (queryBigrams.size > 0) {
        const sampleBigrams = extractBigrams(`${sample.context || ''} ${sample.reply} ${(sample.tags || []).join(' ')}`);
        let overlap = 0;
        for (const gram of queryBigrams) {
          if (sampleBigrams.has(gram)) overlap += 1;
        }
        score += Math.min(overlap, 12);
      }

      return { sample, score, index };
    });

  scored.sort((a, b) => b.score - a.score || b.index - a.index);
  return scored.slice(0, limit).map((item) => item.sample);
}

export function findContactNode(contacts, query) {
  const norm = normalizeForMatch(query);
  if (!norm || !Array.isArray(contacts)) return null;
  return (
    contacts.find((c) => {
      if (!c) return false;
      if (normalizeForMatch(c.id) === norm) return true;
      if (normalizeForMatch(c.name) === norm) return true;
      return Array.isArray(c.aliases) && c.aliases.some((alias) => normalizeForMatch(alias) === norm);
    }) || null
  );
}
