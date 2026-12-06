// Server integration test: boots the app and exercises the full HTTP flow.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import sharp from "sharp";
import AdmZip from "adm-zip";

const PORT = 4199;
const BASE = `http://127.0.0.1:${PORT}`;
let server;

before(async () => {
  server = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname.replace(/^\/(\w):/, "$1:"),
    env: { ...process.env, PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
  // Wait for the server to accept connections.
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("server did not start");
});

after(() => server && server.kill());

async function uploadFixture() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240">
    <rect width="240" height="240" fill="#ffffff"/>
    <circle cx="120" cy="100" r="70" fill="#e23b3b"/>
    <rect x="60" y="170" width="120" height="40" rx="12" fill="#2b2b2b"/>
  </svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const fd = new FormData();
  fd.append("image", new Blob([png], { type: "image/png" }), "fixture.png");
  const res = await fetch(`${BASE}/api/upload`, { method: "POST", body: fd });
  if (res.status !== 200) throw new Error(`upload failed: ${res.status} ${await res.text()}`);
  return res.json();
}

test("health reports formats and engine status", async () => {
  const res = await fetch(`${BASE}/api/health`);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.ok(body.formats.length >= 10, `formats ${body.formats.length}`);
  assert.ok(body.formats.every((f) => f.ext && f.machines));
  assert.equal(typeof body.ai.available, "boolean");
});

test("upload -> digitize -> stats", async () => {
  const up = await uploadFixture();
  assert.ok(up.jobId);
  assert.ok(up.image.thumb.startsWith("data:image/png"));
  assert.ok(up.image.contentAspect > 0);
  // Square source: aspect ~1 minus the white margin at the bottom (rect ends at 210/240).
  assert.ok(Math.abs(up.image.contentAspect - 1) < 0.35, `aspect ${up.image.contentAspect}`);

  const res = await fetch(`${BASE}/api/digitize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jobId: up.jobId,
      options: { widthMm: 70, heightMm: 70, colors: 4, bgMode: "auto", bgTolerance: 40 },
    }),
  });
  if (res.status !== 200) throw new Error(`digitize failed: ${res.status} ${await res.text()}`);
  const body = await res.json();
  assert.ok(body.previewSvg.includes("<svg"));
  assert.ok(body.artSvg.includes("<svg"));
  assert.ok(body.stats.stitchCount > 200);
  assert.ok(Math.abs(body.stats.widthMm - 70) <= 2, `width ${body.stats.widthMm}`);
  assert.ok(Math.abs(body.stats.heightMm - 70) <= 2, `height ${body.stats.heightMm}`);
  assert.ok(body.stats.threads.length >= 2, JSON.stringify(body.stats.threads));
  assert.ok(body.stats.notes.length >= 0);
});

test("digitize rejects unknown job and bad sizes", async () => {
  const bad = await fetch(`${BASE}/api/digitize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobId: "nope", options: {} }),
  });
  assert.equal(bad.status, 410);

  const up = await uploadFixture();
  const tiny = await fetch(`${BASE}/api/digitize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobId: up.jobId, options: { widthMm: -40, heightMm: -10 } }),
  });
  assert.equal(tiny.status, 200); // clamped to safe minimums rather than failing
  const body = await tiny.json();
  assert.ok(body.stats.widthMm >= 4);
});

test("export: single format and full zip", async () => {
  const up = await uploadFixture();
  const options = { widthMm: 50, heightMm: 50, colors: 3, bgMode: "auto" };

  const single = await fetch(`${BASE}/api/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobId: up.jobId, options, format: "dst", name: "smoke" }),
  });
  if (single.status !== 200) throw new Error(`export dst failed: ${single.status} ${await single.text()}`);
  const bytes = Buffer.from(await single.arrayBuffer());
  assert.ok(bytes.length > 500, `dst size ${bytes.length}`);
  assert.match(single.headers.get("content-disposition") || "", /smoke\.dst/);

  const zipRes = await fetch(`${BASE}/api/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobId: up.jobId, options, name: "smoke" }),
  });
  if (zipRes.status !== 200) throw new Error(`export zip failed: ${zipRes.status} ${await zipRes.text()}`);
  const zipBuf = Buffer.from(await zipRes.arrayBuffer());
  const zip = new AdmZip(zipBuf);
  const names = zip.getEntries().map((e) => e.entryName);
  for (const ext of ["dst", "pes", "jef", "exp", "vp3", "xxx", "hus", "vip", "pec", "zhs"]) {
    assert.ok(names.includes(`smoke.${ext}`), `missing smoke.${ext} in ${names.join(", ")}`);
  }
  assert.ok(names.some((n) => n.endsWith("-stitches.svg")));
  assert.ok(names.some((n) => n.endsWith("-preview.png")));
  assert.ok(names.some((n) => n.endsWith("-info.txt")));
});

test("upload rejects non-images", async () => {
  const fd = new FormData();
  fd.append("image", new Blob([Buffer.from("not an image")], { type: "text/plain" }), "evil.txt");
  const res = await fetch(`${BASE}/api/upload`, { method: "POST", body: fd });
  assert.ok(res.status >= 400, `status ${res.status}`);
});
