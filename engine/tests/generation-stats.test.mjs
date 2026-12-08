import assert from "node:assert/strict";
import test from "node:test";
import {dailyReplyStats, recordGeneration} from "../../extension/generation-stats.mjs";

test("daily reply timing survives offline use, deduplicates sync and rolls over at midnight", async () => {
  const entries = {};
  const storage = {
    get:async keys=>Object.fromEntries(keys.map(k=>[k,entries[k]])),
    set:async values=>Object.assign(entries,values)
  };
  const now = Date.parse("2026-12-08T23:59:59+08:00");
  const database = async () => ({samples:[{id:"first",durationMs:8000}]});
  const offline = async () => { throw new Error("offline"); };
  const save = (id, mode, durationMs, time) => recordGeneration(storage,{
    id, mode, durationMs, at:new Date(time).toISOString()
  });
  assert.equal((await dailyReplyStats(storage,offline,now-100)).count,0);
  await save("old","reply",700,now-86400000);
  await save("first","reply",8000,now-1000);
  await save("lens","lens",60000,now-900);
  await save("translation","translate",2000,now-800);
  await save("revised","reply",4000,now-100);
  const first = await dailyReplyStats(storage,database,now);
  assert.deepEqual([first.count,first.meanMs],[2,6000]);
  await save("next","reply",3000,now+100);
  assert.deepEqual(await dailyReplyStats(storage,offline,now+500),first);
  const nextDay = await dailyReplyStats(storage,offline,now+1000);
  assert.deepEqual([nextDay.count,nextDay.meanMs],[3,5000]);
});
