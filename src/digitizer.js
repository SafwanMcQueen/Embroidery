// Auto-digitizing pipeline: raster image -> vector layers -> stitch pattern.
import sharp from "sharp";
import { Window } from "happy-dom";
import {
  readSvg,
  writeSvg,
  EmbConstant,
} from "@guillaumemmm/tsembroidery";
import { quantize, autoBackgroundMask } from "./quantize.js";
import { marchingSquares, buildComponents, componentPathD } from "./trace.js";
import { removeBackground } from "./ai.js";

const DOMParser = new Window().DOMParser;

export const DENSITY_PRESETS = {
  fine: { rowSpacing: 0.3, fillStitchLength: 2.5 },
  standard: { rowSpacing: 0.4, fillStitchLength: 3 },
  rapid: { rowSpacing: 0.5, fillStitchLength: 4 },
};

export const DEFAULT_OPTIONS = {
  widthMm: 100,
  heightMm: 100,
  colors: 6,
  density: "standard",
  underlay: true,
  outline: false,
  outlineWidthMm: 1,
  pullCompensationMm: 0,
  bgMode: "none", // none | auto
  bgTolerance: 60,
  colorTolerance: 10,
  tieStitches: 2,
  detailMm: 0.3,
};

const MAX_TRACE_SIDE = 1600;
const MAX_PATHS_PER_COLOR = 4000;
const { STITCH, COLOR_CHANGE, COLOR_BREAK, SEQUENCE_BREAK } = EmbConstant;

export function normalizeOptions(raw = {}) {
  const o = { ...DEFAULT_OPTIONS, ...raw };
  const clamp = (v, lo, hi, fallback) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  };
  o.widthMm = clamp(o.widthMm, 5, 1000, DEFAULT_OPTIONS.widthMm);
  o.heightMm = clamp(o.heightMm, 5, 1000, DEFAULT_OPTIONS.heightMm);
  o.colors = Math.round(clamp(o.colors, 2, 16, DEFAULT_OPTIONS.colors));
  o.bgTolerance = clamp(o.bgTolerance, 0, 255, DEFAULT_OPTIONS.bgTolerance);
  o.colorTolerance = clamp(o.colorTolerance, 0, 765, DEFAULT_OPTIONS.colorTolerance);
  o.pullCompensationMm = clamp(o.pullCompensationMm, 0, 1, 0);
  o.tieStitches = Math.round(clamp(o.tieStitches, 0, 6, DEFAULT_OPTIONS.tieStitches));
  o.detailMm = clamp(o.detailMm, 0.05, 2, DEFAULT_OPTIONS.detailMm);
  o.outlineWidthMm = clamp(o.outlineWidthMm, 0.3, 5, 1);
  if (!DENSITY_PRESETS[o.density]) o.density = "standard";
  o.underlay = Boolean(o.underlay);
  o.outline = Boolean(o.outline);
  if (!["none", "auto", "ai"].includes(o.bgMode)) o.bgMode = "none";
  return o;
}

/** Reads any sharp-supported raster into RGBA at trace resolution. */
async function decode(buffer, widthMm, heightMm) {
  const meta = await sharp(buffer, { failOn: "none" }).metadata();
  const srcW = meta.width, srcH = meta.height;
  if (!srcW || !srcH) throw new Error("Could not determine image dimensions.");
  const target = Math.min(MAX_TRACE_SIDE, Math.max(400, Math.ceil(Math.max(widthMm, heightMm) * 10)));
  const scale = Math.min(1, target / Math.max(srcW, srcH));
  const w = Math.max(8, Math.round(srcW * scale));
  const h = Math.max(8, Math.round(srcH * scale));
  const { data, info } = await sharp(buffer, { failOn: "none" })
    .rotate()
    .ensureAlpha()
    .resize({ width: w, height: h, fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { rgba: data, w: info.width, h: info.height, srcW, srcH, channels: info.channels };
}

function hexOf({ r, g, b }) {
  return "#" + ((r << 16) | (g << 8) | b).toString(16).padStart(6, "0");
}

/** Merge palette entries too small to sew into their nearest larger neighbor. */
function mergeTinyColors(palette, index, minCount) {
  const counts = new Array(palette.length).fill(0);
  for (let i = 0; i < index.length; i++) if (index[i] >= 0) counts[index[i]]++;
  const order = palette.map((_, i) => i).sort((a, b) => counts[b] - counts[a]);
  const remap = new Int32Array(palette.length).fill(-1);
  const kept = [];
  for (const i of order) {
    if (counts[i] >= minCount || kept.length === 0) {
      remap[i] = kept.length;
      kept.push({ palette: palette[i], count: counts[i] });
    }
  }
  // Anything still unassigned (tiny clusters) joins its nearest kept color.
  for (const i of order) {
    if (remap[i] >= 0) continue;
    let best = 0, bestD = Infinity;
    for (let j = 0; j < kept.length; j++) {
      const a = palette[i], b = kept[j].palette;
      const d = (a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2;
      if (d < bestD) { bestD = d; best = j; }
    }
    remap[i] = best;
    kept[best].count += counts[i];
  }
  for (let i = 0; i < index.length; i++) if (index[i] >= 0) index[i] = remap[index[i]];
  const final = kept.map(({ palette: p, count }) => ({ ...p, count }));
  // Re-index final palette so colors keep their biggest-share order.
  return final;
}

function stitchStats(pattern) {
  const stitches = pattern.stitches;
  let stitchCount = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let threadIdx = -1;
  let colorBlocks = 0;
  const counts = new Map();
  for (const [x, y, cmd] of stitches) {
    if (cmd === COLOR_BREAK || cmd === COLOR_CHANGE) {
      threadIdx++;
      colorBlocks++;
      continue;
    }
    if (cmd === SEQUENCE_BREAK) continue;
    if (cmd !== STITCH) continue;
    stitchCount++;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    const t = pattern.getThreadOrFiller(Math.max(0, threadIdx));
    const rgb = (typeof t.color === "number" ? t.color : 0) & 0xffffff;
    counts.set(rgb, (counts.get(rgb) ?? 0) + 1);
  }
  const threads = [...counts].map(([rgb, count]) => ({
    hex: "#" + rgb.toString(16).padStart(6, "0"),
    stitches: count,
  }));
  const widthMm = Number.isFinite(minX) ? (maxX - minX) / 10 : 0;
  const heightMm = Number.isFinite(minY) ? (maxY - minY) / 10 : 0;
  return {
    stitchCount,
    widthMm: round2(widthMm),
    heightMm: round2(heightMm),
    threads,
    colorChanges: Math.max(0, Math.max(threads.length, colorBlocks) - 1),
  };
}

const round2 = (v) => Math.round(v * 100) / 100;

/**
 * Full digitizing run.
 * @param {Buffer} imageBuffer
 * @param {object} rawOptions
 * @returns {Promise<{artSvg: string, previewSvg: string, stats: object, options: object}>}
 */
export async function digitize(imageBuffer, rawOptions = {}) {
  const options = normalizeOptions(rawOptions);
  const { widthMm, heightMm } = options;
  const { rgba, w, h, srcW, srcH } = await decode(imageBuffer, widthMm, heightMm);
  const n = w * h;

  // --- background ---
  const background = new Uint8Array(n);
  const engineNotes = [];
  for (let i = 0; i < n; i++) if (rgba[i * 4 + 3] < 128) background[i] = 1;
  if (options.bgMode === "auto" || options.bgMode === "ai") {
    let removed = false;
    if (options.bgMode === "ai") {
      try {
        const matte = await removeBackground(imageBuffer);
        const resized = await sharp(Buffer.from(matte.data), {
          raw: { width: matte.width, height: matte.height, channels: 1 },
        })
          .resize(w, h, { fit: "fill" })
          .raw()
          .toBuffer();
        for (let i = 0; i < n; i++) if (resized[i] < 128) background[i] = 1;
        removed = true;
        engineNotes.push("Background removed with the local neural model.");
      } catch (err) {
        engineNotes.push(`AI background removal unavailable (${err.message}); used automatic removal instead.`);
      }
    }
    if (!removed) {
      const auto = autoBackgroundMask(rgba, w, h, options.bgTolerance);
      for (let i = 0; i < n; i++) if (auto[i]) background[i] = 1;
    }
  }

  // --- crop to content, so the requested size is the sewn design's size ---
  let x0 = 0, y0 = 0, x1 = w, y1 = h;
  {
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (background[y * w + x]) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (maxX < 0) {
      throw new Error("The image has no visible artwork (everything was removed as background).");
    }
    x0 = minX; y0 = minY; x1 = maxX + 1; y1 = maxY + 1;
  }
  const cw = x1 - x0, ch = y1 - y0;
  const croppedRgba = new Uint8ClampedArray(cw * ch * 4);
  const croppedBg = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    const src = ((y + y0) * w + x0) * 4;
    croppedRgba.set(rgba.subarray(src, src + cw * 4), y * cw * 4);
    for (let x = 0; x < cw; x++) croppedBg[y * cw + x] = background[(y + y0) * w + (x + x0)];
  }
  const rgba2 = croppedRgba;
  const w2 = cw, h2 = ch;
  const n2 = cw * ch;

  // --- palette ---
  const { palette, index } = quantize(rgba2, w2, h2, options.colors, { background: croppedBg });
  if (palette.length === 0) {
    throw new Error("The image has no visible artwork (everything was removed as background).");
  }
  const ppmX = w2 / widthMm;
  const ppmY = h2 / heightMm;
  const minCount = Math.max(8, Math.round(options.detailMm * options.detailMm * ppmX * ppmY * 2));
  const colors = mergeTinyColors(palette, index, minCount);

  // --- trace each color layer ---
  const eps = Math.max(0.75, Math.min(3, 0.1 * ((ppmX + ppmY) / 2)));
  const minAreaPx = Math.max(2, options.detailMm * options.detailMm * ppmX * ppmY);
  const toMM = (x, y) => [(x * widthMm) / w2, (y * heightMm) / h2];
  const paths = [];
  let droppedComponents = 0;
  const mask = new Uint8Array(n2);

  for (let c = 0; c < colors.length; c++) {
    mask.fill(0);
    for (let i = 0; i < n2; i++) mask[i] = index[i] === c ? 1 : 0;
    const loops = marchingSquares(mask, w2, h2);
    if (loops.length === 0) continue;
    const { components, dropped } = buildComponents(loops, {
      eps,
      minArea: minAreaPx,
      maxComponents: MAX_PATHS_PER_COLOR,
    });
    droppedComponents += dropped;
    const hex = hexOf(colors[c]);
    for (const comp of components) {
      const bboxW = (comp.bbox.maxX - comp.bbox.minX) / ppmX;
      const bboxH = (comp.bbox.maxY - comp.bbox.minY) / ppmY;
      const thinMm = Math.min(bboxW, bboxH);
      const rowSpacing = DENSITY_PRESETS[options.density].rowSpacing;
      if (thinMm < rowSpacing) {
        // Too thin to fill: sew it as a line instead (running/satin).
        const width = Math.max(0.25, Math.min(thinMm, 3));
        const d = componentPathD(comp, toMM);
        paths.push(
          `<path d="${d}" fill="none" stroke="${hex}" stroke-width="${width.toFixed(3)}" stroke-linejoin="round" stroke-linecap="round"/>`
        );
      } else {
        const d = componentPathD(comp, toMM);
        const outline = options.outline
          ? ` stroke="${hex}" stroke-width="${options.outlineWidthMm}" stroke-linejoin="round"`
          : "";
        paths.push(`<path d="${d}" fill="${hex}" fill-rule="evenodd"${outline}/>`);
      }
    }
  }

  if (paths.length === 0) {
    throw new Error(
      "No sewable shapes found. Try lowering the color count, reducing background removal, or using a larger design size."
    );
  }

  const artSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${widthMm} ${heightMm}">\n${paths.join("\n")}\n</svg>`;

  // --- stitch it ---
  const preset = DENSITY_PRESETS[options.density];
  const { pattern, warnings } = readSvg(artSvg, {
    DOMParser,
    size: Math.max(widthMm, heightMm),
    rowSpacing: preset.rowSpacing,
    fillStitchLength: preset.fillStitchLength,
    runningStitchLength: 2.5,
    underlay: options.underlay,
    pullCompensation: options.pullCompensationMm,
    colorTolerance: options.colorTolerance,
    tieStitches: options.tieStitches,
    flattenTolerance: 0.05,
    fit: true,
  });

  const stats = stitchStats(pattern);
  if (stats.stitchCount === 0) throw new Error("Digitizing produced no stitches.");

  const notes = [...engineNotes, ...warnings];
  if (colors.length < options.colors) {
    notes.push(`Merged the palette down to ${colors.length} threads for clean sewing.`);
  }
  if (droppedComponents > 0) {
    notes.push(`Ignored ${droppedComponents} speck(s) smaller than ${options.detailMm} mm.`);
  }
  if (stats.stitchCount > 60000) {
    notes.push(`High stitch count (${stats.stitchCount}); consider the "Rapid" density preset.`);
  }
  if (stats.widthMm > 240 || stats.heightMm > 240) {
    notes.push("Design is larger than a typical 240 × 240 mm commercial hoop.");
  }
  if (Math.abs(stats.widthMm - widthMm) > 1 || Math.abs(stats.heightMm - heightMm) > 1) {
    notes.push(
      `Sewn size is ${stats.widthMm} × ${stats.heightMm} mm (edges shrink slightly after pull compensation and fitting).`
    );
  }

  const previewSvg = writeSvg(pattern);

  return {
    artSvg,
    previewSvg,
    pattern,
    options,
    stats: {
      ...stats,
      requestedWidthMm: widthMm,
      requestedHeightMm: heightMm,
      sourcePixels: { width: srcW, height: srcH },
      tracePixels: { width: w2, height: h2 },
      threadCount: colors.length,
      palette: colors.map((p) => ({ hex: hexOf(p), count: p.count })),
      notes,
      density: options.density,
      rowSpacingMm: preset.rowSpacing,
    },
  };
}
