// Interpret local domain capture rules inside the content script's isolated world.
globalThis.sidecarSites = (() => {
  function queryAll(root, selector) {
    if (!selector) return [];
    try { return [...root.querySelectorAll(selector)]; }
    catch { return []; }
  }

  function validSelector(selector) {
    if (typeof selector !== "string" || !selector) return false;
    try { document.documentElement.matches(selector); return true; }
    catch { return false; }
  }

  function visible(element) {
    return element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
  }

  function match(configs, kind) {
    return configs.find(config => config?.kind === kind && config.origin === location.origin && config.capture);
  }

  function textOf(element, omitSelector) {
    if (!omitSelector && !element.querySelector("br")) return element.textContent.trim();
    const copy = element.cloneNode(true);
    queryAll(copy, omitSelector).forEach(node => node.remove());
    copy.querySelectorAll("br").forEach(node => node.replaceWith("\n"));
    return copy.textContent.trim();
  }

  function conversation(configs) {
    const config = match(configs, "desk-chat");
    if (!Array.isArray(config?.capture.views)) return null;
    const views = config.capture.views.filter(rule =>
      typeof rule?.pathPrefix === "string" && /^\/[^/]+\/$/.test(rule.pathPrefix) &&
      typeof rule.adapter === "string" && typeof rule.idAttribute === "string" &&
      [rule.rows, rule.body, rule.outgoing, rule.composer].every(validSelector) &&
      [rule.translation, rule.excludeAncestor, rule.omit].every(selector => selector === undefined || validSelector(selector)) &&
      (!rule.translationAfterBody || rule.translation)
    );
    if (!views.length) return null;
    const label = config.label || location.hostname;

    function view() {
      return views.find(rule => {
        if (!location.pathname.startsWith(rule.pathPrefix)) return false;
        return /^[^/]+\/?$/.test(location.pathname.slice(rule.pathPrefix.length));
      });
    }

    function read() {
      const rule = view();
      if (!rule) return null;
      const path = location.pathname;
      const rows = queryAll(document, rule.rows).filter(visible);
      const messages = rows.flatMap(row => {
        const found = queryAll(row, rule.body).filter(node => !rule.excludeAncestor || !node.closest(rule.excludeAncestor));
        const originals = rule.firstBody ? found.slice(0, 1) : found;
        const parts = originals.map(node => textOf(node, rule.omit));
        const text = parts.filter(Boolean).join("\n\n");
        if (!text) return [];
        let zh = "";
        if (rule.translationAfterBody) {
          const translated = originals.map(node => {
            const next = node.nextElementSibling;
            return next?.matches(rule.translation) ? next.textContent.trim() : "";
          });
          if (translated.every(Boolean)) zh = translated.join("\n\n");
        } else {
          zh = queryAll(row, rule.translation)[0]?.innerText.trim() || "";
        }
        const role = row.matches(rule.outgoing) ? "staff" : "customer";
        return [{id:row.getAttribute(rule.idAttribute),role,text,zh}];
      });
      const latest = messages.findLast(row => row.role === "customer") || (rule.useLastMessage && messages.at(-1));
      return {
        site:label, author:rule.label, text:latest?.text || "", messages, adapter:rule.adapter,
        threadKey:location.origin + path,
        hash:JSON.stringify([path,rows.at(-1)?.getAttribute(rule.idAttribute),messages.map(row => [row.id,row.role,row.text])]),
        translations:JSON.stringify(messages.map(row => row.zh)), triggerSource:"manual", timestamp:Date.now(),
        ...(rule.includeEmailRows ? {emailRows:messages} : {})
      };
    }

    function replyInput(context) {
      const current = read();
      if (!current || current.hash !== context?.hash) return {reason:"会话或客户消息已变化，请重新读取。"};
      const inputs = queryAll(document, view()?.composer).filter(element =>
        visible(element) && !element.disabled && !element.readOnly
      );
      if (inputs.length !== 1) return {reason:"当前会话没有可用的回复框。"};
      if ((inputs[0].value || inputs[0].textContent || "").trim()) return {reason:"回复框已有草稿，请先处理现有内容。"};
      return {input:inputs[0]};
    }

    return {
      label, domain:config.domain, read, replyInput,
      thread:() => view() ? location.pathname : "",
      adapter:() => view()?.adapter || views[0].adapter
    };
  }

  function web(configs) {
    const config = match(configs, "web");
    if (!Array.isArray(config?.capture.blocks)) return null;
    const rules = config.capture.blocks.filter(rule => validSelector(rule?.target));
    if (!rules.length) return null;
    const selector = rules.map(rule => rule.target).join(", ");
    const firstVisible = (root, selector) => queryAll(root, selector).find(visible);
    const scope = () => firstVisible(document, config.capture.scope) || document;
    const site = config.capture.site || location.hostname;

    function imagesFrom(element, rule) {
      const hosts = config.capture.imageHosts;
      if (!rule.images || !Array.isArray(hosts)) return [];
      const urls = queryAll(element, rule.images).flatMap(image => {
        try {
          const url = new URL(image.getAttribute("src") || image.currentSrc);
          if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
              hosts.some(host => url.hostname === host || url.hostname.endsWith("." + host))) return [url.href];
        } catch { /* The image may still be waiting for its source. */ }
        return [];
      });
      return [...new Set(urls)];
    }

    function fields(element, rule, cleanText) {
      const author = queryAll(element, rule.author)[0];
      const authorLink = queryAll(element, rule.authorLink)[0];
      const title = cleanText(queryAll(element, rule.title)[0]?.innerText, 120);
      const body = cleanText(queryAll(element, rule.body)[0]?.innerText, 3000);
      const text = [title && !body.includes(title) ? title : "", body].filter(Boolean).join("｜");
      return {text, author:cleanText(author?.innerText || authorLink?.innerText, 60), authorUrl:authorLink?.href || ""};
    }

    function extract(element, cleanText) {
      const root = scope();
      if (!root.contains(element) || !visible(element)) return null;
      const rule = rules.find(rule => element.matches(rule.target));
      if (!rule) return null;
      const reading = fields(element, rule, cleanText);
      const parent = rule.includeScope && root !== element && root !== document
        ? rules.find(candidate => root.matches(candidate.target)) : null;
      const imageUrls = parent ? imagesFrom(root, parent) : imagesFrom(element, rule);
      const parentText = parent ? fields(root, parent, cleanText).text : "";
      return {...reading, parentText, imageUrls};
    }

    return {site, label:config.label, selector, scope, extract};
  }

  return {conversation, web};
})();
