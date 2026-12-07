// Only a frame mounted by our content script after a toolbar click may start the panel.
async function mount(event) {
  if (event.source !== parent || event.data?.type !== "SIDECAR_MOUNT" || typeof event.data.ticket !== "string") return;
  const grant = await chrome.runtime.sendMessage({type:"CLAIM_PAGE_DOCK",ticket:event.data.ticket});
  if (!grant?.tabId) return;
  window.removeEventListener("message",mount);
  const template = await fetch(chrome.runtime.getURL("sidepanel.html")).then(r=>r.text());
  const body = new DOMParser().parseFromString(template,"text/html").body;
  body.querySelectorAll("script").forEach(s=>s.remove());
  document.body.replaceChildren(...body.childNodes);
  document.documentElement.dataset.hostTab = grant.tabId;
  await import("./sidepanel.js");
}
window.addEventListener("message",mount);
