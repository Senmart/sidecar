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
  assert.deepEqual(joinHistory([row],[{...row,id:"99",zh:"其他消息"}]),[{...row,zh:""}]);
  assert.deepEqual(joinHistory([],[next]),[next]);
});
