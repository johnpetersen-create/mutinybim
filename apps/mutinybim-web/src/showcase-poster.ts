// SPDX-License-Identifier: Apache-2.0
import { setImmediate as breathe } from "node:timers/promises";
import { elementCount, elementValues, geometryAt, type PlayCopy } from "@permitzip/bim-kernel";
import { extractExportScene, type ExportMeshNode } from "@permitzip/bim-kernel/formats";
import { encodePng } from "@permitzip/bim-mcp";

// A small, fixed camera print of the guest geometry. Do the work once, at
// snapshot time. No private model picture, sheet, labels or texture requests.
const W = 1440, H = 900;
type Point = { x: number; y: number; depth: number };
type Body = { mesh: ExportMeshNode; color: number };

function project(x: number, y: number, z: number): Point {
  const forward = 0.6 * x + 0.8 * y;
  return { x: 0.6 * y - 0.8 * x, y: 0.6 * forward - 0.8 * z, depth: 0.8 * forward + 0.6 * z };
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

  triangle(a: Point, b: Point, c: Point, color: number) {
    const dx = b.x - a.x, dy = b.y - a.y, ex = c.x - a.x, ey = c.y - a.y;
    const det = dx * ey - dy * ex;
    if (!Number.isFinite(det) || Math.abs(det) < 0.01) return true;
    const left = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x)));
    const right = Math.min(W - 1, Math.floor(Math.max(a.x, b.x, c.x)));
    const top = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y)));
    const bottom = Math.min(H - 1, Math.floor(Math.max(a.y, b.y, c.y)));
    this.remaining -= (right - left + 1) * (bottom - top + 1);
    if (this.remaining < 0) return false;
    const ink = shade(a, b, c, color);
    for (let y = top; y <= bottom; ++y) {
      for (let x = left; x <= right; ++x) {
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

  // Shade corners and silhouettes from nearby depths. The image has a margin
  // wider than the sample radius. Downsampling four samples smooths diagonals.
  private sample(i: number, y: number) {
    const d = this.depth[i] ?? -Infinity;
    if (d === -Infinity) {
      const tint = Math.round(21 * y / H);
      return 0xe5ebee - tint * 0x010101;
    }
    let occlusion = 0;
    for (const offset of [-2, 2, -2 * W, 2 * W, -13, 13, -13 * W, 13 * W]) {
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

async function render({ model }: Pick<PlayCopy, "model">) {
  if (elementCount(model.elements) > 16_000) return;
  const start = performance.now();
  const ids = elementValues(model.elements).filter(e => e.kind !== "part_type").map(e => e.id);
  const bodies: Body[] = [];
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, triangles = 0;
  for (let i = 0; i < ids.length; i += 64) {
    await breathe();
    if (performance.now() - start > 1500) return;
    const scene = extractExportScene(model, { kind: "elements", ids: ids.slice(i, i + 64) },
      { centerAtOrigin: false, detail: "coarse", physicalFinishes: true, doublePrecision: true });
    triangles += scene.triangleCount;
    if (triangles > 120_000) return;
    for (const mesh of scene.nodes) {
      const p = mesh.positions;
      for (let j = 0; j < p.length; j += 3) {
        const { x, y } = project(geometryAt(p, j), geometryAt(p, j + 1), geometryAt(p, j + 2));
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      bodies.push({ mesh, color: parseInt(scene.materials[mesh.materialIndex]?.hexColor.slice(1) ?? "dedbd2", 16) });
    }
  }
  const scale = 0.88 * Math.min(W / (right - left), H / (bottom - top));
  if (!triangles || !Number.isFinite(scale) || scale <= 0) return;
  const image = new Print();
  let count = 0;
  for (const { mesh: { positions: p, indices }, color } of bodies) {
    function vertex(index: number) {
      const j = 3 * geometryAt(indices, index);
      const point = project(geometryAt(p, j), geometryAt(p, j + 1), geometryAt(p, j + 2));
      return { x: W / 2 + (point.x - (left + right) / 2) * scale,
        y: H / 2 + (point.y - (top + bottom) / 2) * scale, depth: point.depth * scale };
    }
    for (let k = 0; k < indices.length; k += 3) {
      if (++count % 1024 === 0) {
        await breathe();
        if (performance.now() - start > 2000) return;
      }
      if (!image.triangle(vertex(k), vertex(k + 1), vertex(k + 2), color)) return;
    }
  }
  return image.png();
}

let drawing = false;
/** Best effort only. A missing add-on, unsupported geometry, or an already
 * busy renderer must not prevent saving the actual walk. */
export async function showcasePoster(copy: Pick<PlayCopy, "model">) {
  if (drawing) return;
  drawing = true;
  try { return await render(copy); }
  catch { return undefined; }
  finally { drawing = false; }
}
