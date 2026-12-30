/**
 * @jest-environment node
 *
 * A wall with a recess (issue #2365) beside bodies imported as mesh files, with the geometry engine loaded and before
 * it is: each pair is read on its own shape, so the recess clears only what stands in it.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { landImport, meshFileBodies, setPartMeshProvider, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { DEFAULT_LINT_CONFIG, LintEngine } from "../../bim-lint/src";
import { Model, SUPPLY } from "../../bim-lint/__tests__/fixtures";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type V = readonly [number, number, number];
const opts = { model: hostModel(), referenceId: "ref", sourceKey: "recess", sourceId: "v1", label: "Other tool", disciplines: ["architecture"], meshFiles: true };

/** A block whose far side leans 50 mm at the top, and one end too, so it comes in as a mesh file and not as a native element or an extrusion. */
function block(entity: string, rest: string, [x0, y0, z0]: V, [x1, y1, z1]: V): string {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const bottom: V[] = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]];
  const top: V[] = [[x0, y0, z1], [x1 - 50, y0, z1], [x1 - 50, y1 - 50, z1], [x0, y1 - 50, z1]];
  const faces = [[...bottom].reverse(), top, ...bottom.map((a, i) => [a, bottom[(i + 1) % 4]!, top[(i + 1) % 4]!, top[i]!])];
  const shell = t.add("IFCCLOSEDSHELL", `(${faces.map((loop) => `#${t.add("IFCFACE", `(#${t.add("IFCFACEOUTERBOUND", `#${t.add("IFCPOLYLOOP", `(${loop.map((c) => `#${t.pt(...c)}`).join(",")})`)},.T.`)})`)}`).join(",")})`);
  t.product("Level 1", entity, "Block", [0, 0, 0], t.body([t.add("IFCFACETEDBREP", `#${shell}`)], "Body", "Brep"), rest, { tag: "B" });
  return t.text();
}

const RECESS = { kind: "recess", face: "left", fromMm: 2000, toMm: 3000, bottomMm: 0, topMm: 3000, depthMm: 100 } as const;

/** The block beside an 8 m wall along x, 200 thick and 3 m high with its left face at y = 100, and a 50 mm riser from 1 m to 5 m up at y = `riser`. */
function model(ifc: string, recessed: boolean, riser?: number): ModelState {
  const plan = importIfc(ifc, opts);
  expect(plan.meshFiles?.size).toBe(1);
  for (const [digest, bytes] of plan.meshFiles ?? []) meshFileBodies.add(opts.model.modelId, digest, bytes);
  const landed = withUpgradePolicy(() => true, () => landImport(opts.model, plan.records));
  expect(landed.dropped).toEqual([]);
  expect(plan.records.filter((r) => r.kind === "part")).toHaveLength(1);
  const m = new Model(false);
  m.head = landed.model;
  withUpgradePolicy(() => true, () => m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 } } }));
  if (recessed) withUpgradePolicy(() => true, () => m.ok({ type: "set_wall_cut", wallId: "w", cutId: "r", cut: RECESS }));
  if (riser !== undefined) m.ok({ type: "route_run", idPrefix: "d", levelId: "L1", domain: "duct", size: { shape: "rect", width: 50, height: 50 }, elevationMm: 1000, system: SUPPLY, points: [{ x: 2500, y: riser, elevationMm: 1000 }, { x: 2500, y: riser, elevationMm: 5000 }] });
  return m.head;
}

/** Checks a model again and again with one engine, and says what clashes: `d` the riser, `w` the wall, `b` the block. */
function checker(head: ModelState): () => string[] {
  const engine = new LintEngine();
  engine.build(head, []);
  const letter = (id: string) => (id.startsWith("d-") ? "d" : head.elements[id]?.kind === "part" ? "b" : id);
  return () => engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } })
    .filter((f) => f.rule === "clash-hard" || f.rule === "clash-outline")
    .map((f) => `${f.rule} ${[...new Set(f.elementIds.map(letter))].sort().join("+")}`).sort();
}
/** What clashes before the geometry engine loads, and after, with no edit in between. */
async function beforeAndAfter(head: ModelState): Promise<[string[], string[]]> {
  const check = checker(head);
  const before = check();
  await loadEngine();
  return [before, check()];
}
const loadEngine = async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));

afterEach(() => {
  meshFileBodies.clear();
  setPartMeshProvider(null);
});

describe("a recessed wall beside a slab kept as a mesh file", () => {
  /** Its underside 20 mm down in the wall's top. */
  const slab = block("IFCSLAB", ".FLOOR.", [1000, -500, 2980], [5000, 500, 3180]);

  it("starts no clash of its own", async () => {
    expect(await beforeAndAfter(model(slab, true))).toEqual([[], []]);
  });

  it("leaves a riser in the recess to clash with the slab alone, and with both where there is no recess", async () => {
    const [recessed, whole] = [checker(model(slab, true, 60)), checker(model(slab, false, 60))];
    for (const loaded of [false, true]) {
      if (loaded) await loadEngine();
      // Until the engine loads, the slab is read on its outline: a place to look first.
      const slabToo = loaded ? "clash-hard b+d" : "clash-outline b+d";
      expect(recessed()).toEqual([slabToo]);
      expect(whole()).toEqual([slabToo, "clash-hard d+w"].sort());
    }
  });

  it("still clashes with a riser that is half in the wall behind the recess", async () => {
    expect(await beforeAndAfter(model(slab, true, 0))).toEqual([["clash-hard d+w", "clash-outline b+d"], ["clash-hard b+d", "clash-hard d+w"]]);
  });
});

describe("a body kept as a mesh file in the recess", () => {
  /** A panel, which isn't read as part of the building, 85 mm deep from y = `y0`: clear of the recess's back from y = 0 up. */
  const body = (y0: number) => block("IFCPLATE", ".CURTAIN_PANEL.", [2050, y0, 550], [2950, y0 + 85, 1950]);

  it("is clear of the wall, on its outline and on its own shape", async () => {
    expect(await beforeAndAfter(model(body(8), false))).toEqual([["clash-outline b+w"], ["clash-hard b+w"]]);
    setPartMeshProvider(null);
    expect(await beforeAndAfter(model(body(8), true))).toEqual([[], []]);
  });

  it("clashes where it reaches into the wall behind: a place to look first, then for real", async () => {
    expect(await beforeAndAfter(model(body(-40), true))).toEqual([["clash-outline b+w"], ["clash-hard b+w"]]);
  });
});
