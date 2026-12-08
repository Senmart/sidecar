import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("site adapter prompt files exist and include required guidance", () => {
  const extPrompt = fs.readFileSync(path.join(root, "extension/config/site-adapter-prompt.md"), "utf8");
  const docPrompt = fs.readFileSync(path.join(root, "docs/SITE_ADAPTER_PROMPT.md"), "utf8");

  for (const content of [extPrompt, docPrompt]) {
    assert.match(content, /旗舰模型/);
    assert.match(content, /中等思考强度/);
    assert.match(content, /ego lite --headless/);
    assert.match(content, /local\/sites\/xiaohongshu\.json/);
    assert.match(content, /extension\/site-adapters\.js/);
    assert.match(content, /\{\{SITE_HOST\}\}/);
    assert.match(content, /\{\{SITE_URL\}\}/);
  }
});

test("xiaohongshu site adapter manifest is valid and marked publicOrigin", () => {
  const raw = fs.readFileSync(path.join(root, "local/sites/xiaohongshu.json"), "utf8");
  const site = JSON.parse(raw);
  assert.equal(site.id, "xiaohongshu");
  assert.equal(site.publicOrigin, true);
  assert.equal(site.kind, "web");
  assert.ok(Array.isArray(site.capture?.blocks) && site.capture.blocks.length > 0);
});

test("pack-extension.sh bundles site-adapter-prompt.md", () => {
  const script = fs.readFileSync(path.join(root, "engine/scripts/pack-extension.sh"), "utf8");
  assert.match(script, /"config\/site-adapter-prompt\.md"/);
});
