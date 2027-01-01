/**
 * @jest-environment node
 *
 * checks.buildingCode (#1227): the architecture pack's IBC 2021 stair, guard
 * and parking garage rules, run by a script on the working model with the
 * limits the model's rule settings put in force.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { BUILDING_CODE_RULE_IDS, building, checks, defineScript, runScript, sliceModel, units, type BuildingCodeReport, type ScriptContext } from "../src";

installFirstPartyAddOns();
const { mm } = units;

function model() {
  const m = twoLevels();
  m.ok({ type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" });
  m.ok({ type: "update_level", levelId: "L2", elevationMm: 3000 });
  // Something a levels-only read leaves out.
  m.ok({ type: "create_element", kind: "slab", levelId: "L1", elementId: "pad", size: { thicknessMm: 150 }, placement: { kind: "area", outline: [{ x: -90000, y: -90000 }, { x: -88000, y: -90000 }, { x: -88000, y: -88000 }, { x: -90000, y: -88000 }] } });
  return m;
}

async function run(body: (ctx: ScriptContext) => void, reads: Record<string, unknown> = { all: true }) {
  const script = defineScript({ kind: "layout", reads: reads as never, parameters: {}, run: body });
  const slice = sliceModel(model().head, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]);
  return runScript(script, { slice, values: {}, scriptHash: "sha256:building-code" });
}

const flight = (ctx: ScriptContext, risers: number) => building.stair(ctx, {
  id: `stair-${risers}`, level: "L1", topLevel: "L2", risers, width: mm(1200),
  from: { x: mm(risers * 1000), y: mm(0) }, to: { x: mm(risers * 1000 + (risers - 1) * 280), y: mm(0) },
});

it("names the ten rules in report order", () => {
  expect(BUILDING_CODE_RULE_IDS).toEqual([
    "architecture.stair_riser_tread", "architecture.stair_width", "architecture.stair_landing", "architecture.stair_flight_rise", "architecture.stair_headroom", "architecture.stair_blocked",
    "architecture.guard_height", "architecture.garage_clear_height", "architecture.garage_vehicle_barrier", "architecture.garage_openness",
  ]);
});

it("flags 7.4 in risers and passes 6.6 in risers on stairs the same script draws", async () => {
  let report: BuildingCodeReport | undefined;
  const out = await run((ctx) => {
    flight(ctx, 16);
    flight(ctx, 18);
    report = checks.buildingCode(ctx, { rules: ["architecture.stair_riser_tread"] });
  });
  expect(out.kind).toBe("edits");
  const riser = report!.items.filter((i) => !i.subject.endsWith("uniformity"));
  expect(riser.map((i) => [i.elementIds[0], i.status, i.measured])).toEqual([
    ["stair-16", "fail", 7.38],
    ["stair-18", "pass", 6.56],
  ]);
  expect(report!.rules).toEqual([expect.objectContaining({ id: "architecture.stair_riser_tread", section: "IBC 2021 1011.5.2, 1011.5.4", enabled: true })]);
  expect(report!.rules[0]!.parameters.find((p) => p.name === "riser_max_in")).toMatchObject({ value: 7, default: 7, unit: "in", overridden: false });
});

it("reads the project's limit once checks.configureRules changes it", async () => {
  let report: BuildingCodeReport | undefined;
  await run((ctx) => {
    flight(ctx, 16);
    checks.configureRules(ctx, { rules: { "architecture.stair_riser_tread": { params: { riser_max_in: 7.75 } } }, note: "Existing stair, 7-3/4 in risers allowed (IBC 2021 1011.5.2 exception for existing buildings)" });
    report = checks.buildingCode(ctx, { rules: ["architecture.stair_riser_tread"], status: ["fail", "pass"] });
  });
  const riser = report!.items.find((i) => i.subject === "flight 1");
  expect(riser).toMatchObject({ status: "pass", measured: 7.38, required: 7.75 });
  expect(report!.rules[0]!.parameters.find((p) => p.name === "riser_max_in")).toMatchObject({ value: 7.75, overridden: true });
});

it("refuses an unknown rule and a script that does not read the whole model", async () => {
  await expect(run((ctx) => { checks.buildingCode(ctx, { rules: ["architecture.stair_riser"] }); })).rejects.toThrow(/no building-code rule is named "architecture.stair_riser"/);
  await expect(run((ctx) => { checks.buildingCode(ctx); }, { levels: true })).rejects.toThrow(/checks.buildingCode needs a complete working model. Set reads: \{ all: true \}/);
});

it("names the wall and the column standing in a flight, and passes the stair beside them", async () => {
  let report: BuildingCodeReport | undefined, across = "", post = "";
  await run((ctx) => {
    const blocked = flight(ctx, 18), clear = flight(ctx, 12);
    across = building.wall(ctx, { id: "across", level: "L1", from: { x: mm(20000), y: mm(-1000) }, to: { x: mm(20000), y: mm(1000) }, thickness: mm(200), height: mm(3000) });
    post = building.column(ctx, { id: "post", level: "L1", topLevel: "L2", at: { x: mm(21500), y: mm(0) }, section: "W8X31" });
    report = checks.buildingCode(ctx, { rules: ["architecture.stair_blocked"], ids: [blocked, clear] });
  });
  expect(report!.items.map((i) => [i.status, ...i.elementIds])).toEqual([["fail", "stair-18", across], ["fail", "stair-18", post], ["pass", "stair-12"]]);
  expect(report!.items[0]).toMatchObject({ section: "no code section", message: expect.stringContaining(`is blocked by wall ${across}, across its whole`) });
  expect(report!.rules[0]!.parameters.map((p) => [p.name, p.value])).toEqual([["edge_allowance_in", 1], ["clear_height_in", 80]]);
});
