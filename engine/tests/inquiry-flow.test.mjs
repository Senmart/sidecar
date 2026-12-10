import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {cacheKeyWithBackground, mergeInquiryAnswerIntoBackground} from "../../extension/draft-session.mjs";
import {snapshot} from "../../extension/feedback.mjs";

test("mergeInquiryAnswerIntoBackground formats inquiry questions and answer cleanly", () => {
  const merged = mergeInquiryAnswerIntoBackground(
    "",
    {reasonZh: "缺少折扣权限", questions: ["这单能给几折？", "是否需要拉技术群？"], handoffZh: ""},
    "老客户给 9 折，不用拉群"
  );
  assert.equal(merged, "针对问询（这单能给几折？；是否需要拉技术群？）补充：老客户给 9 折，不用拉群");

  const appended = mergeInquiryAnswerIntoBackground("客户来自俄罗斯", {questions: []}, "支持卢布卡");
  assert.equal(appended, "客户来自俄罗斯\n补充确认：支持卢布卡");
});

test("cacheKeyWithBackground differentiates forceReply from normal inquiry cache key", () => {
  const normalKey = cacheKeyWithBackground("base-key", "");
  const forceKey = cacheKeyWithBackground("base-key", "", true);
  assert.notEqual(normalKey, forceKey);
  assert.match(forceKey, /forceReply/);
});

test("feedback snapshot preserves responseMode and inquiry metadata", () => {
  const snap = snapshot({
    incomingPointCount: 1,
    incomingZh: "自定义企业合同怎么签？",
    thoughtZh: "话术里没有非标合同条款",
    actionZh: "先向用户确认或转交商务",
    draftZh: "",
    finalZh: "",
    targetText: "",
    languageZh: "中文",
    responseMode: "inquiry",
    inquiry: {
      reasonZh: "话术库缺少非标合同条款",
      questions: ["是否有标准企业合同模板？"],
      handoffZh: "建议转交商务同事跟进合同"
    }
  });
  assert.equal(snap.responseMode, "inquiry");
  assert.equal(snap.inquiry.handoffZh, "建议转交商务同事跟进合同");
  assert.deepEqual(snap.inquiry.questions, ["是否有标准企业合同模板？"]);
});

test("background.js buildPersonaPrompt enforces inquiry mode and forceReply override", async t => {
  globalThis.chrome = {
    runtime: {id: "fixture", getURL: f => "chrome-extension://fixture/" + f, onInstalled: {addListener() {}}, onMessage: {addListener() {}}},
    sidePanel: {setPanelBehavior: async () => {}}
  };
  t.after(() => { delete globalThis.chrome; });
  const {buildPersonaPrompt} = await import("../../extension/background.js");

  const normalPrompt = buildPersonaPrompt({
    mode: "reply",
    messages: [{role: "customer", text: "Can we sign a custom DPA?"}],
    persona: {id: "me", name: "我", profile: "直白"}
  });
  assert.match(normalPrompt, /responseMode/);
  assert.match(normalPrompt, /inquiry/);
  assert.match(normalPrompt, /handoffZh/);

  const forcedPrompt = buildPersonaPrompt({
    mode: "reply",
    forceReply: true,
    messages: [{role: "customer", text: "Can we sign a custom DPA?"}],
    persona: {id: "me", name: "我", profile: "直白"}
  });
  assert.match(forcedPrompt, /禁止返回 inquiry/);
});

test("sidepanel.js wires inquiry card rendering and RSI feedback events", () => {
  const src = readFileSync(new URL("../../extension/sidepanel.js", import.meta.url), "utf8");
  assert.match(src, /function normalizeInquiry\(/);
  assert.match(src, /inquiry-zone/);
  assert.match(src, /inquiry_answered/);
  assert.match(src, /inquiry_overridden/);
  assert.match(src, /handoff_accepted/);
  assert.match(src, /force_reply/);
  assert.match(src, /mergeInquiryAnswerIntoBackground/);
});
