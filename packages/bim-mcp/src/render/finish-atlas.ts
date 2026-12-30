// SPDX-License-Identifier: Apache-2.0
import { inflateRawSync } from "node:zlib";
import type { ExportMaterial } from "@permitzip/bim-kernel/formats";
import { FINISH_UV_MM, srgbToLinear } from "@permitzip/bim-kernel/geometry";
import { SCAN_RGB, SCAN_SIDE } from "./finish-atlas.generated";
import type { FinishSample, FinishTile } from "./finish-sample";

/** Only the packed bytes compiled into this host can reach the tracer.
 * No filename, URL, image decoder or model-provided bytes are passed to a worker. */
function tileOf(packed: string, shared: boolean): FinishTile {
  const count = SCAN_SIDE * SCAN_SIDE;
  const data = inflateRawSync(Buffer.from(packed, "base64"), { maxOutputLength: 3 * count });
  if (data.length !== count * 3) throw new Error("The bundled scan has the wrong dimensions.");
  const rgb = shared ? new Float32Array(new SharedArrayBuffer(count * 12)) : new Float32Array(count * 3);
  for (let c = 0; c < 3; c++) {
    let sum = 0;
    for (let i = c; i < data.length; i += 3) {
      const linear = srgbToLinear((data[i] ?? 0) / 255);
      rgb[i] = linear;
      sum += linear;
    }
    const mean = Math.max(0.001, sum / count);
    for (let i = c; i < data.length; i += 3) rgb[i] = (rgb[i] ?? 0) / mean;
  }
  return { side: SCAN_SIDE, rgb };
}

/** The viewer first transforms each element's UVs, then applies the scan's
 * texture repeat and clockwise rotation about (0.5, 0.5). Fold both into a
 * single transform once per finish. */
function matrixOf(scan: NonNullable<ExportMaterial["scan"]>): FinishSample["matrix"] {
  const uv = scan.uv;
  const angle = uv.rotationDeg * Math.PI / 180;
  const a = Math.cos(angle), b = Math.sin(angle);
  const turn = (scan.rotationDeg ?? 0) * Math.PI / 180;
  const c = Math.cos(turn), d = Math.sin(turn);
  const center = scan.rotationDeg === null ? 0 : 0.5;
  const du = uv.offsetU - center, dv = uv.offsetV - center;
  return [
    (c * a * uv.scaleU + d * b * uv.scaleV) / scan.widthMm,
    (d * a * uv.scaleV - c * b * uv.scaleU) / scan.widthMm,
    center + (c * du + d * dv) * FINISH_UV_MM / scan.widthMm,
    (c * b * uv.scaleV - d * a * uv.scaleU) / scan.heightMm,
    (c * a * uv.scaleV + d * b * uv.scaleU) / scan.heightMm,
    center + (c * dv - d * du) * FINISH_UV_MM / scan.heightMm,
  ];
}

/** At most one bounded allocation per used built-in scan, even across thousands of material overrides. */
export function finishSamples(materials: readonly ExportMaterial[], shared: boolean): readonly (FinishSample | null)[] | undefined {
  const tiles = new Map<string, FinishTile>();
  const samples = materials.map(({ scan }) => {
    if (!scan || !Object.hasOwn(SCAN_RGB, scan.albedo)) return null;
    const packed = SCAN_RGB[scan.albedo];
    if (!packed || !(scan.widthMm > 0 && scan.heightMm > 0)) return null;
    const matrix = matrixOf(scan);
    if (!matrix.every(Number.isFinite)) return null;
    let tile = tiles.get(scan.albedo);
    if (!tile) {
      tile = tileOf(packed, shared);
      tiles.set(scan.albedo, tile);
    }
    return { tile, matrix, average: scan.average };
  });
  return tiles.size ? samples : undefined;
}
