// SPDX-License-Identifier: Apache-2.0
import { setImmediate as breathe } from "node:timers/promises";
import { elementCount, elementValues, geometryAt, type PlayCopy } from "@permitzip/bim-kernel";
import { extractExportScene, type ExportMeshNode } from "@permitzip/bim-kernel/formats";
import { encodePng } from "@permitzip/bim-mcp";

// A small orthographic print of the guest geometry. Do the work once, at
// snapshot time. No private model picture, sheet, labels or texture requests.
const W = 1440, H = 900;
type Point = { x: number; y: number; depth: number };
type Body = { mesh: ExportMeshNode; colors: readonly number[] };

function projection(sin: number, cos: number, pitch: number) {
  const up = Math.sqrt(1 - pitch * pitch);
  return (x: number, y: number, z: number): Point => {
    const forward = sin * x + cos * y;
    return { x: sin * y - cos * x, y: pitch * forward - up * z, depth: up * forward + pitch * z };
  };
}

function bounds(bodies: Body[], project: ReturnType<typeof projection>) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { mesh: { positions: p } } of bodies) {
    for (let j = 0; j < p.length; j += 3) {
      const { x, y } = project(geometryAt(p, j), geometryAt(p, j + 1), geometryAt(p, j + 2));
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
  }
  return { x: (left + right) / 2, y: (top + bottom) / 2, scale: Math.min(W / (right - left), H / (bottom - top)) };
}

/** Keep the whole model in view unless the walls would take up less than a
 * quarter of the print. In that case, look towards the facade with the
 * largest total opening area and leave room for the approach. */
function frame(model: PlayCopy["model"], bodies: Body[]) {
  const overview = projection(0.6, 0.8, 0.6);
  const all = bounds(bodies, overview);
  const walls = bodies.filter(b => b.mesh.kind === "wall");
  if (walls.length < 3 || bounds(walls, overview).scale <= all.scale * 4) {
    return { project: overview, x: all.x, y: all.y, scale: 0.88 * all.scale };
  }
  const plan = bounds(walls, (x, y, depth) => ({ x, y, depth }));
  const areas = new Map<string, number>();
  for (const e of elementValues(model.elements)) {
    if (e.kind === "opening") areas.set(e.hostId, (areas.get(e.hostId) ?? 0) + e.width * e.height);
  }
  let nx = 0, ny = -1, best = 0;
  for (const { mesh } of walls) {
    const wall = model.elements[mesh.id];
    const area = areas.get(mesh.id) ?? 0;
    if (wall?.kind !== "wall" || area <= best) continue;
    const dx = wall.end.y - wall.start.y, dy = wall.start.x - wall.end.x;
    const outward = dx * (wall.start.x - plan.x) + dy * (wall.start.y - plan.y);
    if (!outward) continue;
    const length = Math.sign(outward) * Math.hypot(dx, dy);
    nx = dx / length; ny = dy / length; best = area;
  }
  const project = projection(0.8 * nx + 0.6 * ny, 0.8 * ny - 0.6 * nx, 0.45);
  const building = bounds(walls, project);
  const scale = 0.49 * building.scale;
  const approach = project(nx, ny, 0);
  return { project, scale, x: building.x + approach.x * W * 0.21 / scale, y: building.y + approach.y * W * 0.21 / scale };
}

function shade(a: Point, b: Point, c: Point, color: number) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.depth - a.depth;
  const ex = c.x - a.x, ey = c.y - a.y, ez = c.depth - a.depth;
  const nx = dy * ez - dz * ey, ny = dz * ex - dx * ez, nz = dx * ey - dy * ex;
  const sun = Math.sign(nz) * (-0.52 * nx - 0.63 * ny + 0.57 * nz) / Math.hypot(nx, ny, nz);
  const light = 0.57 + 0.58 * Math.max(0, sun);
  const channel = (shift: number, sky: number) =>
    Math.min(255, Math.round(((color >> shift) & 255) * light + sky * (1 - light / 1.2)));
  return (channel(16, 50) << 16) | (channel(8, 71) << 8) | channel(0, 88);
}

/** Orthographic depth testing keeps the closest face at each sample, even
 * for long crossing walls and small objects inside a much larger floor. */
class Print {
  private readonly color = new Uint32Array(W * H);
  private readonly depth = new Float32Array(W * H).fill(-Infinity);
  private remaining = 36_000_000;
  private nextYield = this.remaining - 2_000_000;

  shouldYield(triangles: number) {
    if (triangles % 1024 !== 0 && this.remaining > this.nextYield) return false;
    this.nextYield = this.remaining - 2_000_000;
    return true;
  }

  triangle(a: Point, b: Point, c: Point, color: number) {
    const dx = b.x - a.x, dy = b.y - a.y, ex = c.x - a.x, ey = c.y - a.y;
    const det = dx * ey - dy * ex;
    if (!Number.isFinite(det) || Math.abs(det) < 0.01) return true;
    const left = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x)));
    const right = Math.min(W - 1, Math.floor(Math.max(a.x, b.x, c.x)));
    const top = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y)));
    const bottom = Math.min(H - 1, Math.floor(Math.max(a.y, b.y, c.y)));
    if (left > right || top > bottom) return true;
    // Long slivers of terrain can span the screen without covering a single
    // pixel. Budget the scan lines and only visit samples between the edges.
    this.remaining -= (bottom - top + 1) * 8;
    if (this.remaining < 0) return false;
    let low = a, mid = b, high = c;
    if (low.y > mid.y) [low, mid] = [mid, low];
    if (mid.y > high.y) [mid, high] = [high, mid];
    if (low.y > mid.y) [low, mid] = [mid, low];
    const ink = shade(a, b, c, color);
    for (let y = top; y <= bottom; ++y) {
      const first = y < mid.y || mid.y === high.y;
      const p = first ? low : mid, q = first ? mid : high;
      const x1 = low.x + (high.x - low.x) * ((y - low.y) / (high.y - low.y));
      const x2 = p.x + (q.x - p.x) * ((y - p.y) / (q.y - p.y));
      const from = Math.max(left, Math.floor(Math.min(x1, x2)));
      const to = Math.min(right, Math.ceil(Math.max(x1, x2)));
      if (!(from <= to)) continue;
      this.remaining -= to - from + 1;
      if (this.remaining < 0) return false;
      for (let x = from; x <= to; ++x) {
        const u = ((x - a.x) * ey - (y - a.y) * ex) / det;
        const v = ((y - a.y) * dx - (x - a.x) * dy) / det;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const d = a.depth + u * (b.depth - a.depth) + v * (c.depth - a.depth);
        const i = y * W + x;
        if (d > (this.depth[i] ?? -Infinity)) {
          this.depth[i] = d;
          this.color[i] = ink;
        }
      }
    }
    return true;
  }

  // Shade corners and silhouettes from nearby depths. Keep the sample radius
  // inside cropped images. Downsampling four samples smooths diagonals.
  private sample(i: number, y: number) {
    const d = this.depth[i] ?? -Infinity;
    if (d === -Infinity) {
      const tint = Math.round(21 * y / H);
      return 0xe5ebee - tint * 0x010101;
    }
    let occlusion = 0;
    const x = i % W;
    for (const offset of [-2, 2, -2 * W, 2 * W, -13, 13, -13 * W, 13 * W]) {
      if (Math.abs(offset) < W && (x + offset < 0 || x + offset >= W)) continue;
      if (i + offset < 0 || i + offset >= W * H) continue;
      const delta = (this.depth[i + offset] ?? -Infinity) - d;
      if (delta > 15 || delta === -Infinity) ++occlusion;
    }
    const color = this.color[i] ?? 0;
    const k = 1 - 0.07 * occlusion;
    return (((color >> 16) * k) << 16) | ((((color >> 8) & 255) * k) << 8) | ((color & 255) * k);
  }

  async png() {
    const rgb = new Uint8Array(W * H * 3 / 4);
    let at = 0;
    for (let y = 0; y < H; y += 2) {
      if (y % 128 === 0) await breathe();
      for (let x = 0; x < W; x += 2) {
        const i = y * W + x;
        const a = this.sample(i, y), b = this.sample(i + 1, y);
        const c = this.sample(i + W, y), d = this.sample(i + W + 1, y);
        for (const shift of [16, 8, 0]) {
          rgb[at++] = (((a >> shift) & 255) + ((b >> shift) & 255) + ((c >> shift) & 255) + ((d >> shift) & 255)) / 4;
        }
      }
    }
    return encodePng(rgb, W / 2, H / 2);
  }
}

// Snapshot saves include a best-effort thumbnail. A person explicitly
// requesting a cover can wait longer on a shared CPU. Both paths still
// yield, serialize renders and cap geometry, memory and raster work.
const deadlines = {
  snapshot: { geometry: 1500, total: 2000 },
  requested: { geometry: 15000, total: 20000 },
};

async function render({ model }: Pick<PlayCopy, "model">, mode: keyof typeof deadlines) {
  const limit = deadlines[mode];
  if (elementCount(model.elements) > 16_000) return;
  const start = performance.now();
  const ids = elementValues(model.elements).filter(e => e.kind !== "part_type").map(e => e.id);
  const bodies: Body[] = [];
  let triangles = 0, vertices = 0;
  for (let i = 0; i < ids.length; i += 64) {
    await breathe();
    if (performance.now() - start > limit.geometry) return;
    const scene = extractExportScene(model, { kind: "elements", ids: ids.slice(i, i + 64) },
      { centerAtOrigin: false, detail: "coarse", physicalFinishes: true, separatePartMaterials: true, doublePrecision: true });
    triangles += scene.triangleCount;
    vertices += scene.vertexCount;
    if (triangles > 200_000 || vertices > 600_000) return;
    const colors = scene.materials.map(material => parseInt(material.hexColor.slice(1), 16));
    for (const mesh of scene.nodes) {
      bodies.push({ mesh, colors });
    }
  }
  const { project, scale, x, y } = frame(model, bodies);
  if (!triangles || !Number.isFinite(scale) || scale <= 0) return;
  const image = new Print();
  let count = 0;
  for (const { mesh: { positions: p, indices, materialIndex, materialGroups }, colors } of bodies) {
    function vertex(index: number) {
      const j = 3 * geometryAt(indices, index);
      const point = project(geometryAt(p, j), geometryAt(p, j + 1), geometryAt(p, j + 2));
      return { x: W / 2 + (point.x - x) * scale, y: H / 2 + (point.y - y) * scale, depth: point.depth * scale };
    }
    let group = 0, color = colors[materialIndex] ?? 0xdedbd2;
    for (let k = 0; k < indices.length; k += 3) {
      const next = materialGroups?.[group];
      if (next?.indexStart === k) {
        color = colors[next.materialIndex] ?? 0xdedbd2;
        group++;
      }
      if (image.shouldYield(++count)) {
        await breathe();
        if (performance.now() - start > limit.total) return;
      }
      if (!image.triangle(vertex(k), vertex(k + 1), vertex(k + 2), color)) return;
    }
  }
  return image.png();
}

let drawing = false;
/** Best effort only. A missing add-on, unsupported geometry, or an already
 * busy renderer must not prevent saving the actual walk. */
export async function showcasePoster(copy: Pick<PlayCopy, "model">, mode: keyof typeof deadlines = "snapshot") {
  if (drawing) return;
  drawing = true;
  try { return await render(copy, mode); }
  catch { return undefined; }
  finally { drawing = false; }
}
