(() => {
  const DEFAULT_WHITELIST = ["xiaohongshu.com", "bilibili.com", "x.com", "twitter.com"];
  let settings = {
    whitelist: DEFAULT_WHITELIST,
    dwellMs: 3000
  };
  let savedDelay;
  let isWhitelisted = false;
  let siteAdapters = [];
  let chat = null;
  let web = null;
  let chatTimer;
  let configuredPath;
  let hoverTimer;
  let retired = false;
  function configureSite() {
    if (!contextActive()) return;
    configuredPath = location.pathname;
    web = globalThis.sidecarSites.web(siteAdapters);
    chat = web?.listPage ? null : globalThis.sidecarSites.conversation(siteAdapters);
    isWhitelisted = Boolean(chat || web?.listPage) || matchesWhitelist(location.hostname, settings.whitelist);
    lastReading = null;
    lastTriggeredEl = null;
    lastDetailRoot = null;
    seenHashes.clear();
    startObserving();
  }
  let observer = null;
  let observedElements = new WeakSet();
  let observedScope;
  let mutationObserver = null;
  let dwellTimers = new Map();
  let seenHashes = new Set();
  let lastTriggeredEl = null;
  let lastReading = null;
  let lastDetailRoot = null;

  function matchesWhitelist(hostname, list) {
    const cleanHost = (hostname || "").toLowerCase();
    return (list || []).some((domain) => {
      const d = domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      if (!d) return false;
      return cleanHost === d || cleanHost.endsWith("." + d);
    });
  }

  function simpleHash(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) {
      h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    }
    return String(h);
  }

  function cleanText(str, maxLen = 650) {
    return (str || "").replace(/\s+/g, " ").trim().slice(0, maxLen);
  }

  function detectSite() {
    const h = location.hostname.toLowerCase();
    if (web) return web.site;
    if (h.includes("bilibili.com")) return "bilibili";
    if (h.includes("x.com") || h.includes("twitter.com")) return "x";
    return h;
  }

  function getTargetSelectors(site) {
    if (web) return web.selector;
    if (site === "bilibili") {
      return ".reply-item, .list-item, .bili-dyn-item, bili-comment-renderer, .comment-item";
    }
    if (site === "x") {
      return 'article[data-testid="tweet"]';
    }
    return "article, .comment, .post, .feed-item";
  }

  function extractFromElement(el, site) {
    if (!el) return null;
    let author = "";
    let authorUrl = "";
    let text = "";
    let parentText = "";
    let imageUrls = [];
    let extra = {};

    if (web) {
      const fields = web.extract(el, cleanText);
      if (!fields) return null;
      ({author, authorUrl, text, parentText, imageUrls, ...extra} = fields);
    } else if (site === "bilibili") {
      const authorLink = el.querySelector('a[href*="space.bilibili.com"]');
      const nameEl = authorLink || el.querySelector(".user-name, .name, .bili-dyn-title__text");
      const quoteEl = el.querySelector(".orginal-reply, .original-reply, .reply-quote, .quote");
      const contentEl = el.querySelector(".reply-content, .content, .bili-rich-text, .text, .line-1");
      author = cleanText(nameEl ? nameEl.innerText : "", 60);
      if (authorLink?.href) authorUrl = authorLink.href;
      parentText = cleanText(quoteEl ? quoteEl.innerText : "", 260);
      text = cleanText(contentEl ? contentEl.innerText : el.innerText, 550);
    } else if (site === "x") {
      const userEl = el.querySelector('[data-testid="User-Name"]');
      const authorLink = userEl ? userEl.querySelector("a[href]") : null;
      const textEl = el.querySelector('[data-testid="tweetText"]');
      author = cleanText(userEl ? userEl.innerText : "", 80);
      if (authorLink?.href) authorUrl = authorLink.href;
      text = textEl ? textEl.innerText.trim() : cleanText(el.innerText, 550);
    } else {
      text = cleanText(el.innerText, 550);
    }

    if (!text && imageUrls.length) text = "笔记正文见随附图片。";
    if (!text || (!web && text.length < 6)) return null;

    return {
      site,
      url: location.href,
      title: cleanText(document.title, 120),
      author: author || "未知作者",
      authorUrl,
      text,
      parentText,
      ...extra,
      ...(imageUrls.length ? {imageUrls} : {}),
      hash: simpleHash(web ? JSON.stringify([location.pathname, site, extra.focusKind, authorUrl, author, text, parentText, imageUrls, extra.replyTo]) : `${site}|${author}|${text}`),
      timestamp: Date.now()
    };
  }

  const ATTN_STYLE_ID = "sidecar-attn-highlight-style";
  const ATTN_SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "CODE", "PRE"]);
  let activeHighlightNames = [];

  function hexToRgba(hex, alpha) {
    const m = /^#?([0-9a-f]{6})$/i.exec((hex || "").trim());
    if (!m) return `rgba(59, 130, 246, ${alpha})`;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }

  function clearAttentionHighlights() {
    if (globalThis.CSS?.highlights) {
      for (const name of activeHighlightNames) {
        globalThis.CSS.highlights.delete(name);
      }
    }
    activeHighlightNames = [];
    document.getElementById?.(ATTN_STYLE_ID)?.remove();
  }

  function applyAttentionHighlights(items) {
    clearAttentionHighlights();
    if (!globalThis.CSS?.highlights || typeof Highlight !== "function") return { ok: true, count: 0 };
    if (!Array.isArray(items) || !items.length) return { ok: true, count: 0 };
    const entries = [];
    const colorToSlot = new Map();
    const slotColors = [];
    for (const item of items) {
      if (!item || !Array.isArray(item.keywords)) continue;
      const color = item.color || "#3b82f6";
      if (!colorToSlot.has(color)) {
        colorToSlot.set(color, slotColors.length);
        slotColors.push(color);
      }
      const slot = colorToSlot.get(color);
      for (const rawKw of item.keywords) {
        const kw = typeof rawKw === "string" ? rawKw.trim() : "";
        if (kw.length < 2) continue;
        entries.push({ kw, lower: kw.toLowerCase(), slot });
      }
    }
    if (!entries.length) return { ok: true, count: 0 };
    entries.sort((a, b) => b.kw.length - a.kw.length);

    const root = (lastTriggeredEl && lastTriggeredEl.isConnected && document.contains(lastTriggeredEl))
      ? lastTriggeredEl
      : (web?.scope?.() || document.body);
    if (!root) return { ok: true, count: 0 };

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || node.nodeValue.trim().length < 2) return NodeFilter.FILTER_REJECT;
        const el = node.parentElement;
        if (!el || ATTN_SKIP_TAGS.has(el.tagName) || el.isContentEditable) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    const rangesBySlot = slotColors.map(() => []);
    let count = 0;
    const maxMarks = 120;
    let textNode;
    while ((textNode = walker.nextNode())) {
      if (count >= maxMarks) break;
      const text = textNode.nodeValue;
      const lower = text.toLowerCase();
      const hits = [];
      for (const entry of entries) {
        let from = 0;
        while (from < lower.length) {
          const idx = lower.indexOf(entry.lower, from);
          if (idx === -1) break;
          const end = idx + entry.kw.length;
          if (!hits.some(h => idx < h.end && end > h.start)) {
            hits.push({ start: idx, end, slot: entry.slot });
          }
          from = end;
        }
      }
      if (!hits.length) continue;
      for (const hit of hits) {
        if (count >= maxMarks) break;
        const range = new Range();
        range.setStart(textNode, hit.start);
        range.setEnd(textNode, hit.end);
        rangesBySlot[hit.slot].push(range);
        count++;
      }
    }
    if (!count) return { ok: true, count: 0 };
    const rules = [];
    for (let slot = 0; slot < rangesBySlot.length; slot++) {
      const ranges = rangesBySlot[slot];
      if (!ranges.length) continue;
      const name = `sidecar-attn-${slot}`;
      globalThis.CSS.highlights.set(name, new Highlight(...ranges));
      activeHighlightNames.push(name);
      rules.push(`::highlight(${name}) { background-color: ${hexToRgba(slotColors[slot], 0.24)}; text-decoration: underline ${hexToRgba(slotColors[slot], 0.78)} 2px; }`);
    }
    if (rules.length && document.head) {
      const style = document.createElement("style");
      style.id = ATTN_STYLE_ID;
      style.textContent = rules.join("\n");
      document.head.appendChild(style);
    }
    return { ok: true, count };
  }

  function retire() {
    if (retired) return;
    retired = true;
    isWhitelisted = false;
    clearAttentionHighlights();
    stopObserving();
    document.removeEventListener("pointerover", onBrowseHover);
    document.removeEventListener("mouseup", onMouseUp);
    document.removeEventListener("click", onDocumentClick, true);
  }

  function contextActive() {
    if (!globalThis.chrome?.runtime?.id) retire();
    return !retired;
  }

  function handleInvalidation(error) {
    if (error?.message !== "Extension context invalidated." && contextActive()) return false;
    retire();
    return true;
  }

  function sendContext(payload, triggerSource) {
    if (!contextActive()) return;
    if (!payload || (!payload.text && !payload.threadKey)) return;
    if (triggerSource === "auto" && seenHashes.has(payload.hash)) return;
    lastReading = payload;
    seenHashes.add(payload.hash);
    if (seenHashes.size > 300) {
      const first = seenHashes.values().next().value;
      seenHashes.delete(first);
    }
    try {
      chrome.runtime.sendMessage({
        type: "CONTEXT_DETECTED",
        payload: { ...payload, triggerSource }
      }).catch(handleInvalidation);
    } catch (error) {
      if (!handleInvalidation(error)) throw error;
    }
  }

  function targetsIn(scope, selector) {
    const targets = [...scope.querySelectorAll(selector)];
    if (scope !== document && scope.matches(selector)) targets.unshift(scope);
    return targets;
  }

  function syncRoute() {
    if (configuredPath === location.pathname) return false;
    configureSite();
    return true;
  }

  function observeElements() {
    if (!isWhitelisted || !contextActive()) return;
    const site = detectSite();
    const selector = getTargetSelectors(site);
    const scope = web?.scope() || document;
    if (observedScope !== scope) {
      stopDwell();
      observedScope = scope;
    }
    if (web?.hasDetailScope?.()) {
      if (scope !== document && scope !== lastDetailRoot) {
        const postPayload = extractFromElement(scope, site);
        if (postPayload?.text) {
          lastDetailRoot = scope;
          lastTriggeredEl = scope;
          const fullPayload = {
            site,
            url: location.href,
            title: cleanText(document.title, 120),
            ...postPayload,
            author: postPayload.author || "未知作者",
            hash: postPayload.hash,
            timestamp: Date.now()
          };
          if (!seenHashes.has(fullPayload.hash)) sendContext(fullPayload, "detail-open");
        }
      }
    } else {
      lastDetailRoot = null;
    }
    if (!observer) {
      observer = new IntersectionObserver(
        (entries) => {
          if (!isWhitelisted) return;
          for (const entry of entries) {
            const el = entry.target;
            if (entry.isIntersecting && (web || entry.intersectionRatio >= 0.45)) {
              if (!dwellTimers.has(el)) {
                const timer = setTimeout(() => {
                  dwellTimers.delete(el);
                  const rect = el.getBoundingClientRect();
                  const inCenter = rect.top <= window.innerHeight * 0.72 &&
                    (web ? rect.bottom > 24 : rect.top >= -40);
                  if (!inCenter) return;
                  if (web?.detailOnlyAuto && !web.hasDetailScope()) return;
                  const payload = extractFromElement(el, site);
                  if (!payload) return;
                  if (web?.hasDetailScope?.()) {
                    if (payload.focusKind === "post") {
                      if (!seenHashes.has(payload.hash)) {
                        lastTriggeredEl = el;
                        sendContext(payload, "auto");
                      }
                      return;
                    }
                    if (payload.focusKind === "comment" && payload.valueTier === "high" && !seenHashes.has(payload.hash)) {
                      lastTriggeredEl = el;
                      sendContext(payload, "auto-high");
                    }
                    return;
                  }
                  if (payload.browseLabel) {
                    const y = Math.round(innerHeight * 0.35);
                    const focal = document.elementFromPoint(innerWidth / 2, y);
                    if (!el.contains(focal) || el.matches(":hover")) return;
                  }
                  if (!seenHashes.has(payload.hash)) {
                    lastTriggeredEl = el;
                    sendContext(payload, "auto");
                  }
                }, savedDelay ?? settings.dwellMs ?? 3000);
                dwellTimers.set(el, timer);
              }
            } else {
              const timer = dwellTimers.get(el);
              if (timer) {
                clearTimeout(timer);
                dwellTimers.delete(el);
              }
            }
          }
        },
        { threshold: web ? [0, 0.45] : [0.45] }
      );
    }

    targetsIn(scope, selector).forEach((el) => {
      if (!observedElements.has(el)) {
        observedElements.add(el);
        observer.observe(el);
      }
    });
  }

  function stopDwell() {
    clearTimeout(hoverTimer);
    observer?.disconnect();
    observer = null;
    dwellTimers.forEach((t) => clearTimeout(t));
    dwellTimers.clear();
    observedElements = new WeakSet();
    observedScope = null;
  }

  function stopObserving() {
    stopDwell();
    if (mutationObserver) {
      mutationObserver.disconnect();
      mutationObserver = null;
    }
    clearTimeout(chatTimer);
    chatTimer = null;
  }

  function startObserving() {
    stopObserving();
    if (!isWhitelisted) return;
    if (chat) {
      const scan = () => {
        if (syncRoute() || chatTimer) return;
        chatTimer = setTimeout(() => {
          chatTimer = null;
          if (!contextActive()) return;
          const next = chat?.read();
          if (next && (next.hash !== lastReading?.hash || next.translations !== lastReading?.translations)) sendContext(next, "page");
        }, 180);
      };
      mutationObserver = new MutationObserver(scan);
      mutationObserver.observe(document.body, {childList:true, characterData:true, subtree:true});
      scan();
      return;
    }
    observeElements();
    mutationObserver = new MutationObserver(() => { if (!syncRoute()) observeElements(); });
    mutationObserver.observe(document.body, {childList:true, subtree:true});
  }

  function onBrowseHover(event) {
    if (!isWhitelisted || !web?.browseSelector || !contextActive()) return;
    const el = event.target.closest?.(web.browseSelector);
    if (el && el.contains(event.relatedTarget)) return;
    clearTimeout(hoverTimer);
    if (!el || web.hasDetailScope()) return;
    hoverTimer = setTimeout(() => {
      if (!contextActive() || !el.matches(":hover") || !el.isConnected || web?.hasDetailScope()) return;
      const payload = extractFromElement(el, detectSite());
      if (payload?.browseLabel) {
        lastTriggeredEl = el;
        sendContext(payload, "browse-dwell");
      }
    }, savedDelay ?? settings.dwellMs ?? 3000);
  }
  document.addEventListener("pointerover", onBrowseHover);

  function onMouseUp() {
    if (!isWhitelisted || !contextActive() || chat) return;
    const sel = window.getSelection();
    const selectedText = cleanText(sel ? sel.toString() : "", 650);
    if (selectedText.length < 6) return;
    const site = detectSite();
    const anchorEl = sel.anchorNode
      ? sel.anchorNode.nodeType === 1
        ? sel.anchorNode
        : sel.anchorNode.parentElement
      : null;
    const container = anchorEl ? anchorEl.closest(getTargetSelectors(site)) : null;
    const base = container ? extractFromElement(container, site) : null;
    if (container) lastTriggeredEl = container;
    sendContext(
      {
        site,
        url: location.href,
        title: cleanText(document.title, 120),
        author: base ? base.author : "选中内容",
        authorUrl: base ? base.authorUrl : "",
        text: selectedText,
        parentText: base ? base.parentText : "",
        ...(base?.imageUrls ? {imageUrls:base.imageUrls} : {}),
        hash: simpleHash(web ? JSON.stringify([selectedText, base?.hash]) : `sel|${selectedText.slice(0, 160)}`),
        timestamp: Date.now()
      },
      "selection"
    );
  }
  document.addEventListener("mouseup", onMouseUp);

  function onDocumentClick(event) {
    if (!isWhitelisted || !contextActive() || chat || !web?.replyTrigger) return;
    const trigger = event.target instanceof Element ? event.target.closest(web.replyTrigger) : null;
    if (!trigger) return;
    const commentEl = trigger.closest(web.selector);
    if (!commentEl) return;
    const payload = extractFromElement(commentEl, detectSite());
    if (!payload) return;
    lastTriggeredEl = commentEl;
    sendContext(payload, "reply-click");
  }
  document.addEventListener("click", onDocumentClick, true);

  function scanCurrentView() {
    if (chat) return chat.read();
    const site = detectSite();
    const sel = cleanText(window.getSelection()?.toString() || "", 650);
    if (sel.length >= 6) {
      return {
        site,
        url: location.href,
        title: cleanText(document.title, 120),
        author: "当前选中内容",
        authorUrl: "",
        text: sel,
        parentText: "",
        hash: simpleHash(`manual-sel|${sel.slice(0, 160)}`),
        timestamp: Date.now(),
        triggerSource: "manual"
      };
    }

    const scope = web?.scope() || document;
    const selector = getTargetSelectors(site);
    const candidates = targetsIn(scope, selector);
    const midY = window.innerHeight * 0.35;
    let best = null;
    let bestDist = Infinity;
    let bestReading;
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      if (r.height < 24 || r.bottom <= 0 || r.top >= window.innerHeight) continue;
      const dist = Math.abs((web ? Math.max(0, r.top) : r.top) - midY);
      if (dist < bestDist) {
        const extracted = extractFromElement(el, site);
        if (!extracted) continue;
        bestReading = extracted;
        bestDist = dist;
        best = el;
      }
    }
    if (best) {
      lastTriggeredEl = best;
      return { ...bestReading, triggerSource: "manual" };
    }

    if (web) return null;
    const fallbackText = cleanText(document.body?.innerText || "", 650);
    if (!fallbackText) return null;
    return {
      site,
      url: location.href,
      title: cleanText(document.title, 120),
      author: "当前页面",
      authorUrl: "",
      text: fallbackText,
      parentText: "",
      hash: simpleHash(`page|${location.href}|${fallbackText.slice(0, 120)}`),
      timestamp: Date.now(),
      triggerSource: "manual"
    };
  }

  function findReplyInput() {
    const selectors = [
      "#content-textarea",
      ".comment-input textarea",
      '[data-testid="tweetTextarea_0"]',
      ".reply-box-textarea",
      'textarea:not([disabled])',
      '[contenteditable="true"][role="textbox"]',
      '[contenteditable="true"]'
    ];
    const active = document.activeElement;
    if (active && (active.tagName === "TEXTAREA" || active.isContentEditable)) {
      return active;
    }
    if (lastTriggeredEl) {
      for (const sel of selectors) {
        const local = lastTriggeredEl.querySelector(sel);
        if (local && local.offsetParent !== null) return local;
      }
    }
    for (const sel of selectors) {
      const list = Array.from(document.querySelectorAll(sel));
      const visible = list.find((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 60 && r.height > 18 && r.top >= 0 && r.bottom <= window.innerHeight + 200;
      });
      if (visible) return visible;
    }
    return null;
  }

  function fillReplyBox(text, context) {
    const sameChatThread = Boolean(chat && context?.threadKey && lastReading?.threadKey === context.threadKey);
    if (!sameChatThread && context?.hash && lastReading?.hash !== context.hash) return {ok:false, reason:"页面内容已变化，请重新读取。"};
    const target = chat ? chat.replyInput(context) : (web?.replyInput?.(lastReading) || {input:findReplyInput()});
    if (target.reason) return {ok:false, reason:target.reason};
    const input = target.input;
    if (!input) {
      return { ok: false, reason: "未找到可见的评论或私信输入框，请先点开页面回复框再试。" };
    }
    if ((input.value || input.textContent || "").trim()) {
      return {ok:false, reason:"回复框已有内容，请先处理现有草稿。"};
    }
    input.focus();
    if (input.tagName === "TEXTAREA" || input.tagName === "INPUT") {
      const proto = Object.getPrototypeOf(input);
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(input, text);
      else input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (input.isContentEditable) {
      document.execCommand("selectAll", false, null);
      document.execCommand("insertText", false, text);
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    }
    const prevOutline = input.style.outline;
    input.style.outline = "2px solid #22c55e";
    setTimeout(() => (input.style.outline = prevOutline), 1500);
    return { ok: true };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (configuredPath !== undefined) syncRoute();
    if (msg.type === "GET_PAGE_STATUS") {
      sendResponse({ hostname: location.hostname, origin: location.origin, url: location.href, isWhitelisted,
        site: chat?.label || web?.label || detectSite(),
        chat:Boolean(chat), adapter:chat?.adapter() || "web", thread:chat?.thread() });
      return true;
    }
    if (msg.type === "SCAN_CURRENT_VIEW") {
      if (!isWhitelisted) { sendResponse({ok:false, reason:"请先启用本站点。"}); return false; }
      const payload = scanCurrentView();
      if (payload) lastReading = payload;
      sendResponse(payload ? { ok: true, payload } : { ok: false, reason: "未提取到有效文本" });
      return true;
    }
    if (msg.type === "FILL_REPLY_BOX") {
      sendResponse(isWhitelisted ? fillReplyBox(msg.text || "", msg.context) : {ok:false, reason:"本站点尚未启用。"});
      return true;
    }
    if (msg.type === "FOCUS_MAIN_POST") {
      if (!isWhitelisted || !web) { sendResponse({ok:false}); return false; }
      const payload = web.hasDetailScope() && extractFromElement(web.scope(), detectSite());
      if (payload) {
        lastTriggeredEl = web.scope();
        lastReading = payload;
        sendResponse({ok:true, payload});
      } else {
        sendResponse({ok:false, reason:"未找到主帖正文。"});
      }
      return true;
    }
    if (msg.type === "HIGHLIGHT_ATTENTION") {
      if (!msg.enabled) {
        clearAttentionHighlights();
        sendResponse({ ok: true, count: 0 });
      } else {
        sendResponse(applyAttentionHighlights(msg.items || []));
      }
      return true;
    }
    if (msg.type === "CLEAR_ATTENTION_HIGHLIGHTS") {
      clearAttentionHighlights();
      sendResponse({ ok: true });
      return true;
    }
    return false;
  });

  async function init() {
    const stored = await chrome.storage.local.get(["settings","dwellMs","siteAdapters"]);
    savedDelay = stored.dwellMs;
    if (stored.settings) settings = { ...settings, ...stored.settings };
    siteAdapters = stored.siteAdapters || [];
    configureSite();
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes.settings?.newValue || changes.dwellMs || changes.siteAdapters)) {
      if (changes.dwellMs) savedDelay = changes.dwellMs.newValue;
      settings = { ...settings, ...changes.settings?.newValue };
      if (changes.siteAdapters) siteAdapters = changes.siteAdapters.newValue || [];
      configureSite();
    }
  });

  init().catch(error => {
    if (!handleInvalidation(error)) throw error;
  });
})();
