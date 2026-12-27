import assert from "node:assert/strict";
import test from "node:test";
import {flushEvents} from "../../extension/feedback.mjs";

test("remote advisor output and failed attempts survive offline until the companion accepts them", async t => {
  let onMessage;
  const stored = {};
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
    model: "fixture-model",
    choices: [{message: {content: JSON.stringify({
      perspectiveReactions: [{id:"advisor", wouldReplyZh:"先核对范围。"}]
    })}}],
    usage: {prompt_tokens: 12, completion_tokens: 4}
  })));
  Object.defineProperty(navigator, "locks", {configurable:true, value:{request: async (_name, callback) => callback()}});
  globalThis.chrome = {
    runtime: {
      id: "fixture",
      getURL: file => "chrome-extension://fixture/" + file,
      onInstalled: {addListener() {}},
      onMessage: {addListener: listener => { onMessage = listener; }}
    },
    sidePanel: {setPanelBehavior: async () => {}},
    storage: {local: {
      set: async changes => Object.assign(stored, structuredClone(changes)),
      getKeys: async () => Object.keys(stored),
      get: async keys => Object.fromEntries(keys.map(key => [key, stored[key]])),
      remove: async key => { delete stored[key]; }
    }}
  };
  t.after(() => { delete navigator.locks; delete globalThis.chrome; });
  await import("../../extension/background.js");
  const send = (conversation = {task:"perspectives", text:'apiKey="request-secret"'}) => new Promise(resolve => {
    const sender = {id:"fixture", url:chrome.runtime.getURL("sidepanel.html")};
    const payload = {
      conversation,
      settings: {remoteToken:"header-secret"}
    };
    assert.ok(onMessage({type:"REMOTE_ANALYZE", payload}, sender, resolve));
  });

  assert.equal((await send()).ok, true);
  t.mock.method(globalThis, "fetch", async () => new Response("", {status:503}));
  assert.equal((await send()).ok, false);
  assert.equal(Object.keys(stored).length, 4);
  assert.doesNotMatch(JSON.stringify(stored), /request-secret|header-secret/);

  const sent = [];
  await flushEvents(async () => { throw new Error("offline"); });
  assert.equal(Object.keys(stored).length, 4);
  await flushEvents(async (endpoint, event) => {
    assert.equal(endpoint, "model-call");
    sent.push(event);
  });
  assert.deepEqual(Object.keys(stored), []);
  const succeeded = sent.find(event => event.status === "succeeded");
  assert.equal(succeeded.response.perspectiveReactions[0].wouldReplyZh, "先核对范围。");
  assert.equal(succeeded.usage.prompt_tokens, 12);
  assert.equal(succeeded.model, "fixture-model");
  assert.equal(sent.find(event => event.status === "failed").httpStatus, 503);
  assert.equal(sent.filter(event => event.status === "started").length, 2);

  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const [{content}] = JSON.parse(options.body).messages;
    assert.match(content, /直接使用输入的页面译文 incomingZh，输出省略该字段/);
    return new Response(JSON.stringify({
      choices: [{message: {content: JSON.stringify({incomingPointCount: 1})}}]
    }));
  });
  const reply = await send({incomingZh: "页面提供的来信译文"});
  assert.equal(reply.ok, true);
  assert.equal(reply.data.incomingZh, "页面提供的来信译文");
});
