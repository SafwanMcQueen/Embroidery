import sharp from "sharp";

async function stats(path) {
  const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const px = (x, y) => {
    const i = (y * width + x) * channels;
    return [data[i], data[i + 1], data[i + 2]];
  };
  // coverage: fraction of pixels that are not near-white
  let ink = 0;
  const hist = new Map();
  for (let y = 0; y < height; y += 2)
    for (let x = 0; x < width; x += 2) {
      const [r, g, b] = px(x, y);
      if (r < 245 || g < 245 || b < 245) ink++;
      const key = `${r >> 5},${g >> 5},${b >> 5}`;
      hist.set(key, (hist.get(key) ?? 0) + 1);
    }
  const total = Math.ceil(width / 2) * Math.ceil(height / 2);
  const top = [...hist].sort((a, b) => b[1] - a[1]).slice(0, 8);
  return { width, height, inkRatio: +(ink / total).toFixed(3), top };
}

for (const f of ["logo-none", "logo-auto"]) {
  const art = await stats(`out/${f}-art.png`);
  const st = await stats(`out/${f}-stitches.png`);
  console.log(f, "art", art.inkRatio, "stitches", st.inkRatio, "size", st.width, st.height);
}

// specific geometry checks on the stitch render (150dpi => 100mm ~ 590px)
const { data, info } = await sharp("out/logo-none-stitches.png").raw().toBuffer({ resolveWithObject: true });
const W = info.width, H = info.height, C = info.channels;
// Stitches have gaps, so test a window: at least ~12% of pixels match the color.
const windowHas = (fx, fy, test, minRatio = 0.12) => {
  const cx = Math.round(fx * W), cy = Math.round(fy * H);
  let hit = 0, total = 0;
  for (let dy = -8; dy <= 8; dy++)
    for (let dx = -8; dx <= 8; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const i = (y * W + x) * C;
      total++;
      if (test([data[i], data[i + 1], data[i + 2]])) hit++;
    }
  return total > 0 && hit / total >= minRatio;
};
const near = ([r, g, b], tr, tg, tb, tol = 70) => Math.abs(r - tr) < tol && Math.abs(g - tg) < tol && Math.abs(b - tb) < tol;
const checks = [
  ["blue ring top", 0.5, 0.17, (c) => near(c, 27, 110, 194)],
  ["blue ring left", 0.25, 0.425, (c) => near(c, 27, 110, 194)],
  ["gold star center", 0.5, 0.42, (c) => near(c, 242, 169, 2)],
  ["cream ring interior", 0.68, 0.3, (c) => near(c, 247, 243, 232, 30)],
  ["red badge", 0.5, 0.8, (c) => near(c, 200, 30, 58)],
  ["shadow bar", 0.5, 0.95, (c) => near(c, 27, 27, 27)],
];
let pass = 0;
for (const [name, fx, fy, test] of checks) {
  const ok = windowHas(fx, fy, test);
  console.log(ok ? "PASS" : "FAIL", name);
  if (ok) pass++;
}
console.log(`${pass}/${checks.length} geometry checks passed`);
