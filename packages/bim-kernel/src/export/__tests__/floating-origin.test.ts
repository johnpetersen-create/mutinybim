import { writeObj } from "../mesh-writers";
import { asElementId, asRevision, DEFAULT_SETTINGS, type BimElement, type Level, type ModelState } from "../../index";
import { contribute, definePack, PackSet, withPackSet } from "../../packs";
import { ELEMENT_KIND_POINT } from "../../registry/element-kind-point";
import { extractExportScene } from "../mesh-scene";
import { GLB_EXPORT_TARGET, OBJ_EXPORT_TARGET } from "../mesh-targets";

interface TestPrismRecord {
  readonly id: ReturnType<typeof asElementId>;
  readonly kind: "test_float.prism";
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly outline: readonly { readonly x: number; readonly y: number }[];
  readonly z0: number;
  readonly z1: number;
}

interface TestDetailBarRecord {
  readonly id: ReturnType<typeof asElementId>;
  readonly kind: "test_float.detail_bar";
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly radiusMm: number;
  readonly pointsMm: readonly { readonly x: number; readonly y: number; readonly z: number }[];
}

const TEST_FLOATING_ORIGIN_PACK = definePack(
  { id: "test_float", name: "Test Floating Origin", version: "1.0.0", kernel: "*" },
  [
    contribute(ELEMENT_KIND_POINT, [
      {
        kind: "test_float.prism",
        label: "Test Prism",
        viewCategory: "structure",
        nature: "physical",
        anchor: (el) => (el as unknown as TestPrismRecord).outline[0] ?? { x: 0, y: 0 },
        solid: (el) => {
          const r = el as unknown as TestPrismRecord;
          return { form: "prism", outline: r.outline, z0: r.z0, z1: r.z1, category: "structure", role: "architecture" };
        },
      },
      {
        kind: "test_float.detail_bar",
        label: "Test Detail Bar",
        viewCategory: "structure",
        nature: "physical",
        anchor: (el) => {
          const p = (el as unknown as TestDetailBarRecord).pointsMm[0];
          return p ? { x: p.x, y: p.y } : { x: 0, y: 0 };
        },
        solid: (el, ctx) => {
          if (ctx.detail === "coarse" && !ctx.whole) return null;
          const r = el as unknown as TestDetailBarRecord;
          return {
            form: "swept_disk",
            paths: [{ radiusMm: r.radiusMm, pointsMm: r.pointsMm }],
            radialSegments: 10,
            category: "structure",
            role: "mep",
          };
        },
      },
    ]),
  ],
);

function makeModel(extra: Record<string, BimElement>): ModelState {
  const lv: Level = { id: asElementId("lv-0"), kind: "level", version: 1, authoredRev: {}, name: "Datum", elevationMm: 50_000 };
  return {
    modelId: "floating-origin-test",
    revision: asRevision(0),
    elements: { [lv.id]: lv, ...extra },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("floating-origin 3D mesh rebasing and KindSolidContext LOD", () => {
  const packSet = PackSet.create([TEST_FLOATING_ORIGIN_PACK]);

  it("preserves sub-mm Float32Array precision at km-scale OSGB36/UTM coordinates (450km E, 200km N)", () => {
    withPackSet(packSet, () => {
      // Place a 2000.5 mm x 1001.0 mm pier at 450 km Easting, 200 km Northing, 50 m AOD — where raw Float32 ULP is 32 mm!
      const E = 450_000_000;
      const N = 200_000_000;
      const prism: TestPrismRecord = {
        id: asElementId("pier-osgb"),
        kind: "test_float.prism",
        version: 1,
        authoredRev: {},
        levelId: "lv-0",
        outline: [
          { x: E - 1000.25, y: N - 500.5 },
          { x: E + 1000.25, y: N - 500.5 },
          { x: E + 1000.25, y: N + 500.5 },
          { x: E - 1000.25, y: N + 500.5 },
        ],
        z0: 50_000,
        z1: 58_000,
      };
      const model = makeModel({ [prism.id]: prism as unknown as BimElement });

      const scene = extractExportScene(model, { kind: "model" }, { autoRebaseThresholdMm: 1_000_000, detail: "fine" });

      expect(scene.centered).toBe(true);
      expect(scene.facts.originMm).not.toBeNull();
      expect(Math.abs(scene.facts.originMm![0] - E)).toBeLessThan(1);
      expect(Math.abs(scene.facts.originMm![1] - N)).toBeLessThan(1);

      // Rebased node dimensions must stay exact to < 0.05 mm (not quantized to 32 mm!)
      expect(scene.boundsMm).not.toBeNull();
      const widthMm = scene.boundsMm!.max[0] - scene.boundsMm!.min[0];
      const depthMm = scene.boundsMm!.max[1] - scene.boundsMm!.min[1];
      const heightMm = scene.boundsMm!.max[2] - scene.boundsMm!.min[2];
      expect(widthMm).toBeCloseTo(2000.5, 2);
      expect(depthMm).toBeCloseTo(1001.0, 2);
      expect(heightMm).toBeCloseTo(8000.0, 2);
      const input = { model, project: { id: "survey", name: "Survey" }, scope: { kind: "model" } as const, timeStamp: "2026-12-19T00:00:00Z" };
      const threshold = { autoRebaseThresholdMm: 1_000_000 };
      const obj = OBJ_EXPORT_TARGET.write({ ...input, options: { centerAtOrigin: false, upAxis: "z", unit: "mm" } });
      const vertices = new TextDecoder().decode(obj.bytes).split("\n").filter(l => l.startsWith("v ")).map(l => l.slice(2).split(" ").map(Number));
      expect([...new Set(vertices.map(v => v[0]))].sort()).toEqual([E - 1000.25, E + 1000.25]);
      expect([...new Set(vertices.map(v => v[1]))].sort()).toEqual([N - 500.5, N + 500.5]);
      const automatic = GLB_EXPORT_TARGET.write({ ...input, options: threshold });
      expect(automatic.meshManifest.originMm).toEqual([E, N, 50_000]);
      const pos = automatic.scene.nodes[0]!.positions;
      const axis = (n: number) => [...new Set(pos.filter((_, i) => i % 3 === n))].sort((a, b) => a - b);
      expect(axis(0)).toEqual([-1000.25, 1000.25]);
      expect(axis(1)).toEqual([-500.5, 500.5]);
      const fixed = GLB_EXPORT_TARGET.write({ ...input, options: { ...threshold, centerAtOrigin: false } });
      expect(fixed.meshManifest.originMm).toEqual([0, 0, 0]);
      expect(fixed.warnings.join(" ")).toMatch(/single-precision/);
      expect(automatic.warnings.join(" ")).not.toMatch(/single-precision/);
      expect(obj.warnings.join(" ")).not.toMatch(/single-precision/);
      const manual = GLB_EXPORT_TARGET.write({ ...input, options: { originShiftMm: [E, N, 0] } });
      expect(manual.meshManifest.originMm).toEqual([E, N, 0]);
    });
  });

  it("omits fine swept-disk elements at coarse LOD while including them at fine LOD", () => {
    withPackSet(packSet, () => {
      const bar: TestDetailBarRecord = {
        id: asElementId("pt-lod"),
        kind: "test_float.detail_bar",
        version: 1,
        authoredRev: {},
        levelId: "lv-0",
        radiusMm: 40,
        pointsMm: [
          { x: 0, y: 0, z: 50_500 },
          { x: 20_000, y: 0, z: 50_000 },
        ],
      };
      const model = makeModel({ [bar.id]: bar as unknown as BimElement });

      const fine = extractExportScene(model, { kind: "model" }, { detail: "fine" });
      const coarse = extractExportScene(model, { kind: "model" }, { detail: "coarse" });

      expect(fine.nodes.some((n) => n.id === "pt-lod")).toBe(true);
      expect(coarse.nodes.some((n) => n.id === "pt-lod")).toBe(false);
      const named = extractExportScene(model, { kind: "elements", ids: [bar.id] }, { detail: "coarse" });
      expect(named.nodes.map(n => n.id)).toEqual(["pt-lod"]);
      expect(named.triangleCount).toBeGreaterThan(0);
    });
  });
});

it("keeps the edges of a fine mesh distinct when writing OBJ in metres", () => {
  const scene = {
    nodes: [{ id: "part", name: "Part", kind: "component", materialIndex: 0,
      positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 0.0004, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) }],
    materials: [], warnings: [], skipped: { planned: 0, noGeometry: 0, noProvider: 0, noProviderKinds: [] },
    boundsMm: null, triangleCount: 1, vertexCount: 3, centered: false,
  };
  const lines = new TextDecoder().decode(writeObj(scene, { unit: "m", upAxis: "z" })).split("\n");
  expect(lines).toContain("v 0 0.0000004 0");
});
