/**
 * @jest-environment node
 *
 * The server's CPU path tracer (rendering.renderStill / renderFlythrough):
 * the same scene and settings give the same pixels, a surface the sun can't
 * reach is darker than one it can, a crop box drops what's outside it from
 * the picture and from the light, and the PNG and ZIP it writes read back
 * with readers written apart from the writers.
 */
import { encodePng, readPngHeader, storedZip } from "../src/render/encode";
import { buildTraceScene, toneMap, traceFrame, type TraceCamera, type TraceLighting, type TraceMesh } from "../src/render/path-tracer";
import { decodePng, readZip } from "../testing/render-files";

/** Axis-aligned horizontal quads: [x0, y0, x1, y1, z, material]. */
function quads(list: readonly (readonly [number, number, number, number, number, number])[]): TraceMesh {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const triMaterials: number[] = [];
  for (const [x0, y0, x1, y1, z, m] of list) {
    const base = positions.length / 3;
    positions.push(x0, y0, z, x1, y0, z, x1, y1, z, x0, y1, z);
    for (let i = 0; i < 4; i += 1) normals.push(0, 0, 1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    triMaterials.push(m, m);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
    triMaterials: new Uint16Array(triMaterials),
    // 0: light grey diffuse; 1: dark diffuse.
    materials: new Float32Array([0.7, 0.7, 0.7, 1, 0, 1, 0.2, 0.2, 0.2, 1, 0, 1]),
  };
}

const GROUND = [-20000, -20000, 20000, 20000, 0, 0] as const;
// Above the camera, so it never appears in the picture; it shades the ground below.
const CANOPY = [-8000, -8000, 8000, 8000, 10000, 1] as const;

const LOOK_DOWN: TraceCamera = { eye: [0, 0.001, 3000], target: [0, 0, 0], fovDeg: 40, projection: "perspective", orthoHeightMm: 1 };
const NOON: TraceLighting = {
  sunDirection: [0, 0, 1],
  sunIrradiance: [3, 3, 3],
  sunAngularRadius: 0.0047,
  skyZenith: [0.25, 0.35, 0.6],
  skyHorizon: [0.6, 0.65, 0.7],
  ground: [0.2, 0.2, 0.2],
  exposure: 1,
};
const SETTINGS = { width: 24, height: 16, samples: 8, bounces: 2, seed: 1 };

const mean = (radiance: Float32Array): number => radiance.reduce((a, b) => a + b, 0) / radiance.length;

describe("CPU path tracer", () => {
  it("gives the same pixels for the same scene and seed, and different noise for another seed", () => {
    const scene = buildTraceScene(quads([GROUND, CANOPY]));
    const a = traceFrame(scene, LOOK_DOWN, NOON, SETTINGS);
    const b = traceFrame(buildTraceScene(quads([GROUND, CANOPY])), LOOK_DOWN, NOON, SETTINGS);
    expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer))).toBe(true);
    const other = traceFrame(scene, LOOK_DOWN, NOON, { ...SETTINGS, seed: 2 });
    expect(Buffer.from(a.buffer).equals(Buffer.from(other.buffer))).toBe(false);
  });

  it("traces every row once when rows are split between threads", () => {
    const scene = buildTraceScene(quads([GROUND, CANOPY]));
    const whole = traceFrame(scene, LOOK_DOWN, NOON, SETTINGS);
    const out = new Float32Array(SETTINGS.width * SETTINGS.height * 3);
    for (let start = 0; start < 3; start += 1) traceFrame(scene, LOOK_DOWN, NOON, SETTINGS, { out, start, step: 3 });
    expect(Buffer.from(out.buffer).equals(Buffer.from(whole.buffer))).toBe(true);
  });

  it("shades ground the sun can't reach, and lights it again when a crop box leaves the canopy out", () => {
    const open = mean(traceFrame(buildTraceScene(quads([GROUND])), LOOK_DOWN, NOON, SETTINGS));
    const covered = buildTraceScene(quads([GROUND, CANOPY]));
    const shaded = mean(traceFrame(covered, LOOK_DOWN, NOON, SETTINGS));
    expect(shaded).toBeGreaterThan(0);
    expect(shaded).toBeLessThan(open * 0.5);
    // The crop box holds the ground and the camera but not the canopy at 10 m.
    const cropped = { ...LOOK_DOWN, cropBox: { center: [0, 0, 2500] as const, halfSize: [30000, 30000, 3000] as const, rotationDeg: 0 } };
    expect(mean(traceFrame(covered, cropped, NOON, SETTINGS))).toBeCloseTo(open, 4);
  });

  it("is black with no sun and no sky, and tone maps to sRGB bytes", () => {
    const dark = { ...NOON, sunIrradiance: [0, 0, 0] as const, skyZenith: [0, 0, 0] as const, skyHorizon: [0, 0, 0] as const, ground: [0, 0, 0] as const };
    const radiance = traceFrame(buildTraceScene(quads([GROUND])), LOOK_DOWN, dark, SETTINGS);
    expect(Math.max(...radiance)).toBe(0);
    const rgb = toneMap(traceFrame(buildTraceScene(quads([GROUND])), LOOK_DOWN, NOON, SETTINGS), 1);
    expect(rgb).toHaveLength(SETTINGS.width * SETTINGS.height * 3);
    expect(Math.min(...rgb)).toBeGreaterThan(0);
    expect(Math.max(...rgb)).toBeLessThanOrEqual(255);
  });
});

describe("render files", () => {
  it("writes a PNG whose header, pixels and text read back", () => {
    const width = 5;
    const height = 3;
    const rgb = new Uint8Array(width * height * 3).map((_, i) => (i * 37) & 0xff);
    const png = encodePng(rgb, width, height, { Software: "MutinyBIM CPU path tracer", Description: "cpu_path_traced: 4 samples" });
    expect(readPngHeader(png)).toEqual({ width, height, bitDepth: 8, colorType: 2 });
    const decoded = decodePng(png);
    expect([decoded.width, decoded.height]).toEqual([width, height]);
    expect(Buffer.from(decoded.rgb).equals(Buffer.from(rgb))).toBe(true);
    expect(decoded.text).toEqual({ Software: "MutinyBIM CPU path tracer", Description: "cpu_path_traced: 4 samples" });
    expect(readPngHeader(new Uint8Array(40))).toBeNull();
  });

  it("writes a stored ZIP whose entries read back byte for byte, the same bytes every time", () => {
    const frame = encodePng(new Uint8Array(12), 2, 2, {});
    const entries = [{ name: "frame-0001.png", data: frame }, { name: "flythrough.json", data: new TextEncoder().encode('{"frames":1}\n') }];
    const zip = storedZip(entries);
    const read = readZip(zip);
    expect([...read.keys()]).toEqual(["frame-0001.png", "flythrough.json"]);
    expect(Buffer.from(read.get("frame-0001.png")!).equals(Buffer.from(frame))).toBe(true);
    expect(new TextDecoder().decode(read.get("flythrough.json"))).toBe('{"frames":1}\n');
    expect(Buffer.from(storedZip(entries)).equals(Buffer.from(zip))).toBe(true);
  });
});
