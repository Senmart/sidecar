import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {availableScenes, joinHistory} from "../extension/conversation.mjs";

const catalog = JSON.parse(readFileSync(new URL("../extension/config/conversations.json",import.meta.url)));

test("top-level Telegram scene shares context and keeps the sales library scoped", () => {
  assert.deepEqual(availableScenes(catalog,"web").map(s=>s.id),["public","private"]);
  const scenes = availableScenes(catalog,"desk-tg");
  assert.deepEqual(scenes.map(s=>s.id),["private","example-tg"]);
  assert.equal(scenes[1].libraryPersona,"me");
});

test("matching history adds older messages and translation without replacing current page", () => {
  const row = {id:"12",role:"customer",text:"Привет"};
  const old = {id:"11",role:"staff",text:"Добрый день"};
  const next = {id:"13",role:"customer",text:"Спасибо",zh:"谢谢"};
  assert.deepEqual(joinHistory([row,next],[old,{...row,zh:"你好"}]),[old,{...row,zh:"你好"},next]);
  assert.deepEqual(joinHistory([row],[{...row,id:"99",zh:"其他消息"}]),[{...row,id:"99",zh:"其他消息"}]);
  assert.deepEqual(joinHistory([],[next]),[next]);
});

test("private timeline retains middle messages, full bodies and newer page rows", () => {
  const rows = Array.from({length:40},(_,i)=>({id:String(i+1),role:"customer",text:"消息"+i,zh:""}));
  rows[0].text = "长".repeat(9000);
  const merged = joinHistory([{...rows[0],text:rows[0].text.slice(0,2400)},rows[39]],rows);
  assert.deepEqual(merged,rows);
});

test("a cached result survives reopening and expires exactly 24 hours after generation",async()=>{
  const {readResult,resultKey,writeResult,resultLifetime} = await import("../extension/result-cache.mjs");
  const values = {};
  const storage = {get:async key=>({[key]:values[key]}),set:async obj=>Object.assign(values,obj),remove:async key=>delete values[key]};
  const key = await resultKey("private test conversation");
  assert.ok(!key.includes("conversation"));
  await writeResult(storage,key,{finalZh:"修订稿"});
  const expires = values[key].expiresAt;
  assert.equal(resultLifetime,86_400_000);
  assert.deepEqual(await readResult(storage,key,expires-1),{finalZh:"修订稿"});
  assert.equal(values[key].expiresAt,expires);
  assert.equal(await readResult(storage,key,expires),null);
  assert.ok(!(key in values));
});
