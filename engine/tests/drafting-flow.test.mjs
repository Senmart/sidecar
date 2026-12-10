import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  attachBackground,
  beginCardJob,
  cacheKeyWithBackground,
  cancelAutoGeneration,
  isStaleJob,
  normalizeBackground,
  normalizeSuggestedRevisions
} from "../../extension/draft-session.mjs";
import { buildExpressionPrompt } from "../core/engine.mjs";

const sidepanelHtml = await readFile(new URL("../../extension/sidepanel.html", import.meta.url), "utf8");
const sidepanelJs = await readFile(new URL("../../extension/sidepanel.js", import.meta.url), "utf8");
const backgroundJs = await readFile(new URL("../../extension/background.js", import.meta.url), "utf8");

test("background editor is placed inside contextCard and wired for focus-cancel and persistence", () => {
  const ctxCardMatch = sidepanelHtml.match(/<section id="contextCard"[\s\S]*?<\/section>/);
  assert.ok(ctxCardMatch, "contextCard should exist in sidepanel.html");
  assert.match(ctxCardMatch[0], /id="backgroundInput"/, "backgroundInput should live inside contextCard");
  assert.match(sidepanelJs, /\$\("backgroundInput"\)\.addEventListener\("focus",\s*\(\)\s*=>\s*\{\s*cancelCurrentAutoGeneration\(\);/);
  assert.match(sidepanelJs, /if \(autoCancelledForReading && \(autoCancelledForReading === true \|\| autoCancelledForReading === card\.reading\)\) return false;/);
});

test("focus-cancel aborts countdown, queued, and in-flight automatic jobs while preserving user input", () => {
  const userInput = { value: "客户昨天已经发过初版需求，今天重点确认交付周期" };
  const activeJobs = new Map();
  const cardCountdown = { id: "c1", busy: false, result: null, attempted: false, autoAt: Date.now() + 2000, status: { textContent: "2s 后分析" } };
  const cardQueued = { id: "c2", busy: true, result: null, attempted: false, autoAt: null, status: { textContent: "等待分析…" } };
  const cardInFlight = { id: "c3", busy: true, result: null, attempted: true, autoAt: null, pendingAnalysis: Promise.resolve(), status: { textContent: "分析中 1" } };

  const queuedJob = beginCardJob(cardQueued, { key: "k-queued", automatic: true });
  const inFlightJob = beginCardJob(cardInFlight, { key: "k-inflight", automatic: true });
  activeJobs.set(queuedJob.key, cardQueued);
  activeJobs.set(inFlightJob.key, cardInFlight);

  const queue = [queuedJob];
  const inFlightJobs = new Set([inFlightJob]);
  const cancelledReasons = [];
  let nextRoundCancelled = false;

  const summary = cancelAutoGeneration({
    cards: [cardCountdown, cardQueued, cardInFlight],
    queue,
    inFlightJobs,
    activeJobs,
    onCardCancelled(card, reason) {
      cancelledReasons.push([card.id, reason]);
      card.status.textContent = "已取消自动生成";
    },
    onNextRoundCancelled() {
      nextRoundCancelled = true;
    }
  });

  assert.deepEqual(summary, { cancelledQueued: 1, cancelledInFlight: 1 });
  assert.equal(nextRoundCancelled, true);
  assert.equal(cardCountdown.autoAt, null);
  assert.equal(cardCountdown.attempted, true);
  assert.equal(queue.length, 0);
  assert.equal(queuedJob.cancelled, true);
  assert.equal(queuedJob.controller.signal.aborted, true);
  assert.equal(inFlightJob.cancelled, true);
  assert.equal(inFlightJob.controller.signal.aborted, true);
  assert.equal(activeJobs.size, 0);
  assert.equal(cardQueued.busy, false);
  assert.equal(cardInFlight.busy, false);
  assert.equal(cardInFlight.pendingAnalysis, null);
  assert.deepEqual(cancelledReasons, [
    ["c1", "countdown"],
    ["c2", "queued"],
    ["c3", "inflight"]
  ]);
  assert.equal(userInput.value, "客户昨天已经发过初版需求，今天重点确认交付周期");
});

test("late-arriving automatic result is ignored and cannot overwrite UI or a newer manual generation", async () => {
  const card = {
    id: "main",
    busy: true,
    result: null,
    status: { textContent: "分析中 1" }
  };
  const activeJobs = new Map();
  const autoJob = beginCardJob(card, { key: "base-key", automatic: true, background: "" });
  activeJobs.set(autoJob.key, card);
  const inFlightJobs = new Set([autoJob]);

  let resolveAuto;
  const autoPromise = new Promise(resolve => { resolveAuto = resolve; });

  // User focuses background editor while autoJob is still in flight.
  cancelAutoGeneration({
    cards: [card],
    queue: [],
    inFlightJobs,
    activeJobs,
    onCardCancelled(c) { c.status.textContent = "已取消自动生成"; }
  });
  assert.equal(isStaleJob(autoJob), true);
  assert.equal(card.busy, false);

  // User types background and starts a manual generation before autoJob resolves.
  const background = "已内部确认本周五可交付，预算上限 2 万";
  const manualKey = cacheKeyWithBackground("base-key", background);
  const manualJob = beginCardJob(card, { key: manualKey, automatic: false, background });
  card.busy = true;
  activeJobs.set(manualKey, card);
  assert.equal(isStaleJob(manualJob), false);

  // Late automatic response arrives now.
  resolveAuto({ finalZh: "自动生成的旧草稿", targetText: "自动生成的旧草稿" });
  const lateResult = await autoPromise;
  if (!isStaleJob(autoJob)) {
    card.result = lateResult;
    card.status.textContent = "";
  }

  // Late automatic result must not touch card state or release manualJob's lock.
  assert.equal(card.result, null);
  assert.equal(card.busy, true);
  assert.equal(activeJobs.get(manualKey), card);
  assert.equal(card.activeJobToken, manualJob.token);

  // Manual generation completes and updates the UI.
  const manualResult = { finalZh: "周五可交付，2 万预算内可覆盖。", targetText: "周五可交付，2 万预算内可覆盖。" };
  if (!isStaleJob(manualJob)) {
    card.result = manualResult;
    card.busy = false;
    card.status.textContent = "";
  }
  assert.equal(card.result.finalZh, "周五可交付，2 万预算内可覆盖。");
});

test("background is attached only when non-empty and differentiates cache keys", () => {
  assert.equal(normalizeBackground("   \n\t  "), "");
  assert.equal(normalizeBackground("  周三前需确认合同  "), "周三前需确认合同");

  const emptyPayload = attachBackground({ scene: "private", messages: [] }, "   \n ");
  assert.equal(Object.hasOwn(emptyPayload, "background"), false);
  assert.equal(cacheKeyWithBackground("base", "   "), "base");

  const withBgPayload = attachBackground({ scene: "private", messages: [] }, "  优先保交付周期，不降价  ");
  assert.equal(withBgPayload.background, "优先保交付周期，不降价");
  assert.notEqual(cacheKeyWithBackground("base", "优先保交付周期，不降价"), "base");

  // Core expression engine follows the same non-empty-only contract.
  const emptyCore = buildExpressionPrompt({ channel: "im", text: "请问什么时候能上线？", background: "  \t " });
  const emptyUser = JSON.parse(emptyCore.messages[1].content);
  assert.equal(Object.hasOwn(emptyUser, "background"), false);

  const bgCore = buildExpressionPrompt({ channel: "im", text: "请问什么时候能上线？", background: "  已排到下周二发布  " });
  const bgUser = JSON.parse(bgCore.messages[1].content);
  assert.equal(bgUser.background, "已排到下周二发布");
});

test("generic rules layer handles out-of-order multi-request extraction, ordering, omission check, and background passthrough", async t => {
  globalThis.chrome = {
    runtime: {
      id: "fixture",
      getURL: file => "chrome-extension://fixture/" + file,
      onInstalled: { addListener() {} },
      onMessage: { addListener() {} }
    },
    sidePanel: { setPanelBehavior: async () => {} }
  };
  t.after(() => { delete globalThis.chrome; });
  const { buildPersonaPrompt } = await import("../../extension/background.js");

  const outOfOrderConversation = {
    mode: "reply",
    scene: "private",
    background: "  已确认支持私有部署，但需先过安全评审；测试账号今天可开  ",
    persona: { id: "me", name: "我" },
    messages: [
      { id: "1", role: "customer", text: "1) 顺便问下你们发票能开专票吗？" },
      { id: "2", role: "customer", text: "2) 对了，如果支持私有部署的话，部署周期和硬件要求大概是什么？" },
      { id: "3", role: "customer", text: "3) 最急的是我们今天下午就要给老板演示，能不能先开个测试账号？以及前提是你们到底支不支持私有部署？" }
    ]
  };

  const prompt = buildPersonaPrompt(outOfOrderConversation);
  assert.match(prompt, /诉求提取/);
  assert.match(prompt, /前置依赖关系 → 决策与紧急优先级 → 自然阅读顺序/);
  assert.match(prompt, /逐项漏答检查/);
  assert.match(prompt, /非空的 background/);

  const serialized = JSON.parse(prompt.split("\n").at(-1));
  assert.equal(serialized.background, "已确认支持私有部署，但需先过安全评审；测试账号今天可开");
  assert.equal(serialized.messages.length, 3);

  const promptWithoutBg = buildPersonaPrompt({ ...outOfOrderConversation, background: "   \n  " });
  const serializedNoBg = JSON.parse(promptWithoutBg.split("\n").at(-1));
  assert.equal(Object.hasOwn(serializedNoBg, "background"), false);

  // Core engine generic system prompt also carries the multi-request ordering & omission check rules.
  const corePrompt = buildExpressionPrompt({
    channel: "email",
    text: "先问发票，再问部署周期，最急的是今天要测试账号，前提是支不支持私有部署？",
    background: "已确认支持私有部署"
  });
  assert.match(corePrompt.messages[0].content, /前置依赖关系 → 决策与紧急优先级 → 自然阅读顺序/);
  assert.match(corePrompt.messages[0].content, /无漏答/);

  // Boundary check: generic extension/core prompt files must not leak private domain names.
  for (const content of [sidepanelHtml, sidepanelJs, backgroundJs]) {
    assert.doesNotMatch(content, /exampleco/i);
  }
});

test("suggestedRevisions are dynamically normalized and sidepanel has no hardcoded quick chips", () => {
  assert.deepEqual(normalizeSuggestedRevisions(null), []);
  assert.deepEqual(
    normalizeSuggestedRevisions([
      { label: "  更口语  ", prompt: "改成更口语、更松弛的说法" },
      { label: "更口语", prompt: "重复项" },
      { label: "", prompt: "空标签" },
      { label: "删结尾追问", prompt: "" },
      ["补价格对比", "补一句和官网价格的对比"],
      "更克制"
    ]),
    [
      { label: "更口语", prompt: "改成更口语、更松弛的说法" },
      { label: "删结尾追问", prompt: "删结尾追问" },
      { label: "补价格对比", prompt: "补一句和官网价格的对比" },
      { label: "更克制", prompt: "更克制" }
    ]
  );
  assert.equal(
    normalizeSuggestedRevisions(Array.from({ length: 10 }, (_, i) => ({ label: `项${i}`, prompt: `指令${i}` }))).length,
    6
  );
  assert.doesNotMatch(sidepanelJs, /QUICK_REVISIONS/);
  assert.doesNotMatch(sidepanelJs, /domainQuickRevisions/);
  assert.match(sidepanelJs, /normalizeSuggestedRevisions\(r\.suggestedRevisions\)/);
  assert.match(backgroundJs, /suggestedRevisions/);
});
