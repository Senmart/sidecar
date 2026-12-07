export function validateBaseUrl(value) {
  const url = new URL(value);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error("接口地址需要 HTTPS，本机地址也可使用 HTTP。");
  }
  return url.href.replace(/\/+$/, "");
}
