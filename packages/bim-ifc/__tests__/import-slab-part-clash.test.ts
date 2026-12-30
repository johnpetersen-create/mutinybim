/**
 * @jest-environment node
 *
 * A slab brought in from IFC as a generic model of its exact shape is building fabric in clash checks, as a native slab
 * is, through the real import: plates resting in the top of a wall and meeting each other start no clash. The same
 * shapes from another class keep their role and do clash. A finish laid into a slab plate meets it by design, as it
 * meets a native slab. The role survives export and import again. Slab entities that stay linked make no part at all.
 *
 * Fails before the fix: the rule read the stored export class (the file's PredefinedTypes, such as ROOF) as the class
 * name, so no imported plate matched and each was checked as a service.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { landImport, meshFileBodies, setPartMeshProvider, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { DEFAULT_LINT_CONFIG, LintEngine } from "../../bim-lint/src";
import { exportIfc, importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type V = readonly [number, number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "clash", sourceId: "v1", label: "Other tool", disciplines: ["architecture"], meshFiles: true };

/** A plate 4 m along x and 1 m deep, 200 thick, its far side and one end leaning 50 mm (so neither a native slab nor an extrusion holds it, and it comes in as a mesh), its underside 20 mm down into the wall. */
function plateFaces(x0: number): V[][][] {
  const z0 = 2980;
  const bottom: V[] = [[x0, -500, z0], [x0 + 4000, -500, z0], [x0 + 4000, 500, z0], [x0, 500, z0]];
  const top: V[] = [[x0, -500, z0 + 200], [x0 + 3950, -500, z0 + 200], [x0 + 3950, 450, z0 + 200], [x0, 450, z0 + 200]];
  const sides = bottom.map((a, i) => [[a, bottom[(i + 1) % 4]!, top[(i + 1) % 4]!, top[i]!]]);
  return [[[...bottom].reverse()], [[...top]], ...sides];
}

/** A file with a wall along x, 3 m tall, and two plates of `entity` side by side on it, the second touching the first; with `finish`, a roofing sheet 3 m by 800, 30 thick, laid 5 mm into the first plate's top. */
function file(entity: string, rest: string, finish = false): string {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  t.wall("Level 1", "Wall", [0, 0], 10_000, 200, 3000);
  for (const [i, x] of [0, 4000].entries()) {
    const shell = t.add("IFCCLOSEDSHELL", `(${plateFaces(x).map((loops) => `#${t.add("IFCFACE", `(${loops.map((loop) => `#${t.add("IFCFACEOUTERBOUND", `#${t.add("IFCPOLYLOOP", `(${loop.map((c) => `#${t.pt(...c)}`).join(",")})`)},.T.`)}`).join(",")})`)}`).join(",")})`);
    t.product("Level 1", entity, `Plate ${i + 1}`, [0, 0, 0], t.body([t.add("IFCFACETEDBREP", `#${shell}`)], "Body", "Brep"), rest, { tag: `RP-${i + 1}` });
  }
  if (finish) t.product("Level 1", "IFCCOVERING", "Roofing", [500, -400, 3175], t.body([t.extrude(t.rect(3000, 800, [1500, 400]), 30)]), ".ROOFING.", { tag: "RF-1" });
  return t.text();
}

function land(ifc: string): { model: ModelState; parts: number } {
  const plan = importIfc(ifc, opts);
  for (const [digest, bytes] of plan.meshFiles ?? []) meshFileBodies.add(opts.model.modelId, digest, bytes);
  const landed = withUpgradePolicy(() => true, () => landImport(opts.model, plan.records));
  expect(landed.dropped).toEqual([]);
  return { model: landed.model, parts: plan.records.filter((r) => r.kind === "part").length };
}

function clashes(model: ModelState): string[] {
  const engine = new LintEngine();
  engine.build(model, []);
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } }).filter((f) => /^clash-|clearance/.test(f.rule)).map((f) => f.rule);
}

afterEach(() => {
  meshFileBodies.clear();
  setPartMeshProvider(null);
});

describe("a slab imported as a generic model is building fabric in clash checks", () => {
  it("control: the same plates from another class are checked as services and clash", async () => {
    // Before the geometry engine loads, each plate is its file's plan hull, an outline: an overlap is a place to look.
    const got = land(file("IFCPLATE", ".SHEET."));
    expect(got.parts).toBe(2);
    expect(clashes(got.model)).toContain("clash-outline");
    expect(clashes(got.model)).not.toContain("clash-hard");
    // Read on the engine's pieces, they clash for real.
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    expect(clashes(got.model)).toContain("clash-hard");
    expect(clashes(got.model)).not.toContain("clash-outline");
  });

  it("plates from IfcSlab, resting in a wall and touching each other, start no clash", () => {
    const got = land(file("IFCSLAB", ".ROOF."));
    expect(got.parts).toBe(2);
    expect(clashes(got.model)).toEqual([]);
  });

  it("a finish laid into a slab plate meets it by design, as on a native slab; on other plates it clashes", () => {
    const control = land(file("IFCPLATE", ".SHEET.", true));
    expect(control.parts).toBe(3);
    const finishClashes = (model: ModelState) => {
      const engine = new LintEngine();
      engine.build(model, []);
      return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } }).filter((f) => /^clash-|clearance/.test(f.rule) && f.elementIds.some((id) => id.includes("RF") || (model.elements[id] as { mark?: string } | undefined)?.mark === "RF-1")).map((f) => f.rule);
    };
    expect(finishClashes(control.model).length).toBeGreaterThan(0);
    const slabs = land(file("IFCSLAB", ".ROOF.", true));
    expect(slabs.parts).toBe(3);
    expect(finishClashes(slabs.model)).toEqual([]);
  });

  it("keep that role when written out and imported again", () => {
    const first = land(file("IFCSLAB", ".ROOF."));
    const out = exportIfc({ model: first.model, project: { id: "p", name: "Plates" }, timeStamp: "2026-12-21T00:00:00" }).text;
    expect(out).toContain("IFCSLAB(");
    meshFileBodies.clear();
    const second = land(out);
    expect(second.parts).toBe(2);
    expect(clashes(second.model)).toEqual([]);
  });

  it.each(["IFCSLABSTANDARDCASE", "IFCSLABELEMENTEDCASE"])("%s stays linked: it makes no part to check", (entity) => {
    const got = land(file(entity, ".ROOF."));
    expect(got.parts).toBe(0);
  });
});
