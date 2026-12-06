// Optional neural background removal (briaai/RMBG-1.4 via @huggingface/transformers).
// Model is downloaded once and cached by Hugging Face on first use, then fully
// local. If anything is unavailable the app falls back to flood-fill removal.

import sharp from "sharp";

const MODEL_ID = "briaai/RMBG-1.4";
const INPUT_SIZE = 1024;

let modelPromise = null;
let engine = null; // { available, reason }

async function loadEngine() {
  if (engine) return engine;
  try {
    const mod = await import("@huggingface/transformers");
    engine = { available: true, module: mod, reason: null };
  } catch (err) {
    engine = { available: false, module: null, reason: `neural engine not installed (${err.message})` };
  }
  return engine;
}

export async function aiStatus() {
  const e = await loadEngine();
  return { available: e.available, reason: e.reason, model: e.available ? MODEL_ID : null };
}

async function loadModel(e) {
  if (!modelPromise) {
    const attempts = ["fp32", "q8"];
    modelPromise = (async () => {
      let lastErr = null;
      for (const dtype of attempts) {
        try {
          return await e.module.AutoModel.from_pretrained(MODEL_ID, {
            config: { model_type: "custom" },
            dtype,
          });
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr || new Error("model could not be loaded");
    })().catch((err) => {
      modelPromise = null;
      throw err;
    });
  }
  return modelPromise;
}

/**
 * Neural background removal.
 * @param {Buffer} imageBuffer
 * @returns {Promise<{data: Uint8Array, width: number, height: number}>} alpha matte (0-255)
 */
export async function removeBackground(imageBuffer) {
  const e = await loadEngine();
  if (!e.available) throw new Error(e.reason);
  const model = await loadModel(e);

  // Apply EXIF orientation once so matte and trace stay pixel-aligned.
  const srcBuffer = await sharp(imageBuffer, { failOn: "none" }).rotate().toBuffer();
  const srcMeta = await sharp(srcBuffer).metadata();
  const srcW = srcMeta.width || INPUT_SIZE;
  const srcH = srcMeta.height || INPUT_SIZE;

  // RMBG-1.4 preprocessing: stretch to 1024x1024, RGB / 255, mean 0.5, std 1.
  const { data: rgb, info } = await sharp(srcBuffer)
    .resize(INPUT_SIZE, INPUT_SIZE, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  // NCHW planar layout: all R, then all G, then all B.
  const input = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    input[i] = rgb[i * 3] / 255 - 0.5;
    input[n + i] = rgb[i * 3 + 1] / 255 - 0.5;
    input[2 * n + i] = rgb[i * 3 + 2] / 255 - 0.5;
  }
  const tensor = new e.module.Tensor("float32", input, [1, 3, info.height, info.width]);
  const output = (await model({ input: tensor })).output;
  const out = output.data;
  if (!out || out.length !== INPUT_SIZE * INPUT_SIZE) {
    throw new Error(`unexpected model output size: ${out && out.length}`);
  }

  // Values are 0..1 (scale by observed max for robustness), then resize back
  // to the source dimensions with nearest-neighbour sampling.
  let max = 0;
  for (let i = 0; i < out.length; i++) if (out[i] > max) max = out[i];
  if (max <= 0) throw new Error("model returned an empty matte");
  const mask = new Uint8Array(srcW * srcH);
  const invScaleX = INPUT_SIZE / srcW;
  const invScaleY = INPUT_SIZE / srcH;
  for (let y = 0; y < srcH; y++) {
    const sy = Math.min(INPUT_SIZE - 1, Math.floor((y + 0.5) * invScaleY));
    for (let x = 0; x < srcW; x++) {
      const sx = Math.min(INPUT_SIZE - 1, Math.floor((x + 0.5) * invScaleX));
      const v = (out[sy * INPUT_SIZE + sx] / max) * 255;
      mask[y * srcW + x] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
    }
  }
  return { data: mask, width: srcW, height: srcH };
}
