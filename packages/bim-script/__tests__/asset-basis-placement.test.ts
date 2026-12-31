/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { MeshCache } from "@permitzip/bim-geometry";
import {
  DEFAULT_SETTINGS, GEOMETRY_SOLID_PROGRAM_2_FEATURE, asElementId, asRevision, executeCommand, generateAssetBasis, partMesh, partToWorld, setPartMeshProvider, withUpgradePolicy,
  type AssetDesignBasis, type Command, type GeneratedAssetBasis, type ModelState,
} from "@permitzip/bim-kernel";
import { extractExportScene } from "@permitzip/bim-kernel/formats";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { building, defineScript, parts, runScript, searchReference, sliceModel, units } from "../src";
import assetGeneration from "../examples/asset-generation";
import { placeAssetMembers } from "../src/asset-basis-placement";

const LEVEL = "candidate-level";
const LEVEL_Z = 913.112;
const FEATURES = [GEOMETRY_SOLID_PROGRAM_2_FEATURE];
const PIN = `sha256:${"a".repeat(64)}`;
const specified = { state: "specified" as const, basis: PIN };
const provisional = { state: "provisional" as const, why: "Synthetic section not confirmed" };

function basis(): AssetDesignBasis {
  const x = [{ id: "x1", label: "X1", at: -1174.123456 }, { id: "x2", label: "X2", at: 1250.431642 },
    { id: "x3", label: "X3", at: 5800.777219 }];
  const y = [{ id: "y1", label: "Y1", at: -2110.1327 }, { id: "y2", label: "Y2", at: 2789.004933 }];
  const n = (xx: string, yy: string, height: number) => ({ x: xx, y: yy, height });
  return { assetId: "mesh-case", revision: "r1", name: "Synthetic asset", unit: "mm", grid: { x, y },
    datum: { mode: "registered", originMm: { x: 30000, y: 12000, z: 1800 }, rotationDeg: 90, toleranceMm: 0.1, sourceDigest: PIN,
      controls: [
        { id: "o", local: { x: 0, y: 0, z: 0 }, sharedMm: { x: 30000, y: 12000, z: 1800 } },
        { id: "x", local: { x: 100, y: 0, z: 0 }, sharedMm: { x: 30000, y: 12100, z: 1800 } },
        { id: "y", local: { x: 0, y: 100, z: 20 }, sharedMm: { x: 29900, y: 12000, z: 1820 } },
      ],
    },
    zones: [{ id: "box", label: "Synthetic space", x0: "x1", x1: "x3", y0: "y1", y1: "y2", floor: -1200, top: 4100, reference: specified }],
    members: [
      { id: "slope", label: "Oblique sloped candidate", a: n("x1", "y1", -87.33458), b: n("x3", "y2", 2595.76665),
        section: { width: 170.12558, depth: 460.44155 }, reference: specified },
      { id: "reverse-level", label: "Reverse flat candidate", a: n("x3", "y1", 3928.7), b: n("x2", "y1", 3928.7),
        section: { width: 177, depth: 302 }, reference: specified },
      { id: "plumb-down", label: "Downward plumb candidate", a: n("x2", "y2", 3000.33333), b: n("x2", "y2", -2000.72111),
        section: { width: 50, depth: 230 }, reference: specified },
      { id: "unplaced", label: "Reference only", a: n("x2", "y1", 200), b: n("x2", "y2", 200), reference: specified },
      { id: "provisional", label: "Keep provisional outside solids", a: n("x1", "y1", 400), b: n("x1", "y2", 400),
        section: { width: 90, depth: 300 }, reference: provisional },
    ],
    sections: [],
  };
}

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function base(): ModelState {
  return apply({ modelId: "asset-mesh-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: LEVEL, name: "Nonzero authored level", elevationMm: LEVEL_Z });
}

function run(model: ModelState, proof: GeneratedAssetBasis) {
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: ["part_type", "part"] }, parameters: {},
    run(ctx) { ctx.report("placement", placeAssetMembers(ctx, proof, LEVEL)); },
  });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: PIN });
}

function alignedBasis(): AssetDesignBasis {
  const input = basis();
  for (const line of [...input.grid.x, ...input.grid.y]) line.at = Math.round(line.at);
  return input;
}

function runPlacement(model: ModelState, input: AssetDesignBasis) {
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: ["grid", "part", "part_type"] }, parameters: {},
    run(ctx) {
      const proof = building.previewAssetBasis(input);
      try {
        const { gridIds, placed, referenceOnly } = building.placeAssetBasis(ctx, input, { level: LEVEL, reviewedSha256: proof.sha256 });
        ctx.report("placed", { gridIds, placed, referenceOnly });
      } catch (error) {
        ctx.report("refused", error instanceof Error ? error.message : String(error));
      }
    },
  });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
}

type P3 = { x: number; y: number; z: number };
const distance = (a: P3, b: P3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const xyz = (points: ArrayLike<number>): P3[] => {
  const values: P3[] = [];
  for (let i = 0; i < points.length; i += 3) values.push({ x: points[i]!, y: points[i + 1]!, z: points[i + 2]! });
  return values;
};
const cross = (a: P3, b: P3): P3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const sub = (a: P3, b: P3): P3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: P3, b: P3): number => a.x * b.x + a.y * b.y + a.z * b.z;

describe("native asset candidate placement", () => {
  afterEach(() => setPartMeshProvider(null));

  it("builds the verified closed 3D corners for sloped, reverse and plumb members without a second datum transform", async () => {
    const initial = base(), saved = JSON.stringify(initial), proof = generateAssetBasis(basis()), pinned = JSON.stringify(proof);
    const out = await run(initial, proof);
    if (out.kind !== "edits") throw new Error("expected edit preview");
    expect(out.report?.[0]?.value).toEqual({ placed: [
      "asset-candidate:mesh-case-member-slope", "asset-candidate:mesh-case-member-reverse-level", "asset-candidate:mesh-case-member-plumb-down",
    ], referenceOnly: ["mesh-case-member-unplaced", "mesh-case-member-provisional"], envelopes: [], envelopeReferenceOnly: [], walls: [], wallReferenceOnly: [] });
    const final = out.batches.reduce((model, cmd) => apply(model, cmd), initial);
    expect(JSON.stringify(initial)).toBe(saved);
    expect(JSON.stringify(proof)).toBe(pinned);
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    for (const member of proof.members.filter((candidate) => candidate.geometry !== null)) {
      const expected = member.geometry!.verticesMm;
      const id = asElementId(`asset-candidate:${member.id}`);
      const part = final.elements[id];
      if (part?.kind !== "part") throw new Error("expected native part");
      expect(part.levelId).toBe(LEVEL);
      const type = final.elements[part.typeId];
      if (type?.kind !== "part_type") throw new Error("expected native part type");
      expect(type.definition.category).toBe("generic");
      expect(type.definition.model).toBeDefined();
      const mesh = xyz(partMesh(type.definition, part.values, "fine").positions).map((p) => ({
        ...partToWorld(part, p), z: LEVEL_Z + part.offsetMm + p.z,
      }));
      // The near cap independently proves the exact A datum survived the native
      // stored 0.001 mm sketch/translation precision, before exporter float32.
      for (const vertex of expected.slice(0, 4)) expect(Math.min(...mesh.map((p) => distance(p, vertex)))).toBeLessThan(0.001);
      const exported = extractExportScene(final, { kind: "elements", ids: [id] }, { centerAtOrigin: false });
      expect(exported.nodes).toHaveLength(1);
      expect(exported.triangleCount).toBe(12);
      const node = exported.nodes[0]!;
      const visible = xyz(node.positions);
      for (const corner of expected) expect(Math.min(...visible.map((p) => distance(p, corner)))).toBeLessThan(0.0015);
      for (const actual of visible) expect(Math.min(...expected.map((p) => distance(p, actual)))).toBeLessThan(0.0015);

      const center = { x: (member.a.x + member.b.x) / 2, y: (member.a.y + member.b.y) / 2, z: (member.a.z + member.b.z) / 2 };
      const edges = new Map<string, number>();
      let signedVolume = 0;
      for (let i = 0; i < node.indices.length; i += 3) {
        const tri = [node.indices[i]!, node.indices[i + 1]!, node.indices[i + 2]!].map((j) => sub(visible[j]!, center));
        const [p, q, r] = tri as [P3, P3, P3];
        expect(dot(cross(sub(q, p), sub(r, p)), p)).toBeGreaterThan(0);
        signedVolume += dot(p, cross(q, r)) / 6;
        for (let j = 0; j < 3; j++) {
          const key = [JSON.stringify(tri[j]), JSON.stringify(tri[(j + 1) % 3])].sort().join(";");
          edges.set(key, (edges.get(key) ?? 0) + 1);
        }
      }
      expect([...edges.values()].every((count) => count === 2)).toBe(true);
      const section = member.section!;
      expect(signedVolume / (member.geometry!.lengthMm * section.widthMm * section.depthMm)).toBeCloseTo(1, 5);
    }
  });

  it("refuses an occupied candidate type and leaves the existing model untouched", async () => {
    const proof = generateAssetBasis(basis());
    const existing = parts.part("Synthetic existing type", { category: "generic", type: "Existing" })
      .extrude(parts.rect(units.mm(300), units.mm(350)), { to: units.mm(200) }).build();
    const model = apply(base(), { type: "place_part", partId: "unrelated", typeId: "asset-candidate-type:mesh-case-member-slope",
      partType: existing, levelId: LEVEL, position: { x: 0, y: 0 } });
    const snapshot = JSON.stringify(model);
    await expect(run(model, proof)).rejects.toThrow(/already has a placement or part type/);
    const out = await runPlacement(model, alignedBasis());
    expect(out).toMatchObject({ kind: "edits", steps: 0, batches: [],
      report: [{ label: "refused", value: expect.stringMatching(/already has a placement or part type/) }] });
    expect(JSON.stringify(model)).toBe(snapshot);
  });

  it("leaves no grid edits in the preview when the script catches a duplicate final grid label", async () => {
    const input = alignedBasis();
    input.grid.y[1]!.label = input.grid.x[0]!.label;
    const out = await runPlacement(base(), input);
    expect(out).toMatchObject({ kind: "edits", steps: 0, batches: [],
      report: [{ label: "refused", value: expect.stringMatching(/already a grid line X1/) }] });
  });

  it("stages all five grids and only the three specified members for a fresh candidate", async () => {
    const initial = base();
    const out = await runPlacement(initial, alignedBasis());
    if (out.kind !== "edits") throw new Error("expected edit preview");
    expect(out.steps).toBe(8);
    const final = out.batches.reduce((model, cmd) => apply(model, cmd), initial);
    const gridIds = ["x-x1", "x-x2", "x-x3", "y-y1", "y-y2"].map((id) => `mesh-case-axis-${id}`);
    const placed = ["slope", "reverse-level", "plumb-down"].map((id) => `asset-candidate:mesh-case-member-${id}`);
    expect(out.report).toEqual([{ label: "placed", value: { gridIds, placed,
      referenceOnly: ["mesh-case-member-unplaced", "mesh-case-member-provisional"] } }]);
    for (const id of gridIds) expect(final.elements[id]?.kind).toBe("grid");
    for (const id of placed) expect(final.elements[id]?.kind).toBe("part");
  });
});

it("finds the read-only preview when looking for candidate dimensions", () => {
  expect(searchReference("candidate dimensions", 3).map((hit) => hit.name)).toContain("building.previewAssetBasis");
});

it("places the asset example alongside the Showcase native subsystem sheet without replacing it", async () => {
  const initial = apply(base(), { type: "create_sheet", sheetId: "sheet-g058", number: "G-058", name: "NATIVE SUBSYSTEM INTERFACES", discipline: "general" });
  const out = await runScript(assetGeneration, {
    slice: sliceModel(initial, assetGeneration.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN,
  });
  if (out.kind !== "edits") throw new Error("expected asset edit preview");
  const final = out.batches.reduce((model, cmd) => apply(model, cmd), initial);
  expect(final.elements["sheet-g058"]).toEqual(initial.elements["sheet-g058"]);
  expect(Object.values(final.elements).filter((el) => el.kind === "sheet" && el.title === "Asset generation proof")).toHaveLength(1);
});
