const byId = id => document.getElementById(id);
const setText = (id, value) => { byId(id).textContent = value; };

export function validPersonas(rows) {
  return Array.isArray(rows) && rows.length > 0 && rows.some(p => p && p.enabled !== false) &&
    rows.every(p => p && typeof p.id === "string" && p.id.trim() && typeof p.name === "string" &&
      p.name.trim() && typeof p.profile === "string") && new Set(rows.map(p => p.id)).size === rows.length;
}

function checkbox(text, checked, changed, css, hint = "") {
  const label = document.createElement("label");
  label.className = css;
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  input.addEventListener("change", () => changed(input.checked).catch(report));
  const body = document.createElement("span");
  body.className = "check-body";
  const title = document.createElement("span");
  title.className = "check-title";
  title.textContent = text;
  body.append(title);
  if (hint) {
    const sub = document.createElement("span");
    sub.className = "check-hint";
    sub.textContent = hint;
    body.append(sub);
  }
  label.append(input, body);
  return label;
}

function report(error) { setText("setupMsg", error.message); }

function siteHost(value) {
  const url = new URL(value.includes("://") ? value : "https://" + value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      /[\s*]/.test(url.hostname) || !url.hostname) throw new Error("请输入有效网站域名。");
  return url.hostname;
}

export function setupGuide({
  settings,
  defaultSites,
  getPersonas,
  setPersonas,
  getRemoteConfig,
  saveRemoteConfig,
  getSitePrompt,
  apply,
  check,
  navigate,
}) {
  let state = {sites:{}, domains:{}, docs:[], library:null, personaFile:"", done:false, revision:""};
  let siteInventory = [];
  let inventory = [];
  let connected = false;
  let pending = Promise.resolve();

  function legacyEnabledOrigins() {
    const origins = new Set();
    for (const entry of Object.values(state.domains || {})) {
      if (entry && Array.isArray(entry.sites)) {
        for (const origin of entry.sites) origins.add(origin);
      }
    }
    return origins;
  }
  function chosenSite(site) {
    if (Object.hasOwn(state.sites || {}, site.id)) return Boolean(state.sites[site.id]);
    if (legacyEnabledOrigins().has(site.origin)) return true;
    return site.activation === "whitelist";
  }
  function selectedSites() { return siteInventory.filter(chosenSite); }
  function chosenDomain(domain) {
    if (Object.hasOwn(state.domains || {}, domain.id)) return state.domains[domain.id];
    return null;
  }
  function selectedDomains() { return inventory.filter(chosenDomain); }
  function adapters() {
    const byOrigin = new Map();
    for (const site of selectedSites()) {
      const {id: _id, filePath: _fp, publicOrigin: _po, ...cfg} = site;
      byOrigin.set(site.origin, cfg);
    }
    for (const d of selectedDomains()) {
      const chosen = chosenDomain(d);
      for (const site of d.sites || []) {
        if (!byOrigin.has(site.origin) && (!Array.isArray(chosen?.sites) || chosen.sites.includes(site.origin))) {
          byOrigin.set(site.origin, site);
        }
      }
    }
    return [...byOrigin.values()];
  }
  function write(values) {
    pending = pending.catch(()=>{}).then(() => chrome.storage.local.set(values));
    return pending;
  }
  function reconcile() {
    if (!connected) return pending;
    pending = pending.catch(()=>{}).then(async () => {
      const next = adapters();
      const stored = await chrome.storage.local.get("siteAdapters");
      if (JSON.stringify(stored.siteAdapters || []) !== JSON.stringify(next)) {
        await chrome.storage.local.set({siteAdapters:next});
      }
    });
    return pending;
  }
  function save() {
    const values = structuredClone({setupState:state, settings, personas:getPersonas()});
    if (connected) values.siteAdapters = adapters();
    return write(values);
  }
  async function changed() {
    state.revision = crypto.randomUUID();
    await save();
    await apply(selectedDomains());
    render();
  }
  function syncApiFields() {
    const cfg = getRemoteConfig?.();
    if (!cfg) return;
    byId("setupProviderSelect").value = cfg.provider || "openai";
    byId("setupApiKeyInput").value = cfg.key || "";
    byId("setupBaseUrlInput").value = cfg.baseUrl || "";
    byId("setupModelInput").value = cfg.model || "";
    byId("setupBaseUrlGroup").classList.toggle("hidden", byId("setupProviderSelect").value === "gemini");
  }
  function renderSites() {
    const card = byId("setupSitesCard");
    const list = byId("setupSitesList");
    if (!card || !list) return;
    list.replaceChildren();
    const visible = connected && siteInventory.length > 0;
    card.classList.toggle("hidden", !visible);
    if (!visible) return;
    for (const s of siteInventory) {
      const kindLabel = s.kind === "chat" ? "私域会话" : "公域网页";
      const hint = `${s.origin} · ${kindLabel}`;
      list.append(checkbox(s.label, chosenSite(s), async on => {
        state.sites = {...(state.sites || {}), [s.id]: on};
        await changed();
      }, "domain-check-item", hint));
    }
  }
  function renderDomains() {
    const card = byId("setupDomainsCard");
    const list = byId("setupDomainsList");
    list.replaceChildren();
    const visible = connected && inventory.length > 0;
    card.classList.toggle("hidden", !visible);
    if (!visible) return;
    for (const d of inventory) {
      const chosen = chosenDomain(d);
      const originsText = d.defaultOrigins?.length ? `默认站点：${d.defaultOrigins.join("、")}` : "按需手动挂载";
      const pathHint = d.dirPath ? `${originsText} · ${d.dirPath}` : originsText;
      list.append(checkbox(d.label, Boolean(chosen), async on => {
        if (on) state.domains[d.id] = {files:[...d.files]};
        else state.domains[d.id] = null;
        await changed();
      }, "domain-check-item", pathHint));
      if (!chosen) continue;
      if (d.files.length) {
        const groupLabel = document.createElement("div");
        groupLabel.className = "domain-group-label";
        groupLabel.textContent = "参考文件（勾选后参与拟稿检索）";
        list.append(groupLabel);
        const sortedFiles = [...d.files].sort((a, b) => {
          const aName = a.split("/").pop() || a;
          const bName = b.split("/").pop() || b;
          return aName.localeCompare(bName, "en", { sensitivity: "base", numeric: true }) ||
            a.localeCompare(b, "en", { sensitivity: "base", numeric: true });
        });
        for (const f of sortedFiles) {
          const role = d.fileRoles?.[f] || (f.endsWith(".pdf") ? "PDF 附件资料" : "参考文档");
          list.append(checkbox(f, (chosen.files || []).includes(f), async on => {
            state.domains[d.id] = chosen;
            chosen.files = (chosen.files || []).filter(v => v !== f);
            if (on) chosen.files.push(f);
            await changed();
          }, "domain-check-item domain-child", role));
        }
      }
    }
  }
  function render() {
    renderSites();
    renderDomains();
    const grid = byId("setupSitesGrid");
    grid.replaceChildren();
    for (const site of new Set([...defaultSites,...settings.whitelist])) {
      const on = settings.whitelist.includes(site);
      grid.append(checkbox(site,on,async enabled => {
        settings.whitelist = settings.whitelist.filter(s => s !== site);
        if (enabled) settings.whitelist.push(site);
        await changed();
      }, "site-toggle-chip" + (on ? " active" : "")));
    }
    setText("importLibStatus", state.library?.name || "未导入");
    setText("importDocsStatus", state.docs.map(d=>d.name).join("、") || "未导入");
    setText("importPersonasStatus", state.personaFile || "使用内置 "+getPersonas().length+" 个人设");
    byId("clearLibBtn").classList.toggle("hidden", !state.library);
    byId("clearDocsBtn").classList.toggle("hidden", !state.docs.length);
    const siteCount = connected ? selectedSites().length : Object.values(state.sites || {}).filter(Boolean).length;
    const domainCount = connected ? selectedDomains().length : Object.values(state.domains || {}).filter(Boolean).length;
    const importedCount = state.docs.length + Number(Boolean(state.library));
    setText("envPrivacyDesc",
      `当前状态：本机服务 ${connected ? "已连接" : "未连接"} · 站点适配 ${siteCount} 个 · 业务资料包 ${domainCount} 个 · 导入资料 ${importedCount} 份。草稿会经本机 Codex 或配置的备用 API 生成。`);
    const preview = byId("setupSitePromptPreview");
    if (preview && getSitePrompt) preview.textContent = getSitePrompt(byId("setupSiteInput")?.value.trim());
  }
  function environment(status, hasKey) {
    connected = Boolean(status);
    siteInventory = status?.sites || [];
    inventory = status?.domains || [];
    const cli = Boolean(status?.codex);
    const ready = cli || hasKey;

    const badge = byId("blueprintModeBadge");
    badge.textContent = cli ? "本机服务就绪" : hasKey ? "已配好备用 API" : "待配置";
    badge.className = "blueprint-badge " + (ready ? "ok" : "warn");
    byId("bpStepModel").className = "bp-step " + (ready ? "ok" : "warn");

    setText("envBridgeDesc", cli
      ? `已连接（${settings.localModel} · ${settings.reasoning} · ${settings.tier}）`
      : connected
        ? "本机服务已连接，但未检测到 Codex CLI，请改用下方备用 API"
        : "未连接 127.0.0.1:8791，请在源码目录运行启动命令或改用下方 API");
    byId("envBridgeDot").className = "env-dot " + (cli ? "ok" : "warn");
    byId("bridgeCmdBox").classList.toggle("hidden", connected);

    const providerLabel = settings.fallbackProvider === "gemini" ? "Gemini" : "OpenAI 兼容";
    const remoteDesc = settings.remoteModel ? `${providerLabel} · ${settings.remoteModel}` : providerLabel;
    setText("envModelDesc", cli
      ? `当前使用本机 Codex。`
      : hasKey
        ? `已配置远端 API（${remoteDesc}），首次拟稿时可验证。`
        : "还没配置 AI 服务：请启动本机服务或在下方填 API Key。");
    byId("envModelDot").className = "env-dot " + (ready ? "ok" : "warn");

    const apiDetails = byId("setupApiDetails");
    if (!ready) apiDetails.open = true;
    setText("setupApiSummary", cli
      ? "方式 B · 备用 API（可选，本机离线时自动切换）"
      : hasKey
        ? `方式 B · 已配好备用 API（${remoteDesc}）`
        : "方式 B · 或使用备用 API（无需启动本机服务）");

    const finishBtn = byId("finishSetupBtn");
    if (finishBtn) {
      finishBtn.disabled = !ready;
      finishBtn.title = ready ? "开始使用" : "请先在第 1 步启动本机服务或保存 API Key";
    }

    syncApiFields();
    render();
  }
  function handle(id, fn) {
    const el = byId(id);
    if (el) el.onclick = () => Promise.resolve().then(fn).catch(report);
  }
  handle("recheckEnvBtn", check);
  handle("openSetupBtn", async () => { navigate("setup"); await check(); });
  byId("setupProviderSelect").onchange = () => {
    byId("setupBaseUrlGroup").classList.toggle("hidden", byId("setupProviderSelect").value === "gemini");
  };
  handle("saveSetupApiBtn", async () => {
    const provider = byId("setupProviderSelect").value;
    const key = byId("setupApiKeyInput").value.trim();
    const baseUrl = byId("setupBaseUrlInput").value.trim();
    const model = byId("setupModelInput").value.trim();
    if (!key) throw new Error("请填写 API Key。");
    setText("setupApiMsg", "正在保存…");
    await saveRemoteConfig({provider, key, baseUrl, model});
    setText("setupApiMsg", "已保存，可用一条测试消息验证。");
  });
  handle("copyBridgeCmdBtn", async () => {
    const cmd = byId("bridgeCmdInput").value.trim() || 'cd "/path/to/sidecar" && python3 engine/bridge/server.py';
    await navigator.clipboard.writeText(cmd);
    setText("setupMsg", "已复制命令，请将路径替换为你的 Sidecar 文件夹后在终端运行。");
  });
  for (const id of ["finishSetupBtn","skipSetupBtn"]) handle(id, async () => {
    state.done = true; await save(); await apply(selectedDomains()); navigate("live");
  });
  handle("setupSiteAddBtn", async () => {
    const input = byId("setupSiteInput");
    const site = siteHost(input.value.trim());
    settings.whitelist = [...new Set([...settings.whitelist,site])]; input.value = ""; await changed();
  });
  const setupSiteInput = byId("setupSiteInput");
  if (setupSiteInput && getSitePrompt) {
    setupSiteInput.addEventListener("input", () => {
      const preview = byId("setupSitePromptPreview");
      if (preview) preview.textContent = getSitePrompt(setupSiteInput.value.trim());
    });
  }
  if (byId("copySetupSitePromptBtn") && getSitePrompt) {
    handle("copySetupSitePromptBtn", async () => {
      const host = byId("setupSiteInput")?.value.trim() || "";
      const prompt = getSitePrompt(host);
      if (!prompt) return;
      await navigator.clipboard.writeText(prompt);
      setText("setupSitePromptMsg", host ? `已复制（目标：${host}）` : "已复制提示词");
    });
  }
  for (const kind of ["Lib","Docs","Personas"]) {
    const input = byId("import"+kind+"File");
    handle("import"+kind+"Btn", () => input.click());
    input.onchange = async () => {
      try {
        const files = Array.from(input.files || []);
        if (!files.length) return;
        if (files.some(f => f.size > 160000) || files.reduce((n,f)=>n+f.size,0)>200000)
          throw new Error("本次导入请控制在 200 KB 内，单份不超过 160 KB。");
        const rows = await Promise.all(files.map(async f=>({name:f.name,text:await f.text()})));
        if (kind === "Personas") {
          const list = rows.flatMap(r => {
            const parsed = JSON.parse(r.text);
            return Array.isArray(parsed) ? parsed : [parsed];
          });
          if (!validPersonas(list)) throw new Error("人设 JSON 需要唯一 ID、名称、profile，以及至少一个启用的人设。");
          setPersonas(list); state.personaFile = rows.map(r => r.name).join("、");
        } else {
          const library = kind === "Lib" ? rows[0] : state.library;
          const docs = kind === "Docs" ? [...new Map([...state.docs,...rows].map(r=>[r.name,r])).values()] : state.docs;
          if (new Blob([JSON.stringify({library,docs})]).size > 200000) throw new Error("话术与背景资料合计最多 200 KB。");
          Object.assign(state,{library,docs});
        }
        await changed(); setText("setupMsg","已导入。");
      } catch (e) { report(e); } finally {input.value = "";}
    };
  }
  handle("clearLibBtn", async()=>{state.library=null;await changed();});
  handle("clearDocsBtn", async()=>{state.docs=[];await changed();});
  handle("exportPersonasBtn", () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(getPersonas(), null, 2)], {type: "application/json"}));
    const link = document.createElement("a");
    link.href = url; link.download = "personas.json"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  return {
    restore(saved) { if (saved) state={...state,...saved,sites:{...(saved.sites||{})},domains:{...(saved.domains||{})}}; },
    selectedSites, selectedDomains, environment,
    reconcile,
    get done() {return state.done;},
    get revision() {return state.revision;},
    files(id) {return state.domains[id]?.files || [];},
    knowledge() {return [state.library,...state.docs].filter(Boolean);}
  };
}
