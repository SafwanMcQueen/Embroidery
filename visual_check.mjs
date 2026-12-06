import sharp from "sharp";
import { writeFileSync, mkdirSync } from "fs";
import { digitize } from "./src/digitizer.js";

mkdirSync("out", { recursive: true });

const logo = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">
  <rect width="400" height="400" fill="#f7f3e8"/>
  <circle cx="200" cy="170" r="120" fill="#1b6ec2"/>
  <circle cx="200" cy="170" r="92" fill="#f7f3e8"/>
  <path d="M200 90 L224 148 L286 152 L238 192 L254 252 L200 218 L146 252 L162 192 L114 152 L176 148 Z" fill="#f2a900"/>
  <rect x="90" y="300" width="220" height="46" rx="23" fill="#c81e3a"/>
  <path d="M120 372 h160 l-14 18 h-132 z" fill="#1b1b1b"/>
</svg>`;
const buf = await sharp(Buffer.from(logo)).png().toBuffer();
writeFileSync("out/input-logo.png", buf);

for (const mode of ["none", "auto"]) {
  const r = await digitize(buf, { widthMm: 100, heightMm: 100, colors: 5, density: "standard", bgMode: mode, tieStitches: 2 });
  const id = `logo-${mode}`;
  writeFileSync(`out/${id}-input.png`, buf);
  await sharp(Buffer.from(r.artSvg)).png().toBuffer().then((b) => writeFileSync(`out/${id}-art.png`, b));
  await sharp(Buffer.from(r.previewSvg), { density: 150 }).png().toBuffer().then((b) => writeFileSync(`out/${id}-stitches.png`, b));
  console.log(id, JSON.stringify(r.stats, null, 1));
}

// Photo-like gradient image (worst case for auto-digitizing)
const w = 300, h = 300;
const raw = Buffer.alloc(w * h * 3);
for (let y = 0; y < h; y++)
  for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    raw[i] = Math.round(255 * (x / w));
    raw[i + 1] = Math.round(255 * (y / h));
    raw[i + 2] = 180;
  }
const photo = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
const r2 = await digitize(photo, { widthMm: 80, heightMm: 80, colors: 6 });
console.log("photo", r2.stats.stitchCount, r2.stats.threads.length, "notes:", r2.stats.notes);
await sharp(Buffer.from(r2.previewSvg), { density: 150 }).png().toBuffer().then((b) => writeFileSync("out/photo-stitches.png", b));
console.log("done");
