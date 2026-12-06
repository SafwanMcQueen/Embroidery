// Export a stitched pattern to every supported machine format, plus previews.
import { writeDst, writePes, writeJef, writeExp, writeVp3, writeXxx } from "@guillaumemmm/tsembroidery";
import sharp from "sharp";
import AdmZip from "adm-zip";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RICUCI_CLI = path.join(ROOT, "node_modules", "ricuci", "dist", "index.js");

export const FORMATS = [
  { ext: "dst", label: "DST", machines: "Tajima, commercial machines", via: "direct" },
  { ext: "pes", label: "PES", machines: "Brother, Babylock", via: "direct" },
  { ext: "jef", label: "JEF", machines: "Janome, Elna", via: "direct" },
  { ext: "exp", label: "EXP", machines: "Melco, Bernina", via: "direct" },
  { ext: "vp3", label: "VP3", machines: "Husqvarna Viking, Pfaff", via: "direct" },
  { ext: "xxx", label: "XXX", machines: "Singer", via: "direct" },
  { ext: "hus", label: "HUS", machines: "Husqvarna Viking", via: "ricuci" },
  { ext: "vip", label: "VIP", machines: "Pfaff, Husqvarna", via: "ricuci" },
  { ext: "pec", label: "PEC", machines: "Brother, Babylock", via: "ricuci" },
  { ext: "zhs", label: "ZHS", machines: "Zeng Hsing, Artist", via: "ricuci" },
];

const DIRECT_WRITERS = { dst: writeDst, pes: writePes, jef: writeJef, exp: writeExp, vp3: writeVp3, xxx: writeXxx };

export function safeName(name) {
  const base = String(name || "design")
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9 _-]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 40);
  return base || "design";
}

function convertWithRicuci(sourcePath, ext, outDir) {
  const outPath = path.join(outDir, `ricuci-out.${ext}`);
  const result = spawnSync(process.execPath, [RICUCI_CLI, sourcePath, outPath], {
    encoding: "utf8",
    timeout: 30000,
  });
  if (result.status !== 0 || !existsSync(outPath)) {
    const err = (result.stderr || result.error?.message || "").trim();
    throw new Error(`ricuci failed for .${ext}: ${err.slice(0, 300)}`);
  }
  return readFileSync(outPath);
}

/**
 * Writes every requested format.
 * @returns {Promise<{files: {name: string, data: Buffer}[], errors: {format: string, message: string}[]}>}
 */
export async function exportFormats(pattern, { name = "design", formats, artSvg, previewSvg, stats, options }) {
  const wanted = FORMATS.filter((f) => formats.includes(f.ext));
  const files = [];
  const errors = [];
  const stem = safeName(name);
  let tempDir = null;
  const needsRicuci = wanted.some((f) => f.via === "ricuci");
  if (needsRicuci) tempDir = mkdtempSync(path.join(tmpdir(), "stitchforge-"));
  try {
    let pesSource = null;
    for (const fmt of wanted) {
      try {
        let data;
        if (fmt.via === "direct") {
          data = Buffer.from(DIRECT_WRITERS[fmt.ext](pattern));
        } else {
          if (!pesSource) {
            const pesPath = path.join(tempDir, "source.pes");
            writeFileSync(pesPath, Buffer.from(writePes(pattern)));
            pesSource = pesPath;
          }
          data = convertWithRicuci(pesSource, fmt.ext, tempDir);
        }
        files.push({ name: `${stem}.${fmt.ext}`, data });
      } catch (err) {
        errors.push({ format: fmt.ext, message: err.message });
      }
    }
    if (previewSvg) files.push({ name: `${stem}-stitches.svg`, data: Buffer.from(previewSvg) });
    if (artSvg) files.push({ name: `${stem}-artwork.svg`, data: Buffer.from(artSvg) });
    if (stats) {
      files.push({ name: `${stem}-info.txt`, data: Buffer.from(buildInfoText(stem, stats, options, files)) });
    }
    if (previewSvg && stats) {
      try {
        const png = await sharp(Buffer.from(previewSvg), { density: 300 }).png().toBuffer();
        files.push({ name: `${stem}-preview.png`, data: png });
      } catch {
        // PNG preview is optional.
      }
    }
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
  return { files, errors };
}

export function buildZip(files) {
  const zip = new AdmZip();
  for (const f of files) zip.addFile(f.name, f.data);
  return zip.toBuffer();
}

function buildInfoText(name, stats, options, files) {
  const lines = [
    "StitchForge embroidery design",
    "==============================",
    "",
    `Design name:   ${name}`,
    `Size:          ${stats.widthMm} x ${stats.heightMm} mm`,
    `Stitches:      ${stats.stitchCount}`,
    `Threads:       ${stats.threads.length}`,
    `Color changes: ${stats.colorChanges}`,
    `Density:       ${stats.density} (${stats.rowSpacingMm} mm row spacing)`,
    `Source image:  ${stats.sourcePixels.width} x ${stats.sourcePixels.height} px`,
    "",
    "Thread list",
    "-----------",
    ...stats.threads.map((t, i) => `  ${String(i + 1).padStart(2)}. ${t.hex.toUpperCase()}  ${t.stitches} stitches`),
    "",
    "Files",
    "-----",
    ...files.map((f) => `  ${f.name}`),
    "",
    `Generated: ${new Date().toISOString()}`,
    "By StitchForge - on-premise embroidery digitizer.",
  ];
  return lines.join("\r\n");
}
