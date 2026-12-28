/**
 * @jest-environment node
 *
 * A plan works out which parts stand in its height range without building
 * their solids, wherever a rough size settles it, and leaves out exactly the
 * parts it would by measuring each one.
 *
 * Fails on the previous code: a plan with one tag built the solid of every
 * modeled part on its level, and of every one on the level below, to learn how
 * high each stands. One row of made-up machines was most of the time a sheet
 * took to print.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { buildViewScene, setPartMeshProvider, type ModelState, type PartTypeDefinition, type ViewElement } from "../src";
import { elementHeightRange, otherLevelElementsInRange, planHeightRangeExcludes } from "../src/drawing/view-visibility";
import { partMesh, partRoughSize } from "../src/part-model/engine";
import { exampleFloorDrain, exampleFoldingLeaves, exampleRooftopUnit } from "../src/part-model/examples";
import { element, Log, twoLevels } from "./a13a-fixtures";

let built = 0;
beforeAll(async () => {
  const cache = new MeshCache(await nodeManifoldEngine());
  // Each solid asked for, whether or not the cache still has it.
  setPartMeshProvider({ get: (key, program) => (built++, cache.get(key, program)), pieces: (key, program, options) => cache.pieces(key, program, options) });
});
afterAll(() => setPartMeshProvider(null));

type Block = { readonly from: number; readonly to: number; readonly operation?: "cut"; readonly half?: number; readonly fineOnly?: true; readonly mediumOnly?: true };
/** A made-up machine: square blocks one over another, each `half` wide each way. */
function machine(name: string, blocks: readonly Block[]): PartTypeDefinition {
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
  const outlines = blocks.map((b, i) => square(`b${i}`, b.half ?? 400));
  return {
    familyName: "Made up", typeName: name, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "script" },
    model: {
      schema: 2, id: name.replace(/\W+/g, "_").toLowerCase(), referencePlanes: [], symbols: [], planDisplay: "model", types: [],
      sketches: outlines.map((o) => o.sketch), profiles: outlines.map((o) => o.profile),
      features: blocks.map((b, i) => ({ kind: "extrude", id: `f${i}`, name: `Block ${i}`, operation: b.operation ?? "join", profile: `r_b${i}`, start: b.from, end: b.to, ...(b.fineOnly ? { visibility: ["fine"] } : b.mediumOnly ? { visibility: ["medium"] } : {}) })),
    } as unknown as PartTypeDefinition["model"],
  };
}

const MACHINES: readonly PartTypeDefinition[] = [
  machine("Mast on a base", [{ from: 0, to: 300 }, { from: 300, to: 7000, half: 100 }]),
  machine("Base only", [{ from: 0, to: 300 }]),
  // The features' own boxes reach 3000 up; what the cut leaves stops at 900.
  machine("Top cut off", [{ from: 0, to: 3000 }, { from: 900, to: 3000, operation: "cut", half: 500 }]),
  // And here the cut takes the bottom.
  machine("Bottom cut off", [{ from: 0, to: 6000 }, { from: 0, to: 5000, operation: "cut", half: 500 }]),
  // The high block has a box at every detail level but is drawn at medium only.
  machine("High block not drawn", [{ from: 0, to: 300 }, { from: 5000, to: 5200, mediumOnly: true }]),
  machine("Below its point", [{ from: -800, to: -200 }]),
  exampleRooftopUnit(),
  exampleFloorDrain(),
  exampleFoldingLeaves(),
];
const PLACES = [{}, { offsetMm: 2000 }, { mount: "on_side" as const, offsetMm: 1500 }, { mount: "turned_over" as const, offsetMm: 3200 }];

/** Every machine standing each way, on both levels. */
function yard(): { readonly m: Log; readonly ids: readonly string[] } {
  const m = twoLevels("plan-range-without-solids");
  m.ok({ type: "save_part_types", label: "Made-up machines", types: MACHINES.map((definition, i) => ({ typeId: `t${i}`, definition })) });
  const ids: string[] = [];
  for (const levelId of ["L1", "L2"]) for (const [i] of MACHINES.entries()) for (const [k, place] of PLACES.entries()) {
    const partId = `${levelId}-${i}-${k}`;
    m.ok({ type: "place_part", partId, typeId: `t${i}`, levelId, position: { x: i * 4000, y: k * 4000 }, ...place });
    ids.push(partId);
  }
  return { m, ids };
}

const planOf = (level: string, props: NonNullable<ViewElement["props"]>) => ({ viewType: "floor_plan" as const, props: { level, scale: 96, ...props } });

describe("a plan's height range", () => {
  test("a rough size holds all of the solid, and what it is sure of is there", () => {
    for (const definition of MACHINES) {
      const { min, max } = partMesh(definition, {}).bounds;
      const rough = partRoughSize(definition, {})!;
      for (const k of [0, 1, 2] as const) {
        expect(rough.outer.min[k]).toBeLessThan(min[k] + 0.05);
        expect(rough.outer.max[k]).toBeGreaterThan(max[k] - 0.05);
      }
      if (!rough.sure) continue;
      expect(rough.sure.topOver).toBeLessThan(max[2] + 0.05);
      expect(rough.sure.bottomUnder).toBeGreaterThan(min[2] - 0.05);
    }
    // Only a whole body is sure: a cut one may have lost the part that reached there.
    expect(partRoughSize(machine("Cut", [{ from: 0, to: 3000 }, { from: 900, to: 3000, operation: "cut", half: 500 }]), {})!.sure).toBeNull();
  });

  test("leaves out the same parts as measuring each one", () => {
    const { m, ids } = yard();
    const exact = new Map(ids.map((id) => [id, elementHeightRange(m.head, element(m.head, id), 0)!]));
    // Planes at, just over and just under every height a part starts or ends at.
    const heights = [...new Set([...exact.values()].flat().map((z) => Math.round(z)))].flatMap((z) => [z - 0.5, z, z + 0.5]);
    let [kept, out] = [0, 0];
    // Records are copied for each plane, so nothing measured for one is remembered for the next.
    const fresh = (): ModelState => ({ ...m.head, elements: Object.fromEntries(Object.entries(m.head.elements).map(([id, el]) => [id, el.kind === "part" ? { ...el } : el])) });
    for (const [i, low] of heights.entries()) {
      const high = heights[(i * 7) % heights.length]!;
      const model = fresh();
      const excluded = planHeightRangeExcludes(model, planOf("Level 1", { viewBottomMm: low, viewTopMm: high }))!;
      for (const id of ids) {
        const [lo, hi] = exact.get(id)!;
        const leftOut = excluded(element(model, id));
        if (leftOut !== (hi < low || lo > high)) throw new Error(`${id} [${lo}, ${hi}] in ${low} to ${high}: left out ${leftOut}`);
        leftOut ? out++ : kept++;
      }
      if (high <= low) continue;
      const other = new Set<string>(otherLevelElementsInRange(model, planOf("Level 2", { viewBottomMm: low - 4000, viewTopMm: high - 4000 })).map((el): string => el.id));
      const below = ids.filter((id) => id.startsWith("L1") && exact.get(id)![1] > low + 1 && exact.get(id)![0] < high - 1);
      const reads = ids.filter((id) => id.startsWith("L1") && other.has(id));
      // The level below is only read when the range starts over its floor.
      if (reads.length > 0) expect(reads).toEqual(below);
    }
    expect(Math.min(kept, out)).toBeGreaterThan(500);
  });

  test("a thin sheet just shy of the plane is not pulled into the plan by the rough box padding", () => {
    const m = twoLevels("plan-range-film");
    const definition = machine("Film", [{ from: 0, to: 0.0254 }]);
    m.ok({ type: "save_part_types", label: "Sheet", types: [{ typeId: "film-type", definition }] });
    m.ok({ type: "place_part", partId: "film", typeId: "film-type", levelId: "L1", position: { x: 0, y: 0 } });
    const film = element(m.head, "film");
    const measured = elementHeightRange(m.head, film, 0)!;
    expect(measured[1]).toBeCloseTo(0.0254, 4);
    const outside = planHeightRangeExcludes(m.head, planOf("Level 1", { viewBottomMm: 0.04, viewTopMm: 3000 }))!;
    expect(outside(film)).toBe(true);
  });

  test("a plan with a tag builds no solid for the machines it doesn't draw", () => {
    const m = twoLevels("plan-range-machines");
    const count = 24;
    // Each its own size, so none shares a solid. On the plan's own level a cut leaves only the solid to say how high it
    // stands, and nothing asks: none is tagged or in the crop. The level below is asked for what reaches up into the plan.
    const own = (i: number): readonly Block[] => [{ from: 0, to: 7000 + i }, { from: 0, to: 6000, operation: "cut", half: 200 }];
    const below = (i: number): readonly Block[] => [{ from: 0, to: 300 + i }, { from: 300 + i, to: 5000, half: 100 }, { from: 5000, to: 9000, half: 60 }];
    m.ok({ type: "save_part_types", label: "Made-up machines", types: Array.from({ length: count }, (_, i) => ({ typeId: `t${i}`, definition: machine(`Mast ${i}`, i % 2 ? below(i) : own(i)) })) });
    for (let i = 0; i < count; i++) m.ok({ type: "place_part", partId: `machine-${i}`, typeId: `t${i}`, levelId: i % 2 ? "L1" : "L2", position: { x: 50_000 + i * 3000, y: 0 } });
    m.ok({ type: "place_part", partId: "shown", typeId: "t0", levelId: "L2", position: { x: 0, y: 0 } });
    m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: -3000, y: -3000 }, max: { x: 3000, y: 3000 } }, props: { discipline: "architecture", level: "Level 2", scale: 48, viewBottomMm: 0, viewTopMm: 3000 } });
    m.ok({ type: "add_drawing_item", itemId: "tag", ownerId: "plan", shape: "tag", points: [{ x: 0, y: 0 }], tag: { elementId: "shown", template: "fields", leader: false } });
    built = 0;
    const { scene } = buildViewScene(m.head, "plan");
    expect(scene.primitives.length).toBeGreaterThan(0);
    // Only the part it draws: once measured, once drawn. Either half of the machines would add 12.
    expect(built).toBeLessThanOrEqual(2);
  });
});
