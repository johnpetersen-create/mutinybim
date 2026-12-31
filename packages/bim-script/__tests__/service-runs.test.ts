/** @jest-environment node */
import { asElementId, ELEMENTS_CORE_FEATURE, withUpgradePolicy } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import phaseOnly from "../examples/phase-only-fill";
import feederSchedule from "../examples/feeder-schedule";
import { referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { defineScript, electrical, routes, runScript, sliceModel, type ScriptDefinition } from "../src";

installFirstPartyAddOns();

function site(withTurn = false) {
  const b = referenceDistribution();
  for (const [idPrefix, y] of [["span", 0], ["other", 5000]] as const) b.ok({
    type: "route_run", idPrefix, levelId: "lvl-1", domain: "conduit",
    system: { id: "power", kind: "power", name: "Power" },
    size: { shape: "conduit", tradeSizeMm: 63.5, conduitType: "emt" },
    elevationMm: 2500, points: [{ x: 0, y }, { x: 5000, y }, ...(withTurn ? [{ x: 5000, y: y + 2500 }] : [])],
  });
  b.ok({ type: "edit_service_link", linkId: "f-h1", realizedBy: ["span-s1"] });
  return (def: ScriptDefinition, features: readonly string[] = []) => runScript(def, {
    slice: sliceModel(b.head, def.manifest.reads, [], features), values: {}, scriptHash: "sha256:service-runs",
  });
}

test("phase-only-fill uses the catalog set and native segment assignment", async () => {
  const b = referenceDistribution();
  b.ok({ type: "create_level", levelId: "L1", name: "Test level", elevationMm: 4000 });
  const elementId = b.place("wh-1", "mech3", { voltage: 480, load_va: 18000 });
  b.ok({ type: "create_service_link", sourceId: "h1", linkId: "ckt-hp-wh", positions: [2, 4, 6],
    members: [{ elementId }], electrical: { ratingA: 30 } });
  withUpgradePolicy(() => true, () => b.ok({ type: "record_determination", determinationId: "code", subject: { kind: "model" }, key: "code_of_record.electrical",
    value: "NEC", edition: "2023", status: "recorded", reasoning: "Test", decidedBy: "Test", confidence: "high", inputs: [] }));
  const out = await runScript(phaseOnly, {
    slice: sliceModel(b.head, phaseOnly.manifest.reads), values: {}, scriptHash: "sha256:phase-only-fill",
  });
  expect(out).toMatchObject({ kind: "edits", report: [{ label: "WH-1 fill", value: {
    phaseOnly: ["ckt-hp-wh"], conductors: 4, areaIn2: expect.closeTo(0.0844, 8), fill: "within_limit",
    adjustment: { status: "screen", currentCarrying: 3, factor: 1 },
  } }] });
});

test("a service script sees assignment changes immediately", async () => {
  const run = site();
  const result = await run(defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      routes.assignServiceRuns(ctx, "f-h1", []);
      routes.assignServiceRuns(ctx, "f-t1", ["span-s1"]);
      ctx.report("spans", [routes.serviceRuns(ctx, "f-h1"), routes.serviceRuns(ctx, "f-t1")]);
    },
  }));
  expect(result).toMatchObject({ kind: "edits", report: [{ label: "spans", value: [[], ["span-s1"]] }] });
});

test("an existing partial service edit keeps its assigned span", async () => {
  const run = site();
  const result = await run(defineScript({
    kind: "layout", reads: { kinds: ["part", "service_link"], levels: true }, parameters: {},
    run(ctx) {
      expect(ctx.model.find("other-s1")).toBeUndefined();
      ctx.edit({ type: "edit_service_link", linkId: "f-h1", description: "Panel H1" });
      ctx.report("retained", routes.serviceRuns(ctx, "f-h1"));
    },
  }));
  expect(result).toMatchObject({ kind: "edits", report: [{ label: "retained", value: ["span-s1"] }] });
});

test("a run-only preview refuses to delete an assigned span but allows a free one", async () => {
  const run = site();
  const remove = (prefix: string) => run(defineScript({
    kind: "layout", reads: { kinds: ["run_segment", "run_fitting", "mep_system"], levels: true }, parameters: {},
    run(ctx) { routes.deleteRun(ctx, { prefix }); },
  }));
  await expect(remove("span")).rejects.toThrow(/assignment on f-h1/);
  await expect(remove("other")).resolves.toMatchObject({ kind: "edits" });
});

test("a fitting-only preview checks assignments on the segments it brings in", async () => {
  const run = site(true);
  const remove = (prefix: string) => run(defineScript({
    kind: "layout", reads: { ids: [prefix + "-f1"] }, parameters: {},
    run(ctx) { routes.deleteRun(ctx, { prefix }); },
  }));
  await expect(remove("span")).rejects.toThrow(/assignment on f-h1/);
  await expect(remove("other")).resolves.toMatchObject({ kind: "edits" });
});

// Importing the example also checks its literal ofKind reads against the package types.
test("the feeder schedule changes only F225 remarks and leaves individual runs alone", async () => {
  const model = createShowcaseDemoModel("feeder-schedule");
  const catalog = Object.values(model.elements).find(e =>
    e.kind === "service_catalog" && e.entry.type === "feeder_type" && e.entry.mark === "F225"
  );
  if (catalog?.kind !== "service_catalog") throw new Error("Showcase needs F225");
  const out = await runScript(feederSchedule, {
    slice: sliceModel(model, feederSchedule.manifest.reads), values: {}, scriptHash: "sha256:feeder-schedule",
  });
  if (out.kind !== "edits") throw new Error("Expected a catalog edit");
  expect(out.report).toEqual([
    { label: "Feeders using F225", value: ["fdr-hp1", "fdr-lp1"] },
    { label: "F225 ground role", value: "EGC" },
  ]);
  const edits = out.batches.flatMap(batch => batch.commands).filter(c => !(c.type === "record_determination" && c.key === "script.change_note"));
  expect(edits).toEqual([{
    type: "save_catalog_entry",
    entry: { ...catalog.entry, description: "Panel feeders to HP-1 and LP-1" },
  }]);
}, 60_000);

test("the feeder example proposes no edits when its target feeders are missing", async () => {
  const out = await site()(feederSchedule);
  expect(out).toMatchObject({ kind: "edits", steps: 0, batches: [] });
});

test("service designs respect the active adapter, replacement and script read scope", async () => {
  const { head } = referenceDistribution();
  const link = head.elements["f-h1"];
  if (link?.kind !== "service_link") throw new Error("Missing feeder");
  const model = { ...head, elements: {
    ...head.elements,
    replaced: { ...link, id: asElementId("replaced"), design: { electrical: {} } },
    custom: { ...link, id: asElementId("custom"), adapter: "vendor.power", design: { "vendor.power": { mode: "backup" } } },
  } };
  const script = defineScript({
    kind: "layout", reads: { ids: ["f-h1", "replaced", "custom", "lvl-1"] }, parameters: {},
    run(ctx) {
      expect(routes.serviceDesign(ctx, "f-h1", "electrical")).toMatchObject({ feederType: "F225" });
      expect(routes.serviceDesign(ctx, "replaced", "electrical")).toEqual({});
      expect(routes.serviceDesign(ctx, "custom", "electrical")).toBeUndefined();
      ctx.report("Design", routes.serviceDesign(ctx, "custom", "vendor.power"));
      expect(() => routes.serviceDesign(ctx, "lvl-1", "electrical")).toThrow(/Expected a service link/);
      expect(() => routes.serviceDesign(ctx, "f-t1", "electrical")).toThrow(/reads/);
    },
  });
  const out = await runScript(script, {
    slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:service-design",
  });
  expect(out).toMatchObject({ steps: 0, report: [{ label: "Design", value: { mode: "backup" } }] });
  expect(routes.catalogKey("  feeder   A ")).toBe("FEEDER A");
});

test("raceway declarations respect read scope and refuse a PVC schedule on EMT", async () => {
  const run = site();
  const script = defineScript({
    kind: "layout", reads: { ids: ["span-s1"] }, parameters: {},
    run(ctx) {
      expect(() => electrical.setRacewayInstallation(ctx, "other-s1", { grade: "below" })).toThrow(/reads/);
      expect(() => electrical.setRacewayInstallation(ctx, "span-s1", { pvcSchedule: "80" })).toThrow(/Only PVC/);
      electrical.setRacewayInstallation(ctx, "span-s1", { grade: "above" });
      expect(ctx.model.get("span-s1")).toMatchObject({ values: { "electrical.raceway_grade": "above" } });
      electrical.setRacewayInstallation(ctx, "span-s1", { grade: null });
      expect(ctx.model.get("span-s1")).not.toMatchObject({ values: { "electrical.raceway_grade": "above" } });
    },
  });
  await expect(run(script)).rejects.toThrow(/older version/);
  const result = await run(script, [ELEMENTS_CORE_FEATURE]);
  expect(result).toMatchObject({ kind: "edits", steps: 2 });
});

test("extra conductor edits are repeatable and preserve the active design through sparse edits and clearing", async () => {
  const run = site();
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const link = "f-h1";
      const spare = { segmentId: "span-s1", role: "spare", count: 1, currentCarrying: 0 } as const;
      const design = () => routes.serviceDesign(ctx, link, "electrical");
      expect(() => electrical.setExtraConductors(ctx, link, [spare])).toThrow(/inventory/);
      ctx.edit({ type: "save_catalog_entry", entry: {
        type: "feeder_type", mark: "F225", poles: 3, ratingA: 225, description: "Feeder", insulation: "THHN",
        conductors: { sets: 1, phaseSize: "4/0", neutralSize: "4/0", groundSize: "4", material: "cu" },
        conduit: { type: "emt", tradeSize: "2-1/2" }, conduitBelowGrade: null,
      } });
      expect(() => electrical.setExtraConductors(ctx, link, [{ ...spare, segmentId: "other-s1" }])).toThrow(/Assign each/);
      expect(() => electrical.setExtraConductors(ctx, link, [spare, spare])).toThrow(/one extra/);
      expect(() => electrical.setExtraConductors(ctx, link, [{ ...spare, currentCarrying: 1 }])).toThrow(/spares/);
      electrical.setExtraConductors(ctx, link, [spare]);
      electrical.setExtraConductors(ctx, link, [spare]);
      ctx.edit({ type: "edit_service_link", linkId: link, electrical: { lengthFt: 60 } });
      const baseline = { feederType: "F225", ratingA: 225, lengthFt: 60 };
      expect(design()).toEqual({ ...baseline, extraConductors: { version: 1, rows: [spare] } });
      routes.assignServiceRuns(ctx, link, []);
      electrical.setExtraConductors(ctx, link, []);
      expect(design()).toEqual(baseline);
    },
  });
  await expect(run(script)).resolves.toMatchObject({ kind: "edits" });
});
