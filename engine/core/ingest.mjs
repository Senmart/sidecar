import { getMemoryPaths, loadStyleCorpus, saveStyleCorpus } from './memory.mjs';

const TRIVIAL_EXACT = new Set([
  '嗯', '嗯嗯', '嗯呐', '哦', '哦哦', '好', '好的', '好滴', '好哒', '行', '行吧',
  '可以', '收到', '明白', '了解', 'ok', 'okay', 'yes', 'no', '谢谢', '感谢',
  '哈哈', '哈哈哈', '哈哈哈哈', '呵呵', '额', '呃', '是', '是的', '对', '对的',
  '没问题', '到了', '在', '在的', '晚安', '早安'
]);

const NOISE_PATTERNS = [
  /^\[(?:图片|表情|动画表情|语音|视频|文件|链接|通话|转账|红包|拍了拍)\]$/i,
  /^https?:\/\/\S+$/i,
  /^[\s\p{P}\p{S}\d]+$/u,
  /^(?:哈|呵|嗯|哦|啊|噢|嘿|嘻){2,}$/u
];

export function isNoiseMessage(text, { minLength = 6, maxLength = 320 } = {}) {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!trimmed) return true;
  if (trimmed.length < minLength || trimmed.length > maxLength) return true;
  if (TRIVIAL_EXACT.has(trimmed.toLowerCase())) return true;
  return NOISE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function normalizeKey(text) {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

export function parseRawStyleInput(rawText, { channel = 'im', source = 'import', tags = [], minLength = 6, maxLength = 320 } = {}) {
  const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (!trimmed) return { candidates: [], skippedNoise: 0 };

  let rawItems = [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        rawItems = parsed.map((item) => {
          if (typeof item === 'string') return { context: '', reply: item };
          return {
            context: typeof item?.context === 'string' ? item.context.trim() : '',
            reply: typeof item?.reply === 'string' ? item.reply.trim() : (typeof item?.text === 'string' ? item.text.trim() : ''),
            channel: typeof item?.channel === 'string' ? item.channel : channel,
            tags: Array.isArray(item?.tags) ? item.tags : tags
          };
        });
      }
    } catch {
      rawItems = [];
    }
  }

  if (!rawItems.length) {
    const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (const line of lines) {
      const arrowIdx = line.indexOf('=>');
      if (arrowIdx > 0) {
        rawItems.push({
          context: line.slice(0, arrowIdx).trim(),
          reply: line.slice(arrowIdx + 2).trim(),
          channel,
          tags
        });
      } else {
        rawItems.push({ context: '', reply: line, channel, tags });
      }
    }
  }

  const candidates = [];
  let skippedNoise = 0;

  for (const item of rawItems) {
    const reply = (item.reply || '').trim();
    if (isNoiseMessage(reply, { minLength, maxLength })) {
      skippedNoise += 1;
      continue;
    }
    candidates.push({
      channel: item.channel || channel,
      context: (item.context || '').trim().slice(0, 200),
      reply: reply.slice(0, maxLength),
      tags: Array.isArray(item.tags) ? item.tags : tags,
      source
    });
  }

  return { candidates, skippedNoise };
}

export function ingestStyleText({
  rawText,
  channel = 'im',
  source = 'import',
  tags = [],
  minLength = 6,
  maxLength = 320,
  filePath = getMemoryPaths().styleCorpusPath
} = {}) {
  const store = loadStyleCorpus(filePath);
  const existingKeys = new Set(store.samples.map((sample) => normalizeKey(sample.reply || '')));
  const { candidates, skippedNoise } = parseRawStyleInput(rawText, {
    channel,
    source,
    tags,
    minLength,
    maxLength
  });

  const added = [];
  let skippedDuplicate = 0;
  const nowIso = new Date().toISOString();
  const datePart = nowIso.slice(0, 10).replace(/-/g, '');
  let seq = store.samples.length + 1;

  for (const item of candidates) {
    const key = normalizeKey(item.reply);
    if (!key || existingKeys.has(key)) {
      skippedDuplicate += 1;
      continue;
    }
    existingKeys.add(key);
    const record = {
      id: `sty-${datePart}-${String(seq).padStart(3, '0')}`,
      channel: item.channel,
      tags: item.tags,
      context: item.context,
      reply: item.reply,
      source: item.source,
      createdAt: nowIso
    };
    seq += 1;
    store.samples.push(record);
    added.push(record);
  }

  saveStyleCorpus(store, filePath);
  return {
    added: added.length,
    skippedNoise,
    skippedDuplicate,
    total: store.samples.length,
    filePath
  };
}
