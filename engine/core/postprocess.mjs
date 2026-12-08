export const DEFAULT_BANNED_AI_PHRASES = [
  '作为一个AI',
  '作为一名AI',
  '作为人工智能',
  '值得注意的是',
  '总而言之',
  '综上所述',
  '希望这对你有帮助',
  '如果你有任何问题',
  '随时告诉我',
  '不可否认的是',
  '在这个快节奏的时代',
  '毫无疑问的是'
];

export function stripMarkdown(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/^```\w*\n?|```$/g, '').trim())
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/^\s*---+\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function detectAiTells(text, extraAntiPatterns = []) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const patterns = Array.from(new Set([...DEFAULT_BANNED_AI_PHRASES, ...(extraAntiPatterns || [])])).filter(Boolean);
  return patterns.filter((phrase) => text.includes(phrase));
}

export function splitImBubbles(text, { maxBubbles = 3, minSplitLength = 26 } = {}) {
  const clean = typeof text === 'string' ? text.trim() : '';
  if (!clean) return [];
  if (clean.length < minSplitLength) return [clean];

  const rawParts = clean
    .split(/(?<=[。！？!?])\s*|\n+/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (rawParts.length <= 1) return [clean];

  const merged = [];
  for (const part of rawParts) {
    if (merged.length >= maxBubbles) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}${part}`;
      continue;
    }
    if (merged.length > 0 && part.length <= 8 && merged[merged.length - 1].length < 36) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}${part}`;
    } else {
      merged.push(part);
    }
  }

  return merged.slice(0, maxBubbles);
}

export function postprocessReply(text, { channel = 'comment', antiPatterns = [], splitBubbles = true } = {}) {
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) {
    return { text: '', bubbles: [], warnings: [], strippedMarkdown: false };
  }

  const shouldStripMd = channel === 'comment' || channel === 'im';
  const cleaned = shouldStripMd ? stripMarkdown(raw) : raw;
  const warnings = detectAiTells(cleaned, antiPatterns).map((phrase) => `命中 AI 套话：${phrase}`);

  if (channel === 'comment' && cleaned.length > 160) {
    warnings.push(`公域短评偏长（${cleaned.length} 字），建议压在 2-4 句内`);
  }

  const bubbles = channel === 'im' && splitBubbles ? splitImBubbles(cleaned) : [cleaned];

  return {
    text: cleaned,
    bubbles,
    warnings,
    strippedMarkdown: shouldStripMd && cleaned !== raw
  };
}
