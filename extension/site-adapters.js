// Interpret local site capture rules inside the content script's isolated world.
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
    return configs.find(config => {
      if (!config?.capture || config.origin !== location.origin) return false;
      if (kind === "chat") return config.kind === "chat" || config.kind === "desk-chat";
      return config.kind === kind;
    });
  }

  function textOf(element, omitSelector) {
    if (!omitSelector && !element.querySelector("br")) return element.textContent.trim();
    const copy = element.cloneNode(true);
    queryAll(copy, omitSelector).forEach(node => node.remove());
    copy.querySelectorAll("br").forEach(node => node.replaceWith("\n"));
    return copy.textContent.trim();
  }

  function conversation(configs) {
    const config = match(configs, "chat");
    if (!Array.isArray(config?.capture.views)) return null;
    const views = config.capture.views.filter(rule =>
      typeof rule?.pathPrefix === "string" && /^\/[^/]+\/$/.test(rule.pathPrefix) &&
      typeof rule.adapter === "string" && typeof rule.idAttribute === "string" &&
      [rule.rows, rule.body, rule.outgoing].every(validSelector) &&
      (rule.readOnly === true || validSelector(rule.composer)) &&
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
          zh = queryAll(row, rule.translation).map(node => node.innerText.trim()).filter(Boolean).join("\n\n");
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
      if (!current) return {reason:"当前会话未就绪，请重新读取。"};
      const sameThread = context?.threadKey
        ? current.threadKey === context.threadKey
        : current.hash === context?.hash;
      if (!sameThread) return {reason:"会话已切换，请重新核对。"};
      if (view()?.readOnly) return {reason:"此会话仅支持伴读。"};
      const inputs = queryAll(document, view()?.composer).filter(element =>
        visible(element) && !element.disabled && !element.readOnly
      );
      if (inputs.length !== 1) return {reason:"当前会话没有可用的回复框。"};
      if ((inputs[0].value || inputs[0].textContent || "").trim()) return {reason:"回复框已有草稿，请先处理现有内容。"};
      return {input:inputs[0]};
    }

    return {
      label, read, replyInput,
      thread:() => view() ? location.pathname : "",
      adapter:() => view()?.adapter || views[0].adapter
    };
  }

  function web(configs) {
    const chatSite = match(configs, "chat");
    const listPage = chatSite?.capture.browsePaths?.includes(location.pathname.replace(/\/$/, ""));
    const config = listPage ? chatSite : match(configs, "web");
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

    function authorProfileKey(url) {
      if (!url) return "";
      try {
        const parsed = new URL(url, location.origin);
        return parsed.pathname.replace(/\/+$/, "");
      } catch {
        return "";
      }
    }

    function parseLikeCount(element) {
      const sel = config.capture.likeCount;
      if (!sel) return 0;
      const raw = queryAll(element, sel)[0]?.innerText?.trim() || "";
      if (!raw) return 0;
      const num = parseFloat(raw.replace(/[^\d.]/g, ""));
      if (!Number.isFinite(num)) return 0;
      if (/[万w]/i.test(raw)) return Math.round(num * 10000);
      if (/k/i.test(raw)) return Math.round(num * 1000);
      return Math.round(num);
    }

    function classifyCommentValue(text, speakerRole, likeCount = 0) {
      const stripped = (text || "").replace(/[\s\p{P}\p{S}]+/gu, "");
      if (!stripped) return "low";
      const waterPattern = /^(蹲|求|求链接|已私|私信|好美|好看|美哭|收藏了|学习了|赞|赞同|666|哈哈+|顶|mark|马住|同问|dd|谢谢分享|感谢分享|支持|厉害|绝了|太强了|爱了|冲|打卡|来了)+[!！。.~～]*$/i;
      if (waterPattern.test(text.trim())) return "low";
      if (speakerRole !== "op" && stripped.length < 8) return "low";
      if (speakerRole === "op" && stripped.length >= 10) return "high";
      if (stripped.length >= 22 || likeCount >= 10) return "high";
      if (/[？?]|但是|不过|其实|为什么|怎么|区别|成本|对比|避坑|实测|逻辑|建议/.test(text)) return "high";
      return "normal";
    }

    function roleOfComment(element, author, authorUrl, postAuthor, postAuthorKey) {
      const key = authorProfileKey(authorUrl);
      const badgeSel = config.capture.authorBadge;
      const badgeText = badgeSel ? queryAll(element, badgeSel).map(el => el.innerText.trim()).join(" ") : "";
      const isOp = Boolean(
        (postAuthorKey && key && key === postAuthorKey) ||
        /作者|博主|楼主/.test(badgeText) ||
        (postAuthor && author && author === postAuthor && !key)
      );
      const replyToSel = config.capture.replyTo;
      const replyTo = replyToSel ? (queryAll(element, replyToSel)[0]?.innerText?.trim() || "") : "";
      const speakerRole = isOp ? "op" : "passerby";
      const roleLabel = isOp
        ? "博主本人"
        : (replyTo ? `路人 · 回复 @${replyTo.slice(0, 16)}` : "路人");
      return {speakerRole, replyTo, roleLabel};
    }

    function commentItems(root, cleanText, postAuthor, postAuthorKey) {
      const commentSel = validSelector(config.capture.commentSelector)
        ? config.capture.commentSelector
        : rules.filter(r => r.includeScope).map(r => r.target).join(", ");
      if (!commentSel) return [];
      return queryAll(root, commentSel).filter(visible).map(el => {
        const rule = rules.find(r => el.matches(r.target));
        if (!rule) return null;
        const base = fields(el, rule, cleanText);
        if (!base.text) return null;
        const likeCount = parseLikeCount(el);
        const role = roleOfComment(el, base.author, base.authorUrl, postAuthor, postAuthorKey);
        const valueTier = classifyCommentValue(base.text, role.speakerRole, likeCount);
        return {
          el,
          author: base.author || "评论用户",
          text: base.text.slice(0, 450),
          likeCount,
          valueTier,
          ...role
        };
      }).filter(Boolean);
    }

    function extract(element, cleanText) {
      const root = scope();
      if (!root.contains(element) || !visible(element)) return null;
      const rule = rules.find(rule => element.matches(rule.target));
      if (!rule) return null;
      const reading = fields(element, rule, cleanText);
      const parentRule = root !== document ? rules.find(candidate => root.matches(candidate.target)) : null;
      const postFields = parentRule ? fields(root, parentRule, cleanText) : null;
      const postAuthor = postFields?.author || (root === element ? reading.author : "");
      const postAuthorKey = authorProfileKey(postFields?.authorUrl || (root === element ? reading.authorUrl : ""));
      const parent = rule.includeScope && root !== element && root !== document ? parentRule : null;
      const imageUrls = parent ? imagesFrom(root, parent) : imagesFrom(element, rule);
      const parentText = parent ? (postFields?.text || "") : "";
      const focusKind = rule.includeScope ? "comment" : (root !== document && element === root ? "post" : "block");
      if (focusKind === "post") {
        const allComments = commentItems(root, cleanText, postAuthor, postAuthorKey);
        const threadComments = allComments
          .filter(c => c.valueTier !== "low")
          .slice(0, 8)
          .map(({el: _el, ...rest}) => rest);
        return {
          ...reading,
          parentText,
          imageUrls,
          focusKind,
          speakerRole: "op",
          roleLabel: "博主本人",
          valueTier: "high",
          postAuthor,
          threadComments
        };
      }
      if (focusKind === "comment") {
        const likeCount = parseLikeCount(element);
        const role = roleOfComment(element, reading.author, reading.authorUrl, postAuthor, postAuthorKey);
        const valueTier = classifyCommentValue(reading.text, role.speakerRole, likeCount);
        const group = validSelector(config.capture.commentGroup) && element.closest(config.capture.commentGroup);
        const allComments = commentItems(group || root, cleanText, postAuthor, postAuthorKey);
        const idx = allComments.findIndex(c => c.el === element);
        const aboveComments = (idx > 0 ? allComments.slice(Math.max(0, idx - 6), idx) : [])
          .filter(c => c.valueTier !== "low")
          .slice(-4)
          .map(({el: _el, ...rest}) => rest);
        return {
          ...reading,
          parentText,
          imageUrls,
          focusKind,
          ...role,
          valueTier,
          postAuthor,
          aboveComments
        };
      }
      return {...reading, parentText, imageUrls, focusKind, browseLabel:rule.browseLabel || ""};
    }

    const hasDetailScope = () => Boolean(config.capture.scope && firstVisible(document, config.capture.scope));
    const detailOnlyAuto = Boolean(config.capture.detailOnlyAuto);
    const browseSelector = rules.filter(rule => rule.browseLabel).map(rule => rule.target).join(", ");
    const replyTrigger = validSelector(config.capture.replyTrigger) ? config.capture.replyTrigger : "";
    const extractMainPost = cleanText => {
      const root = scope();
      return root !== document ? extract(root, cleanText) : null;
    };

    function replyInput(context) {
      const root = scope();
      if (listPage || root === document) return {reason:"当前是浏览页面，请打开详情后再填入。"};
      if (config.capture.replyBanner) {
        const banner = firstVisible(root, config.capture.replyBanner);
        if (context?.focusKind === "comment") {
          const name = banner && queryAll(banner, config.capture.replyAuthor)[0]?.innerText.trim();
          const excerpt = banner && queryAll(banner, config.capture.replyExcerpt)[0]?.innerText.trim();
          const normalized = value => (value || "").replace(/\s+/g, "");
          if (!name || !context.author || name.replace(/^回复\s*@?/, "").replace(/[：:]$/, "").trim() !== context.author ||
              !excerpt || !normalized(context.text).includes(normalized(excerpt))) {
            return {reason:"请先点击目标评论的回复，再核对填入。"};
          }
        } else if (banner) return {reason:"页面正在回复评论，请先退出评论回复再回主帖。"};
      }
      const inputs = queryAll(root, config.capture.composer).filter(el =>
        visible(el) && !el.disabled && !el.readOnly && (el.isContentEditable || el.tagName === "TEXTAREA"));
      return inputs.length === 1 ? {input:inputs[0]} : {reason:"请先打开当前详情的回复框。"};
    }
    return {site, listPage, browseSelector, replyInput:listPage || config.capture.composer ? replyInput : null, label:config.label, selector, scope, extract, hasDetailScope, detailOnlyAuto, replyTrigger, extractMainPost};
  }

  return {conversation, web};
})();
