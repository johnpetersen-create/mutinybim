/**
 * @jest-environment node
 *
 * Ring grid lines from a script (`building.grid` with an `arc`) and where a
 * radial crosses one (`building.gridIntersection`). Before, a grid took only
 * `from` and `to`, so a round building's rings could not be drawn at all.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, GRIDS_ARC_FEATURE, asRevision, gatedRecordFeatures, gridArcOf, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, runScript, searchReference, sliceModel, units, type ScriptContext, type ScriptOutput } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();

const { mm } = units;
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const pt = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const center = pt(20_000, 10_000);
const fresh = () => new Log({ modelId: "ring-grid", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(body: (ctx: ScriptContext, level: string) => void, features: readonly string[] = FEATURES): Promise<{ readonly out: ScriptOutput; readonly model: ModelState }> {
  const log = fresh();
  const def = defineScript({ kind: "layout", reads: { all: true }, run: (ctx) => body(ctx, building.level(ctx, { name: "Level 1", elevation: mm(0) })) });
  const out = await runScript(def, { slice: sliceModel(log.head, def.manifest.reads, [], features), values: {}, scriptHash: "sha256:arc-grid" });
  if (out.kind === "edits") for (const batch of out.batches) log.ok(batch);
  return { out, model: log.head };
}
const grid = (model: ModelState, id: string) => {
  const g = model.elements[id as ElementId];
  if (g?.kind !== "grid") throw new Error(`no grid ${id}`);
  return g;
};

describe("building.grid on an arc", () => {
  it("finds ring grids and their crossings in the script reference", () => {
    expect(searchReference("circular grid", 3).map(hit => hit.name)).toContain("building.grid");
    expect(searchReference("where grids cross", 3).map(hit => hit.name)).toContain("building.gridIntersection");
    expect(searchReference("ring-grid", 3).map(hit => hit.name)).toContain("ring-grid");
  });

  it("draws a full ring by default and a part ring by its sweep, and leaves a straight grid a straight grid", async () => {
    const { model } = await run((ctx, level) => {
      building.grid(ctx, { level, id: "ring", arc: { center, radius: mm(6000) } });
      building.grid(ctx, { level, id: "bay", arc: { center, radius: mm(9000), startDeg: 30, sweepDeg: -100 } });
      building.grid(ctx, { level, id: "radial", from: center, to: pt(20_000, 22_000) });
    });
    expect(gridArcOf(grid(model, "ring"))).toMatchObject({ full: true, radiusMm: 6000 });
    const bay = gridArcOf(grid(model, "bay"));
    expect(bay?.full).toBe(false);
    expect(((bay?.sweep ?? 0) * 180) / Math.PI).toBeCloseTo(-100, 3);
    expect(gridArcOf(grid(model, "radial"))).toBeNull();
    expect([grid(model, "ring").label, grid(model, "bay").label, grid(model, "radial").label]).toEqual(["A", "B", "1"]);
  });

  it("finds a radial's one crossing, picks one of a diameter's two with `near`, and says why there is none", async () => {
    const found: Record<string, unknown> = {};
    const asked = (ctx: ScriptContext, a: string, b: string, near?: { x: ReturnType<typeof mm>; y: ReturnType<typeof mm> }) => {
      try {
        const p = building.gridIntersection(ctx, a, b, near ? { near } : {});
        return [p.x, p.y].map((m) => Math.round(m.value * 1000));
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    };
    await run((ctx, level) => {
      building.grid(ctx, { level, id: "ring", arc: { center, radius: mm(6000) } });
      building.grid(ctx, { level, id: "east", arc: { center, radius: mm(8000), startDeg: -45, sweepDeg: 90 } });
      building.grid(ctx, { level, id: "north", from: pt(20_000, 11_000), to: pt(20_000, 13_000) });
      building.grid(ctx, { level, id: "across", from: pt(10_000, 10_000), to: pt(30_000, 10_000) });
      found.radial = asked(ctx, "north", "ring");
      found.west = asked(ctx, "across", "ring", pt(13_000, 10_000));
      found.twice = asked(ctx, "across", "ring");
      found.gap = asked(ctx, "north", "east");
    });
    expect(found.radial).toEqual([20_000, 16_000]);
    expect(found.west).toEqual([14_000, 10_000]);
    expect(found.twice).toMatch(/twice/);
    expect(found.gap).toMatch(/building\.gridIntersection: /);
  });

  it("catches a misspelt near option before looking up either grid", async () => {
    await expect(run((ctx) => void building.gridIntersection(ctx, "missing-a", "missing-b", { naer: center } as never)))
      .rejects.toThrow(/"naer".*did you mean "near"/);
  });

  it("refuses a mix of straight and arc, a bad arc, and an older model server, each in words", async () => {
    await expect(run((ctx, level) => void building.grid(ctx, { level, from: center, to: pt(0, 0), arc: { center, radius: mm(6000) } } as never))).rejects.toThrow(/not both/);
    await expect(run((ctx, level) => void building.grid(ctx, { level, arc: { center, radius: mm(6000), sweepDeg: 400 } }))).rejects.toThrow(/360/);
    await expect(run((ctx, level) => void building.grid(ctx, { level, arc: { center, radius: mm(6000) } }), FEATURES.filter((f) => f !== GRIDS_ARC_FEATURE))).rejects.toThrow(/older version/);
    await expect(run((ctx, level) => void building.grid(ctx, { level, arc: { center, radius: mm(6000), swepDeg: 30 } as never }))).rejects.toThrow(/did you mean "sweepDeg"/);
    const { out } = await run((ctx, level) => void building.grid(ctx, { level, from: center, to: pt(0, 0) }), FEATURES.filter((f) => f !== GRIDS_ARC_FEATURE));
    expect(out.kind).toBe("edits");
  });
});
