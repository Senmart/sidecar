// Generic Desk-style Telegram/Email DOM adapter activated only for enabled site origins.
globalThis.sidecarDesk = (() => {
  function match(siteAdapters) {
    const cfg = (siteAdapters || []).find(
      s => s && s.kind === "desk-chat" && s.origin && location.origin === s.origin.replace(/\/+$/, "")
    );
    if (!cfg) return null;
    const siteLabel = cfg.label || location.hostname;

    function thread() {
      return /^\/(?:telegram|email)\/[^/]+\/?$/.test(location.pathname) ? location.pathname : "";
    }

    function pairButton() {
      return [...document.querySelectorAll("button")].find(el => el.textContent.trim() === "授权此浏览器");
    }

    function read() {
      const path = thread();
      if (!path) return null;
      if (path.startsWith("/email/")) {
        const emailRows = [...document.querySelectorAll("[data-mail-id]")].map(row => {
          const original = [...row.querySelectorAll(".whitespace-pre-wrap.break-words:not(.border-l-2)")];
          const translated = original.map(el => {
            const next = el.nextElementSibling;
            return next?.matches(".whitespace-pre-wrap.break-words.border-l-2") ? next.textContent.trim() : "";
          });
          const text = original.map(el => el.textContent.trim()).filter(Boolean).join("\n\n");
          const zh = translated.length && translated.every(Boolean) ? translated.join("\n\n") : "";
          // The mail view puts direction styling on the card inside the message wrapper.
          const card = row.firstElementChild;
          const isStaff = card?.classList.contains("bg-primary/5") ||
            row.classList.contains("justify-end") || /\b(sent|outgoing|staff)\b/i.test(row.className || "");
          return {id:row.dataset.mailId, role:isStaff ? "staff" : "customer", text, zh};
        }).filter(row => row.text);
        const latestCustomer = [...emailRows].reverse().find(r => r.role === "customer") || emailRows.at(-1);
        return {
          site: siteLabel, adapter: "desk-email", threadKey: location.origin + path,
          author: "邮件", text: latestCustomer?.text || "", messages: emailRows, emailRows,
          hash: JSON.stringify([path, emailRows.map(m => [m.id, m.role, m.text])]),
          translations: JSON.stringify(emailRows.map(m => m.zh)), triggerSource: "manual", timestamp: Date.now()
        };
      }
      const rows = document.querySelectorAll("[data-message-id].justify-start, [data-message-id].justify-end");
      const messages = [];
      let latestCustomer = null;
      for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i];
        if (!row.getClientRects().length) continue;
        const body = [...row.querySelectorAll(".whitespace-pre-wrap.break-words")].find(el =>
          !el.closest('[role="button"], [title*="引用"], .line-clamp-2, [class~="group/zh"]')
        );
        if (!body) continue;
        const copy = body.cloneNode(true);
        copy.querySelectorAll(".float-right, button").forEach(el => el.remove());
        copy.querySelectorAll("br").forEach(el => el.replaceWith("\n"));
        const text = copy.textContent.trim();
        if (!text) continue;
        const role = row.classList.contains("justify-start") ? "customer" : "staff";
        const zh = row.querySelector('[class~="group/zh"] > span')?.innerText.trim() || "";
        messages.unshift({id: row.dataset.messageId, role, text, zh});
        if (role === "customer" && !latestCustomer) latestCustomer = {text, id:row.dataset.messageId};
      }
      return {
        site: siteLabel, author: "客户消息", text: latestCustomer?.text || "", messages,
        adapter: "desk-tg", threadKey: location.origin + path,
        hash: JSON.stringify([path, rows[rows.length-1]?.dataset.messageId, messages.map(m => [m.id,m.role,m.text])]),
        translations: JSON.stringify(messages.map(m => m.zh)), triggerSource: "manual", timestamp: Date.now()
      };
    }

    function replyInput(context) {
      const current = read();
      if (!current || current.hash !== context?.hash) {
        return { reason: "会话或客户消息已变化，请重新读取。" };
      }
      const selector = thread().startsWith("/email/")
        ? 'textarea[placeholder^="写回复"]' : 'textarea[placeholder^="以 "][placeholder$=" 回复…"]';
      const inputs = [...document.querySelectorAll(selector)].filter(el =>
        el.getClientRects().length && !el.disabled && !el.readOnly
      );
      if (inputs.length !== 1) return { reason: "当前会话没有可用的回复框。" };
      if (inputs[0].value.trim()) return { reason: "回复框已有草稿，请先处理现有内容。" };
      return { input: inputs[0] };
    }

    return { label: siteLabel, domain:cfg.domain, thread, read, replyInput, pairButton };
  }

  return { match };
})();
