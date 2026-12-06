// Contour tracing: binary mask -> closed vector loops -> components with holes.

const CASE_SEGMENTS = buildCaseTable();

function buildCaseTable() {
  // Corners: TL=8, TR=4, BR=2, BL=1. Edge ids: 0=top, 1=right, 2=bottom, 3=left.
  const t = [];
  for (let c = 0; c < 16; c++) {
    const tl = (c & 8) !== 0, tr = (c & 4) !== 0, br = (c & 2) !== 0, bl = (c & 1) !== 0;
    const segs = [];
    const top = tl !== tr, right = tr !== br, bottom = bl !== br, left = tl !== bl;
    if (c === 5) {
      segs.push([0, 3], [1, 2]); // ambiguous: pair top-left, right-bottom
    } else if (c === 10) {
      segs.push([0, 1], [2, 3]); // ambiguous: pair top-right, left-bottom
    } else {
      const edges = [];
      if (top) edges.push(0);
      if (right) edges.push(1);
      if (bottom) edges.push(2);
      if (left) edges.push(3);
      if (edges.length === 2) segs.push(edges);
      else if (edges.length !== 0) throw new Error(`bad marching-squares case ${c}`);
    }
    t[c] = segs;
  }
  return t;
}

/** Doubled-coordinate endpoints of each edge of cell (cx, cy). */
function edgePoint(edge, cx, cy) {
  switch (edge) {
    case 0: return [(cx << 1) + 1, cy << 1];       // top
    case 1: return [(cx + 1) << 1, (cy << 1) + 1]; // right
    case 2: return [(cx << 1) + 1, (cy + 1) << 1]; // bottom
    default: return [cx << 1, (cy << 1) + 1];      // left
  }
}

/**
 * Marching squares over a padded mask. Returns closed loops of points in pixel
 * coordinates (pixel x occupies [x, x+1]), each loop as [[x, y], ...].
 */
export function marchingSquares(mask, w, h) {
  const pw = w + 2, ph = h + 2;
  const corner = (gx, gy) => {
    if (gx < 1 || gy < 1 || gx > w || gy > h) return 0;
    return mask[(gy - 1) * w + (gx - 1)];
  };
  // Segments as pairs of doubled-coordinate points.
  const segments = [];
  const byPoint = new Map();
  const addSeg = (a, b) => {
    const idx = segments.push([a, b]) - 1;
    for (const p of [a, b]) {
      const k = `${p[0]},${p[1]}`;
      let list = byPoint.get(k);
      if (!list) byPoint.set(k, (list = []));
      list.push(idx);
    }
    return idx;
  };
  for (let cy = 0; cy < ph - 1; cy++) {
    for (let cx = 0; cx < pw - 1; cx++) {
      const c =
        (corner(cx, cy) ? 8 : 0) |
        (corner(cx + 1, cy) ? 4 : 0) |
        (corner(cx + 1, cy + 1) ? 2 : 0) |
        (corner(cx, cy + 1) ? 1 : 0);
      for (const [e0, e1] of CASE_SEGMENTS[c]) {
        addSeg(edgePoint(e0, cx, cy), edgePoint(e1, cx, cy));
      }
    }
  }
  // Walk segments into closed loops. Every point has degree 2 (padded mask).
  const used = new Array(segments.length).fill(false);
  const loops = [];
  for (let s0 = 0; s0 < segments.length; s0++) {
    if (used[s0]) continue;
    used[s0] = true;
    const [start] = segments[s0];
    const pts = [start];
    let seg = s0;
    let entry = start;
    for (;;) {
      const [a, b] = segments[seg];
      const exit = a[0] === entry[0] && a[1] === entry[1] ? b : a;
      if (exit[0] === start[0] && exit[1] === start[1]) break;
      pts.push(exit);
      const list = byPoint.get(`${exit[0]},${exit[1]}`);
      let nextSeg = -1;
      for (const si of list) if (!used[si]) { nextSeg = si; break; }
      if (nextSeg < 0) break; // should not happen on a padded mask
      used[nextSeg] = true;
      seg = nextSeg;
      entry = exit;
    }
    // Convert doubled coordinates to pixel coordinates, drop padding offset.
    const out = pts.map(([x, y]) => [x / 2 - 1, y / 2 - 1]);
    if (out.length >= 3) loops.push(out);
  }
  return loops;
}

/** Ramer-Douglas-Peucker simplification for a closed loop. */
export function simplifyLoop(pts, eps) {
  if (pts.length <= 4 || eps <= 0) return pts;
  const open = pts.concat([pts[0]]);
  const kept = rdp(open, eps);
  kept.pop();
  return dedupe(kept);
}

function rdp(points, eps) {
  if (points.length < 3) return points.slice();
  const keep = new Array(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const stack = [[0, points.length - 1]];
  const eps2 = eps * eps;
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    const [ax, ay] = points[a], [bx, by] = points[b];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let maxD2 = -1, maxI = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      let d2;
      if (len2 === 0) d2 = (px - ax) ** 2 + (py - ay) ** 2;
      else {
        const t = ((px - ax) * dx + (py - ay) * dy) / len2;
        const qx = ax + t * dx, qy = ay + t * dy;
        d2 = (px - qx) ** 2 + (py - qy) ** 2;
      }
      if (d2 > maxD2) { maxD2 = d2; maxI = i; }
    }
    if (maxD2 > eps2) { keep[maxI] = true; stack.push([a, maxI], [maxI, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

function dedupe(pts) {
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  while (out.length > 1 && same(out[0], out[out.length - 1])) out.pop();
  return out;
}

const same = (a, b) => a[0] === b[0] && a[1] === b[1];

/** Signed area (shoelace), in squared pixels. */
export function loopArea(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    s += x0 * y1 - x1 * y0;
  }
  return s / 2;
}

export function loopBBox(pts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function pointInLoop(pt, loop) {
  const [x, y] = pt;
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, yi] = loop[i], [xj, yj] = loop[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Groups traced loops into components: an outer loop plus the loops nested
 * inside it (holes). Returns components sorted by net area, largest first.
 */
export function buildComponents(loops, { eps = 1, minArea = 0, maxComponents = 4000 } = {}) {
  const cleaned = loops
    .map((l) => simplifyLoop(l, eps))
    .filter((l) => l.length >= 3 && Math.abs(loopArea(l)) >= minArea);
  const infos = cleaned.map((pts, i) => ({
    pts,
    area: Math.abs(loopArea(pts)),
    bbox: loopBBox(pts),
    depth: 0,
    parent: -1,
    id: i,
  }));
  // Containment depth: count loops containing this loop's first vertex.
  for (let i = 0; i < infos.length; i++) {
    const a = infos[i];
    for (let j = 0; j < infos.length; j++) {
      if (i === j) continue;
      const b = infos[j];
      if (b.area <= a.area) continue;
      if (a.bbox.minX < b.bbox.minX || a.bbox.maxX > b.bbox.maxX) continue;
      if (a.bbox.minY < b.bbox.minY || a.bbox.maxY > b.bbox.maxY) continue;
      if (pointInLoop(a.pts[0], b.pts)) { a.depth++; a.parent = j; }
    }
  }
  // Immediate parent = the smallest containing loop among those containing it.
  for (const a of infos) {
    if (a.depth === 0) { a.parent = -1; continue; }
    let best = -1;
    for (let j = 0; j < infos.length; j++) {
      if (j === a.id) continue;
      const b = infos[j];
      if (b.area <= a.area) continue;
      if (a.bbox.minX < b.bbox.minX || a.bbox.maxX > b.bbox.maxX) continue;
      if (a.bbox.minY < b.bbox.minY || a.bbox.maxY > b.bbox.maxY) continue;
      if (pointInLoop(a.pts[0], b.pts) && (best < 0 || b.area < infos[best].area)) best = j;
    }
    a.parent = best;
    a.depth = best < 0 ? 0 : infos[best].depth + 1;
  }
  const components = [];
  for (const a of infos) {
    if (a.depth % 2 !== 0) continue; // odd depth = hole, attached below
    components.push({
      outer: a.pts,
      holes: [],
      area: a.area,
      bbox: a.bbox,
      id: a.id,
    });
  }
  for (const a of infos) {
    if (a.depth % 2 === 0) continue;
    // Walk up to the nearest even-depth ancestor.
    let p = a.parent;
    while (p >= 0 && infos[p].depth % 2 !== 0) p = infos[p].parent;
    if (p >= 0) {
      const comp = components.find((c) => c.id === p);
      if (comp) { comp.holes.push(a.pts); comp.area -= a.area; }
    }
  }
  components.sort((a, b) => b.area - a.area);
  if (components.length > maxComponents) {
    const kept = components.slice(0, maxComponents);
    const dropped = components.length - maxComponents;
    return { components: kept, dropped };
  }
  return { components, dropped: 0 };
}

/** One path `d` for a component: outer + holes (use fill-rule evenodd). */
export function componentPathD(comp, toMM, precision = 3) {
  const fmt = (v) => {
    const r = Number(v.toFixed(precision));
    return String(r);
  };
  const rings = [comp.outer, ...comp.holes];
  return rings
    .map((ring) => {
      const head = ring
        .map(([x, y]) => {
          const [X, Y] = toMM(x, y);
          return `${fmt(X)} ${fmt(Y)}`;
        })
        .join(" L ");
      return `M ${head} Z`;
    })
    .join(" ");
}
