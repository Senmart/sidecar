import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {flushEvents, observeOutgoing, queueEvent} from "../../extension/feedback.mjs";

function installChromeMock() {
  const stored = {};
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {request: async (_name, callback) => callback()}
  });
  globalThis.chrome = {
    runtime: {
      id: "fixture",
      getURL: file => "chrome-extension://fixture/" + file,
      onInstalled: {addListener() {}},
      onMessage: {addListener() {}}
    },
    sidePanel: {setPanelBehavior: async () => {}},
    storage: {local: {
      set: async changes => Object.assign(stored, structuredClone(changes)),
      getKeys: async () => Object.keys(stored),
      get: async keys => Object.fromEntries(keys.map(key => [key, stored[key]])),
      remove: async key => { delete stored[key]; }
    }}
  };
  return stored;
}

test("observeOutgoing captures manually edited staff replies and flushEvents returns prefsVersion", async t => {
  const stored = installChromeMock();
  t.after(() => { delete navigator.locks; delete globalThis.chrome; });

  const intent = {
    id: "evt-intent-1",
    at: new Date().toISOString(),
    kind: "copied",
    scene: "sales",
    domain: "acme",
    persona: "me",
    thread: "thread-1",
    afterId: 10,
    traceId: "tr-edit",
    versionId: "v-1",
    part: {index: 0, target: "统一包年付费，暂无按量。"},
    draft: {finalZh: "统一包年付费，暂无按量。", targetText: "统一包年付费，暂无按量。"}
  };
  await queueEvent(intent, intent);

  await observeOutgoing("thread-1", [
    {id: 10, role: "customer", text: "怎么计费？"},
    {id: 11, role: "staff", text: "支持按量付费，直接用就行。"}
  ]);

  const sentEvents = [];
  const meta = await flushEvents(async (endpoint, event) => {
    assert.equal(endpoint, "record");
    sentEvents.push(event);
    return {ok: true, prefsVersion: "abc12345", pendingPatchCount: 1};
  });

  assert.equal(meta?.prefsVersion, "abc12345");
  assert.equal(meta?.pendingPatchCount, 1);

  const observed = sentEvents.find(e => e.kind === "sent_observed");
  assert.ok(observed);
  assert.equal(observed.manuallyEdited, true);
  assert.equal(observed.sentText, "支持按量付费，直接用就行。");
  assert.equal(observed.draft.finalZh, "统一包年付费，暂无按量。");

  // Outcome watcher stays queued until the customer responds in the same thread.
  const outcomeKeys = Object.keys(stored).filter(k => k.startsWith("sidecar-outcome:"));
  assert.equal(outcomeKeys.length, 1);

  await observeOutgoing("thread-1", [
    {id: 10, role: "customer", text: "怎么计费？"},
    {id: 11, role: "staff", text: "支持按量付费，直接用就行。", received_at: "2026-12-10T08:00:00.000Z"},
    {id: 12, role: "customer", text: "那太好了，注册链接发我试一下。", received_at: "2026-12-10T08:02:30.000Z"}
  ]);

  const outcomeEvents = [];
  await flushEvents(async (endpoint, event) => {
    assert.equal(endpoint, "record");
    outcomeEvents.push(event);
    return {ok: true};
  });
  const pendingKeys = Object.keys(stored).filter(k => !k.startsWith("sidecar-seen-staff:"));
  assert.equal(pendingKeys.length, 0);
  const outcome = outcomeEvents.find(e => e.kind === "outcome_observed");
  assert.ok(outcome);
  assert.equal(outcome.outgoingId, 11);
  assert.equal(outcome.replyMessageId, 12);
  assert.equal(outcome.customerReplyText, "那太好了，注册链接发我试一下。");
  assert.equal(outcome.sentText, "支持按量付费，直接用就行。");
});

test("observeOutgoing captures brand-new unassisted staff sends without spamming history", async t => {
  installChromeMock();
  t.after(() => { delete navigator.locks; delete globalThis.chrome; });

  const thread = "thread-unassisted-1";
  const first = await observeOutgoing(thread, [
    {id: 1, role: "customer", text: "你好"},
    {id: 2, role: "staff", text: "历史上我发过的老消息"}
  ], {persona: "rational", channel: "im", domain: "general"});
  assert.equal(first.length, 0);

  const second = await observeOutgoing(thread, [
    {id: 1, role: "customer", text: "你好"},
    {id: 2, role: "staff", text: "历史上我发过的老消息"},
    {id: 3, role: "customer", text: "你们支持按量付费吗？"},
    {id: 4, role: "staff", text: "支持，按实际消耗计费，没有最低消费。"}
  ], {persona: "rational", channel: "im", domain: "general"});
  assert.equal(second.length, 1);
  assert.equal(second[0].kind, "sent_observed");
  assert.equal(second[0].unassisted, true);
  assert.equal(second[0].manuallyEdited, false);
  assert.equal(second[0].sentText, "支持，按实际消耗计费，没有最低消费。");
  assert.equal(second[0].sourceText, "你们支持按量付费吗？");
});

test("remote-rsi voice prefs, style samples, and bootstrap persona roundtrip", async () => {
  const {
    addRemoteStyleSample,
    mergeRemoteVoiceRule,
    normalizeBootstrappedPersona,
    readRemoteVoicePrefs,
    retrieveRemoteStyleSamples,
    writeRemoteVoiceSlot
  } = await import("../../extension/remote-rsi.mjs");
  const data = new Map();
  const storage = {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) if (data.has(k)) out[k] = structuredClone(data.get(k));
      return out;
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj || {})) data.set(k, structuredClone(v));
    }
  };
  const r1 = await mergeRemoteVoiceRule(storage, "rational", "少用书面语和客套开场");
  assert.match(r1.voicePrefs, /- 少用书面语和客套开场/);
  assert.ok(r1.prefsVersion);
  const r2 = await mergeRemoteVoiceRule(storage, "rational", "- 少用书面语和客套开场");
  assert.equal(r2.voicePrefs.split("\n").length, 1);

  const many = Array.from({length: 20}, (_, i) => `- 规则 ${i + 1}`).join("\n");
  const written = await writeRemoteVoiceSlot(storage, "rational", many);
  assert.equal(written.voicePrefs.split("\n").length, 15);
  const readBack = await readRemoteVoicePrefs(storage, "rational");
  assert.equal(readBack.voicePrefs, written.voicePrefs);

  await addRemoteStyleSample(storage, {
    personaId: "rational", channel: "im",
    context: "请问 API 按量计费怎么算？",
    reply: "按实际 token 消耗计费，先拿测试额度跑几条最直观。",
    source: "unassisted"
  });
  await addRemoteStyleSample(storage, {
    personaId: "rational", channel: "im",
    context: "重复上下文",
    reply: "按实际 token 消耗计费，先拿测试额度跑几条最直观。",
    source: "unassisted"
  });
  await addRemoteStyleSample(storage, {
    personaId: "rational", channel: "comment",
    context: "今天天气真好",
    reply: "确实适合出去散步。",
    source: "bootstrap"
  });
  const matched = await retrieveRemoteStyleSamples(storage, {
    personaId: "rational", channel: "im", query: "API 计费和测试额度怎么用", limit: 2
  });
  assert.equal(matched.length, 2);
  assert.match(matched[0].reply, /按实际 token 消耗计费/);

  const persona = normalizeBootstrappedPersona({
    tagline: "直给务实",
    profile: "短句直奔主题，不绕弯。",
    attention: "先看核心卡点。",
    threshold: "有实质问题才出手。",
    contextShift: "公域更短，私聊更稳。",
    samples: ["先拆成两步看清楚。"],
    antiPatterns: ["亲亲", "太棒了！"]
  }, {id: "rational", color: "#3b82f6"});
  assert.equal(persona.id, "rational");
  assert.equal(persona.role, "self");
  assert.equal(persona.name, "我的分身·直给务实");
});

test("background.js prompt enforces conflict priority, shell-vs-core boundary, and lessonRoute", () => {
  const src = readFileSync(new URL("../../extension/background.js", import.meta.url), "utf8");
  assert.match(src, /优先级裁决/);
  assert.match(src, /分身外壳/);
  assert.match(src, /经纪人/);
  assert.match(src, /domainPrefs/);
  assert.match(src, /voicePrefs/);
  assert.match(src, /lessonRoute/);
  assert.match(src, /source_patch/);
});
