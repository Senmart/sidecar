import assert from 'node:assert/strict';
import test from 'node:test';
import { detectHardStop } from './ego-client.mjs';
import { isAuthorOnCooldown, loadScenarios, getTargetProfile } from './store.mjs';
import { buildSearchCollectScript } from './xhs-lead-finder.mjs';
import { selectOutreachCandidates, validateOutreachReply } from './xhs-outreach.mjs';

test('ego-client detects risk and handoff signals', () => {
  assert.ok(detectHardStop('Error: user is controlling this task space'));
  assert.ok(detectHardStop('触发滑块验证，请拖动滑块'));
  assert.equal(detectHardStop('正常采集完成 12 条'), null);
});

test('scenarios loader resolves target profiles', () => {
  const scenarios = loadScenarios();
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
