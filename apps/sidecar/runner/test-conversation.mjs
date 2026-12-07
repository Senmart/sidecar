import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {availableScenes, joinHistory} from "../extension/conversation.mjs";

const catalog = JSON.parse(readFileSync(new URL("../extension/config/conversations.json",import.meta.url)));

test("Example sources belong to one persona in the Telegram scene", () => {
  assert.equal(availableScenes(catalog,"web","me").some(s=>s.library),false);
  assert.equal(availableScenes(catalog,"desk-tg","elon").some(s=>s.library),false);
  assert.equal(availableScenes(catalog,"desk-tg","me").find(s=>s.library)?.id,"example-tg");
});

test("matching history adds older messages and translation without replacing current page", () => {
  const row = {id:"12",role:"customer",text:"Привет"};
  const old = {id:"11",role:"staff",text:"Добрый день"};
  const next = {id:"13",role:"customer",text:"Спасибо",zh:"谢谢"};
  assert.deepEqual(joinHistory([row,next],[old,{...row,zh:"你好"}]),[old,{...row,zh:"你好"},next]);
  assert.deepEqual(joinHistory([row],[{...row,id:"99",zh:"其他消息"}]),[{...row,zh:""}]);
  assert.deepEqual(joinHistory([],[next]),[next]);
});
