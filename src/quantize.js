// Color quantization: pixels -> a small thread palette via k-means++.

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dist2 = (r1, g1, b1, r2, g2, b2) => {
  const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  return dr * dr + dg * dg + db * db;
};

/**
 * @param {Uint8ClampedArray} rgba raw RGBA pixels
 * @param {number} w image width
 * @param {number} h image height
 * @param {number} k max colors (threads)
 * @param {object} opts { background: Uint8Array|null (1 = transparent/skipped), seed }
 * @returns {{ palette: {r:number,g:number,b:number}[], index: Int32Array, merged: number }}
 *          index[i] = -1 for background, else palette position.
 */
export function quantize(rgba, w, h, k, opts = {}) {
  const seed = opts.seed ?? 42;
  const background = opts.background ?? null;
  const n = w * h;
  const index = new Int32Array(n).fill(-1);

  const isFg = (i) => (background ? background[i] === 0 : rgba[i * 4 + 3] >= 128);
  let fgCount = 0;
  for (let i = 0; i < n; i++) if (isFg(i)) fgCount++;
  if (fgCount === 0) return { palette: [], index, merged: 0 };

  // Sample interior foreground pixels only: edge pixels are blended with the
  // background (antialiasing) and would otherwise become their own thread.
  const isInterior = (x, y) => {
    const i = y * w + x;
    if (!isFg(i)) return false;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) return false;
    return isFg(i - 1) && isFg(i + 1) && isFg(i - w) && isFg(i + w);
  };
  const budget = 30000;
  const stride = Math.max(1, Math.floor(fgCount / budget));
  const samples = [];
  let seen = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!isInterior(x, y)) continue;
      if (seen++ % stride !== 0) continue;
      const i = y * w + x;
      samples.push([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
    }
  }
  if (samples.length < 50) {
    // Thin artwork: fall back to any foreground pixel.
    seen = 0;
    for (let i = 0; i < n; i++) {
      if (!isFg(i)) continue;
      if (seen++ % Math.max(1, stride) !== 0) continue;
      samples.push([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
    }
  }
  if (samples.length === 0) samples.push([rgba[0], rgba[1], rgba[2]]);
  k = Math.max(1, Math.min(k, samples.length));

  // k-means++ seeding.
  const rand = mulberry32(seed);
  const centers = [];
  centers.push(samples[Math.floor(rand() * samples.length)].slice());
  const d2 = new Float64Array(samples.length).fill(Infinity);
  while (centers.length < k) {
    const last = centers[centers.length - 1];
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const dd = dist2(s[0], s[1], s[2], last[0], last[1], last[2]);
      if (dd < d2[i]) d2[i] = dd;
      sum += d2[i];
    }
    if (sum <= 0) break;
    let target = rand() * sum;
    let pick = 0;
    for (let i = 0; i < samples.length; i++) {
      target -= d2[i];
      if (target <= 0) { pick = i; break; }
    }
    centers.push(samples[pick].slice());
  }

  // Lloyd iterations.
  const assign = new Int32Array(samples.length).fill(-1);
  for (let iter = 0; iter < 25; iter++) {
    let moved = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      let best = -1, bestD = Infinity;
      for (let c = 0; c < centers.length; c++) {
        const dd = dist2(s[0], s[1], s[2], centers[c][0], centers[c][1], centers[c][2]);
        if (dd < bestD) { bestD = dd; best = c; }
      }
      if (assign[i] !== best) { assign[i] = best; moved++; }
    }
    if (moved === 0 && iter > 0) break;
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i], c = sums[assign[i]];
      c[0] += s[0]; c[1] += s[1]; c[2] += s[2]; c[3]++;
    }
    for (let c = 0; c < centers.length; c++) {
      if (sums[c][3] === 0) {
        // Re-seed empty cluster at the sample farthest from its center.
        let far = 0, farD = -1;
        for (let i = 0; i < samples.length; i++) {
          const s = samples[i], cc = centers[assign[i]];
          const dd = dist2(s[0], s[1], s[2], cc[0], cc[1], cc[2]);
          if (dd > farD) { farD = dd; far = i; }
        }
        centers[c] = samples[far].slice();
      } else {
        centers[c][0] = Math.round(sums[c][0] / sums[c][3]);
        centers[c][1] = Math.round(sums[c][1] / sums[c][3]);
        centers[c][2] = Math.round(sums[c][2] / sums[c][3]);
      }
    }
  }

  // Merge near-duplicate centers so the palette reflects distinct threads.
  const mergeDist2 = 15 * 15;
  const kept = [];
  const remap = new Int32Array(centers.length).fill(-1);
  for (let c = 0; c < centers.length; c++) {
    let hit = -1;
    for (let j = 0; j < kept.length; j++) {
      const a = centers[c], b = kept[j];
      if (dist2(a[0], a[1], a[2], b[0], b[1], b[2]) <= mergeDist2) { hit = j; break; }
    }
    if (hit >= 0) remap[c] = hit;
    else { remap[c] = kept.length; kept.push(centers[c]); }
  }
  const palette = kept.map(([r, g, b]) => ({ r, g, b }));

  // Assign every foreground pixel to the nearest final palette entry.
  for (let i = 0; i < n; i++) {
    if (!isFg(i)) continue;
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    let best = 0, bestD = Infinity;
    for (let c = 0; c < palette.length; c++) {
      const dd = dist2(r, g, b, palette[c].r, palette[c].g, palette[c].b);
      if (dd < bestD) { bestD = dd; best = c; }
    }
    index[i] = best;
  }

  return { palette, index, merged: centers.length - palette.length };
}

/** Flood-fill background from image borders within a color tolerance. */
export function autoBackgroundMask(rgba, w, h, tolerance = 60) {
  const n = w * h;
  const mask = new Uint8Array(n);
  const t2 = tolerance * tolerance * 3;
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  const push = (i) => { if (!mask[i]) { mask[i] = 1; queue[tail++] = i; } };
  const seedMatches = (x, y) => {
    const i = y * w + x;
    const j = 0; // seed color = top-left corner
    const d2 = dist2(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], rgba[j * 4], rgba[j * 4 + 1], rgba[j * 4 + 2]);
    if (d2 <= t2) push(i);
  };
  for (let x = 0; x < w; x++) { seedMatches(x, 0); seedMatches(x, h - 1); }
  for (let y = 0; y < h; y++) { seedMatches(0, y); seedMatches(w - 1, y); }
  const [sr, sg, sb] = [rgba[0], rgba[1], rgba[2]];
  while (head < tail) {
    const i = queue[head++];
    const x = i % w, y = (i / w) | 0;
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    const neighbor = (nx, ny) => {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) return;
      const ni = ny * w + nx;
      if (mask[ni]) return;
      const d2 = dist2(rgba[ni * 4], rgba[ni * 4 + 1], rgba[ni * 4 + 2], sr, sg, sb);
      if (d2 <= t2) push(ni);
    };
    neighbor(x + 1, y); neighbor(x - 1, y); neighbor(x, y + 1); neighbor(x, y - 1);
  }
  return mask;
}
