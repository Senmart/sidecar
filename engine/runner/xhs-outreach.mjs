import { JSON_MARKER, runEgoNodejs } from './ego-client.mjs';
import {
  isAuthorOnCooldown,
  loadLeadsStore,
  loadScenarios,
  saveLeadsStore
} from './store.mjs';

const FORBIDDEN_REPLY_PATTERNS = [
  /https?:\/\//i,
  /微信|vx|v信|加我|私信发你|领取资料|免费领/i
];

export function validateOutreachReply(text) {
  const trimmed = (text || '').trim();
  if (!trimmed) return '推荐回复为空，无法执行评论触达。';
  for (const pattern of FORBIDDEN_REPLY_PATTERNS) {
    if (pattern.test(trimmed)) {
      return `推荐回复命中风控禁用规则（${pattern.source}），已拦截。`;
    }
  }
  return null;
}

export function selectOutreachCandidates(store, {
  allowHighScore = false,
  minScore = 80,
  maxActions = 5,
  cooldownDays = 30,
  channel = 'comment'
} = {}) {
  const candidates = [];
  const skipped = [];

  for (const lead of store.leads) {
    if (lead.status === 'contacted' || lead.status === 'skipped') continue;
    const eligible = lead.status === 'approved' || (allowHighScore && lead.status === 'pending_review' && lead.score >= minScore);
    if (!eligible) continue;

    if (isAuthorOnCooldown(store.leads, lead.author, lead.authorUrl, cooldownDays)) {
      skipped.push({ id: lead.id, author: lead.author, reason: `${cooldownDays} 天内已触达过该作者` });
      continue;
    }

    if (channel === 'comment') {
      const replyErr = validateOutreachReply(lead.recommendedReply);
      if (replyErr) {
        skipped.push({ id: lead.id, author: lead.author, reason: replyErr });
        continue;
      }
    }

    candidates.push(lead);
    if (candidates.length >= maxActions) break;
  }

  return { candidates, skipped };
}

export function buildXhsOutreachScript({
  tasks,
  channel = 'comment',
  delaySecRange = [6, 14],
  spaceName = 'sidecar-xhs-outreach'
}) {
  const [minDelay, maxDelay] = delaySecRange;
  const config = { tasks, channel, minDelay, maxDelay, spaceName, marker: JSON_MARKER };

  return `
const CFG = ${JSON.stringify(config)};
const randDelay = () => CFG.minDelay + Math.random() * Math.max(1, CFG.maxDelay - CFG.minDelay);

async function checkRisk() {
  const info = await pageInfo();
  if (info && info.dialog) return '页面弹出原生对话框';
  const probe = await js(String.raw\`(() => {
    const text = (document.body?.innerText || '').slice(0, 3000);
    const hasCaptcha = /安全验证|滑块|行为验证|请完成验证|操作频繁|访问受限|评论太快/i.test(text);
    const hasLogin = Boolean(document.querySelector('.login-modal, [class*="login-container"]')) && /登录|扫码/i.test(text);
    return { hasCaptcha, hasLogin };
  })()\`);
  if (probe.hasCaptcha) return '触发小红书风控/验证码，立即停机';
  if (probe.hasLogin) return '登录态失效，需人工接管';
  return null;
}

const task = await useOrCreateTaskSpace(CFG.spaceName);
const out = { taskSpaceId: task.id, halted: false, haltReason: null, results: [] };

try {
  for (const item of CFG.tasks) {
    const tab = await openOrReuseTab(item.targetUrl, { wait: true, timeout: 25 });
    await wait(2);

    const risk = await checkRisk();
    if (risk) {
      out.halted = true;
      out.haltReason = risk;
      await handOffTaskSpace(task.id);
      cliLog(CFG.marker + JSON.stringify(out));
      return;
    }

    if (CFG.channel === 'like') {
      await click('.like-wrapper, [class*="like-lottie"], [class*="like"]', { label: 'like target note' });
      out.results.push({ leadId: item.leadId, ok: true, channel: 'like' });
    } else if (CFG.channel === 'comment') {
      await click('#content-textarea, .comment-input, [placeholder*="说点什么"]', { label: 'focus comment box' });
      await wait(0.6);
      await fillInput('#content-textarea, .comment-input, [placeholder*="说点什么"]', item.content);
      await wait(0.8);
      await click('button.submit, .submit, [class*="submit"]', { label: 'submit comment' });
      await wait(1.5);
      const afterRisk = await checkRisk();
      if (afterRisk) {
        out.halted = true;
        out.haltReason = afterRisk;
        await handOffTaskSpace(task.id);
        cliLog(CFG.marker + JSON.stringify(out));
        return;
      }
      out.results.push({ leadId: item.leadId, ok: true, channel: 'comment' });
    }

    if (tab && tab.targetId) await closeTab(tab.targetId);
    await wait(randDelay());
  }

  await completeTaskSpace(task.id, { keep: false });
} catch (err) {
  out.halted = true;
  out.haltReason = err && err.message ? err.message : String(err);
}

cliLog(CFG.marker + JSON.stringify(out));
`;
}

export async function runOutreach({
  confirm = false,
  allowHighScore = false,
  channel = 'comment',
  maxActions,
  bin
} = {}) {
  const scenarios = loadScenarios();
  const defaults = scenarios.autoOutreachDefaults || {};
  const hardMax = Math.min(5, Number.isFinite(maxActions) ? maxActions : (defaults.maxActions || 5));
  const minScore = defaults.minScore || 80;
  const delaySecRange = Array.isArray(defaults.delaySecRange) ? defaults.delaySecRange : [6, 14];
  const cooldownDays = defaults.cooldownDaysPerAuthor || 30;

  const store = loadLeadsStore();
  const { candidates, skipped } = selectOutreachCandidates(store, {
    allowHighScore,
    minScore,
    maxActions: hardMax,
    cooldownDays,
    channel
  });

  const tasks = candidates.map((lead) => ({
    leadId: lead.id,
    targetUrl: lead.postUrl,
    channel,
    content: lead.recommendedReply,
    author: lead.author
  }));

  if (!confirm) {
    return {
      mode: 'dry-run',
      message: '自动触达默认关闭。确认无误后请加 --confirm 执行真实互动。',
      plannedCount: tasks.length,
      tasks,
      skipped
    };
  }

  if (!tasks.length) {
    return { mode: 'executed', contacted: [], skipped, halted: false, haltReason: null };
  }

  const script = buildXhsOutreachScript({ tasks, channel, delaySecRange });
  const egoRes = await runEgoNodejs(script, { bin, timeoutMs: Math.max(120000, tasks.length * 30000) });
  if (egoRes.notFound) {
    throw new Error('未找到 ego-browser 命令，无法执行自动触达。');
  }

  const payload = egoRes.payload || { results: [], halted: egoRes.halted, haltReason: egoRes.haltReason };
  const contacted = [];
  const nowIso = new Date().toISOString();

  for (const res of payload.results || []) {
    if (!res.ok) continue;
    const record = store.leads.find((l) => l.id === res.leadId);
    if (record) {
      record.status = 'contacted';
      record.contactedAt = nowIso;
      contacted.push(record.id);
    }
  }

  if (contacted.length) {
    saveLeadsStore(store);
  }

  return {
    mode: 'executed',
    contacted,
    skipped,
    halted: Boolean(egoRes.halted || payload.halted),
    haltReason: payload.haltReason || egoRes.haltReason || null,
    taskSpaceId: payload.taskSpaceId || null
  };
}
