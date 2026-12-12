import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildExpressionPrompt, generateExpression } from '../core/engine.mjs';
import { ingestStyleText, isNoiseMessage, parseRawStyleInput } from '../core/ingest.mjs';
import { findContactNode, initMemoryStore, matchLorebookEntries, selectStyleSamples } from '../core/memory.mjs';
import { detectAiTells, postprocessReply, splitImBubbles, stripMarkdown } from '../core/postprocess.mjs';
import { detectHardStop } from './ego-client.mjs';
import { isAuthorOnCooldown, loadPersonas, loadScenarios, getTargetProfile } from './store.mjs';
import { buildSearchCollectScript } from './xhs-lead-finder.mjs';
import { selectOutreachCandidates, validateOutreachReply } from './xhs-outreach.mjs';

test('ego-client detects risk and handoff signals', () => {
  assert.ok(detectHardStop('Error: user is controlling this task space'));
  assert.ok(detectHardStop('触发滑块验证，请拖动滑块'));
  assert.equal(detectHardStop('正常采集完成 12 条'), null);
});

test('scenarios loader resolves target profiles', () => {
  const scenarios = loadScenarios();
  const defaultProfile = getTargetProfile(scenarios);
  assert.equal(defaultProfile.id, 'xhs-young-peer');
  const leadProfile = getTargetProfile(scenarios, 'xhs-lead');
  assert.equal(leadProfile.id, 'xhs-lead');
  const partnerProfile = getTargetProfile(scenarios, 'xhs-partner');
  assert.equal(partnerProfile.id, 'xhs-partner');
});

test('buildSearchCollectScript embeds task space, handoff, and visitedUrls', () => {
  const script = buildSearchCollectScript({
    keyword: '一人公司 AI',
    searchUrl: 'https://example.com/search?q=test',
    spaceName: 'sidecar-xhs-partner',
    maxItems: 5,
    visitedUrls: ['https://example.com/explore/abc123']
  });
  assert.match(script, /useOrCreateTaskSpace/);
  assert.match(script, /handOffTaskSpace/);
  assert.match(script, /completeTaskSpace/);
  assert.match(script, /abc123/);
});

test('outreach guardrails enforce cooldown, forbidden reply patterns, and maxActions cap', () => {
  assert.ok(validateOutreachReply('加我微信详聊'));
  assert.ok(validateOutreachReply('点这个链接 https://example.com'));
  assert.equal(validateOutreachReply('刚看到你拆的这个细节挺有启发，想问下实际跑下来稳定吗？'), null);

  const recentIso = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
  const store = {
    leads: [
      { id: '1', status: 'contacted', author: 'Alice', authorUrl: '', contactedAt: recentIso, score: 90, recommendedReply: 'hi' },
      { id: '2', status: 'approved', author: 'Alice', authorUrl: '', contactedAt: null, score: 92, recommendedReply: '这条细节很有启发' },
      { id: '3', status: 'approved', author: 'Bob', authorUrl: '', contactedAt: null, score: 88, recommendedReply: '这条细节很有启发' }
    ]
  };
  assert.equal(isAuthorOnCooldown(store.leads, 'Alice', '', 30), true);
  const { candidates, skipped } = selectOutreachCandidates(store, { maxActions: 5, cooldownDays: 30, channel: 'comment' });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].id, '3');
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].id, '2');
});

test('a high score alone cannot select a pending reply or mark it as contacted', () => {
  const pending = {
    id: 'draft', author: 'Reader', status: 'pending_review', score: 100,
    recommendedReply: '你是怎么做这次比较的？'
  };
  const store = { leads: [pending] };
  assert.deepEqual(selectOutreachCandidates(store).candidates, []);
  const preview = selectOutreachCandidates(store, { allowHighScore: true });
  assert.deepEqual(preview.candidates.map(item => item.id), ['draft']);
  assert.equal(pending.status, 'pending_review');
  assert.equal(pending.contactedAt, undefined);
});

test('core ingest filters WeChat noise and deduplicates clean samples', () => {
  assert.equal(isNoiseMessage('嗯'), true);
  assert.equal(isNoiseMessage('[图片]'), true);
  assert.equal(isNoiseMessage('https://example.com/a'), true);
  assert.equal(isNoiseMessage('这个点确实关键，你跑下来转化率怎么样？'), false);

  const tmpDir = mkdtempSync(join(tmpdir(), 'sidecar-core-test-'));
  try {
    const { paths } = initMemoryStore({ baseDir: tmpDir });
    const raw = [
      '好的',
      '[表情]',
      '客户问报价太高 => 我们把交付周期拆开看，首期只收验证成本。',
      '这个视角挺实在的，你当时怎么筛出第一批种子用户的？',
      '这个视角挺实在的，你当时怎么筛出第一批种子用户的？'
    ].join('\n');
    const parsed = parseRawStyleInput(raw, { channel: 'comment' });
    assert.equal(parsed.candidates.length, 3);
    assert.equal(parsed.skippedNoise, 2);

    const res = ingestStyleText({ rawText: raw, channel: 'comment', filePath: paths.styleCorpusPath });
    assert.equal(res.added, 2);
    assert.equal(res.skippedNoise, 2);
    assert.equal(res.skippedDuplicate, 1);
    assert.equal(res.total, 2);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('core memory matches lorebook keywords, style samples, and contact nodes', () => {
  const entries = [
    { id: 'lb-1', title: '跨境电商', keywords: ['出海', 'Acme'], channels: ['comment', 'email'], content: '看重现金流与交付确定性。', priority: 2 },
    { id: 'lb-2', title: '作息', keywords: ['熬夜'], channels: ['im'], content: '23 点前关灯。', priority: 1 }
  ];
  const matched = matchLorebookEntries(entries, { text: '最近在看独立站出海项目', channel: 'comment' });
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 'lb-1');

  const samples = [
    { id: 's1', channel: 'email', context: '报价', reply: '方案和报价我整理好了，你看下第一期范围。' },
    { id: 's2', channel: 'comment', context: '出海独立站', reply: '独立站冷启动最怕一开始铺太重，先拿小闭环测。' },
    { id: 's3', channel: 'im', context: '吃饭', reply: '晚上七点半那家面馆见，我先占座。' }
  ];
  const picked = selectStyleSamples(samples, { text: '独立站冷启动怎么测', channel: 'comment', limit: 2 });
  assert.equal(picked[0].id, 's2');

  const contact = findContactNode(
    [{ id: 'c1', name: '林总', aliases: ['Lin'], relationship: '客户', background: '跨境品牌' }],
    'lin'
  );
  assert.equal(contact.id, 'c1');
});

test('core postprocess strips markdown, detects AI tells, and splits IM bubbles', () => {
  assert.equal(stripMarkdown('**核心结论**\n- 第一点\n`code`'), '核心结论\n第一点\ncode');
  assert.deepEqual(detectAiTells('总而言之，希望这对你有帮助。'), ['总而言之', '希望这对你有帮助']);

  const imRes = postprocessReply('**先说结论**。这个方案本周就能落地。你那边什么时候方便过一遍细节？', { channel: 'im' });
  assert.equal(imRes.strippedMarkdown, true);
  assert.equal(imRes.bubbles.length, 3);

  const commentRes = postprocessReply('总而言之，这个方向很有潜力。', { channel: 'comment' });
  assert.ok(commentRes.warnings.some((w) => w.includes('总而言之')));
});

test('core engine builds channel-aware dry-run prompt with memory injection', async () => {
  const personas = loadPersonas();
  const memory = {
    styleCorpus: {
      antiPatterns: ['总而言之'],
      samples: [{ id: 's1', channel: 'email', context: '跟进', reply: '收到，明天下午三点前把更新版发你。' }]
    },
    lorebook: {
      entries: [{ id: 'lb-1', title: '交付边界', keywords: ['报价', '排期'], channels: ['email'], content: '只承诺明确可验收的阶段交付。', priority: 5 }]
    },
    contacts: {
      contacts: [{ id: 'c1', name: '张经理', aliases: ['Zhang'], relationship: '潜在客户', background: '欧洲渠道商', recentSummary: '上周发了初版方案' }]
    }
  };

  const bundle = buildExpressionPrompt({
    channel: 'email',
    text: '你好，上次方案里的报价和排期能再确认下吗？',
    contactQuery: 'Zhang',
    personas,
    memory
  });
  assert.equal(bundle.mode, 'private_session');
  assert.deepEqual(bundle.metadata.matchedLorebookIds, ['lb-1']);
  assert.deepEqual(bundle.metadata.selectedSampleIds, ['s1']);
  assert.equal(bundle.metadata.contactId, 'c1');

  const dryRes = await generateExpression({
    channel: 'email',
    text: '你好，上次方案里的报价和排期能再确认下吗？',
    contactQuery: 'Zhang',
    personas,
    memory,
    dryRun: true
  });
  assert.equal(dryRes.ok, true);
  assert.equal(dryRes.dryRun, true);
  assert.equal(dryRes.messages.length, 2);
});
