// Child process that executes digitize/export tasks on behalf of the server.
// Kept separate from the server so a runaway computation can be killed without
// taking the web UI down with it.
import { digitize } from "./digitizer.js";
import { exportFormats } from "./export.js";

process.on("message", async (msg) => {
  const { id, task, payload } = msg || {};
  try {
    const image = Buffer.from(payload.image, "base64");
    if (task === "digitize") {
      const result = await digitize(image, payload.options || {});
      process.send({
        id,
        ok: true,
        result: {
          previewSvg: result.previewSvg,
          artSvg: result.artSvg,
          stats: result.stats,
          options: result.options,
        },
      });
    } else if (task === "export") {
      const result = await digitize(image, payload.options || {});
      const exported = await exportFormats(result.pattern, {
        name: payload.name,
        formats: payload.formats,
        artSvg: result.artSvg,
        previewSvg: result.previewSvg,
        stats: result.stats,
        options: result.options,
      });
      process.send({
        id,
        ok: true,
        result: {
          files: exported.files.map((f) => ({ name: f.name, data: f.data.toString("base64") })),
          errors: exported.errors,
        },
      });
    } else {
      throw new Error(`Unknown task: ${task}`);
    }
  } catch (err) {
    try {
      process.send({ id, ok: false, error: (err && err.message) || String(err) });
    } catch (sendErr) {
      // parent is gone; nothing to report
    }
  }
});
