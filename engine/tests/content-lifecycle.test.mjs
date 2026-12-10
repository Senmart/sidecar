import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../../extension/content.js", import.meta.url), "utf8");

async function openDesk() {
  const timers = new Set();
  const messages = [];
  let observer;
  let revision = 0;
  const runtime = {
    id: "test-extension",
    onMessage: { addListener() {} },
    sendMessage(message) {
      messages.push(message);
      return Promise.resolve();
    }
  };
  vm.runInNewContext(source, {
    chrome: { runtime, storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } } },
    sidecarSites: {
      conversation: () => ({ read: () => ({ threadKey: "fixture", hash: String(++revision) }) }),
      web: () => null
    },
    location: {pathname:"/chat/test"},
    document: { body: {}, addEventListener() {}, removeEventListener() {}, querySelectorAll: () => [] },
    MutationObserver: class {
      constructor(callback) { this.notify = callback; }
      observe() { observer = this; }
      disconnect() { observer = null; }
    },
    setTimeout(callback) { timers.add(callback); return callback; },
    clearTimeout(callback) { timers.delete(callback); }
  });
  await new Promise(resolve => setImmediate(resolve));
  return {
    runtime, messages,
    get observing() { return Boolean(observer); },
    async scan() {
      observer?.notify();
      for (const callback of [...timers]) {
        timers.delete(callback);
        callback();
      }
      await new Promise(resolve => setImmediate(resolve));
    }
  };
}

for (const failure of ["missing runtime id", "synchronous invalidation", "rejected invalidation"]) {
  test(failure, async () => {
    const page = await openDesk();
    await page.scan();
    assert.equal(page.messages[0].type, "CONTEXT_DETECTED");
    assert.equal(page.messages[0].payload.triggerSource, "page");
    const error = new Error("Extension context invalidated.");
    if (failure === "missing runtime id") delete page.runtime.id;
    if (failure === "synchronous invalidation") page.runtime.sendMessage = () => { throw error; };
    if (failure === "rejected invalidation") page.runtime.sendMessage = () => Promise.reject(error);
    await page.scan();
    assert.equal(page.observing, false);
    await page.scan();
    assert.equal(page.messages.length, 1);
  });
}

test("a temporary missing receiver keeps the next scan active", async () => {
  const page = await openDesk();
  const send = page.runtime.sendMessage;
  page.runtime.sendMessage = () => Promise.reject(new Error("Receiving end does not exist."));
  await page.scan();
  page.runtime.sendMessage = send;
  await page.scan();
  assert.equal(page.messages.length, 1);
  assert.equal(page.observing, true);
});
