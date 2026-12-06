# StitchForge

Fully on-premise embroidery digitizing. Drop in an image, set the size, and export a stitch file for your machine — everything runs locally on `127.0.0.1`, no cloud, no telemetry, no external resources.

## Quick start

```bash
npm install
npm start          # opens http://127.0.0.1:4173
```

```bash
npm test           # 17 tests: pipeline, HTTP flow, exports, AI, UI consistency
```

Requires Node.js >= 20 (developed on Node 24, Windows).

## How it works

1. **Upload** a PNG/JPEG/WebP/BMP/TIFF/SVG/GIF/AVIF image (drag & drop, file picker, or paste).
2. **Set width/height** in mm/cm/inches. The ratio locks to the visible artwork by default (transparent margins are ignored), so the requested size is the sewn size.
3. **Digitize** — the auto-digitizer runs fully locally:
   - background removal (flood-fill, or the optional local neural model — see below)
   - color quantization (k-means++)
   - contour tracing (marching squares) with hole detection
   - tatami fill / satin column / running stitch planning via `tsembroidery`
   - underlay, pull compensation, tie stitches, density presets
4. **Preview** the generated stitch paths, the vector artwork, and a side-by-side comparison, plus stitch counts, thread palette, and time estimate.
5. **Export** one format or a ZIP with all of them:

| Format | Machines / notes |
| --- | --- |
| `.pes` | Brother, Babylock, Bernina |
| `.dst` | Tajima (universal interchange) |
| `.jef` | Janome |
| `.exp` | Melco |
| `.vp3` | Pfaff |
| `.xxx` | Singer |
| `.hus` / `.vip` | Husqvarna Viking |
| `.pec` | Brother.PEC (palette only) |
| `.zhs` | ZSK |

Each ZIP also contains the stitch SVG preview, the artwork SVG, a PNG render, and `INFO.txt` with the settings and thread list.

## Optional: AI background removal

The classic background removal (flood-fill from the image border) works offline with zero setup. If you want neural matting for busy backgrounds, the app can use a local copy of `briaai/RMBG-1.4` via `@huggingface/transformers`:

- The model downloads **once** (~170 MB) from Hugging Face on first use, then runs fully offline from the local HF cache (`~/.cache/huggingface`).
- If the engine or model is unavailable, the app silently falls back to the classic method and says so in the design notes.
- Choose it in **Background: "Remove background (AI, local model)"**.

## Layout

```
server.js            Express app: upload, digitize, export, static UI (127.0.0.1 only)
src/digitizer.js     image -> stitches pipeline (decode, bg, quantize, trace, plan)
src/trace.js         marching squares contour tracing + component/hole grouping
src/quantize.js      k-means++ color palette + automatic background mask
src/export.js        format writers (tsembroidery + ricuci), ZIP, previews, INFO.txt
src/ai.js            optional local neural background removal (RMBG-1.4)
public/              zero-dependency UI (no CDN, no fonts, no analytics)
test/                node:test suites (npm test)
```

## Security / privacy notes

- The server binds to `127.0.0.1` only (override with `HOST` / `PORT` env vars).
- Uploaded images stay in memory (30-job cap, 60-minute TTL) and are never written to disk.
- The UI loads no external scripts, styles, fonts, or images.
