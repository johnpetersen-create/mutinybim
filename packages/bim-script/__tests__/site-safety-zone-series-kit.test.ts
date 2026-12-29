// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, executeCommand, gatedRecordFeatures, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { civil, defineScript, documents, runScript, sliceModel, type ScriptContext } from "../src";
import { KIT_ENTRIES } from "../src/reference";
import example from "../examples/site-safety-zone-series";

/** #2283: civil.safetyZoneSeries and a zone that follows a construction stage (civil.markSafetyZone({ stage })). */

const square = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];

function model(): ModelState {
  let m: ModelState = { modelId: "kit-zone-series", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const cmds: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "add_construction_stage", stageId: "st-dig", name: "Excavation", order: 1, plannedStart: "2027-01-04", plannedFinish: "2027-01-29" },
    { type: "add_construction_stage", stageId: "st-tbd", name: "Fit-out", order: 2 },
    { type: "create_zone", zoneId: "z-pit", name: "Excavation edge", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(0, 0, 5_000) } } as Command,
    { type: "create_zone", zoneId: "z-yard", name: "Yard", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(10_000, 0, 5_000) } } as Command,
    { type: "set_element_values", elementIds: ["z-yard"], values: { "site_safety.zone": "hazard", "site_safety.from": "2027-01-10" } } as Command,
    { type: "set_site_crs", crs: { crsCode: "EPSG:25832", crsLabel: "ETRS89 / UTM zone 32N", horizontalDatum: "ETRS89", verticalDatum: "DHHN2016", linearUnit: "m", gridScaleFactor: 0.9996 } },
    { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 500_000_000, northSouth: 5_400_000_000, elevation: 42_000 } },
  ];
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}

const READS = { levels: true, kinds: ["site", "zone", "space", "room", "slab", "construction_stage"] };

async function runWith(reads: Parameters<typeof sliceModel>[1], body: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { ctx.note({ publicNote: "Zone series test." }); body(ctx); } });
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
  const slice = sliceModel(model(), reads, [], features);
  return runScript(script, { slice, values: {}, scriptHash: "sha256:zone-series" });
}

it("marks a zone to follow a stage, reads it period by period and exports one period", async () => {
  const out = await runWith(READS, (ctx) => {
    expect(civil.markSafetyZone(ctx, { ids: ["z-pit"], kind: "restricted", stage: "st-dig" })).toEqual(["z-pit"]);
    const series = civil.safetyZoneSeries(ctx);
    expect(series.periods.map((p) => [p.from, p.until, p.stages.map((s) => s.name), p.items.map((z) => z.id)])).toEqual([
      [null, "2027-01-03", [], []],
      ["2027-01-04", "2027-01-09", ["Excavation"], ["z-pit"]],
      ["2027-01-10", "2027-01-29", ["Excavation"], ["z-pit", "z-yard"]],
      ["2027-01-30", null, [], ["z-yard"]],
    ]);
    const pit = series.periods[1]!.items[0]!;
    expect(pit).toMatchObject({ window: { from: "2027-01-04", to: "2027-01-29" }, stage: { id: "st-dig", name: "Excavation" } });
    expect(pit.site).not.toBeNull();
    expect(series.zones.items.map((z) => z.id)).toEqual(["z-pit", "z-yard"]);
    expect(civil.safetyZoneSeries(ctx, { from: "2027-01-12", to: "2027-01-31" }).periods.map((p) => [p.from, p.until])).toEqual([["2027-01-12", "2027-01-29"], ["2027-01-30", "2027-01-31"]]);
    const req = documents.exportModel(ctx, { format: "site-zones-geojson", zones: series.periods[2]!, fileName: "zones-2027-01-10.geojson" });
    expect(req.zones?.map((z) => [z.id, z.stage?.name ?? null])).toEqual([["z-pit", "Excavation"], ["z-yard", null]]);
  });
  if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
  expect(JSON.stringify(out.batches)).toContain('"site_safety.stage":"st-dig"');
});

it("refuses a stage with its own window, an unknown or undated stage, and a switch without replace", async () => {
  await runWith(READS, (ctx) => {
    expect(() => civil.markSafetyZone(ctx, { ids: ["z-pit"], kind: "restricted", stage: "st-dig", from: "2027-01-01" })).toThrow(/a stage or its own from and to, not both/);
    expect(() => civil.markSafetyZone(ctx, { ids: ["z-pit"], kind: "restricted", stage: "st-nope" })).toThrow(/construction stage st-nope was not found/);
    expect(() => civil.markSafetyZone(ctx, { ids: ["z-pit"], kind: "restricted", stage: "st-tbd" })).toThrow(/the construction stage Fit-out has no planned start and finish/);
    expect(() => civil.markSafetyZone(ctx, { ids: ["z-yard"], kind: "hazard", stage: "st-dig" })).toThrow(/already has its own window. Pass replace: true/);
    civil.markSafetyZone(ctx, { ids: ["z-yard"], kind: "hazard", stage: "st-dig", replace: true });
    const yard = civil.safetyZones(ctx).items.find((z) => z.id === "z-yard")!;
    expect(yard).toMatchObject({ window: { from: "2027-01-04", to: "2027-01-29" }, stage: { id: "st-dig" } });
    expect(() => civil.markSafetyZone(ctx, { ids: ["z-yard"], kind: "hazard", from: "2027-02-01" })).toThrow(/follows stage .{0,4}st-dig.{0,4}\. Pass replace: true/);
    civil.markSafetyZone(ctx, { ids: ["z-yard"], kind: "hazard", from: "2027-02-01", replace: true });
    expect(civil.safetyZones(ctx).items.find((z) => z.id === "z-yard")).toMatchObject({ window: { from: "2027-02-01" } });
    expect(civil.safetyZones(ctx).items.find((z) => z.id === "z-yard")?.stage).toBeUndefined();
    expect(() => civil.safetyZoneSeries(ctx, { from: "2027-13-01" })).toThrow(/from is a date written YYYY-MM-DD/);
    expect(() => civil.safetyZoneSeries(ctx, { from: "2027-02-01", to: "2027-01-01" })).toThrow(/ends \(2027-01-01\) before it starts/);
    expect(() => civil.safetyZoneSeries(ctx, { on: "2027-01-01" } as never)).toThrow(/on/);
  });
});

it("asks for construction stage reads instead of calling a followed stage gone", async () => {
  const marked = (ctx: ScriptContext) => ctx.edit({ type: "set_element_values", elementIds: ["z-pit"], values: { "site_safety.zone": "restricted", "site_safety.stage": "st-dig" } });
  await runWith({ levels: true, kinds: ["site", "zone", "space", "room", "slab"] }, (ctx) => {
    expect(() => civil.safetyZoneSeries(ctx)).toThrow(/construction_stage/);
    expect(civil.safetyZones(ctx).items.map((z) => z.id)).toEqual(["z-yard"]);
    marked(ctx);
    expect(() => civil.safetyZones(ctx)).toThrow(/z-pit follow a construction stage's dates.*Add "construction_stage" to reads\.kinds/);
  });
});

it("includes the stages in the safetyZones example served in the script reference", () => {
  const entry = KIT_ENTRIES.find((item) => item.name === "civil.safetyZones");
  expect(entry?.example).toMatch(/reads:\s*\{[^}]*"construction_stage"/);
});

async function permanentExample(on: string, includeHazard: boolean) {
  const base = model();
  const end = withUpgradePolicy(() => true, () => executeCommand(base, {
    type: "set_element_values", elementIds: ["z-yard"],
    values: { "site_safety.from": null, ...(!includeHazard ? { "site_safety.zone": null } : {}) },
  }));
  if (!end.ok) throw new Error(end.error.message);
  const elements = Object.fromEntries(Object.entries(end.model.elements).filter(([, el]) => el.kind !== "construction_stage"));
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
  const slice = sliceModel({ ...end.model, elements }, example.manifest.reads, [], features);
  return runScript(example, { slice, values: { on }, scriptHash: "sha256:permanent-example" });
}

it("reports and exports the permanent Yard hazard even without a dated period", async () => {
  const output = await permanentExample("2027-02-28", true);
  if (output.kind !== "edits") throw new Error("Missing series report");
  expect(output.report?.find((r) => r.label === "In force on 2027-02-28")?.value).toEqual([
    { zone: "Yard", kind: "hazard", window: "always", stage: null },
  ]);
  expect(output.exports).toHaveLength(1);
  expect(output.exports?.[0]).toMatchObject({ zones: [{ id: "z-yard", kind: "hazard" }] });
  expect(output.batches).toEqual([]);
});

it("reports no active zones on an unmarked site and refuses impossible dates", async () => {
  const output = await permanentExample("2027-02-28", false);
  if (output.kind !== "edits") throw new Error("Missing series report");
  expect(output.report?.find((r) => r.label === "Zone file")?.value).toMatch(/No zone is in force/);
  expect(output.exports ?? []).toEqual([]);
  await expect(permanentExample("2027-02-30", true)).rejects.toThrow(/YYYY-MM-DD/);
});

it("gives each zone in a period its own outline when a zone's id looks like a level boundary's", async () => {
  let m = model();
  for (const c of [
    { type: "create_element", elementId: "slab-1", kind: "slab", levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "area", outline: square(-20_000, -20_000, 60_000) } },
    { type: "create_zone", zoneId: "level-boundary:L1", name: "Hoist base", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(30_000, 0, 2_000) } },
    { type: "set_element_values", elementIds: ["level-boundary:L1"], values: { "site_safety.zone": "hazard", "site_safety.stage": "st-dig" } },
    { type: "set_element_values", elementIds: ["slab-1"], values: { "site_safety.zone": "level_boundary" } },
  ] as Command[]) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = r.model;
  }
  const script = defineScript({ kind: "layout", reads: READS, parameters: {}, run(ctx) {
    ctx.note({ publicNote: "Zone id clash test." });
    const dig = civil.safetyZoneSeries(ctx).periods.find((p) => p.from === "2027-01-04")!;
    const rows = dig.items.map((z) => [z.id, z.name, z.polygons.length, z.polygons[0]!.length, z.sourceIds]);
    expect(rows).toEqual([
      ["level-boundary:L1", "Hoist base", 1, 4, ["level-boundary:L1"]],
      ["level-boundary:L1~2", "Level 1 boundary", 1, 4, ["slab-1"]],
    ]);
    // Each keeps its own place on the site, not the other's.
    expect(dig.items[0]!.site?.centre).not.toEqual(dig.items[1]!.site?.centre);
    const req = documents.exportModel(ctx, { format: "site-zones-geojson", zones: dig, fileName: "zones-dig.geojson" });
    expect(req.zones?.map((z) => z.id)).toEqual(["level-boundary:L1", "level-boundary:L1~2"]);
  } });
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
  const out = await runScript(script, { slice: sliceModel(m, READS, [], features), values: {}, scriptHash: "sha256:zone-id-clash" });
  expect(out.kind).toBe("edits");
});
