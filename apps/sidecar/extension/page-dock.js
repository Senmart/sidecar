(() => {
  let host;
  let pageStyles = [];

  function constrain(el, property, value) {
    if (!el) return;
    const old = el.style.getPropertyValue(property);
    const priority = el.style.getPropertyPriority(property);
    el.style.setProperty(property,value,"important");
    pageStyles.push({el,property,old,priority,applied:el.style.getPropertyValue(property)});
  }

  function close() {
    host?.remove(); host = null;
    for (const {el,property,old,priority,applied} of pageStyles.reverse()) {
      if (el.style.getPropertyValue(property) === applied) el.style.setProperty(property,old,priority);
    }
    pageStyles = [];
  }

  function open(ticket) {
    if (host) close();
    const width = "min(260px, 55vw)";
    const root = document.documentElement;
    constrain(root,"width","calc(100% - " + width + ")");
    constrain(root,"margin-right",width);
    constrain(document.body,"max-width","100%");
    constrain(document.querySelector("body > #root, body > #app, body > #__next"),"max-width","100%");
    host = document.createElement("div");
    host.style.cssText = "all:initial!important;position:fixed!important;top:0!important;bottom:0!important;right:0!important;display:block!important;z-index:2147483646!important;";
    host.style.setProperty("width",width,"important");
    const shadow = host.attachShadow({mode:"closed"});
    const frame = document.createElement("iframe");
    frame.title = "Sidecar";
    frame.src = chrome.runtime.getURL("dock.html");
    frame.allow = "clipboard-write";
    frame.style.cssText = "display:block;width:100%;height:100%;border:0;border-left:1px solid #8998ac;box-sizing:border-box;background:#edf2f7;";
    frame.addEventListener("load",()=>{
      frame.contentWindow.postMessage({type:"SIDECAR_MOUNT",ticket},new URL(frame.src).origin);
    },{once:true});
    shadow.append(frame); root.append(host);
  }

  chrome.runtime.onMessage.addListener((msg, sender, respond)=>{
    if (sender.id !== chrome.runtime.id) return;
    if (msg.type === "SHOW_PAGE_DOCK") {open(msg.ticket);respond({ok:true});}
    if (msg.type === "HIDE_PAGE_DOCK") {close();respond({ok:true});}
  });
  chrome.runtime.sendMessage({type:"RESTORE_PAGE_DOCK"}).then(res=>{
    if (res?.ticket && !host) open(res.ticket);
  }).catch(()=>{});
})();
