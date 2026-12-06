// StitchForge - on-premise embroidery digitizer server.
import express from "express";
import multer from "multer";
import sharp from "sharp";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildZip, FORMATS, safeName } from "./src/export.js";
import { aiStatus } from "./src/ai.js";
import { runTask } from "./src/queue.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || "127.0.0.1";
const MAX_UPLOAD = 25 * 1024 * 1024;
const JOB_TTL_MS = 60 * 60 * 1000;
const MAX_JOBS = 30;

const jobs = new Map();

function pruneJobs() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (now - job.createdAt > JOB_TTL_MS) jobs.delete(id);
  }
  while (jobs.size > MAX_JOBS) {
    const oldest = jobs.keys().next().value;
    jobs.delete(oldest);
  }
}
setInterval(pruneJobs, 5 * 60 * 1000).unref();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD },
  fileFilter: (_req, file, cb) => {
    const ok =
      /^image\//.test(file.mimetype) ||
      /\.(png|jpe?g|webp|gif|bmp|tiff?|svg)$/i.test(file.originalname || "");
    cb(ok ? null : new Error("Only image files are accepted (PNG, JPG, WebP, GIF, BMP, TIFF, SVG)."), ok);
  },
});

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(ROOT, "public")));

const asyncRoute = (fn) => (req, res) => {
  Promise.resolve(fn(req, res)).catch((err) => {
    const status = err.status || (/image|file/i.test(err.message) ? 400 : 500);
    console.error("[error]", err);
    if (!res.headersSent) res.status(status).json({ error: err.message || "Server error" });
  });
};

app.get("/api/health", asyncRoute(async (_req, res) => {
  res.json({
    ok: true,
    formats: FORMATS,
    ai: await aiStatus(),
  });
}));

app.post("/api/upload", upload.single("image"), asyncRoute(async (req, res) => {
  if (!req.file) throw Object.assign(new Error("No image received."), { status: 400 });
  const buffer = req.file.buffer;
  const meta = await sharp(buffer, { failOn: "none" }).metadata();
  if (!meta.width || !meta.height) {
    throw Object.assign(new Error("That file could not be read as an image."), { status: 400 });
  }
  const thumb = await sharp(buffer, { failOn: "none" })
    .rotate()
    .resize({ width: 560, height: 560, fit: "inside", withoutEnlargement: true })
    .png()
    .toBuffer();

  // Aspect of the visible artwork (alpha-based when the image has transparency),
  // so the size fields drive the sewn design rather than empty margins.
  let contentAspect = meta.width && meta.height ? meta.width / meta.height : 1;
  if (meta.hasAlpha) {
    const { data, info } = await sharp(buffer, { failOn: "none" })
      .rotate()
      .resize({ width: 400, height: 400, fit: "inside", withoutEnlargement: true })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    contentAspect = info.width / info.height;
    let minX = info.width, minY = info.height, maxX = -1, maxY = -1;
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        if (data[(y * info.width + x) * 4 + 3] < 128) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (maxX > minX && maxY > minY) contentAspect = (maxX - minX + 1) / (maxY - minY + 1);
  }
  pruneJobs();
  const id = crypto.randomBytes(8).toString("hex");
  jobs.set(id, {
    id,
    buffer,
    originalName: req.file.originalname || "image",
    meta: { width: meta.width, height: meta.height, format: meta.format, hasAlpha: Boolean(meta.hasAlpha) },
    thumbDataUrl: `data:image/png;base64,${thumb.toString("base64")}`,
    createdAt: Date.now(),
  });
  res.json({
    jobId: id,
    name: safeName(req.file.originalname),
    image: { ...jobs.get(id).meta, thumb: jobs.get(id).thumbDataUrl, contentAspect: Math.round(contentAspect * 10000) / 10000 },
  });
}));

function getJob(req) {
  const id = req.body?.jobId || req.query?.jobId;
  const job = id && jobs.get(id);
  if (!job) throw Object.assign(new Error("Session expired - please upload the image again."), { status: 410 });
  return job;
}

app.post("/api/digitize", asyncRoute(async (req, res) => {
  const job = getJob(req);
  const started = Date.now();
  const result = await runTask("digitize", {
    image: job.buffer.toString("base64"),
    options: req.body.options || {},
  });
  res.json({
    jobId: job.id,
    previewSvg: result.previewSvg,
    artSvg: result.artSvg,
    stats: result.stats,
    options: result.options,
    elapsedMs: Date.now() - started,
  });
}));

app.post("/api/export", asyncRoute(async (req, res) => {
  const job = getJob(req);
  const options = req.body.options || {};
  const single = typeof req.body.format === "string" ? req.body.format.toLowerCase() : null;
  const requested = single
    ? [single]
    : Array.isArray(req.body.formats) && req.body.formats.length
      ? req.body.formats.map((f) => String(f).toLowerCase())
      : FORMATS.map((f) => f.ext);
  const known = new Set(FORMATS.map((f) => f.ext));
  const formats = requested.filter((f) => known.has(f));
  if (formats.length === 0) throw Object.assign(new Error("No valid format requested."), { status: 400 });

  const name = safeName(req.body.name || job.originalName);
  const result = await runTask("export", {
    image: job.buffer.toString("base64"),
    options,
    name,
    formats,
  });
  const exported = {
    files: result.files.map((f) => ({ name: f.name, data: Buffer.from(f.data, "base64") })),
    errors: result.errors,
  };

  if (single) {
    const file = exported.files.find((f) => f.name.endsWith(`.${single}`));
    if (!file) {
      const err = exported.errors[0] || { message: `Export of .${single} failed.` };
      throw Object.assign(new Error(err.message), { status: 500 });
    }
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${file.name}"`);
    return res.send(file.data);
  }

  const zip = buildZip(exported.files);
  res.setHeader("Content-Type", "application/zip");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${name}-embroidery-formats.zip"`
  );
  res.setHeader("X-Export-Errors", exported.errors.length ? JSON.stringify(exported.errors) : "");
  res.send(zip);
}));

app.use((err, _req, res, _next) => {
  const status = err.status || (err instanceof multer.MulterError ? 400 : 500);
  res.status(status).json({ error: err.message || "Server error" });
});

app.listen(PORT, HOST, () => {
  console.log(`StitchForge running at http://${HOST}:${PORT}`);
  console.log("100% local - no uploads leave this machine.");
});
