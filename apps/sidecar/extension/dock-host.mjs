export const dockKey = id => "pageDock:" + id;

async function mountTicket(tabId, origin) {
  const ticket = crypto.randomUUID();
  await chrome.storage.session.set({[dockKey(tabId)]: {origin,ticket}});
  return ticket;
}

async function hideDock(tabId) {
  await chrome.storage.session.remove(dockKey(tabId));
  await chrome.tabs.sendMessage(tabId,{type:"HIDE_PAGE_DOCK"},{frameId:0}).catch(()=>{});
}
export async function toggleDock(tab) {
  if (!tab.id || !/^https?:/.test(tab.url || "")) return;
  const key = dockKey(tab.id);
  const state = (await chrome.storage.session.get(key))[key];
  const origin = new URL(tab.url).origin;
  if (state?.origin === origin) return hideDock(tab.id);
  const ticket = await mountTicket(tab.id,origin);
  try {
    await chrome.tabs.sendMessage(tab.id,{type:"SHOW_PAGE_DOCK",ticket},{frameId:0});
  } catch {
    await chrome.action.setBadgeText({tabId:tab.id,text:"↻"});
    await chrome.action.setTitle({tabId:tab.id,title:"刷新网页以加载 Sidecar"});
  }
}

export function handleDockRequest(msg,sender,respond) {
  if (!["RESTORE_PAGE_DOCK","CLAIM_PAGE_DOCK","CLOSE_PAGE_DOCK"].includes(msg.type)) return;
  (async()=>{
    const id = sender.tab?.id;
    if (!id || sender.id !== chrome.runtime.id) return {};
    const key = dockKey(id);
    const state = (await chrome.storage.session.get(key))[key];
    if (!state || state.origin !== new URL(sender.tab.url).origin) return {};
    if (msg.type === "RESTORE_PAGE_DOCK" && sender.frameId === 0) {
      await chrome.action.setBadgeText({tabId:id,text:""});
      await chrome.action.setTitle({tabId:id,title:"打开或收起 Sidecar 窄栏"});
      return {ticket:await mountTicket(id,state.origin)};
    }
    if (sender.frameId === 0 || sender.url !== chrome.runtime.getURL("dock.html")) return {};
    if (msg.type === "CLAIM_PAGE_DOCK" && state.ticket && state.ticket === msg.ticket) {
      await chrome.storage.session.set({[key]:{origin:state.origin,documentId:sender.documentId}});
      return {tabId:id};
    }
    if (msg.type === "CLOSE_PAGE_DOCK" && state.documentId === sender.documentId) await hideDock(id);
    return {};
  })().then(respond,()=>respond({}));
  return true;
}
