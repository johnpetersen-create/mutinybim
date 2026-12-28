// SPDX-License-Identifier: Apache-2.0
import { scaledMetresPerMm } from "./mesh-coordinates";
import type { ExportMaterial, ExportMeshScene } from "./mesh-scene";
import { storedZip } from "./stored-zip";

export type UsdzScaleDenominator = 1 | 10 | 20 | 30 | 50;
export const USDZ_COORDINATES = { unit: "m", upAxis: "y" } as const;
const SCALES = [1, 10, 20, 30, 50] as const;
/** Writer memory guard, NOT an asserted device limit. Never decimate to fit. */
const MAX_BYTES = 64 * 1024 * 1024;
/** The initial iPhone trial succeeded with a distinct, approximately 2.7 MB file.
 * This is only a review warning; device capacity is not established by it. */
export const USDZ_TRIAL_BYTES = 2_700_000;

export function usdzScale(value: unknown): UsdzScaleDenominator {
  if (value === undefined) return 1;
  if (typeof value === "number" && SCALES.some(s => s === value)) return value as UsdzScaleDenominator;
  throw new Error("USDZ scale must be 1, 10, 20, 30 or 50 (the denominator). Nothing was written.");
}

function failSize(): never {
  throw new Error("USDZ exceeds the 64 MiB writer limit. Select fewer objects or explicitly choose a different geometry detail. Nothing was thinned or written.");
}

function numberText(value: number): string {
  if (!Number.isFinite(value)) throw new Error("USDZ contains an invalid coordinate or material value. Nothing was written.");
  // USD point3f and normal3f are floats. Reject overflow and serialize the
  // actual representable number (short decimal, round-trips to float32).
  const f = Math.fround(value);
  if (!Number.isFinite(f)) throw new Error("USDZ coordinate is outside the representable range. Nothing was written.");
  return f === 0 ? "0" : String(Number(f.toPrecision(9)));
}

function label(name: string): string {
  // USDA double-quoted literal. Never use a model name as a prim or path.
  return JSON.stringify(name.replace(/[\u0000-\u001f\u007f]/g, " "));
}

function tuple(x: number, y: number, z: number): string {
  return `(${numberText(x)}, ${numberText(y)}, ${numberText(z)})`;
}

/** Static USD Preview Surface, in linear RGB. Alpha-blended glass is the
 * opacity approximation from the export scene, not ray-traced transmission. */
function material(m: ExportMaterial, index: number): string {
  const [r, g, b, a] = m.baseColorFactor;
  const emissive = m.emissiveFactor ?? [0, 0, 0];
  const strength = m.emissiveStrength ?? 1;
  return `        def Material "M${index}" (
            displayName = ${label(m.name)}
        ) {
            token outputs:surface.connect = </Model/Materials/M${index}/Surface.outputs:surface>
            def Shader "Surface" {
                uniform token info:id = "UsdPreviewSurface"
                color3f inputs:diffuseColor = ${tuple(r, g, b)}
                float inputs:metallic = ${numberText(m.metallicFactor)}
                float inputs:roughness = ${numberText(m.roughnessFactor)}
                float inputs:opacity = ${numberText(m.alphaMode === "BLEND" ? a : 1)}
                color3f inputs:emissiveColor = ${tuple(emissive[0] * strength, emissive[1] * strength, emissive[2] * strength)}
                token outputs:surface
            }
        }
`;
}

/** A deterministic, self-contained static USDZ, using the existing native
 * mesh extraction (already centered in float64). All indices are retained;
 * split contiguous material groups into separate meshes with local indices.
 * The proper right-handed Z-up to Y-up rotation is (x,y,z) -> (x,z,-y).
 */
export function writeUsdz(scene: ExportMeshScene, scale: UsdzScaleDenominator = 1): Uint8Array {
  const denominator = usdzScale(scale);
  if (!scene.nodes.length || scene.triangleCount === 0 || !scene.boundsMm || !scene.centered) {
    throw new Error("USDZ needs a nonempty scene centered at the origin and resting on the ground. Nothing was written.");
  }
  const bounds = scene.boundsMm;
  if (bounds.min[2] !== 0 ||
      Math.abs(bounds.min[0] + bounds.max[0]) > Math.max(1e-6, Math.abs(bounds.max[0]) * Number.EPSILON * 4) ||
      Math.abs(bounds.min[1] + bounds.max[1]) > Math.max(1e-6, Math.abs(bounds.max[1]) * Number.EPSILON * 4)) {
    throw new Error("USDZ scene is not centered and grounded. Nothing was written.");
  }
  const factor = scaledMetresPerMm(denominator);
  const chunks: string[] = [];
  let chars = 0;
  const add = (s: string) => {
    chars += s.length; // UTF-8 is at least this many bytes; exact check below.
    if (chars > MAX_BYTES) failSize();
    chunks.push(s);
  };
  // Build bounded rows, not a huge Array.from of the scene geometry.
  function array(count: number, render: (i: number) => string) {
    add("[\n");
    for (let i = 0; i < count;) {
      const end = Math.min(count, i + 32);
      const values: string[] = [];
      for (; i < end; i++) values.push(render(i));
      add(`                ${values.join(", ")}${i < count ? "," : ""}\n`);
    }
    add("            ]");
  }
  add(`#usda 1.0
(
    defaultPrim = "Model"
    metersPerUnit = 1
    upAxis = "Y"
)
def Xform "Model" {
    def Scope "Materials" {
`);
  scene.materials.forEach((m, i) => add(material(m, i)));
  add("    }\n");
  scene.nodes.forEach((node, nodeIndex) => {
    const vertexCount = node.positions.length / 3;
    if (!Number.isInteger(vertexCount) || !vertexCount || node.normals.length !== node.positions.length || node.indices.length % 3 !== 0 || !node.indices.length)
      throw new Error("USDZ mesh has invalid vertex or triangle buffers. Nothing was written.");
    const groups = node.materialGroups ?? [{
      materialIndex: node.materialIndex, vertexStart: 0, vertexCount, indexStart: 0, indexCount: node.indices.length,
    }];
    add(`    def Xform "Object${nodeIndex}" (
        displayName = ${label(node.name)}
    ) {
`);
    let vertices = 0, indices = 0;
    groups.forEach((g, groupIndex) => {
      const m = scene.materials[g.materialIndex];
      if (!m || !Number.isInteger(g.materialIndex) ||
          g.vertexStart !== vertices || g.indexStart !== indices ||
          !Number.isInteger(g.vertexCount) || g.vertexCount < 3 ||
          !Number.isInteger(g.indexCount) || g.indexCount < 3 || g.indexCount % 3 ||
          vertices + g.vertexCount > vertexCount || indices + g.indexCount > node.indices.length)
        throw new Error("USDZ mesh has invalid material ranges. Nothing was written.");
      vertices += g.vertexCount;
      indices += g.indexCount;
      add(`        def Mesh "Mesh${groupIndex}" (
            prepend apiSchemas = ["MaterialBindingAPI"]
        ) {
            uniform token subdivisionScheme = "none"
            uniform token orientation = "rightHanded"
            uniform bool doubleSided = ${m.doubleSided ? "true" : "false"}
            rel material:binding = </Model/Materials/M${g.materialIndex}>
            int[] faceVertexCounts = `);
      array(g.indexCount / 3, () => "3");
      add("\n            int[] faceVertexIndices = ");
      array(g.indexCount, i => {
        const index = node.indices[g.indexStart + i];
        if (index === undefined || index < g.vertexStart || index >= g.vertexStart + g.vertexCount)
          throw new Error("USDZ mesh index is outside its material range. Nothing was written.");
        return String(index - g.vertexStart);
      });
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      add("\n            point3f[] points = ");
      array(g.vertexCount, i => {
        const at = (g.vertexStart + i) * 3;
        const x = Math.fround((node.positions[at] ?? NaN) * factor);
        const y = Math.fround((node.positions[at + 2] ?? NaN) * factor);
        const z = Math.fround(-(node.positions[at + 1] ?? NaN) * factor);
        min[0] = Math.min(min[0] ?? Infinity, x);
        min[1] = Math.min(min[1] ?? Infinity, y);
        min[2] = Math.min(min[2] ?? Infinity, z);
        max[0] = Math.max(max[0] ?? -Infinity, x);
        max[1] = Math.max(max[1] ?? -Infinity, y);
        max[2] = Math.max(max[2] ?? -Infinity, z);
        return tuple(x, y, z);
      });
      add(`\n            float3[] extent = [${tuple(min[0] ?? NaN, min[1] ?? NaN, min[2] ?? NaN)}, ${tuple(max[0] ?? NaN, max[1] ?? NaN, max[2] ?? NaN)}]\n            normal3f[] normals = `);
      array(g.vertexCount, i => {
        const at = (g.vertexStart + i) * 3;
        return tuple(node.normals[at] ?? NaN, node.normals[at + 2] ?? NaN, -(node.normals[at + 1] ?? NaN));
      });
      add(` (
                interpolation = "vertex"
            )
        }
`);
    });
    if (vertices !== vertexCount || indices !== node.indices.length)
      throw new Error("USDZ material ranges do not cover the mesh. Nothing was written.");
    add("    }\n");
  });
  add("}\n");
  const layer = new TextEncoder().encode(chunks.join(""));
  if (layer.byteLength + 256 > MAX_BYTES) failSize();
  return storedZip([{ name: "model.usda", data: layer }], { dataAlignment: 64 });
}
