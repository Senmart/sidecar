import {readWritingFeedback} from '../core/writing-feedback.mjs';
import { analyze, publicUrl, tidy } from '../../extension/analysis.mjs';
import { JSON_MARKER, runEgoNodejs } from './ego-client.mjs';
import {
  appendLeadRecords,
  getTargetProfile,
  loadLeadsStore,
  loadPersonas,
  loadScenarios
} from './store.mjs';

export function buildSearchCollectScript({
  keyword,
  searchUrl,
  spaceName,
  maxItems = 20,
  delaySecRange = [4, 9],
  visitedUrls = [],
  keepSpace = false
}) {
  const [minDelay, maxDelay] = delaySecRange;
  const config = {
    keyword,
    spaceName,
    searchUrl,
    maxItems,
    minDelay,
    maxDelay,
    visitedUrls,
    keepSpace,
    marker: JSON_MARKER
  };

  return `
const CFG = ${JSON.stringify(config)};
const randDelay = () => CFG.minDelay + Math.random() * Math.max(0.5, CFG.maxDelay - CFG.minDelay);
const visitedSet = new Set(CFG.visitedUrls || []);

async function checkRisk() {
  const info = await pageInfo();
  if (info && info.dialog) {
    return '页面弹出原生对话框: ' + String(info.dialog);
  }
  const probe = await js(String.raw\`(() => {
    const text = (document.body?.innerText || '').slice(0, 3000);
    const title = document.title || '';
    const url = location.href || '';
    const hasCaptcha = /安全验证|滑块|行为验证|拖动滑块|请完成验证|操作频繁|访问受限/i.test(text + ' ' + title);
    const hasLoginModal = Boolean(
      document.querySelector('.login-modal, [class*="login-container"], [class*="captcha"]')
    ) && /登录|扫码/i.test(text);
    const isLoginUrl = /\\/login|captcha|verify/i.test(url);
    return { url, title, hasCaptcha, hasLoginModal, isLoginUrl };
  })()\`);
  if (probe.hasCaptcha) return '触发平台安全验证/频控提示';
  if (probe.isLoginUrl || probe.hasLoginModal) return '未登录或登录已失效，需人工扫码登录';
  return null;
}

const task = await useOrCreateTaskSpace(CFG.spaceName);
const out = {
  taskSpaceId: task.id,
  keyword: CFG.keyword,
  halted: false,
  haltReason: null,
  visitedUrls: [],
  items: []
};

try {
  const searchTab = await openOrReuseTab(CFG.searchUrl, { wait: true, timeout: 25 });
  await wait(2.5);

  const initialRisk = await checkRisk();
  if (initialRisk) {
    out.halted = true;
    out.haltReason = initialRisk;
    await handOffTaskSpace(task.id);
    cliLog(CFG.marker + JSON.stringify(out));
    return;
  }

  const candidateLinks = new Map();
  let scrollRounds = 0;
  const maxScrollRounds = Math.max(4, Math.ceil(CFG.maxItems / 3));

  while (candidateLinks.size < CFG.maxItems && scrollRounds < maxScrollRounds) {
    const risk = await checkRisk();
    if (risk) {
      out.halted = true;
      out.haltReason = risk;
      await handOffTaskSpace(task.id);
      cliLog(CFG.marker + JSON.stringify(out));
      return;
    }

    const batch = await js(String.raw\`(() => {
      const origin = location.origin;
      const anchors = [...document.querySelectorAll('a[href*="/explore/"], a[href*="/search_result/"], a[href*="/discovery/item/"]')];
      const rows = [];
      for (const a of anchors) {
        const href = a.href || '';
        const match = href.match(/\\/(?:explore|search_result|discovery\\/item)\\/([a-z0-9]+)/i);
        if (!match) continue;
        const canonical = origin + '/explore/' + match[1];
        const card = a.closest('section, .note-item, [class*="note"]') || a.parentElement;
        const titleEl = card?.querySelector('.title, [class*="title"], span');
        const authorEl = card?.querySelector('.author, .name, [class*="author"] span');
        rows.push({
          rawHref: href,
          canonical,
          cardTitle: (titleEl?.innerText || a.innerText || '').trim().slice(0, 140),
          cardAuthor: (authorEl?.innerText || '').trim().slice(0, 60)
        });
      }
      return rows;
    })()\`);

    for (const row of batch || []) {
      if (candidateLinks.size >= CFG.maxItems) break;
      if (visitedSet.has(row.canonical) || candidateLinks.has(row.canonical)) continue;
      candidateLinks.set(row.canonical, row);
    }

    if (candidateLinks.size >= CFG.maxItems) break;
    await scrollBy(760 + Math.floor(Math.random() * 420));
    await wait(randDelay());
    scrollRounds += 1;
  }

  const targets = [...candidateLinks.values()].slice(0, CFG.maxItems);
  for (const target of targets) {
    await wait(randDelay());
    const noteTab = await openOrReuseTab(target.rawHref || target.canonical, { wait: true, timeout: 25 });
    await wait(1.8);

    const risk = await checkRisk();
    if (risk) {
      out.halted = true;
      out.haltReason = risk;
      await handOffTaskSpace(task.id);
      cliLog(CFG.marker + JSON.stringify(out));
      return;
    }

    const detail = await js(String.raw\`(() => {
      const pickText = (selectors) => {
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
        }
        return '';
      };
      const title = pickText(['#detail-title', '.title', 'h1', '[class*="note-content"] .title']);
      const desc = pickText(['#detail-desc', '.desc', '[class*="note-text"]', '[class*="note-content"]']);
      const authorLink = document.querySelector('a[href*="/user/profile/"]');
      const author = pickText(['.author-wrapper .username', '.user-name', '[class*="author"] .name']) || (authorLink?.innerText || '').trim();
      const authorUrl = authorLink ? authorLink.href : '';
      const commentEls = [...document.querySelectorAll('.comment-item .content, .note-comment .content, [class*="comment-item"] [class*="content"]')].slice(0, 10);
      const comments = commentEls.map((el) => (el.innerText || '').trim()).filter(Boolean);
      return {
        url: location.href,
        title: title.slice(0, 220),
        text: desc.slice(0, 2200),
        author: author.slice(0, 80),
        authorUrl,
        comments
      };
    })()\`);

    out.visitedUrls.push(target.canonical);
    if (detail && (detail.title || detail.text)) {
      out.items.push({
        postUrl: target.canonical,
        rawUrl: detail.url || target.rawHref,
        title: detail.title || target.cardTitle || '',
        text: detail.text || '',
        author: detail.author || target.cardAuthor || '',
        authorUrl: detail.authorUrl || '',
        comments: Array.isArray(detail.comments) ? detail.comments : []
      });
    }

    if (noteTab && noteTab.targetId && searchTab && noteTab.targetId !== searchTab.targetId) {
      await closeTab(noteTab.targetId);
    }
  }

  if (!CFG.keepSpace) {
    await completeTaskSpace(task.id, { keep: false });
  }
} catch (err) {
  out.halted = true;
  out.haltReason = err && err.message ? err.message : String(err);
}

cliLog(CFG.marker + JSON.stringify(out));
`;
}

export async function runLeadFinder({
  keyword,
  profileId,
  searchUrl,
  maxItems,
  minScore,
  collectOnly = false,
  keepSpace = false,
  bin,
  llm
} = {}) {
  if (!keyword || !keyword.trim()) {
    throw new Error('请提供搜索关键词（--keyword）。');
  }

  const scenarios = loadScenarios();
  const personas = loadPersonas();
  const profile = getTargetProfile(scenarios, profileId);
  const defaults = scenarios.leadFinderDefaults || {};
  const limit = Number.isFinite(maxItems) ? maxItems : (defaults.maxItems || 20);
  const threshold = Number.isFinite(minScore) ? minScore : (defaults.minScore || 75);
  const delaySecRange = Array.isArray(defaults.delaySecRange) ? defaults.delaySecRange : [4, 9];
  const store = loadLeadsStore();

  const template = profile.searchUrlTemplate || defaults.searchUrlTemplate || process.env.SIDECAR_SEARCH_URL_TEMPLATE || '';
  const resolvedSearchUrl = searchUrl || (template ? template.replace('{keyword}', encodeURIComponent(keyword.trim())) : '');
  if (!resolvedSearchUrl) {
    throw new Error('缺少搜索页模板，请在 config/scenarios.json 配置 searchUrlTemplate 或传入 --search-url。');
  }

  const script = buildSearchCollectScript({
    keyword: keyword.trim(),
    searchUrl: resolvedSearchUrl,
    spaceName: `sidecar-${profile.id}`,
    maxItems: limit,
    delaySecRange,
    visitedUrls: store.visitedUrls,
    keepSpace
  });

  const egoRes = await runEgoNodejs(script, {
    bin,
    timeoutMs: Math.max(180000, limit * 25000)
  });

  if (egoRes.notFound) {
    throw new Error('未找到 ego-browser 命令，请先安装并启动 ego lite。');
  }

  const collected = egoRes.payload || { items: [], visitedUrls: [], halted: egoRes.halted, haltReason: egoRes.haltReason };
  const items = Array.isArray(collected.items) ? collected.items : [];
  const visitedUrls = Array.isArray(collected.visitedUrls) ? collected.visitedUrls : [];

  if (collectOnly) {
    return {
      mode: 'collect-only',
      profileId: profile.id,
      keyword: keyword.trim(),
      halted: Boolean(egoRes.halted || collected.halted),
      haltReason: collected.haltReason || egoRes.haltReason || null,
      taskSpaceId: collected.taskSpaceId || null,
      collectedCount: items.length,
      items,
      added: []
    };
  }

  const connection = {
    endpoint: llm?.endpoint || process.env.SIDECAR_LLM_ENDPOINT || '',
    key: llm?.key || process.env.SIDECAR_LLM_KEY || '',
    model: llm?.model || process.env.SIDECAR_LLM_MODEL || ''
  };

  if (!connection.endpoint || !connection.model) {
    return {
      mode: 'collect-only-fallback',
      profileId: profile.id,
      keyword: keyword.trim(),
      halted: Boolean(egoRes.halted || collected.halted),
      haltReason: collected.haltReason || egoRes.haltReason || null,
      taskSpaceId: collected.taskSpaceId || null,
      collectedCount: items.length,
      items,
      added: [],
      notice: '未配置 SIDECAR_LLM_ENDPOINT / SIDECAR_LLM_MODEL，已返回原始采集结果；可直接由当前 Agent 打分并写入 data/leads.json。'
    };
  }

  const meOnly = personas.filter((p) => p.id === 'me' && p.enabled !== false);
  const activePersonas = meOnly.length ? meOnly : personas.filter((p) => p.enabled !== false);
  const staged = [];

  for (const item of items) {
    const commentBlock = item.comments?.length
      ? `\n\n前 ${item.comments.length} 条评论：\n${item.comments.map((c, i) => `${i + 1}. ${c}`).join('\n')}`
      : '';
    const combinedText = `${item.title ? item.title + '\n' : ''}${item.text || ''}${commentBlock}`.trim();
    if (!combinedText) continue;

    const result = await analyze(
      connection,
      {
        kind: 'note',
        url: publicUrl(item.postUrl) || item.postUrl,
        title: item.title,
        text: combinedText
      },
      activePersonas,
      profile,
      profile.criteria,
      undefined,
      Object.fromEntries(activePersonas.map(p=>[p.id,readWritingFeedback("public",p.id,publicUrl(item.postUrl))]))
    );

    const lead = result.lead;
    if (!lead || lead.score < threshold) continue;

    const meReaction = result.reactions.find((r) => r.id === 'me') || result.reactions[0];
    const replyText = meReaction?.reply && meReaction.reply !== '我不回。'
      ? meReaction.reply
      : (meReaction?.forcedReply || lead.draft || '');

    staged.push({
      status: 'pending_review',
      profileId: profile.id,
      site: profile.platform || 'xiaohongshu',
      postUrl: publicUrl(item.postUrl) || item.postUrl,
      author: item.author || '未知作者',
      authorUrl: publicUrl(item.authorUrl) || item.authorUrl || '',
      excerpt: tidy(item.title ? `${item.title}｜${item.text}` : item.text, 320),
      score: lead.score,
      reason: lead.reason,
      extracted: lead.fields || {},
      recommendedReply: replyText
    });
  }

  const { added } = appendLeadRecords(staged, { visitedUrls });

  return {
    mode: 'full',
    profileId: profile.id,
    keyword: keyword.trim(),
    halted: Boolean(egoRes.halted || collected.halted),
    haltReason: collected.haltReason || egoRes.haltReason || null,
    taskSpaceId: collected.taskSpaceId || null,
    collectedCount: items.length,
    qualifiedCount: staged.length,
    added
  };
}
