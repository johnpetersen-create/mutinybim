/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** #215: finish recipes against hand totals. Every rate, waste and package is made up for the test. */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, cost, defineScript, rendering, runScript, sliceModel, units, type FinishAssemblyDriver, type FinishAssemblyLine, type FinishAssemblySpec, type ScriptContext, type ScriptDefinition } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/finish-assembly";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "finish-assembly", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<unknown[]> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  const out = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:finish-assembly" }));
  return (out.report ?? []).map((r) => r.value);
}
const { m, mm } = units;
const p = (x: number, y: number) => ({ x: m(x), y: m(y) });
const m2 = (v: number) => units.of("area", v, "m2");
const make = (body: (ctx: ScriptContext, level: string, wall: string) => void) => run(defineScript({
  kind: "layout", reads: { all: true }, parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Site", elevation: m(0) });
    body(ctx, level, building.wall(ctx, { level, from: p(0, 0), to: p(5, 0), thickness: mm(120), height: m(3) }));
    ctx.report("Done", true);
  },
}));
const line = (driver: FinishAssemblyDriver, more: Partial<FinishAssemblyLine> = {}): FinishAssemblyLine => ({ component: "c", name: "C", driver, waste: units.of("ratio", 0, "%"), source: "test", ...more });
const spec = (elementIds: readonly string[], ...lines: readonly FinishAssemblyLine[]): FinishAssemblySpec => ({ recipes: [{ id: "r", revision: "1", lines, elementIds }] });
const EDGES: FinishAssemblyDriver = { kind: "opening_edges", edges: ["head", "jambs", "sill"] };

describe("cost.finishAssembly", () => {
  it("runs its example, and follows a new window and a changed recipe", async () => {
    // Wall 5 x 3 less a 1 x 2 door is 13 m2 a side. The window takes 1 m2 a side. The floor is 5 x 4.
    const floor = ["Floor tile (tiled-floor A): 20.00 m2 installed, 19 box", "Thin-set mortar (tiled-floor A): 20.00 m2 installed, 4 bag", "Joint at the edges (tiled-floor A): 18.00 m installed, 3 tube"];
    expect(await run(example)).toEqual([
      ["Wall board (wall-finish A): 26.00 m2 installed, 10 sheet", "Corner bead at openings (wall-finish A): 10.00 m installed, 5 length", "Primer (wall-finish A): 26.00 m2 installed, no coverage stated", ...floor],
      ["Wall board (wall-finish A): 24.00 m2 installed, 9 sheet", "Corner bead at openings (wall-finish A): 18.00 m installed, 8 length", "Primer (wall-finish A): 24.00 m2 installed, no coverage stated", ...floor],
      ["Wall board (wall-finish B): 24.00 m2 installed, 9 sheet", "Corner bead at openings (wall-finish B): 18.00 m installed, 8 length", "Primer (wall-finish B): 48.00 m2 installed, no coverage stated", ...floor],
    ]);
  });

  it("keeps installed, waste and packages apart, and rounds a shared component once", async () => {
    await make((ctx, level, wall) => {
      const other = building.wall(ctx, { level, from: p(0, 4), to: p(2, 4), thickness: mm(120), height: m(3) });
      const board = line({ kind: "face" }, { component: "board", name: "Board", covers: m2(10), package: "sheet", waste: units.of("ratio", 10, "%") });
      const got = cost.finishAssembly(ctx, { recipes: [{ id: "a", revision: "3", lines: [board], elementIds: [wall] }, { id: "b", revision: "1", lines: [board], elementIds: [other] }] });
      expect(got.lines.map((l) => [l.recipeId, l.revision, l.installed])).toEqual([["a", "3", 15], ["b", "1", 6]]);
      // 16.5 and 6.6 would be 2 + 1 sheets either way here; 21 x 1.1 = 23.1 needs 3, with 6.9 over.
      expect(got.purchases).toHaveLength(1);
      expect(got.purchases[0]).toMatchObject({ component: "board", installed: 21, packages: 3, packageName: "sheet", sources: ["test"], recipes: [{ id: "a", revision: "3" }, { id: "b", revision: "1" }] });
      expect(got.purchases[0]?.waste).toBeCloseTo(2.1, 9);
      expect(got.purchases[0]?.spare).toBeCloseTo(6.9, 9);
    });
  });

  it("counts an element's own layers, twice where the material is on both faces", async () => {
    await make((ctx, level) => {
      rendering.defineMaterial(ctx, { id: "project.b", name: "B", category: "gypsum", color: "#ffffff" });
      rendering.defineMaterial(ctx, { id: "project.w", name: "W", category: "insulation", color: "#ffffff" });
      rendering.defineLayerSet(ctx, { id: "project.s", name: "S", layers: [{ material: "project.b", thickness: mm(15), function: "finish" }, { material: "project.w", thickness: mm(90), function: "insulation" }, { material: "project.b", thickness: mm(15), function: "finish" }] });
      const layered = building.wall(ctx, { level, from: p(0, 8), to: p(4, 8), thickness: mm(120), height: m(3), values: { "material.layer_set": "project.s" } });
      const layer = (materialId: string, thickness?: ReturnType<typeof mm>) => line({ kind: "layer", materialId, ...(thickness ? { thickness } : {}) }, { component: materialId, name: materialId });
      expect(cost.finishAssembly(ctx, spec([layered], layer("project.b"), layer("project.w"))).lines.map((l) => l.installed)).toEqual([24, 12]);
      for (const thickness of [0 as never, mm(0), mm(-1)]) {
        const driver = { kind: "layer", materialId: "project.b", thickness } as const;
        expect(() => cost.finishAssembly(ctx, spec([layered], line(driver)))).toThrow(/thickness/);
      }
      expect(cost.finishAssembly(ctx, spec([layered], layer("project.b", mm(12)))).notMeasured).toEqual([{ recipeId: "r", component: "project.b", elementId: layered, reason: "no_such_layer" }]);
    });
  });

  it.each([0.5, 4.5])("counts only the jamb in the wall for a door at %s m", async (station) => {
    await make((ctx, _level, wall) => {
      building.door(ctx, { wall, along: m(station), width: m(1), height: m(2) });
      const got = cost.finishAssembly(ctx, spec([wall], line(EDGES)));
      // One metre of head and two metres of jamb, with no return at the free end.
      expect(got.lines[0]?.installed).toBe(3);
      expect(got.notMeasured).toEqual([]);
    });
  });

  it("measures openings: no sill at a door, and won't guess where two meet", async () => {
    await make((ctx, _level, wall) => {
      const length = () => cost.finishAssembly(ctx, spec([wall], line(EDGES)));
      expect(length().lines[0]).toMatchObject({ installed: 0, unit: "m" });
      building.door(ctx, { wall, along: m(1), width: m(1), height: m(2) });
      expect(length().lines[0]?.installed).toBe(5);
      building.window(ctx, { wall, along: m(3), width: m(1), height: m(1), sill: m(1) });
      expect(length().lines[0]?.installed).toBe(9);
      building.window(ctx, { wall, along: m(4), width: m(1), height: m(1), sill: m(1) });
      expect(length()).toMatchObject({ lines: [{ installed: 0, elements: [] }], notMeasured: [{ reason: "opening_shape" }] });
    });
  });

  it("measures a floor with a hole, and lists what it can't measure instead of counting zero", async () => {
    await make((ctx, level, wall) => {
      const floor = building.floor(ctx, { level, points: [p(0, 0), p(5, 0), p(5, 4), p(0, 4)], holes: [[p(1, 1), p(2, 1), p(2, 2), p(1, 2)]], thickness: mm(150) });
      const got = cost.finishAssembly(ctx, spec([floor, wall, "gone"], line({ kind: "outline" }, { component: "joint", name: "J" }), line({ kind: "each" }, { component: "tag", name: "T", covers: 2, times: 3 })));
      expect(got.lines.map((l) => l.installed)).toEqual([22, 6]);
      expect(got.purchases[1]?.packages).toBe(3);
      expect(got.notMeasured.map((n) => [n.component, n.elementId, n.reason])).toEqual([["joint", wall, "wrong_kind"], ["joint", "gone", "not_found"], ["tag", "gone", "not_found"]]);
      expect(cost.finishAssembly(ctx, spec([floor], line({ kind: "face" }))).lines[0]?.installed).toBe(19);
    });
  });

  it("refuses a recipe that is wrong or would count something twice", async () => {
    await make((ctx, _level, wall) => {
      const ask = (more: object, driver: FinishAssemblyDriver = { kind: "face" }) => () => cost.finishAssembly(ctx, spec([wall], line(driver, more)));
      expect(ask({ covers: m(3) })).toThrow(/an area for this driver/);
      expect(ask({ covers: m2(3) }, EDGES)).toThrow(/a length for this driver/);
      expect(ask({ covers: m2(0) })).toThrow(/more than 0/);
      expect(ask({ waste: m(1) })).toThrow(/waste as a ratio/);
      expect(ask({ waste: units.of("ratio", -1, "%") })).toThrow(/0 to 1000/);
      expect(ask({ source: " " })).toThrow(/source/);
      expect(ask({ times: 0 })).toThrow(/times/);
      expect(ask({ cover: 1 })).toThrow(/cover/);
      expect(ask({}, { kind: "opening_edges", edges: [] })).toThrow(/head, jambs or sill/);
      expect(ask({}, { kind: "volume" } as never)).toThrow(/driver.kind/);
      const c = line({ kind: "face" });
      expect(() => cost.finishAssembly(ctx, spec([wall, wall], c))).toThrow(/twice/);
      expect(() => cost.finishAssembly(ctx, spec([wall], c, c))).toThrow(/twice in the same way/);
      expect(() => cost.finishAssembly(ctx, spec([wall], c, { ...c, driver: EDGES }))).toThrow(/another name, unit/);
      expect(() => cost.finishAssembly(ctx, { recipes: [{ id: "r", revision: "1", lines: [c], elementIds: [wall] }, { id: "r", revision: "2", lines: [c], elementIds: ["x"] }] })).toThrow(/two revisions/);
      expect(() => cost.finishAssembly(ctx, { recipes: [] })).toThrow(/at least one recipe/);
    });
  });

  it("is found by what people ask", () => {
    expect(searchReference("thinset mortar coverage", 5).map((h) => h.name)).toContain("cost.finishAssembly");
  });
});
