/**
 * @jest-environment node
 *
 * A printed view draws a modeled part at the view's own detail level. A piece
 * shown at fine only (`visibility`) stays off a coarse or medium drawing.
 *
 * Fails on the previous code: plans, sections and 3D views always drew the
 * fine body, so every bolt and tread was printed at any scale.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { buildViewScene, setPartMeshProvider, type DetailLevel, type PartTypeDefinition } from "../src";
import { FaceIndex } from "../src/drawing/projection";
import { drawPartSymbol } from "../src/drawing/runs";
import { elementSolid } from "../src/drawing/solids";
import { Log, twoLevels } from "./a13a-fixtures";

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

const square = (id: string, half: number) => {
  const ring = [[-half, -half], [half, -half], [half, half], [-half, half]] as const;
  return {
    sketch: {
      id: `s_${id}`, name: id, plane: "base",
      points: ring.map(([u, v], k) => ({ id: `p_${id}${k}`, u, v })),
      entities: ring.map((_, k) => ({ kind: "line" as const, id: `e_${id}${k}`, a: `p_${id}${k}`, b: `p_${id}${(k + 1) % 4}` })),
      constraints: ring.map(([u, v], k) => ({ kind: "fix" as const, point: `p_${id}${k}`, u, v })),
    },
    profile: { id: `r_${id}`, name: id, sketch: `s_${id}`, outer: { edges: [0, 1, 2, 3].map((k) => `e_${id}${k}`) } },
  };
};
const [body, bolt] = [square("body", 600), square("bolt", 100)];
/** A box with a small one on top, which only a fine drawing shows. */
const definition: PartTypeDefinition = {
  familyName: "Made up", typeName: "Box and bolt", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "script" },
  model: {
    schema: 2, id: "box_and_bolt", referencePlanes: [], symbols: [], planDisplay: "model", types: [],
    sketches: [body.sketch, bolt.sketch], profiles: [body.profile, bolt.profile],
    features: [
      { kind: "extrude", id: "body", name: "Body", operation: "join", profile: "r_body", start: 0, end: 1000 },
      { kind: "extrude", id: "bolt", name: "Bolt", operation: "join", profile: "r_bolt", start: 1000, end: 1200, visibility: ["fine"] },
    ],
  } as unknown as PartTypeDefinition["model"],
};

function placed(def: PartTypeDefinition = definition): Log {
  const m = twoLevels("part-detail-level");
  m.ok({ type: "save_part_types", label: "Made-up part", types: [{ typeId: "t", definition: def }] });
  m.ok({ type: "place_part", partId: "part", typeId: "t", levelId: "L1", position: { x: 0, y: 0 } });
  m.ok({ type: "create_3d_view", viewId: "iso", name: "Iso", camera: { eye: { x: 9000, y: -13_000, z: 9700 }, target: { x: 0, y: 0, z: 600 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 45, orthoHeightMm: 8000 }, cropBox: { center: { x: 0, y: 0, z: 1000 }, halfSize: { x: 2000, y: 2000, z: 1500 }, rotationDeg: 0 } });
  m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: -2000, y: -2000 }, max: { x: 2000, y: 2000 } }, props: { discipline: "architecture", level: "Level 1", scale: 48 } });
  return m;
}
const lines = (m: Log, viewId: string, detailLevel: DetailLevel) => {
  m.ok({ type: "set_view_properties", viewId, props: { detailLevel } });
  return buildViewScene(m.head, viewId).scene.primitives.filter((q) => q.kind === "line").length;
};

test.each(["iso", "plan"])("the %s draws the bolt at fine detail and leaves it off below", (viewId) => {
  const m = placed();
  const medium = lines(m, viewId, "medium");
  expect(medium).toBeGreaterThan(0);
  expect(lines(m, viewId, "coarse")).toBe(medium);
  expect(lines(m, viewId, "fine")).toBeGreaterThan(medium);
});

test("what asks for no detail level, as a clash check does, still gets the whole body", () => {
  const m = placed();
  const part = m.head.elements["part"];
  if (!part) throw new Error("no part");
  const top = (detail?: DetailLevel) => Math.max(...(elementSolid(m.head, part, 0, "display", undefined, detail)?.mesh?.positions ?? []).filter((_, i) => i % 3 === 2));
  expect(top()).toBe(1200);
  expect(top("medium")).toBe(1000);
});

test("overlapping plans reuse a placed part's visible edges only at matching geometry and line tolerance", () => {
  const { head } = placed();
  const part = head.elements["part"];
  if (part?.kind !== "part") throw new Error("no part");
  const read = (detail: DetailLevel, scale = 48, instance = part) => {
    const edges: [number, number, number, number][] = [];
    drawPartSymbol(head, instance, (a, b) => edges.push([a.x, a.y, b.x, b.y]), () => {}, false, detail, { scale, showMark: false });
    return edges;
  };
  const scans = jest.spyOn(FaceIndex.prototype, "along");
  try {
    const body = read("medium");
    expect(body.length).toBeGreaterThan(0);
    expect(scans.mock.calls.length).toBeGreaterThan(0);
    scans.mockClear();
    expect(read("medium", 96)).toEqual(body);
    expect(scans).not.toHaveBeenCalled();

    const fine = read("fine");
    expect(fine.length).toBeGreaterThan(body.length);
    expect(scans.mock.calls.length).toBeGreaterThan(0);
    scans.mockClear();
    expect(read("fine", 2)).toEqual(fine);
    expect(scans.mock.calls.length).toBeGreaterThan(0);

    const next = read("fine", 2, { ...part, position: { x: 3000, y: 0 } });
    expect(next).toEqual(fine.map(([x, y, u, v]) => [x + 3000, y, u + 3000, v]));

    const curbed = { ...part, curbMm: 150 };
    const withCurb = read("medium", 48, curbed);
    scans.mockClear();
    expect(read("medium", 48, curbed)).toEqual(withCurb);
    expect(scans.mock.calls.length).toBeGreaterThan(0);
  } finally {
    scans.mockRestore();
  }
});

test("a plan draws the part before the geometry engine is loaded, as 3D does", async () => {
  const m = placed();
  const part = m.head.elements["part"];
  if (!part) throw new Error("no part");
  setPartMeshProvider(null);
  try {
    expect(elementSolid(m.head, part, 0)?.mesh).toBeUndefined();
    expect([lines(m, "iso", "medium"), lines(m, "plan", "medium")].map((n) => n > 0)).toEqual([true, true]);
  } finally {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  }
});

test("a plan draws a box's four sides once, not once for its top and once for its bottom", async () => {
  const m = placed();
  expect(lines(m, "plan", "medium")).toBe(4);
  setPartMeshProvider(null);
  try {
    // Before the engine every piece is a plain box at any detail level: the body and the bolt.
    expect(lines(m, "plan", "medium")).toBe(8);
  } finally {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  }
});

function proofMissing(m: Log): string[] {
  const part = m.head.elements["part"];
  if (part?.kind !== "part") throw new Error("missing part");
  const missingPlanParts: string[] = [];
  drawPartSymbol(m.head, part, () => {}, () => {}, false, "medium", { noHiddenLines: true, missingPlanParts });
  return missingPlanParts;
}

it("keeps previews usable and reports a missing model-only part for printing", async () => {
  const m = placed();
  setPartMeshProvider(null);
  try {
    expect(buildViewScene(m.head, "plan").scene.missingPlanParts).toEqual(["part"]);
    expect(proofMissing(m)).toEqual(["part"]);
  } finally {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  }
  expect(lines(m, "plan", "fine")).toBeGreaterThan(0);
});

it("still draws a simple extrusion without the geometry engine", async () => {
  const model = structuredClone(definition.model!);
  model.features.splice(1);
  const m = placed({ ...definition, model });
  setPartMeshProvider(null);
  try {
    const part = m.head.elements["part"]!;
    expect(elementSolid(m.head, part, 0, "display")?.mesh).toBeDefined();
    expect(buildViewScene(m.head, "plan").scene.missingPlanParts).toBeUndefined();
    expect(proofMissing(m)).toEqual([]);
    expect(lines(m, "plan", "fine")).toBeGreaterThan(0);
  } finally {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  }
});
