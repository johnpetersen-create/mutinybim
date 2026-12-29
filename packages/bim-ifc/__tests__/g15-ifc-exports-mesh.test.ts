/**
 * @jest-environment node
 *
 * G15: IFC export writes a modeled part's real solid (a closed
 * IfcTriangulatedFaceSet of the same mesh the screen draws), not its feature
 * box. Fails on round 14: every part body was an IfcExtrudedAreaSolid box.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { DEFAULT_SETTINGS, executeCommand, exampleFoldingLeaves, exampleRooftopUnit, partBodyMeshes, partMesh, setPartMeshProvider, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { exportIfc } from "../src";
import { exported, ofType, ref, refs, text } from "./a13a-ifc-support";

function model(): ModelState {
  let m: ModelState = { modelId: "g15-ifc", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (command: Command) => {
    const r = executeCommand(m, command);
    if (!r.ok) throw new Error(r.error.message);
    m = r.model;
  };
  run({ type: "create_level", levelId: "roof", name: "Roof", elevationMm: 7000 });
  run({ type: "place_part", partId: "rtu-1", typeId: "g15-rtu", partType: exampleRooftopUnit(), levelId: "roof", position: { x: 5000, y: 3000 }, mark: "RTU-1" });
  return m;
}

describe("g15-ifc-exports-mesh", () => {
  afterEach(() => setPartMeshProvider(null));

  it("reports an empty boolean result without claiming it emitted triangles", () => {
    setPartMeshProvider({
      get: () => ({ positions: new Float32Array(), indices: new Uint32Array(), triangleCount: 0, bounds: { min: [0, 0, 0], max: [0, 0, 0] } }),
      pieces: () => { throw new Error("unexpected clash read"); },
    });
    const result = exportIfc({ model: model(), project: { id: "empty-result", name: "Empty result" }, timeStamp: "2026-11-04T00:00:00" });
    expect(result.text).not.toContain("IFCTRIANGULATEDFACESET(");
    const rows = result.report.approximated.filter((a) => a.elementId === "rtu-1");
    expect(rows.some((a) => a.kind === "no_body")).toBe(true);
    expect(rows.some((a) => a.kind === "mesh")).toBe(false);
  });

  it("a modeled part's body is its triangulated solid, every triangle of the mesh", async () => {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    const m = model();
    const { file } = exported(m);
    const faceSets = ofType(file, "IFCTRIANGULATEDFACESET");
    expect(faceSets).toHaveLength(1);
    const set = faceSets[0];
    if (!set) throw new Error("no face set");
    const type = m.elements["g15-rtu"];
    if (type?.kind !== "part_type") throw new Error("no type");
    expect(refs(set, 3)).toEqual([]);
    const tris = set.args[3];
    expect(tris?.kind === "list" ? tris.items.length : 0).toBe(partMesh(type.definition).triangleCount);
    // The schema's order: Coordinates, Normals, Closed, CoordIndex, PnIndex. No normals are written.
    expect(set.args).toHaveLength(5);
    expect(set.args[1]).toEqual({ kind: "null" });
    expect(set.args[2]).toEqual({ kind: "enum", value: "T" });
    expect(set.args[4]).toEqual({ kind: "null" });
    const points = file.entities.get(ref(set, 0));
    expect(points?.type).toBe("IFCCARTESIANPOINTLIST3D");
    const rep = ofType(file, "IFCSHAPEREPRESENTATION").find((r) => refs(r, 3).includes(set.id));
    expect(text(rep, 2)).toBe("Tessellation");
  });

  it("a part that moves is written one face set per body, each closed, in one Tessellation body", async () => {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    let m: ModelState = { modelId: "bd-ifc", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const run = (command: Command) => {
      // The peer reads parts that move and positions that name values.
      const r = withUpgradePolicy(() => true, () => executeCommand(m, command));
      if (!r.ok) throw new Error(r.error.message);
      m = r.model;
    };
    run({ type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 });
    // Half folded: the two leaves stand apart from the track and touch each other only along the fold hinge.
    run({ type: "place_part", partId: "fp-1", typeId: "leaves", partType: exampleFoldingLeaves(), levelId: "l1", position: { x: 5000, y: 3000 }, mark: "FP-1", values: { fold_q: 0.5 } });
    const { file } = exported(m);
    const type = m.elements["leaves"];
    if (type?.kind !== "part_type") throw new Error("no type");
    const bodies = partBodyMeshes(type.definition, { fold_q: 0.5 });
    expect(bodies.map((b) => b.id)).toEqual(["ground", "first", "second"]);
    const faceSets = ofType(file, "IFCTRIANGULATEDFACESET");
    expect(faceSets).toHaveLength(3);
    // In body order, each with its own body's triangles, each closed.
    faceSets.forEach((set, i) => {
      const tris = set.args[3];
      expect(tris?.kind === "list" ? tris.items.length : 0).toBe(bodies[i]?.mesh.triangleCount);
      expect(set.args[2]).toEqual({ kind: "enum", value: "T" });
    });
    // All three are items of the part's one body representation.
    const reps = ofType(file, "IFCSHAPEREPRESENTATION").filter((r) => faceSets.some((f) => refs(r, 3).includes(f.id)));
    expect(reps).toHaveLength(1);
    const rep = reps[0];
    if (!rep) throw new Error("no representation");
    expect(refs(rep, 3)).toEqual(faceSets.map((f) => f.id));
    expect(text(rep, 2)).toBe("Tessellation");
    // Together they are the mesh the screen draws.
    expect(bodies.reduce((n, b) => n + b.mesh.triangleCount, 0)).toBe(partMesh(type.definition, { fold_q: 0.5 }).triangleCount);
    // Each set's corners are its body where the fold puts it, not where it lies flat: the box of what was written.
    const flat = partBodyMeshes(type.definition, { fold_q: 0 });
    faceSets.forEach((set, i) => {
      const list = file.entities.get(ref(set, 0))?.args[0];
      const corners = list?.kind === "list" ? list.items.map((c) => (c.kind === "list" ? c.items.map((v) => (v.kind === "number" ? v.value : NaN)) : [])) : [];
      const box = [0, 1, 2].map((a) => [Math.min(...corners.map((c) => c[a] ?? NaN)), Math.max(...corners.map((c) => c[a] ?? NaN))]);
      const want = bodies[i]?.mesh.bounds;
      if (!want) throw new Error("no body bounds");
      [0, 1, 2].forEach((a) => {
        expect(box[a]?.[0]).toBeCloseTo(want.min[a] ?? NaN, 1);
        expect(box[a]?.[1]).toBeCloseTo(want.max[a] ?? NaN, 1);
      });
    });
    // And the folded leaves do stand somewhere else than flat ones (the check above would pass an unposed export otherwise).
    expect(bodies[2]?.mesh.bounds.max[1]).toBeGreaterThan((flat[2]?.mesh.bounds.max[1] ?? 0) + 100);
  });

  it("without the geometry engine it writes the box, and says so", async () => {
    await nodeManifoldEngine();
    const { file, text: step } = exported(model());
    expect(ofType(file, "IFCTRIANGULATEDFACESET")).toHaveLength(0);
    expect(ofType(file, "IFCEXTRUDEDAREASOLID").length).toBeGreaterThan(0);
    expect(step.length).toBeGreaterThan(0);
  });
});
