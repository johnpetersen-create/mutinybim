import { det3, finite, openGltf, placedNodes } from "./gltf-file";
import { IMPORT_LIMITS, ImportBodyError } from "./import-limits";
import { meshBounds, type TriangleMesh } from "./program";

export { IMPORT_LIMITS, ImportBodyError };

/**
 * Bodies from other programs: glTF 2.0 (`.gltf` with embedded buffers, or
 * binary `.glb`) and Wavefront OBJ. Only triangles come in: no materials,
 * textures, cameras, animation or file references, so nothing in the file
 * can reach outside it. Every number is checked, sizes are capped, and the
 * result is in millimetres with z up, the part's own frame.
 *
 * Readers written here (no dependency); STEP is a later round (answer 7).
 */

export interface ImportOptions {
  /** Millimetres per file unit. glTF is metres by its spec, so 1000 unless the vendor says otherwise. */
  readonly mmPerUnit: number;
  /** The file's up axis. glTF is y-up by its spec; OBJ files vary. */
  readonly upAxis: "y" | "z";
}

/** Positions (file units, file axes) and triangles into the part frame, checked against the limits. */
function finish(raw: { positions: number[]; indices: number[] }, options: ImportOptions): TriangleMesh {
  if (!(options.mmPerUnit > 0) || !Number.isFinite(options.mmPerUnit)) throw new ImportBodyError("The body's unit scale must be a positive number (millimetres per file unit)");
  const nv = raw.positions.length / 3;
  if (nv > IMPORT_LIMITS.vertices) throw new ImportBodyError(`The body has ${nv} corners; at most ${IMPORT_LIMITS.vertices}. Simplify it in the program it came from`);
  const nt = raw.indices.length / 3;
  if (nt === 0) throw new ImportBodyError("The file has no triangles to make a body from");
  if (nt > IMPORT_LIMITS.triangles) throw new ImportBodyError(`The body has ${nt} triangles; at most ${IMPORT_LIMITS.triangles}. Simplify it in the program it came from`);
  const positions = new Float32Array(nv * 3);
  const k = options.mmPerUnit;
  for (let i = 0; i < nv; i++) {
    const x = raw.positions[i * 3] ?? 0;
    const y = raw.positions[i * 3 + 1] ?? 0;
    const z = raw.positions[i * 3 + 2] ?? 0;
    // y-up files: the file's -z is the part's +y (right-handed turn about x).
    if (options.upAxis === "y") positions.set([x * k, -z * k, y * k], i * 3);
    else positions.set([x * k, y * k, z * k], i * 3);
  }
  const indices = new Uint32Array(raw.indices.length);
  for (let i = 0; i < raw.indices.length; i++) {
    const v = raw.indices[i] ?? -1;
    if (!Number.isInteger(v) || v < 0 || v >= nv) throw new ImportBodyError(`Triangle ${Math.floor(i / 3) + 1} names corner ${v + 1}, which isn't in the file`);
    indices[i] = v;
  }
  const bounds = meshBounds(positions);
  for (let a = 0; a < 3; a++) {
    const extent = (bounds.max[a] ?? 0) - (bounds.min[a] ?? 0);
    if (extent > IMPORT_LIMITS.extentMm) throw new ImportBodyError(`The body is ${Math.round(extent / 1000)} m across; check its unit (millimetres per file unit is ${k})`);
  }
  return { positions, indices, triangleCount: nt, bounds };
}

/** Wavefront OBJ: `v` and `f` lines (any polygon, fanned to triangles; negative indices count back). Everything else is ignored. */
export function readObj(text: string, options: ImportOptions): TriangleMesh {
  if (text.length > IMPORT_LIMITS.bytes) throw new ImportBodyError(`The file is ${Math.round(text.length / 1048576)} MB; at most ${IMPORT_LIMITS.bytes / 1048576} MB`);
  const positions: number[] = [];
  const indices: number[] = [];
  const lines = text.split(/\r?\n/);
  for (const [n, line] of lines.entries()) {
    const t = line.trim();
    if (t.startsWith("v ")) {
      const parts = t.split(/\s+/);
      for (let a = 1; a <= 3; a++) positions.push(finite(Number(parts[a]), `Line ${n + 1}'s corner`));
      if (positions.length / 3 > IMPORT_LIMITS.vertices) throw new ImportBodyError(`The body has more than ${IMPORT_LIMITS.vertices} corners. Simplify it in the program it came from`);
    } else if (t.startsWith("f ")) {
      const nv = positions.length / 3;
      const refs = t
        .split(/\s+/)
        .slice(1)
        .map((r) => {
          const i = Number.parseInt(r.split("/")[0] ?? "", 10);
          if (!Number.isInteger(i) || i === 0) throw new ImportBodyError(`Line ${n + 1}'s face names a corner that isn't a number`);
          return i < 0 ? nv + i : i - 1;
        });
      if (refs.length < 3) throw new ImportBodyError(`Line ${n + 1}'s face has fewer than three corners`);
      for (let i = 1; i + 1 < refs.length; i++) indices.push(refs[0] ?? 0, refs[i] ?? 0, refs[i + 1] ?? 0);
      if (indices.length / 3 > IMPORT_LIMITS.triangles) throw new ImportBodyError(`The body has more than ${IMPORT_LIMITS.triangles} triangles. Simplify it in the program it came from`);
    }
  }
  return finish({ positions, indices }, options);
}

/** glTF 2.0, JSON with embedded (data:) buffers or binary GLB: every triangle primitive of the default scene, with node transforms. */
export function readGltf(file: Uint8Array, options: ImportOptions): TriangleMesh {
  const { doc, read } = openGltf(file);
  const positions: number[] = [];
  const indices: number[] = [];
  for (const { node, at: m } of placedNodes(doc)) {
    const mesh = node.mesh === undefined ? undefined : doc.meshes?.[node.mesh];
    for (const prim of mesh?.primitives ?? []) {
      if ((prim.mode ?? 4) !== 4) continue;
      if (prim.attributes.POSITION === undefined) continue;
      const p = read(prim.attributes.POSITION, "VEC3", "positions");
      const start = positions.length / 3;
      for (let i = 0; i < p.length; i += 3) {
        const [x, y, z] = [p[i] ?? 0, p[i + 1] ?? 0, p[i + 2] ?? 0];
        positions.push((m[0] ?? 0) * x + (m[4] ?? 0) * y + (m[8] ?? 0) * z + (m[12] ?? 0), (m[1] ?? 0) * x + (m[5] ?? 0) * y + (m[9] ?? 0) * z + (m[13] ?? 0), (m[2] ?? 0) * x + (m[6] ?? 0) * y + (m[10] ?? 0) * z + (m[14] ?? 0));
      }
      if (positions.length / 3 > IMPORT_LIMITS.vertices) throw new ImportBodyError(`The body has more than ${IMPORT_LIMITS.vertices} corners. Simplify it in the program it came from`);
      const idx = prim.indices === undefined ? Array.from({ length: p.length / 3 }, (_, i) => i) : read(prim.indices, "SCALAR", "indices");
      const det = det3(m);
      for (let t = 0; t + 2 < idx.length; t += 3) {
        const a = start + (idx[t] ?? 0);
        const b = start + (idx[t + 1] ?? 0);
        const c = start + (idx[t + 2] ?? 0);
        if (det < 0) indices.push(a, c, b);
        else indices.push(a, b, c);
      }
      if (indices.length / 3 > IMPORT_LIMITS.triangles) throw new ImportBodyError(`The body has more than ${IMPORT_LIMITS.triangles} triangles. Simplify it in the program it came from`);
    }
  }
  return finish({ positions, indices }, options);
}

/** Read a body by its format name (`gltf`, `glb`, `obj`). */
export function readBody(format: string, file: Uint8Array, options: ImportOptions): TriangleMesh {
  switch (format) {
    case "gltf":
    case "glb":
      return readGltf(file, options);
    case "obj":
      return readObj(new TextDecoder().decode(file), options);
    default:
      throw new ImportBodyError(`A body in ${format} can't be read yet; use glTF or OBJ (STEP comes later)`);
  }
}

/**
 * A lighter copy for coarse and medium drawings: corners closer than
 * `cellMm` merge, and triangles that collapse go. The result is for drawing
 * and picking; it may not be a closed solid.
 */
export function decimateMesh(mesh: TriangleMesh, cellMm: number): TriangleMesh {
  if (!(cellMm > 0) || mesh.triangleCount === 0) return mesh;
  const key = new Map<string, number>();
  const remap = new Uint32Array(mesh.positions.length / 3);
  const sums: number[] = [];
  const counts: number[] = [];
  for (let i = 0; i < remap.length; i++) {
    const x = mesh.positions[i * 3] ?? 0;
    const y = mesh.positions[i * 3 + 1] ?? 0;
    const z = mesh.positions[i * 3 + 2] ?? 0;
    const k = `${Math.floor(x / cellMm)},${Math.floor(y / cellMm)},${Math.floor(z / cellMm)}`;
    let idx = key.get(k);
    if (idx === undefined) {
      idx = counts.length;
      key.set(k, idx);
      counts.push(0);
      sums.push(0, 0, 0);
    }
    remap[i] = idx;
    counts[idx] = (counts[idx] ?? 0) + 1;
    sums[idx * 3] = (sums[idx * 3] ?? 0) + x;
    sums[idx * 3 + 1] = (sums[idx * 3 + 1] ?? 0) + y;
    sums[idx * 3 + 2] = (sums[idx * 3 + 2] ?? 0) + z;
  }
  const positions = new Float32Array(counts.length * 3);
  for (let i = 0; i < counts.length; i++) for (let a = 0; a < 3; a++) positions[i * 3 + a] = (sums[i * 3 + a] ?? 0) / (counts[i] ?? 1);
  const kept: number[] = [];
  const seen = new Set<string>();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = remap[mesh.indices[t] ?? 0] ?? 0;
    const b = remap[mesh.indices[t + 1] ?? 0] ?? 0;
    const c = remap[mesh.indices[t + 2] ?? 0] ?? 0;
    if (a === b || b === c || a === c) continue;
    const sig = [a, b, c].sort((p, q) => p - q).join(",");
    if (seen.has(sig)) continue;
    seen.add(sig);
    kept.push(a, b, c);
  }
  const indices = Uint32Array.from(kept);
  return { positions, indices, triangleCount: indices.length / 3, bounds: meshBounds(positions) };
}
