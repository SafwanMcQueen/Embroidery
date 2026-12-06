// End-to-end pipeline test: image -> digitize -> all formats -> round-trip.
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  readDst, readPes, readJef, readExp, readVp3, readXxx,
} from "@guillaumemmm/tsembroidery";
import { digitize, normalizeOptions, DENSITY_PRESETS } from "../src/digitizer.js";
import { exportFormats, buildZip, FORMATS } from "../src/export.js";
import { quantize, autoBackgroundMask } from "../src/quantize.js";
import { marchingSquares, buildComponents, loopArea, simplifyLoop } from "../src/trace.js";

function testImage() {
  // 300x300 transparent canvas: red circle, blue square, green triangle.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300">
    <circle cx="105" cy="105" r="70" fill="#d81f26"/>
    <rect x="160" y="40" width="110" height="110" fill="#1f5fd8"/>
    <path d="M150 290 L40 160 L260 160 Z" fill="#1fa84f"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

test("trace: square with a hole becomes one component with a hole", () => {
  const w = 60, h = 60;
  const mask = new Uint8Array(w * h);
  for (let y = 10; y < 50; y++)
    for (let x = 10; x < 50; x++) {
      const hole = x > 22 && x < 38 && y > 22 && y < 38;
      mask[y * w + x] = hole ? 0 : 1;
    }
  const loops = marchingSquares(mask, w, h);
  assert.equal(loops.length, 2);
  const { components, dropped } = buildComponents(loops, { eps: 0.5, minArea: 4 });
  assert.equal(dropped, 0);
  assert.equal(components.length, 1);
  assert.equal(components[0].holes.length, 1);
  const outerArea = Math.abs(loopArea(components[0].outer));
  const holeArea = Math.abs(loopArea(components[0].holes[0]));
  assert.ok(outerArea > holeArea, "outer must be larger than hole");
  assert.ok(Math.abs(components[0].area - (outerArea - holeArea)) < 1e-6);
});

test("trace: simplification keeps a circle round but shortens noise", () => {
  const pts = [];
  for (let i = 0; i < 360; i++) {
    const a = (i * Math.PI) / 180;
    pts.push([50 + 30 * Math.cos(a), 50 + 30 * Math.sin(a)]);
  }
  const simplified = simplifyLoop(pts, 0.5);
  assert.ok(simplified.length < 360 && simplified.length > 30);
  const area = Math.abs(loopArea(simplified));
  assert.ok(Math.abs(area - Math.PI * 900) / (Math.PI * 900) < 0.02, `circle area ${area}`);
});

test("quantize: finds the dominant colors", async () => {
  const { data, info } = await sharp({
    create: { width: 60, height: 60, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([
      { input: await sharp({ create: { width: 30, height: 60, channels: 3, background: "#ff0000" } }).png().toBuffer(), top: 0, left: 0 },
      { input: await sharp({ create: { width: 30, height: 60, channels: 3, background: "#0000ff" } }).png().toBuffer(), top: 0, left: 30 },
    ])
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { palette, index } = quantize(data, info.width, info.height, 4);
  assert.ok(palette.length >= 2 && palette.length <= 4, `palette ${palette.length}`);
  const used = new Set([...index].filter((i) => i >= 0));
  assert.equal(used.size, palette.length, "every palette color is used");
  // Colors should be close to pure red/blue.
  const near = (c, r, g, b) => Math.abs(c.r - r) < 40 && Math.abs(c.g - g) < 40 && Math.abs(c.b - b) < 40;
  assert.ok(palette.some((c) => near(c, 255, 0, 0)));
  assert.ok(palette.some((c) => near(c, 0, 0, 255)));
});

test("auto background mask removes a uniform border color", async () => {
  const { data, info } = await sharp({
    create: { width: 40, height: 40, channels: 3, background: "#ffffff" },
  })
    .composite([{ input: await sharp({ create: { width: 16, height: 16, channels: 3, background: "#000000" } }).png().toBuffer(), top: 12, left: 12 }])
    .raw()
    .toBuffer({ resolveWithObject: true });
  const mask = autoBackgroundMask(data, info.width, info.height, 40);
  assert.equal(mask[0], 1, "corner is background");
  assert.equal(mask[20 * info.width + 20], 0, "center shape is foreground");
});

test("digitize: three shapes become stitches at the requested size", async () => {
  const img = await testImage();
  const { previewSvg, artSvg, stats } = await digitize(img, {
    widthMm: 80,
    heightMm: 60,
    colors: 4,
    density: "standard",
  });
  assert.ok(previewSvg.includes("<svg"));
  assert.ok(artSvg.includes("#"));
  assert.ok(stats.stitchCount > 300, `stitches ${stats.stitchCount}`);
  assert.equal(stats.threads.length, 3, `threads: ${JSON.stringify(stats.threads)}`);
  assert.ok(Math.abs(stats.widthMm - 80) <= 1.5, `width ${stats.widthMm}`);
  assert.ok(Math.abs(stats.heightMm - 60) <= 1.5, `height ${stats.heightMm}`);
  assert.ok(stats.colorChanges >= 2);
  for (const t of stats.threads) assert.ok(t.stitches > 0);
});

test("digitize: option clamping is defensive", () => {
  const o = normalizeOptions({ widthMm: -5, heightMm: "abc", colors: 999, density: "nope", bgMode: "zzz" });
  assert.equal(o.widthMm, 5);
  assert.equal(o.heightMm, 100);
  assert.equal(o.colors, 16);
  assert.equal(o.density, "standard");
  assert.equal(o.bgMode, "none");
  assert.ok(DENSITY_PRESETS[o.density].rowSpacing > 0);
});

test("export: every format is written and readable back", async () => {
  const img = await testImage();
  const { pattern, stats, artSvg, previewSvg } = await digitize(img, {
    widthMm: 60,
    heightMm: 60,
    colors: 4,
  });
  const { files, errors } = await exportFormats(pattern, {
    name: "unit-test",
    formats: FORMATS.map((f) => f.ext),
    artSvg,
    previewSvg,
    stats,
  });
  assert.deepEqual(errors, [], `export errors: ${JSON.stringify(errors)}`);
  const names = files.map((f) => f.name);
  for (const fmt of FORMATS) {
    assert.ok(names.includes(`unit-test.${fmt.ext}`), `missing .${fmt.ext}`);
  }
  assert.ok(names.some((n) => n.endsWith("-stitches.svg")));
  assert.ok(names.some((n) => n.endsWith("-info.txt")));
  assert.ok(names.some((n) => n.endsWith("-preview.png")));

  const readers = { dst: readDst, pes: readPes, jef: readJef, exp: readExp, vp3: readVp3, xxx: readXxx };
  for (const [ext, read] of Object.entries(readers)) {
    const file = files.find((f) => f.name === `unit-test.${ext}`);
    assert.ok(file.data.length > 500, `.${ext} too small: ${file.data.length}`);
    const back = read(new Uint8Array(file.data));
    const n = back.countStitches();
    assert.ok(n > 300, `.${ext} round-trip stitches: ${n}`);
    const ext2 = back.extents();
    const wm = (ext2.maxX - ext2.minX) / 10;
    const hm = (ext2.maxY - ext2.minY) / 10;
    assert.ok(Math.abs(wm - stats.widthMm) <= 1.5, `.${ext} width ${wm} vs ${stats.widthMm}`);
    assert.ok(Math.abs(hm - stats.heightMm) <= 1.5, `.${ext} height ${hm} vs ${stats.heightMm}`);
  }
  for (const fmt of FORMATS.filter((f) => f.via === "ricuci")) {
    const file = files.find((f) => f.name === `unit-test.${fmt.ext}`);
    assert.ok(file.data.length > 500, `.${fmt.ext} too small: ${file.data.length}`);
  }

  const zip = buildZip(files);
  assert.ok(zip.length > 2000);
  const dir = mkdtempSync(path.join(tmpdir(), "sf-test-"));
  try {
    const zipPath = path.join(dir, "all.zip");
    writeFileSync(zipPath, zip);
    assert.ok(existsSync(zipPath));
    const AdmZip = (await import("adm-zip")).default;
    const opened = new AdmZip(zipPath);
    assert.equal(opened.getEntries().length, files.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
