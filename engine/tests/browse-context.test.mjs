import test from "node:test";
import assert from "node:assert/strict";
import {pageHistory} from "../../extension/conversation.mjs";

test("a list preview is labelled for browsing and never supplied as an outgoing message", () => {
  const rows = pageHistory({browseLabel:"笔记卡片",author:"作者甲",text:"窗口采光"});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].role, "customer");
  assert.match(rows[0].text, /笔记卡片.*作者甲.*窗口采光/);
});

test("chat details preserve the actual sequence and directions", () => {
  const messages = [{id:"1",role:"customer",text:"问题"}, {id:"2",role:"staff",text:"答复"}];
  assert.deepEqual(pageHistory({messages}), messages);
});
