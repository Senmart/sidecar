import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import vm from "node:vm";
import {cacheKeyWithBackground} from "../../extension/draft-session.mjs";
import {readResult, resultKey, resultUrl, writeResult} from "../../extension/result-cache.mjs";

const source = readFileSync(new URL("../../extension/sidepanel.js", import.meta.url), "utf8");
function panelFunction(name) {
  return source.match(new RegExp("(?:async )?function " + name + "\\([\\s\\S]*?\\n}"))[0];
}

test("reopening restores the matching draft before auto analysis, including exact legacy entries", async () => {
  const values = {};
  const local = {get:async key => ({[key]:values[key]}), set:async entry => Object.assign(values, entry)};
  let background = "first note";
  let generated = 0;
  let rendered = 0;
  let current;
  const env = vm.createContext({
    resultUrl, resultKey, readResult, cacheKeyWithBackground, chrome:{storage:{local}},
    styleRuleRevision:0, serverPrefsVersion:"v", setup:{revision:"r"}, settings:{},
    getBackgroundText:() => background, isCurrent:card => card === current,
    render:() => rendered++, updateControls(){}, scheduleAI(){}, enqueue:() => generated++
  });
  vm.runInContext(["messageKey","cardKey","restoreResult"].map(panelFunction).join("\n"), env);
  function open(source, text = "same content") {
    const url = "https://www.xiaohongshu.com/explore/123?xsec_source=" + source;
    const ctx = {url, focusKind:"post", authorUrl:"https://www.xiaohongshu.com/user/profile/42?xsec_token=" + source,
      text, hash:"raw-" + source};
    const messages = [{role:"customer", text}];
    const reading = {url, context:ctx, messages, ready:true, translation:"已有译文"};
    const args = [{id:"slot"}, reading, {id:"public"}, {id:"self"}, messages, []];
    current = {slot:args[0], reading, scene:args[2], persona:args[3], messages, domains:[], status:{}, key:env.cardKey(...args)};
    return env.cardKey(...args, true);
  }
  const result = {finalZh:"原稿", targetText:"draft"};
  open("first");
  await writeResult(local, await resultKey(cacheKeyWithBackground(current.key, background)), result);
  open("second");
  await env.restoreResult(current, true);
  assert.equal(current.result, result);
  assert.equal(rendered, 1);
  assert.equal(generated, 0);
  open("second", "edited content");
  await env.restoreResult(current, true);
  assert.equal(generated, 1);
  background = "";
  const legacy = open("second");
  await env.restoreResult(current, true);
  assert.equal(generated, 2);
  await writeResult(local, await resultKey(legacy), result);
  open("second");
  await env.restoreResult(current, true);
  assert.equal(current.result, result);
  assert.equal(generated, 2);
  assert.notEqual(resultUrl("https://example.test/?id=1"), resultUrl("https://example.test/?id=2"));
});
