/* StitchForge client - talks to the local server only. */
(() => {
  const $ = (id) => document.getElementById(id);

  const state = {
    jobId: null,
    name: "design",
    aspect: 1, // content width / height
    lock: true,
    result: null,
    formats: [],
    ai: null,
    busy: false,
  };

  const UNIT_MM = { mm: 1, cm: 10, in: 25.4 };

  // ---------- helpers ----------
  let toastTimer = null;
  function toast(msg, kind = "") {
    const el = $("toast");
    el.textContent = msg;
    el.className = `toast ${kind}`;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 5200);
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, opts);
    let body = null;
    try { body = await res.json(); } catch { /* binary responses */ }
    if (!res.ok) throw new Error((body && body.error) || `Request failed (${res.status})`);
    return body;
  }

  function setBusy(busy, label) {
    state.busy = busy;
    const btn = $("digitizeBtn");
    btn.disabled = busy || !state.jobId;
    btn.querySelector(".btn-label").textContent = busy ? (label || "Working…") : "Digitize design";
    btn.querySelector(".btn-spin")?.remove();
    if (busy) btn.insertBefore(Object.assign(document.createElement("span"), { className: "btn-spin" }), btn.firstChild);
    $("progress").hidden = !busy;
    document.querySelectorAll(".fmt, #zipBtn").forEach((b) => (b.disabled = busy || !state.result));
  }

  function unit() { return state.unit || "mm"; }
  function toMm(value) { return value * UNIT_MM[unit()]; }
  function fromMm(mm) { return mm / UNIT_MM[unit()]; }

  function validateSize() {
    const w = toMm(parseFloat($("widthInput").value));
    const h = toMm(parseFloat($("heightInput").value));
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 5 || h < 5) {
      toast("Enter a width and height of at least 5 mm.", "err");
      return null;
    }
    if (w > 1000 || h > 1000) {
      toast("Maximum design size is 1000 mm.", "err");
      return null;
    }
    return { w, h };
  }

  function syncHeightFromWidth() {
    if (!state.lock) return;
    const w = parseFloat($("widthInput").value);
    if (!Number.isFinite(w) || w <= 0) return;
    const hMm = toMm(w) / state.aspect;
    $("heightInput").value = String(Math.round(fromMm(hMm) * 100) / 100);
  }

  function syncWidthFromHeight() {
    if (!state.lock) return;
    const h = parseFloat($("heightInput").value);
    if (!Number.isFinite(h) || h <= 0) return;
    const wMm = toMm(h) * state.aspect;
    $("widthInput").value = String(Math.round(fromMm(wMm) * 100) / 100);
  }

  function collectOptions() {
    return {
      widthMm: toMm(parseFloat($("widthInput").value) || 0),
      heightMm: toMm(parseFloat($("heightInput").value) || 0),
      colors: Number($("colorsRange").value),
      density: document.querySelector("#densitySeg .active")?.dataset.v || "standard",
      underlay: $("underlayCheck").checked,
      outline: $("outlineCheck").checked,
      outlineWidthMm: parseFloat($("outlineRange").value),
      pullCompensationMm: parseFloat($("pullRange").value),
      tieStitches: parseInt($("tieRange").value, 10),
      detailMm: parseFloat($("detailRange").value),
      bgMode: $("bgSelect").value,
      bgTolerance: parseInt($("tolRange").value, 10),
    };
  }

  // ---------- upload ----------
  const dz = $("dropzone");
  const fileInput = $("fileInput");
  dz.addEventListener("click", () => fileInput.click());
  dz.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); } });
  fileInput.addEventListener("change", () => fileInput.files[0] && upload(fileInput.files[0]));
  ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("drag"); }));
  ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("drag"); }));
  dz.addEventListener("drop", (e) => {
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) upload(f);
  });
  window.addEventListener("paste", (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
    if (item) upload(item.getAsFile());
  });
  $("changeBtn").addEventListener("click", (e) => { e.stopPropagation(); fileInput.click(); });

  async function upload(file) {
    try {
      setBusy(true, "Uploading…");
      const fd = new FormData();
      fd.append("image", file);
      const res = await api("/api/upload", { method: "POST", body: fd });
      state.jobId = res.jobId;
      state.name = res.name || "design";
      state.aspect = res.image.contentAspect || res.image.width / res.image.height || 1;
      $("thumb").src = res.image.thumb;
      $("origImg").src = res.image.thumb;
      $("fileName").textContent = file.name;
      $("fileDims").textContent = `${res.image.width} × ${res.image.height} px · ${res.image.format || ""}`;
      $("dropzoneEmpty").hidden = true;
      $("dropzoneFile").hidden = false;
      // Sensible default: fit inside 100 mm on the longest side.
      const maxMm = 100;
      let wMm = maxMm, hMm = maxMm / state.aspect;
      if (hMm > maxMm) { hMm = maxMm; wMm = maxMm * state.aspect; }
      $("widthInput").value = String(Math.round(fromMm(wMm) * 10) / 10);
      syncHeightFromWidth();
      state.result = null;
      $("stats").hidden = true;
      $("export").hidden = true;
      $("previewTabs").hidden = true;
      $("placeholder").hidden = false;
      $("paneArt").hidden = $("paneStitch").hidden = $("paneOrig").hidden = true;
      setBusy(false);
      toast("Image uploaded - set the size and digitize.", "ok");
    } catch (err) {
      setBusy(false);
      toast(err.message, "err");
    }
  }

  // ---------- size controls ----------
  $("widthInput").addEventListener("input", syncHeightFromWidth);
  $("heightInput").addEventListener("input", syncWidthFromHeight);
  state.unit = "mm";
  $("unitSelect").addEventListener("change", () => {
    const prev = UNIT_MM[state.unit];
    const next = UNIT_MM[$("unitSelect").value];
    state.unit = $("unitSelect").value;
    const wMm = (parseFloat($("widthInput").value) || 0) * prev;
    const hMm = (parseFloat($("heightInput").value) || 0) * prev;
    $("widthInput").value = String(Math.round((wMm / next) * 100) / 100);
    $("heightInput").value = String(Math.round((hMm / next) * 100) / 100);
  });
  $("lockBtn").addEventListener("click", () => {
    state.lock = !state.lock;
    $("lockBtn").classList.toggle("locked", state.lock);
    $("sizeHint").textContent = state.lock
      ? "Ratio locked: editing one side scales the other proportionally."
      : "Ratio unlocked: the design will stretch to exactly fit both values.";
    if (state.lock) syncHeightFromWidth();
  });

  // ---------- simple controls ----------
  $("colorsRange").addEventListener("input", () => ($("colorsOut").textContent = $("colorsRange").value));
  $("outlineRange").addEventListener("input", () => ($("outlineOut").textContent = `${Number($("outlineRange").value).toFixed(1)} mm`));
  $("pullRange").addEventListener("input", () => ($("pullOut").textContent = `${Number($("pullRange").value).toFixed(2)} mm`));
  $("tieRange").addEventListener("input", () => ($("tieOut").textContent = $("tieRange").value));
  $("detailRange").addEventListener("input", () => ($("detailOut").textContent = `${Number($("detailRange").value).toFixed(2)} mm`));
  $("tolRange").addEventListener("input", () => ($("tolOut").textContent = $("tolRange").value));
  document.querySelectorAll("#densitySeg button").forEach((b) =>
    b.addEventListener("click", () => {
      document.querySelectorAll("#densitySeg button").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
    })
  );

  // ---------- preview tabs ----------
  document.querySelectorAll("#previewTabs button").forEach((b) =>
    b.addEventListener("click", () => {
      document.querySelectorAll("#previewTabs button").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      applyTab(b.dataset.tab);
    })
  );
  function applyTab(tab) {
    const show = {
      stitches: ["paneStitch"],
      art: ["paneArt"],
      compare: ["paneArt", "paneStitch"],
    }[tab] || ["paneStitch"];
    for (const id of ["paneArt", "paneStitch", "paneOrig"]) $(id).hidden = !show.includes(id);
    $("previews").classList.toggle("compare", show.length > 1);
    $("placeholder").hidden = true;
  }

  // ---------- digitize ----------
  $("digitizeBtn").addEventListener("click", digitize);
  async function digitize() {
    if (!state.jobId || state.busy) return;
    if (!validateSize()) return;
    try {
      setBusy(true, "Digitizing…");
      const res = await api("/api/digitize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: state.jobId, options: collectOptions() }),
      });
      state.result = res;
      $("stitchPane").innerHTML = res.previewSvg;
      $("artPane").innerHTML = res.artSvg;
      $("previewTabs").hidden = false;
      applyTab(document.querySelector("#previewTabs .active")?.dataset.tab || "stitches");
      renderStats(res);
      $("stats").hidden = false;
      $("export").hidden = false;
      document.querySelectorAll(".fmt, #zipBtn").forEach((b) => (b.disabled = false));
      setBusy(false);
      toast(`Digitized: ${res.stats.stitchCount.toLocaleString()} stitches, ${res.stats.threads.length} threads.`, "ok");
    } catch (err) {
      setBusy(false);
      toast(err.message, "err");
    }
  }

  function renderStats(res) {
    const s = res.stats;
    $("stSize").textContent = `${fmtNum(s.widthMm)} × ${fmtNum(s.heightMm)}`;
    $("stStitches").textContent = s.stitchCount.toLocaleString();
    $("stColors").textContent = String(s.threads.length);
    $("stChanges").textContent = String(s.colorChanges);
    $("stTime").textContent = `${(res.elapsedMs / 1000).toFixed(1)} s`;
    $("threadList").innerHTML = s.threads
      .map(
        (t, i) =>
          `<span class="thread"><span class="swatch" style="background:${t.hex}"></span>${i + 1}. ${t.hex.toUpperCase()} <span class="n">${t.stitches.toLocaleString()}</span></span>`
      )
      .join("");
    $("notes").innerHTML = (s.notes || []).map((n) => `<li>${escapeHtml(n)}</li>`).join("");
    const reqW = s.requestedWidthMm, reqH = s.requestedHeightMm;
    const mismatch = Math.abs(s.widthMm - reqW) > 1 || Math.abs(s.heightMm - reqH) > 1;
    $("applySizeBtn").hidden = !mismatch;
    $("applySizeBtn").onclick = () => {
      $("widthInput").value = String(Math.round(fromMm(s.widthMm) * 100) / 100);
      $("heightInput").value = String(Math.round(fromMm(s.heightMm) * 100) / 100);
      toast("Inputs set to the sewn size.", "ok");
    };
  }

  const fmtNum = (v) => (Math.round(v * 10) / 10).toString();
  const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ---------- export ----------
  function buildFormatGrid() {
    $("formatGrid").innerHTML = state.formats
      .map(
        (f) => `<button type="button" class="fmt" data-ext="${f.ext}" disabled><b>.${f.ext.toUpperCase()}</b><span>${f.machines}</span></button>`
      )
      .join("");
    document.querySelectorAll(".fmt").forEach((b) => b.addEventListener("click", () => downloadFormat(b.dataset.ext, b)));
    $("zipBtn").disabled = !state.result;
    $("zipBtn").addEventListener("click", () => downloadZip());
  }

  async function downloadFormat(ext, btn) {
    if (!state.result || state.busy) return;
    if (!validateSize()) return;
    try {
      btn.disabled = true;
      btn.textContent = "Exporting…";
      const res = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: state.jobId, options: collectOptions(), format: ext, name: state.name }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Export failed (${res.status})`);
      }
      const blob = await res.blob();
      triggerDownload(blob, `.${ext}`);
      toast(`Exported ${ext.toUpperCase()} file.`, "ok");
    } catch (err) {
      toast(err.message, "err");
    } finally {
      btn.disabled = false;
      btn.innerHTML = `<b>.${ext.toUpperCase()}</b><span>${(state.formats.find((f) => f.ext === ext) || {}).machines || ""}</span>`;
    }
  }

  async function downloadZip() {
    if (!state.result || state.busy) return;
    if (!validateSize()) return;
    try {
      setBusy(true, "Packaging…");
      const res = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: state.jobId, options: collectOptions(), formats: state.formats.map((f) => f.ext), name: state.name }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Export failed (${res.status})`);
      }
      const errs = res.headers.get("X-Export-Errors");
      const blob = await res.blob();
      triggerDownload(blob, "-embroidery-formats.zip", state.name);
      if (errs) {
        try {
          const list = JSON.parse(errs);
          if (list.length) toast(`ZIP ready, but some formats failed: ${list.map((e) => e.format).join(", ")}`, "err");
          else toast("ZIP downloaded with every format.", "ok");
        } catch { toast("ZIP downloaded.", "ok"); }
      } else {
        toast("ZIP downloaded with every format.", "ok");
      }
    } catch (err) {
      toast(err.message, "err");
    } finally {
      setBusy(false);
    }
  }

  function triggerDownload(blob, suffix, base) {
    const name = `${base || state.name || "design"}${suffix}`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  // ---------- boot ----------
  async function boot() {
    $("hostLabel").textContent = location.host || "127.0.0.1";
    try {
      const health = await api("/api/health");
      state.formats = health.formats || [];
      buildFormatGrid();
      const ai = health.ai || {};
      state.ai = ai;
      const badge = $("aiBadge");
      if (ai.available) {
        badge.textContent = "AI background removal: ready";
        badge.classList.add("chip-ai");
        const opt = document.createElement("option");
        opt.value = "ai";
        opt.textContent = "Remove background (AI, local model)";
        $("bgSelect").appendChild(opt);
      } else {
        badge.textContent = "AI engine: not installed";
        badge.title = ai.reason || "";
      }
    } catch (err) {
      toast(`Cannot reach the local server: ${err.message}`, "err");
    }
    setBusy(false);
  }
  boot();
})();
