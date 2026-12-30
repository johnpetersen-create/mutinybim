// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
// @mutinybim-bare-kernel: a worker samples the packed pixels without an installed material library.
import type { ExportMaterial } from "@permitzip/bim-kernel/formats";
import { finishSamples } from "../src/render/finish-atlas";
import { SCAN_RGB, SCAN_SIDE } from "../src/render/finish-atlas.generated";
import { sampleFinish } from "../src/render/finish-sample";
import { buildTraceScene, traceFrame, type TraceCamera, type TraceLighting, type TraceMesh } from "../src/render/path-tracer";

const uri = "/mutinybim/finishes/brick-color.15751ecef9.webp";
const plain: ExportMaterial = {
  id: "sample", name: "Test finish", hexColor: "#7c7c7c", baseColorFactor: [0.2, 0.2, 0.2, 1],
  metallicFactor: 0, roughnessFactor: 1, alphaMode: "OPAQUE", doubleSided: false,
};
const scan = {
  albedo: uri, widthMm: 1400, heightMm: 1400, rotationDeg: null, average: [0.2, 0.2, 0.2],
  uv: { scaleU: 1, scaleV: 1, rotationDeg: 0, offsetU: 0, offsetV: 0 },
} as const;

it("uses a bounded atlas with one copy per used scan and normalized linear RGB", () => {
  expect(SCAN_SIDE).toBe(128);
  expect(JSON.stringify(SCAN_RGB).length).toBeLessThan(1_250_000);
  const materials = Object.keys(SCAN_RGB).map(albedo => ({ ...plain, scan: { ...scan, albedo } }));
  const samples = finishSamples([...materials, ...materials], true);
  expect(samples?.length).toBe(38);
  for (let i = 0; i < materials.length; i++) {
    const tile = samples?.[i]?.tile;
    if (!tile) throw new Error("missing scan");
    expect(tile).toBe(samples?.[i + materials.length]?.tile);
    expect(tile.rgb.buffer).toBeInstanceOf(SharedArrayBuffer);
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let j = c; j < tile.rgb.length; j += 3) sum += tile.rgb[j] ?? 0;
      expect(sum / (tile.side * tile.side)).toBeCloseTo(1, 5);
    }
  }
});

it("leaves unknown, external or malformed image references flat", () => {
  const bad = [uri + "?v=1", "https://example.invalid" + uri, "/tmp/brick.webp", "data:image/png;base64,AAAA", "__proto__", "constructor"];
  expect(finishSamples([plain, ...bad.map(albedo => ({ ...plain, scan: { ...scan, albedo } }))], false)).toBeUndefined();
  expect(finishSamples([{ ...plain, scan: { ...scan, widthMm: 0 } }], false)).toBeUndefined();
});

it("keeps the brick courses at 1400 mm across the origin and honors the placed UV offset", () => {
  const samples = finishSamples([{ ...plain, scan }, { ...plain, scan: { ...scan, uv: { ...scan.uv, offsetU: 0.1 } } }], false);
  function at(index: number, y: number, z: number) {
    const sample = samples?.[index];
    if (!sample) throw new Error("missing scan");
    const out = new Float32Array(3);
    sampleFinish(out, sample, 20, y, z, 1, 0, 0);
    return [...out];
  }
  expect(at(0, -30, -20)).toEqual(at(0, 1370, 1380));
  expect(at(1, -30, -20)).toEqual(at(0, 120, -20));
  expect(at(0, 120, -20)).not.toEqual(at(0, -30, -20));
});

it("rotates the placed pattern, then turns the unequal scan axes about the center", () => {
  // On +X at (y, z) = (300, 600), the viewer starts with UV (0.2, 0.4).
  // After placement: (-0.4 × 2 + .1, 0.2 × 3 - .2) = (-.7, .4).
  // Then clockwise around (.5, .5) with repeats (1.5, .75) gives (.35, 1.4).
  const uv = { scaleU: 2, scaleV: 3, rotationDeg: 90, offsetU: 0.1, offsetV: -0.2 };
  const row = finishSamples([{ ...plain, scan: { ...scan, widthMm: 1000, heightMm: 2000, rotationDeg: 90, uv } }], false)?.[0]?.matrix;
  if (!row) throw new Error("missing scan");
  expect(row[0] * 300 + row[1] * 600 + row[2]).toBeCloseTo(0.35);
  expect(row[3] * 300 + row[4] * 600 + row[5]).toBeCloseTo(1.4);
});

it("modulates the rendered surface with the same result on whole and split rows", () => {
  const mesh: TraceMesh = {
    positions: Float32Array.of(-2000, -2000, 0, 2000, -2000, 0, 2000, 2000, 0, -2000, 2000, 0),
    normals: Float32Array.of(0,0,1, 0,0,1, 0,0,1, 0,0,1),
    indices: Uint32Array.of(0,1,2, 0,2,3),
    triMaterials: Uint16Array.of(0, 0),
    materials: Float32Array.of(0.2, 0.2, 0.2, 1, 0, 1),
  };
  const camera: TraceCamera = { eye: [0, 0.001, 3000], target: [0, 0, 0], fovDeg: 40, projection: "perspective", orthoHeightMm: 1 };
  const light: TraceLighting = { sunDirection: [0, 0, 1], sunIrradiance: [3, 3, 3], sunAngularRadius: 0.0047,
    skyZenith: [0, 0, 0], skyHorizon: [0, 0, 0], ground: [0, 0, 0], exposure: 1 };
  const settings = { width: 16, height: 12, samples: 2, bounces: 1, seed: 7 };
  const scans = finishSamples([{ ...plain, scan }], true);
  if (!scans) throw new Error("missing scan");
  const scene = buildTraceScene({ ...mesh, scans });
  const whole = traceFrame(scene, camera, light, settings);
  const flat = traceFrame(buildTraceScene(mesh), camera, light, settings);
  expect(whole).not.toEqual(flat);
  expect(whole.every(Number.isFinite)).toBe(true);
  const out = new Float32Array(whole.length);
  for (let start = 0; start < 2; start++) traceFrame(scene, camera, light, settings, { out, start, step: 2 });
  expect(out).toEqual(whole);
});
