const BRIDGE_BASE = "http://127.0.0.1:8791/";

export async function bridgeRequest(endpoint, payload, timeoutMs = 120000) {
  const response = await fetch(BRIDGE_BASE + endpoint, {
    method: "POST",
    redirect: "error",
    credentials: "omit",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "本机服务请求失败。");
  return data;
}

export async function fetchCompanionStatus() {
  try {
    const res = await fetch(BRIDGE_BASE + "status", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(1600)
    });
    const data = await res.json();
    if (res.ok && data.service === "sidecar") {
      const catalogData = await bridgeRequest("catalog", {});
      return {
        ...data,
        sites: catalogData.sites || [],
        domains: catalogData.domains || [],
        personas: catalogData.personas || []
      };
    }
  } catch {
    /* A disconnected companion is a supported configuration. */
  }
  return null;
}
