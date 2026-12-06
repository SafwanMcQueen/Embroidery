// Static consistency checks between the UI files: every element the client
// script reaches for must exist in the markup, and every asset must exist.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "public", "index.html"), "utf8");
const js = readFileSync(join(root, "public", "app.js"), "utf8");

test("UI: every element id used by app.js exists in index.html", () => {
  const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  const used = [...new Set([...js.matchAll(/\$\("([^"]+)"\)/g)].map((m) => m[1]))];
  const missing = used.filter((id) => !htmlIds.has(id));
  assert.deepEqual(missing, [], `missing ids: ${missing.join(", ")}`);
  assert.ok(used.length >= 40, `expected many ids, found ${used.length}`);
});

test("UI: referenced assets exist and there are no external resources", () => {
  const assets = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
  for (const ref of assets) {
    if (/^(data:|https?:|#)/.test(ref)) continue;
    assert.ok(existsSync(join(root, "public", ref)), `missing asset: ${ref}`);
  }
  const external = assets.filter((ref) => /^https?:/.test(ref));
  assert.deepEqual(external, [], `offline app must not load: ${external.join(", ")}`);
  assert.ok(!/<script[^>]+src="https?:/.test(html), "no external scripts");
});

test("UI: digitize button label hooks stay in sync", () => {
  assert.ok(html.includes('class="btn-label"'), "digitize button needs .btn-label span");
  assert.ok(js.includes(".btn-label"), "app.js updates .btn-label");
});
