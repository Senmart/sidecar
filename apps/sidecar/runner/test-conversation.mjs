import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {availableScenes, awaitingReply, sameReading, holdReading, continuedReply, emailHistory, joinHistory, replyParts} from "../extension/conversation.mjs";

const catalog = JSON.parse(readFileSync(new URL("../extension/config/conversations.json",import.meta.url)));

test("top-level Telegram scene shares context and keeps the sales library scoped", () => {
  assert.deepEqual(availableScenes(catalog,"web").map(s=>s.id),["public","private"]);
  const scenes = availableScenes(catalog,"desk-tg");
  assert.deepEqual(scenes.map(s=>s.id),["private","example-tg"]);
  assert.equal(scenes[1].libraryPersona,"me");
  assert.deepEqual(availableScenes(catalog,"desk-email"), scenes);
});

test("matching history adds older messages and translation without replacing current page", () => {
  const row = {id:"12",role:"customer",text:"Привет"};
  const old = {id:"11",role:"staff",text:"Добрый день"};
  const next = {id:"13",role:"customer",text:"Спасибо",zh:"谢谢"};
  assert.deepEqual(joinHistory([row,next],[old,{...row,zh:"你好"}]),[old,{...row,zh:"你好"},next]);
  assert.deepEqual(joinHistory([row],[{...row,id:"99",zh:"其他消息"}]),[{...row,id:"99",zh:"其他消息"}]);
  assert.deepEqual(joinHistory([],[next]),[next]);
});

test("email keeps API history and metadata, matching only complete bilingual bodies", () => {
  const older = {id:"20",role:"staff",text:"Earlier"};
  const latest = {id:"22",role:"customer",text:"Hello,\nfriend",subject:"Re: demo"};
  const rows = [{id:"19",text:"Extra",zh:"旧线程"}, {id:"22",text:"Hello,\n\nfriend",zh:"你好，朋友"}];
  assert.deepEqual(emailHistory(rows,[older,latest]),[older,{...latest,zh:"你好，朋友"}]);
  assert.deepEqual(emailHistory(rows,[{...latest,text:"Edited"}]),[{...latest,text:"Edited"}]);
  assert.deepEqual(emailHistory(rows,[]),[]);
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

test("legacy replies stay intact, and paired parts advance only on observed outgoing text",()=>{
  assert.deepEqual(replyParts({finalZh:"甲。乙。",targetText:"A. B."}),[{zh:"甲。乙。",target:"A. B."}]);
  assert.throws(()=>replyParts({replyParts:[{zh:"甲",target:""}]}));
  const start=[{id:"1",role:"customer",text:"Hello"}];
  const result={replyParts:[{zh:"甲",target:"A"},{zh:"乙",target:"B"}]};
  assert.equal(continuedReply(start,start,result),null);
  assert.equal(continuedReply(start,[...start,{id:"2",role:"customer",text:"A"}],result),null);
  assert.equal(continuedReply(start,[...start,{id:"2",role:"staff",text:"Different"}],result),null);
  const second=[...start,{id:"2",role:"staff",text:"A"}];
  const next=continuedReply(start,second,result);
  assert.equal(next.sentParts,1);
  assert.equal(continuedReply(second,[...second,{id:"3",role:"staff",text:"B"}],next).sentParts,2);
});

test("Desk auto analysis waits for a customer turn even after reopening a replied thread", () => {
  const inbound = {id:"1",role:"customer",text:"Hello"};
  const sent = {id:"2",role:"staff",text:"Hi"};
  for (const thread of ["telegram:demo","email:demo"]) {
    assert.equal(awaitingReply(thread,[]),false);
    assert.equal(awaitingReply(thread,[inbound,sent]),false);
    assert.equal(awaitingReply(thread,[inbound,sent,{...inbound,id:"3"}]),true);
  }
  assert.equal(awaitingReply(undefined,[inbound]),true);
});

test("translation-only updates keep a reading, but new, edited or removed messages change it", () => {
  const row = {id:"1",role:"customer",text:"Hello"};
  const reading = {messages:[row],registration:{state:"unverified"}};
  const withRows = messages => ({...reading,messages});
  assert.ok(sameReading(reading,withRows([{...row,zh:"你好"}])));
  for (const rows of [[],[{...row,text:"Edited"}],[row,{...row,id:"2"}]]) {
    assert.equal(sameReading(reading,withRows(rows)),false);
  }
  assert.equal(sameReading(reading,{...reading,registration:{state:"verified"}}),false);
});

test("incoming updates keep an in-flight, completed or previously staged reading until selected", () => {
  assert.equal(holdReading({},[{busy:false,result:null}],null),false);
  for (const card of [{busy:true},{result:{finalZh:"上一句"}},{attempted:true}]) {
    assert.equal(holdReading({},[{},card],null),true);
  }
  assert.equal(holdReading({translating:true},[],null),true);
  assert.equal(holdReading({},[],{messages:[]}),true);
});
