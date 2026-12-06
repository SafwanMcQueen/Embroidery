// Neural background-removal test. The model downloads once from Hugging Face
// (cached locally afterwards); if the engine or model cannot load, the test
// skips instead of failing so the suite still runs fully offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { removeBackground, aiStatus } from "../src/ai.js";
import { digitize } from "../src/digitizer.js";

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="240">
  <rect width="300" height="240" fill="#ffffff"/>
  <circle cx="150" cy="110" r="75" fill="#d92b2b"/>
  <rect x="80" y="195" width="140" height="30" fill="#1c1c1c"/>
</svg>`;

test("AI: neural background removal separates subject from background", async (t) => {
  const status = await aiStatus();
  if (!status.available) return t.skip(`engine unavailable: ${status.reason}`);
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  let matte;
  try {
    matte = await removeBackground(png);
  } catch (err) {
    return t.skip(`model unavailable: ${err.message}`);
  }
  assert.equal(matte.width, 300);
  assert.equal(matte.height, 240);
  const at = (x, y) => matte.data[y * matte.width + x];
  // White corners are background; circle and dark bar are subject.
  const bg = [at(5, 5), at(295, 5), at(5, 235), at(295, 235)];
  const fg = [at(150, 110), at(150, 210)];
  assert.ok(Math.max(...bg) < 80, `background not removed: ${bg}`);
  assert.ok(Math.min(...fg) > 180, `subject not kept: ${fg}`);
});

test("AI: digitizer uses the neural matte when bgMode is ai", async (t) => {
  const status = await aiStatus();
  if (!status.available) return t.skip(`engine unavailable: ${status.reason}`);
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  let result;
  try {
    result = await digitize(png, { widthMm: 60, heightMm: 48, colors: 3, bgMode: "ai" });
  } catch (err) {
    return t.skip(`model unavailable: ${err.message}`);
  }
  assert.ok(
    result.stats.notes.some((n) => n.includes("neural model")),
    `expected engine note, got: ${result.stats.notes.join(" | ")}`
  );
  assert.ok(result.stats.stitchCount > 100);
  assert.ok(result.stats.threads.length >= 2);
});
