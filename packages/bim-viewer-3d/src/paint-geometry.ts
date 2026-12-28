import * as THREE from "three";
import { laidWhole, type MaterialTextureMaps } from "@permitzip/bim-kernel";
import { MM } from "./coords";
import { laidUVs, paintUVs, type PaintSurface } from "./paint-uvs";

/** A geometry's triangles as the part they draw has them: millimetres, z up. */
function surfaceOf(geometry: THREE.BufferGeometry, toPart: THREE.Matrix4 | undefined): PaintSurface {
  const from = geometry.getAttribute("position");
  const positions = new Float32Array(from.count * 3);
  const at = new THREE.Vector3();
  for (let i = 0; i < from.count; i++) {
    at.fromBufferAttribute(from, i);
    if (toPart) at.applyMatrix4(toPart);
    positions[i * 3] = at.x / MM;
    positions[i * 3 + 1] = -at.z / MM;
    positions[i * 3 + 2] = at.y / MM;
  }
  return { positions, indices: geometry.index ? Uint32Array.from(geometry.index.array) : Uint32Array.from({ length: from.count }, (_, i) => i) };
}

/**
 * The geometry with a painting's `textures` laid on it, for a material from
 * `buildPbrMaterial`. "repeat" is read from `uv` at real size, "once" and "wrap"
 * from `uv1` over each side. A geometry that brings its own keeps them: a surface
 * that already knows how it unrolls does so better than its sides can say.
 *
 * `drawn` is the body or bodies it joins, before any joint or mount moved
 * them, triangle for triangle. Without it the geometry is laid as it stands,
 * turned by `toPart` into the frame its sides are named in.
 */
export function paintedGeometry(geometry: THREE.BufferGeometry, textures: MaterialTextureMaps | undefined, drawn?: readonly PaintSurface[], toPart?: THREE.Matrix4): THREE.BufferGeometry {
  if (!textures?.paint) return geometry;
  const once = laidWhole(textures.fit);
  if (geometry.hasAttribute(once ? "uv1" : "uv")) return geometry;
  const corners = geometry.index?.count ?? geometry.getAttribute("position").count;
  const kept = drawn && drawn.reduce((n, piece) => n + piece.indices.length, 0) === corners;
  const uvs = kept ? laidUVs(drawn, textures) : paintUVs([surfaceOf(geometry, toPart)], textures);
  // A corner two sides share has a place on each, so none can share a point.
  const out = geometry.index ? geometry.toNonIndexed() : geometry;
  if (out !== geometry) geometry.dispose();
  const attribute = new THREE.BufferAttribute(uvs, 2);
  if (once) out.setAttribute("uv1", attribute);
  if (!out.hasAttribute("uv")) out.setAttribute("uv", attribute);
  return out;
}
