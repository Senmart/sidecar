import {availableScenes, joinHistory, pageHistory} from "./conversation.mjs";

const $ = id => document.getElementById(id);
const defaults = {
  provider:"codex", apiKey:"", baseUrl:"https://api.openai.com/v1", model:"gemini-2.5-flash",
  localBridgeUrl:"http://127.0.0.1:8787/analyze", autoAnalyze:false, dwellMs:3000,
  whitelist:["xiaohongshu.com","bilibili.com","x.com","twitter.com"]
};
let settings, personas, catalog, calibrationLog;
let tabId, pageUrl, hostname, activeAdapter = "web", context, reading;
const cards = new Map();
const queue = [];
let running = 0;
let tabSequence = 0, autoTimer, ready = false;
const recentResults = new Map();
function messageKey(rows) {
  return JSON.stringify(rows.map(({id,role,text}) => [id,role,text]));
}

function banner(text, error = false) {
  $("statusBanner").textContent = text;
  $("statusBanner").className = text ? "banner" + (error ? " error" : "") : "hidden";
}
function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
}
function action(text, fn, primary = false) {
  const el = node("button", text, primary ? "btn-primary-xs" : "");
  el.type = "button";
  el.onclick = fn;
  return el;
}
function option(select, values, selected) {
  select.replaceChildren(...values.map(([id, label]) => new Option(label, id)));
  if (values.some(([id]) => id === selected)) select.value = selected;
}
function bindScene() {
  const list = availableScenes(catalog,activeAdapter);
  const preference = settings.activeScenes[activeAdapter];
  const scene = list.find(s=>s.id === preference) || list.find(s=>s.adapter === activeAdapter) || list[0];
  option($("sceneSelect"),list.map(s=>[s.id,s.label]),scene.id);
}
function currentScene() {
  return catalog.find(s=>s.id === $("sceneSelect").value);
}
function isCurrent(card) {
  return cards.get(card.slot.id) === card && reading === card.reading;
}
function reset() {
  clearTimeout(autoTimer);
  context = reading = null;
  cards.clear();
  queue.length = 0;
  $("contextCard").classList.add("hidden");
  $("cockpitLogin").classList.add("hidden");
  $("scanNowBtn").disabled = true;
  $("readBtn").disabled = true;
  $("reactionsContainer").replaceChildren();
  if (ready) syncCards();
}
async function cockpit(endpoint, payload) {
  let res;
  try {
    res = await fetch("http://localhost:8790/api/sidecar/" + endpoint, {
      method:"POST", credentials:"include", redirect:"error", headers:{"Content-Type":"application/json"},
      body:JSON.stringify(payload), signal:AbortSignal.timeout(endpoint === "context" ? 18000 : 120000)
    });
  } catch { throw new Error("无法连接本机驾驶舱或请求超时。"); }
  if (res.status === 401) throw Object.assign(new Error("请登录本机驾驶舱后重试。"), {needsLogin:true});
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || "驾驶舱请求失败。");
  return result;
}
function showReading(item) {
  const incoming = item.messages.findLast(m => m.role === "customer");
  const chinese = incoming?.zh || item.translation;
  $("ctxText").textContent = chinese || (incoming ? "待翻译" : "暂未读到对方消息");
  $("ctxAuthor").textContent = item.contactName || item.context.author || "对方";
  $("ctxSource").textContent = item.source;
  $("contextCard").classList.remove("hidden");
  $("translateBtn").classList.toggle("hidden", !incoming || !!chinese);
  $("translateBtn").disabled = !!item.translating || !item.ready;
  $("readBtn").disabled = false;
}
function updateControls() {
  $("scanNowBtn").disabled = ![...cards.values()].some(c=>c.key && !c.busy);
}
function syncCards() {
  const slots = settings.slots;
  const item = reading;
  const enabled = personas.filter(p=>p.enabled !== false);
  for (const [id,card] of cards) {
    if (!slots.some(slot=>slot.id === id)) {card.el.remove(); cards.delete(id);}
  }
  const scene = currentScene();
  for (const slot of slots) {
    const persona = enabled.find(p=>p.id === slot.personaId) || enabled[0];
    if (!persona) continue;
    const sources = scene.sources?.includes("desk-read-api");
    const messages = !item ? [] : sources ? item.messages : pageHistory(item.context);
    const key = item?.ready && messages.some(m=>m.role === "customer")
      ? JSON.stringify([slot.id,pageUrl,item.context.hash,scene.id,persona.id,persona.profile,settings.provider,settings.model,messageKey(messages)]) : "";
    const old = cards.get(slot.id);
    if (old && old.scene.id === scene.id && old.persona.id === persona.id && old.reading === item && old.key === key) continue;
    const card = {slot,reading:item,context:item?.context,persona,scene,messages,key,attempted:false,
      contactName:sources ? item?.contactName : "", result:key ? recentResults.get(key) : null};
    card.el = node("section","","persona-card");
    card.el.dataset.persona = persona.id;
    const head = node("div","","persona-head");
    const who = node("select");
    who.setAttribute("aria-label","选择人设");
    option(who,enabled.map(p=>[p.id,p.name]),persona.id);
    who.onchange = () => {
      slot.personaId = who.value;
      chrome.storage.local.set({settings}); syncCards(); scheduleAI();
    };
    head.append(who);
    if (slot !== slots[0]) {
      const remove = action("移除",()=>{
        settings.slots = settings.slots.filter(s=>s.id !== slot.id);
        chrome.storage.local.set({settings}); syncCards();
      });
      remove.setAttribute("aria-label","移除这张人设卡");
      head.append(remove);
    }
    card.body = node("div");
    card.status = node("div",key ? "待分析" : "等待读取消息","role-status");
    card.status.setAttribute("role","status");
    card.el.append(head,card.status,card.body);
    cards.set(slot.id,card);
    if (old) old.el.replaceWith(card.el);
    else $("reactionsContainer").append(card.el);
    if (card.result) {
      card.status.textContent = ""; render(card,card.result);
      if (!item.translation && messages.findLast(m=>m.role === "customer")?.text === item.messages.findLast(m=>m.role === "customer")?.text) {
        item.translation = card.result.incomingZh; showReading(item);
      }
    }
  }
  updateControls();
}
function scheduleAI() {
  clearTimeout(autoTimer);
  const now = Date.now();
  let nextTick = Infinity;
  for (const card of cards.values()) {
    if (!settings.autoAnalyze || !card.key || card.busy || card.attempted || card.result) {
      if (card.autoAt) {
        card.autoAt = 0;
        if (!card.busy && !card.attempted && !card.result) card.status.textContent = "待分析";
      }
      continue;
    }
    card.autoAt ||= now + 3000;
    const remaining = card.autoAt - now;
    if (remaining <= 0) {
      card.autoAt = 0;
      enqueue(card,"","",true);
    } else {
      const seconds = Math.ceil(remaining / 1000);
      card.status.textContent = seconds + " 秒后自动分析";
      nextTick = Math.min(nextTick, remaining - (seconds - 1) * 1000);
    }
  }
  if (Number.isFinite(nextTick)) autoTimer = setTimeout(scheduleAI,nextTick);
}
function enqueueMissing(automatic) {
  const all = [...cards.values()].filter(c=>c.key && !c.busy);
  const pending = all.filter(c=>!c.result && (!automatic || !c.attempted));
  const jobs = (pending.length || automatic) ? pending : all;
  for (const card of jobs) enqueue(card,"","",automatic);
}
function enqueue(card, previous, revision, automatic = false) {
  if (!isCurrent(card) || card.busy || !card.key) return;
  card.autoAt = 0;
  card.busy = true;
  card.status.textContent = "等待分析…";
  queue.push({card,previous,revision,automatic});
  updateControls(); drain();
}
function drain() {
  while (running < 2 && queue.length) {
    const job = queue.shift();
    if (!isCurrent(job.card)) continue;
    if (job.automatic && !settings.autoAnalyze) {
      job.card.busy = false; job.card.status.textContent = "待分析"; continue;
    }
    running++;
    analyze(job.card,job.previous,job.revision).finally(()=>{running--; drain(); updateControls();});
  }
}
async function accept(ctx, force = false) {
  if (!ctx) return;
  if (!force && context?.hash === ctx.hash) {
    const latest = ctx.messages?.findLast(row=>row.role === "customer");
    const row = reading?.messages.findLast(m=>m.role === "customer");
    if (row && latest?.zh && row.id === latest.id && row.text === latest.text) {
      row.zh = latest.zh; showReading(reading);
    }
    return;
  }
  reset(); context = ctx;
  const page = pageHistory(ctx);
  const item = {context:ctx,messages:page,source:"网页",ready:false};
  reading = item;
  showReading(item); syncCards(); banner("");
  // Already-open tabs may still run the previous content script until their next reload.
  const route = pageUrl?.match(/^https:\/\/desk\.example\/telegram\/([^/?#]+)/);
  const threadKey = route && decodeURIComponent(route[1]);
  if (currentScene().sources?.includes("desk-read-api") && threadKey && (!ctx.threadKey || ctx.threadKey === threadKey)) {
    ctx.threadKey = threadKey;
    try {
      const data = await cockpit("context",{threadKey:ctx.threadKey});
      if (reading !== item) return;
      item.messages = joinHistory(page,data.messages); item.contactName = data.contactName || "";
      item.source = data.messages.length ? (page.length ? "网页 · Desk API" : "Desk API") : "网页 · API 暂无消息";
    } catch(err) {
      if (reading !== item) return;
      item.source = "网页 · API 暂不可用";
      if (err.needsLogin) $("cockpitLogin").classList.remove("hidden");
    }
  }
  if (reading !== item) return;
  const latest = item.messages.findLast(row=>row.role === "customer");
  if (latest && !latest.zh) {
    const detected = await chrome.i18n.detectLanguage(latest.text).catch(()=>null);
    if (reading !== item) return;
    if (detected?.isReliable && /^zh(?:-|$)/.test(detected.languages?.[0]?.language || "")) latest.zh = latest.text;
  }
  item.ready = true;
  showReading(item); syncCards(); scheduleAI();
}
async function refresh() {
  if (!ready) return;
  const seq = ++tabSequence;
  const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
  if (seq !== tabSequence) return;
  const changed = tabId !== tab?.id || pageUrl !== tab?.url;
  tabId = tab?.id; pageUrl = tab?.url;
  if (changed) { reset(); hostname = ""; }
  $("addWhitelistBtn").classList.add("hidden");
  $("pairBtn").classList.add("hidden");
  if (!tabId || !/^https?:/.test(pageUrl)) {
    $("sitePill").textContent = "非网页标签"; banner("打开支持的网页后即可读取。"); return;
  }
  try {
    const status = await chrome.tabs.sendMessage(tabId,{type:"GET_PAGE_STATUS"});
    if (seq !== tabSequence) return;
    hostname = status.hostname;
    const desk = new URL(pageUrl).origin === "https://desk.example";
    activeAdapter = desk ? "desk-tg" : "web";
    bindScene();

    $("sitePill").className = "pill " + (status.isWhitelisted ? "ok" : "muted");
    $("sitePill").textContent = desk ? "Example Desk" : hostname;
    $("pairBtn").classList.toggle("hidden", !status.canPair);
    $("addWhitelistBtn").classList.toggle("hidden", status.isWhitelisted);
    if (!status.isWhitelisted || (desk && !status.thread)) {
      reset();
      banner(status.canPair ? "请通过已登录的 Chrome 配对。" : desk ? "打开 Telegram 会话后自动读取。" : "加入白名单后，可自动读取当前内容。");
      return;
    }
    if (!changed && context) return;
    const res = await chrome.tabs.sendMessage(tabId,{type:"SCAN_CURRENT_VIEW"});
    if (seq !== tabSequence) return;
    if (res?.ok) await accept(res.payload);
    else banner(res?.reason || "等待读取当前内容。");
  } catch {
    if (seq === tabSequence) banner("请刷新网页以连接 Sidecar。", true);
  }
}
async function analyze(item, previous, revision) {
  item.attempted = true;
  item.status.textContent = revision ? "正在修订…" : "正在分析…";
  try {
    const payload = {messages:item.messages.map(({role,text}) => ({role,text})), persona:item.persona,
      scene:item.scene.id, previous, revision, contactName:item.contactName || "",
      incomingZh:item.messages.findLast(row=>row.role === "customer")?.zh || ""};
    let result;
    if (settings.provider === "codex" || item.scene.library) {
      result = await cockpit("reply",payload);
    } else {
      const res = await chrome.runtime.sendMessage({type:"ANALYZE_CONTEXT",payload:{
        context:item.context, personas:[item.persona], settings, conversation:payload}});
      if (!res?.ok) throw new Error(res?.error || "生成失败。");
      result = res.data;
    }
    if (!isCurrent(item)) return;
    for (const key of ["incomingZh","thoughtZh","actionZh","draftZh","finalZh","targetText","languageZh"]) {
      if (typeof result[key] !== "string") throw new Error("推理通道未返回完整的中文和目标语结果。");
    }
    if (!result.incomingZh || Boolean(result.finalZh.trim()) !== Boolean(result.targetText.trim())) throw new Error("双语内容不完整，请重试。");
    recentResults.set(item.key,result);
    if (recentResults.size > 12) recentResults.delete(recentResults.keys().next().value);
    item.result = result;
    if (!item.reading.translation && item.messages.findLast(m=>m.role === "customer")?.text === item.reading.messages.findLast(m=>m.role === "customer")?.text) {
      item.reading.translation = result.incomingZh;
      showReading(item.reading);
    }
    item.status.textContent = "";
    render(item,result);
    $("cockpitLogin").classList.add("hidden");
  } catch (err) {
    if (isCurrent(item)) {
      item.status.textContent = err.message;
      $("cockpitLogin").classList.toggle("hidden",!err.needsLogin);
    }
  } finally {
    item.busy = false;
  }
}
async function deliver(item,result,copy) {
  try {
    const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
    if (!isCurrent(item) || item.result !== result || tab?.id !== tabId || tab?.url !== pageUrl) throw new Error("会话已切换，请重新核对。");
    if (item.scene.sources?.includes("desk-read-api") && !pageHistory(item.context).some(row=>row.role === "customer")) {
      const updated = await cockpit("context", {threadKey:item.context.threadKey});
      if (messageKey(updated.messages) !== messageKey(item.messages) || !isCurrent(item)) {
        if (isCurrent(item)) await accept(item.context,true);
        throw new Error("会话资料已更新，请重新核对。");
      }
    }
    if (copy) { await navigator.clipboard.writeText(result.targetText); item.status.textContent = "已复制目标语正文。"; return; }
    const res = await chrome.tabs.sendMessage(tabId,{type:"FILL_REPLY_BOX",text:result.targetText,
      context:{site:item.context.site,hash:item.context.hash}});
    if (!res?.ok) throw new Error(res?.reason || "填入失败。");
    item.status.textContent = "已填入目标语正文，请在网页核对后发送。";
  } catch (err) { if (isCurrent(item)) item.status.textContent = err.message; }
}
function render(item,r) {
  const card = item.body;
  card.replaceChildren();
  for (const [title,body] of [["内心状态",r.thoughtZh],["建议行动",r.actionZh],["拟回复思路",r.draftZh]]) {
    if (body) card.append(node("h3",title),node("p",body));
  }
  if (r.finalZh) {
    card.append(node("h3","最终话术"),node("p",r.finalZh,"draft"));
    const target = node("details");
    target.append(node("summary","目标语 · " + r.languageZh),node("p",r.targetText));
    card.append(target);
  }
  const form = node("form","","revision hidden");
  const input = node("textarea"); input.placeholder = "用中文说明修改要求"; input.required = true; input.maxLength = 600;
  input.setAttribute("aria-label","修改要求");
  form.append(input,node("button","按要求重写"));
  form.onsubmit = e => { e.preventDefault(); if (input.value.trim()) enqueue(item,r.finalZh,input.value.trim()); };
  const buttons = node("div","","calib-row");
  buttons.append(action("调整",()=>{form.classList.toggle("hidden");input.focus();}));
  if (r.targetText) buttons.append(action("复制",()=>deliver(item,r,true)),action("填入回复框",()=>deliver(item,r,false),true));
  card.append(buttons,form);
  if (!item.scene.library) {
    const feedback = node("div","","calib-row");
    for (const [label,verdict] of [["像","good"],["偏离","off"]]) {
      const btn = action(label,async ()=>{
        calibrationLog.unshift({persona:item.persona.name,verdict,context:r.incomingZh,timestamp:new Date().toISOString(),
          reaction:{thought:r.thoughtZh,action:r.actionZh,willReply:!!r.finalZh,reply:r.finalZh}});
        calibrationLog = calibrationLog.slice(0,200);
        await chrome.storage.local.set({calibrationLog}); btn.disabled = true;
      });
      feedback.append(btn);
    }
    card.append(feedback);
  }

}
function providerFields() {
  const p = $("providerSelect").value;
  $("apiKeyGroup").classList.toggle("hidden", !["openai","gemini"].includes(p));
  $("baseUrlGroup").classList.toggle("hidden", p !== "openai");
  $("modelGroup").classList.toggle("hidden", !["openai","gemini"].includes(p));
  $("localUrlGroup").classList.toggle("hidden", p !== "local");
}
function syncSettings() {
  $("autoSenseToggle").checked = settings.autoAnalyze;
  $("providerSelect").value = settings.provider;
  $("apiKeyInput").value = settings.apiKey;
  $("baseUrlInput").value = settings.baseUrl;
  $("localUrlInput").value = settings.localBridgeUrl;
  $("modelInput").value = settings.model;
  $("dwellSecInput").value = settings.dwellMs / 1000;
  $("whitelistInput").value = settings.whitelist.join("\n");
  $("personasJsonInput").value = JSON.stringify(personas,null,2);
  providerFields();
}
$("autoSenseToggle").onchange = async e => {
  settings.autoAnalyze = e.target.checked;
  scheduleAI();
  await chrome.storage.local.set({settings});
};
$("addPersonaBtn").onclick = () => {
  const enabled = personas.filter(p=>p.enabled !== false);
  const persona = enabled.find(p=>!settings.slots.some(s=>s.personaId === p.id)) || enabled[0];
  if (!persona) return;
  settings.slots.push({id:crypto.randomUUID(),personaId:persona.id});
  chrome.storage.local.set({settings}); syncCards(); scheduleAI();
  $("reactionsContainer").lastElementChild?.querySelector("select")?.focus();
};
$("sceneSelect").onchange = () => {
  settings.activeScenes = {...settings.activeScenes,[activeAdapter]:$("sceneSelect").value};
  chrome.storage.local.set({settings});
  if (context) accept(context,true);
  else syncCards();
};
$("scanNowBtn").onclick = () => enqueueMissing(false);
$("readBtn").onclick = async () => {
  const id = tabId, url = pageUrl;
  try {
    const res = await chrome.tabs.sendMessage(id,{type:"SCAN_CURRENT_VIEW"});
    if (id === tabId && url === pageUrl && res?.ok) await accept(res.payload,true);
  } catch { banner("请刷新网页后重试。",true); }
};
$("translateBtn").onclick = async () => {
  const item = reading;
  const latest = item?.messages.findLast(m=>m.role === "customer");
  if (!latest || item.translating) return;
  item.translating = true; showReading(item);
  try {
    const res = await cockpit("reply",{task:"translate",text:latest.text});
    if (reading === item) item.translation = res.incomingZh;
  } catch(err) {
    if (reading === item) { banner(err.message,true); if(err.needsLogin) $("cockpitLogin").classList.remove("hidden"); }
  } finally { item.translating = false; if (reading === item) showReading(item); }
};
$("providerSelect").onchange = providerFields;
$("saveConfigBtn").onclick = async () => {
  try {
    const parsed = JSON.parse($("personasJsonInput").value);
    if (!Array.isArray(parsed) || !parsed.some(p => p.enabled !== false) ||
        parsed.some(p => !p.id || !p.name || typeof p.profile !== "string") ||
        new Set(parsed.map(p => p.id)).size !== parsed.length) throw new Error("人设需要唯一 ID、名称和描述，并启用至少一个。");
    personas = parsed;
    Object.assign(settings,{provider:$("providerSelect").value,apiKey:$("apiKeyInput").value.trim(),
      baseUrl:$("baseUrlInput").value.trim(),localBridgeUrl:$("localUrlInput").value.trim(),model:$("modelInput").value.trim(),
      whitelist:$("whitelistInput").value.split("\n").map(x=>x.trim()).filter(Boolean),
      dwellMs:Math.max(1000,Math.min(15000,Number($("dwellSecInput").value)*1000 || 3000))});
    await chrome.storage.local.set({settings,personas}); syncSettings(); reset(); await refresh();
    $("configMsg").textContent = "设置已保存。";
  } catch(err) { $("configMsg").textContent = err.message; }
};
$("addWhitelistBtn").onclick = async () => {
  if (!hostname) return;
  settings.whitelist = [...new Set([...settings.whitelist,hostname])];
  await chrome.storage.local.set({settings}); syncSettings(); await refresh();
};
$("pairBtn").onclick = async () => {
  const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
  if (tab?.id === tabId && tab.url?.startsWith("https://desk.example/")) await chrome.tabs.sendMessage(tab.id,{type:"PAIR_DESK"});
};
$("exportCalibBtn").onclick = () => {
  const md = calibrationLog.map(c => "### " + c.persona + " · " + c.verdict + "\n" + c.timestamp + "\n" +
    [c.context,c.reaction?.thought,c.reaction?.action,c.reaction?.reply || c.reaction?.forcedReply,c.note].filter(Boolean).join("\n")).join("\n\n");
  const url = URL.createObjectURL(new Blob([md || "暂无记录"],{type:"text/markdown"}));
  const link = node("a"); link.href=url; link.download="sidecar-calibration.md"; link.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
};
document.querySelectorAll(".tab").forEach(btn => btn.onclick = () => {
  document.querySelectorAll(".tab").forEach(el=>el.classList.toggle("active",el===btn));
  document.querySelectorAll(".tab-panel").forEach(el=>el.classList.toggle("active",el.id==="tab-"+btn.dataset.tab));
});
chrome.runtime.onMessage.addListener((msg,sender) => {
  if (ready && msg.type === "CONTEXT_DETECTED" && sender.tab?.id === tabId && sender.tab?.url === pageUrl &&
      activeAdapter) accept(msg.payload);
});
chrome.tabs.onActivated.addListener(refresh);
chrome.tabs.onUpdated.addListener((id,info) => { if (id === tabId && (info.url || info.status === "complete")) refresh(); });

async function init() {
  const stored = await chrome.storage.local.get(["settings","personas","calibrationLog"]);
  settings = {...defaults,...stored.settings};
  const load = file => fetch(chrome.runtime.getURL("config/" + file + ".json")).then(r=>r.json());
  personas = stored.personas || await load("personas");
  if (!settings.slots?.length) {
    const ids = settings.personaIds?.length ? settings.personaIds : [settings.personaId || "me"];
    settings.slots = ids.map((personaId,i)=>({id:"slot-"+i,personaId}));
  }
  if (!settings.activeScenes) {
    const first = settings.slots[0];
    settings.activeScenes = {};
    for (const adapter of ["web","desk-tg"]) {
      const previous = first.scenes?.[adapter] || settings.sceneChoices?.[adapter + "/" + first.personaId];
      if (previous) settings.activeScenes[adapter] = previous;
    }
  }
  catalog = await load("conversations");
  calibrationLog = stored.calibrationLog || [];
  syncSettings(); bindScene(); ready = true; syncCards(); await refresh();
}
init().catch(err=>banner(err.message,true));
