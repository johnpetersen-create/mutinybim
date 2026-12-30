// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildSheetSceneFor, sceneToSvg, sheetProof, withUpgradePolicy } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import example from "../examples/sun-hours";
import contextExample from "../examples/sun-hours-context";
import { building, defineScript, runScript, sliceModel, units, type ScriptDefinition, type ScriptOutput, type SunHoursSpec } from "../src";
import { searchReference } from "../src/reference";

beforeAll(() => installFirstPartyAddOns());
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(twoLevels("sun-hours-kit").head, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:sun-hours-kit" }));
}
const counting = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: (ctx) => { building.sunHours(ctx, spec as SunHoursSpec); } });

describe("building.sunHours", () => {
  it.each(["shadow study", "how many hours of sun", "solar access"])("%s finds it", (query) => {
    expect(searchReference(query, 6).map((h) => h.name)).toContain("building.sunHours");
  });

  it("runs its example: the wall takes the winter sun off the bench", async () => {
    const result = await run(example);
    if (result.kind !== "edits") throw Error("Expected the terrace and sheet");
    const said = (result.report ?? []).map((r) => r.value as { possible: number; places: string[] });
    expect(said).toHaveLength(3);
    const hours = said.map((s) => s.places.map((p) => Number(/: ([\d.]+) h/.exec(p)?.[1])));
    // Open, both get every hour the sun is up: near 14.6 h in June and 9.4 h in December at 37.5° north.
    expect(hours[0]).toEqual([said[0]?.possible, said[0]?.possible]);
    expect(hours[1]).toEqual([said[1]?.possible, said[1]?.possible]);
    expect(said[0]?.possible).toBeGreaterThan(14.2);
    expect(said[1]?.possible).toBeLessThan(9.8);
    // The noon sun is 29° up, so the wall's top 2.55 m above the bench shades 4.6 m of floor behind it.
    expect(hours[2]?.[1]).toBeLessThan(1.5);
    expect(hours[2]?.[0]).toBeLessThan(hours[1]?.[0] ?? 0);

    const log = twoLevels("sun-hours-kit");
    for (const batch of result.batches) log.ok(batch);
    const sheet = Object.values(log.head.elements).find(el => el.kind === "sheet" && el.number === "A-1161");
    if (!sheet) throw Error("Missing terrace sheet");
    const svg = sceneToSvg(buildSheetSceneFor(log.head, sheet.id, { projectName: "Terrace" }));
    expect(svg).toContain("BENCH");
    expect(svg).toContain("TERRACE");
    expect(sheetProof(log.head, sheet.id).findings).toEqual([]);
  });

  it("refuses partial reads because an unseen wall could shade the terrace", async () => {
    const spec = { date: "2027-03-21", places: [{ over: "S" }] };
    const script = defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) { building.sunHours(ctx, spec); } });
    const log = twoLevels("partial-day");
    log.ok({ type: "create_element", kind: "wall", elementId: "W", levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 10000, y: 0 } }, size: { heightMm: 3000, thicknessMm: 100 } });
    const slice = sliceModel(log.head, script.manifest.reads, [], serverProtocol().features);
    await expect(runScript(script, { slice, values: {}, scriptHash: "sha256:sun-partial" })).rejects.toThrow(/everything that can cast shade/);
  });

  it("counts the ground, a tree and a neighbour one at a time, and says where each size came from", async () => {
    const result = await run(contextExample);
    const said = (result.report ?? []).map((r) => r.value as { hours: number; counted: string[] });
    expect(said).toHaveLength(5);
    const [open, ground, tree, neighbour, all] = said;
    if (!open || !ground || !tree || !neighbour || !all) throw Error("Expected five counts");
    expect(open.counted).toEqual([]);
    for (const one of [ground, tree, neighbour]) {
      expect(one.hours).toBeLessThan(open.hours);
      expect(one.counted).toHaveLength(1);
      expect(all.hours).toBeLessThanOrEqual(one.hours);
    }
    expect(neighbour.counted).toEqual(["West block: Sample size for this example"]);
    expect(all.counted).toHaveLength(3);
  });

  it("refuses a neighbour with no source and an unknown option", async () => {
    const p = { x: units.mm(0), y: units.mm(0) }, places = [{ name: "P", at: p, level: "L1", height: units.mm(0) }];
    const block = { name: "Block", footprint: [p, { x: units.m(5), y: p.y }, { x: units.m(5), y: units.m(5) }], base: units.mm(0), height: units.m(5) };
    await expect(run(counting({ date: "2027-06-21", places, context: { neighbors: [{ ...block, source: " " }] } }))).rejects.toThrow(/source/);
    await expect(run(counting({ date: "2027-06-21", places, context: { clouds: true } }))).rejects.toThrow(/clouds/);
  });

  it("refuses in plain words", async () => {
    const p = { x: units.mm(0), y: units.mm(0) };
    await expect(run(counting({ date: "2027-06-21", places: [], code: "IBC" }))).rejects.toThrow(/code/);
    await expect(run(counting({ date: "2027-06-21", places: [{ name: "Bench", at: p }] }))).rejects.toThrow(/Bench is a point, so give the level/);
    await expect(run(counting({ date: "2027-06-21", places: [{}] }))).rejects.toThrow(/give place 1 either at/);
    await expect(run(counting({ date: "2027-06-21", places: [{ at: p, level: "L1" }] }))).rejects.toThrow(/no location/);
  });
});
