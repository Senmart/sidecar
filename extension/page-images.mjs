const imageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
const maxImages = 18;
const maxBytes = 9 * 1024 * 1024;

function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function loadPageImages(urls) {
  const list = [...new Set(urls)];
  if (list.length > maxImages) throw new Error("笔记图片超出单次分析上限。");
  const images = [];
  let bytes = 0;
  for (const source of list) {
    const url = new URL(source);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("笔记图片地址无效。");
    const res = await fetch(url, {credentials:"omit", redirect:"error", signal:AbortSignal.timeout(8000)});
    const mime = res.headers.get("Content-Type")?.split(";")[0];
    if (!res.ok || !imageTypes.has(mime) || !res.body) throw new Error("有笔记图片暂时无法读取。");
    const reader = res.body.getReader();
    const parts = [];
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) {
          await reader.cancel();
          throw new Error("笔记图片超出单次分析上限。");
        }
        parts.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    images.push(await dataUrl(new Blob(parts, {type:mime})));
  }
  return images;
}
