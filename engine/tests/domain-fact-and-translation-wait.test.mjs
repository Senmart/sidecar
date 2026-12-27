import test from "node:test";
import assert from "node:assert/strict";
import { formatMemoryReceipt, needsPageTranslationWait } from "../../extension/draft-session.mjs";

test("needsPageTranslationWait waits only for untranslated foreign chat auto-runs within budget", () => {
  assert.equal(needsPageTranslationWait({
    automatic: true,
    isChat: true,
    text: "Из РФ работает напрямую?",
    zh: "",
    waitedMs: 0,
    maxWaitMs: 6000
  }), true);

  assert.equal(needsPageTranslationWait({
    automatic: true,
    hasThread: true,
    text: "API は使えますか？",
    zh: "",
    waitedMs: 1200,
    maxWaitMs: 6000
  }), true);

  assert.equal(needsPageTranslationWait({
    automatic: true,
    isChat: true,
    text: "Check https://example.com/pricing does Canvas cost extra?",
    zh: "",
    waitedMs: 500
  }), true);

  assert.equal(needsPageTranslationWait({
    automatic: true,
    isChat: true,
    text: "https://example.com/models",
    zh: ""
  }), false);

  assert.equal(needsPageTranslationWait({
    automatic: true,
    isChat: true,
    text: "ok!",
    zh: ""
  }), false);

  assert.equal(needsPageTranslationWait({
    automatic: true,
    isChat: true,
    text: "API 怎么收费？",
    zh: ""
  }), false);

  assert.equal(needsPageTranslationWait({
    automatic: true,
    isChat: true,
    text: "Из РФ работает напрямую?",
    zh: "从俄罗斯能直连吗？",
    waitedMs: 0
  }), false);

  assert.equal(needsPageTranslationWait({
    automatic: true,
    isChat: true,
    text: "Из РФ работает напрямую?",
    zh: "",
    waitedMs: 6000,
    maxWaitMs: 6000
  }), false);

  assert.equal(needsPageTranslationWait({
    automatic: false,
    isChat: true,
    text: "Из РФ работает напрямую?",
    zh: ""
  }), false);

  assert.equal(needsPageTranslationWait({
    automatic: true,
    isChat: false,
    hasThread: false,
    text: "This is a public English blog post.",
    zh: ""
  }), false);
});

test("formatMemoryReceipt formats explicit save, dedupes domain_fact, and reports background queue", () => {
  assert.equal(
    formatMemoryReceipt({ explicit: { status: "saved" } }),
    "已记住业务事实，下句生效"
  );
  assert.equal(
    formatMemoryReceipt({ explicit: { status: "exists" } }),
    "这条业务事实之前已记过"
  );
  assert.equal(
    formatMemoryReceipt({ explicit: { status: "no_domain" } }),
    "当前未匹配业务资料，未写入事实"
  );
  assert.equal(
    formatMemoryReceipt({ explicit: { status: "error" } }),
    "业务事实保存失败，请检查本机伴侣"
  );
  assert.equal(
    formatMemoryReceipt({
      explicit: { status: "saved" },
      savedMemory: { route: "domain_fact", inserted: false }
    }),
    "已记住业务事实，下句生效"
  );
  assert.equal(
    formatMemoryReceipt({
      explicit: { status: "saved" },
      savedMemory: { route: "voice", inserted: true }
    }),
    "已记住业务事实，下句生效 · 已记住你的语气，下句生效"
  );
  assert.equal(
    formatMemoryReceipt({ consolidationQueued: true }),
    "已记录，后台整理中"
  );
  assert.equal(
    formatMemoryReceipt({ explicit: { status: "saved" }, historyPending: true }),
    "已记住业务事实，下句生效 · 修改记录待同步"
  );
});
