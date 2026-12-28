// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import example from "../examples/slope-tie-in";
import { civil, defineScript, runScript, sliceModel, units, type CivilSlopeTieInSpec, type ScriptDefinition, type ScriptOutput } from "../src";
import { searchReference } from "../src/reference";

beforeAll(() => installFirstPartyAddOns());
const { m } = units;
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(twoLevels("tie-in-kit").head, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "C-127" }, scriptHash: "sha256:tie-in-kit" }));
}
const at = (x: number, y: number, z: number) => ({ x: m(x), y: m(y), elevation: m(z) });
/** Ground 100 m square, and a line on it. */
const drawing = (points: readonly (readonly [number, number, number])[], spec: Partial<CivilSlopeTieInSpec>, twice = false, raised: boolean | "gap" = false) => defineScript({
  kind: "layout", reads: { all: true }, parameters: {},
  run(ctx) {
    const surface = civil.buildGradingSurface(ctx, { id: "g", name: "Ground", role: "existing", linearUnit: "m", level: "L1", featureLineIds: [], spotPoints: [at(0, 0, 0), at(100, 0, 0), at(100, 100, 0), at(0, 100, 0)] });
    const line = civil.featureLine(ctx, { id: "e", name: "Edge", role: "breakline", level: "L1", vertices: points.map(([x, y, z]) => at(x, y, z)) });
    if (raised === "gap") for (const [from, to] of [[20, 30], [50, 60]] as const) {
      civil.featureLine(ctx, { id: `dl-${from}`, name: `Run ${from}`, role: "daylight", level: "L1",
        parentFeatureLineId: line, targetSurfaceId: surface, vertices: [at(from, 48, 0), at(to, 48, 0)] });
    }
    if (raised === true) civil.featureLine(ctx, {
      id: "old", name: "Raised daylight", role: "daylight", level: "L1",
      parentFeatureLineId: line, targetSurfaceId: surface, vertices: [at(20, 48, 1), at(60, 48, 1)],
    });
    const ask = { line, surface, side: "right", cutSlope: 3, fillSlope: 2, maxDistance: m(20), draw: true, ...spec } as const;
    ctx.report("first", civil.slopeTieIn(ctx, ask));
    if (twice) ctx.report("second", civil.slopeTieIn(ctx, ask));
  },
});

describe("civil.slopeTieIn", () => {
  it.each(["daylight line", "tie into existing ground", "side slope"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("civil.slopeTieIn");
  });

  it("runs its example to the fill worked by hand", async () => {
    const out = ((await run(example)).report ?? []).map((r) => r.value);
    expect(out[0]).toMatchObject({ lands: 0, of: 12 });
    expect(out[1]).toEqual({ lands: 12, of: 12, furthestFillMm: 2000, toSortOut: [] });
    const fill = Number(/fill: ([\d.]+)/.exec(JSON.stringify(out[2]))?.[1]);
    expect(fill).toBeCloseTo(100 + 40 + (8 * Math.SQRT2) / 3, 1);
  });

  it("draws once, and finds its own line the second time", async () => {
    const [first, second] = ((await run(drawing([[20, 50, 1], [60, 50, 1]], {}, true))).report ?? []).map((r) => r.value as { readonly createdIds: readonly string[]; readonly drawnIds: readonly string[]; readonly problems: readonly unknown[] });
    expect(first?.createdIds).toHaveLength(1);
    expect(second).toMatchObject({ createdIds: [], drawnIds: first?.createdIds, problems: [] });
  });

  it("refuses to reuse two existing runs that omit the middle of the landing", async () => {
    await expect(run(drawing([[20, 50, 1], [60, 50, 1]], {}, false, "gap"))).rejects.toThrow(/no daylight line was drawn.*Run/);
  });

  it("refuses to draw over a daylight line at the right plan position but wrong height", async () => {
    const points = [[20, 50, 1], [60, 50, 1]] as const;
    const read = await run(drawing(points, { draw: false }, false, true));
    expect(read.report?.[0]?.value).toMatchObject({ problems: [{ problem: "line_out_of_date" }], createdIds: [] });
    await expect(run(drawing(points, {}, false, true))).rejects.toThrow(/no daylight line was drawn.*Raised daylight/);
  });

  it("refuses to draw slopes that run into each other or never land", async () => {
    await expect(run(drawing([[20, 40, 1], [20, 30, 1], [23, 30, 1], [23, 40, 1]], { side: "left" }))).rejects.toThrow(/no daylight line was drawn. Slopes run into each other/);
    await expect(run(drawing([[20, 50, 1], [60, 50, 1]], { maxDistance: m(1) }))).rejects.toThrow(/no two slopes next to each other land/);
    await expect(run(drawing([[20, 50, 1], [60, 50, 1]], { slope: 2 } as never))).rejects.toThrow(/slope/);
  });

  it("draws one line each side of a gap", async () => {
    // The middle of the edge is out past the ground.
    const [first] = ((await run(drawing([[20, 50, 1], [40, 50, 1], [50, -10, 1], [60, 50, 1], [80, 50, 1]], {}))).report ?? []).map((r) => r.value as { readonly createdIds: readonly string[] });
    expect(first?.createdIds).toHaveLength(2);
  });
});
