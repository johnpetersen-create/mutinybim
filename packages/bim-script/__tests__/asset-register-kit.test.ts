/**
 * @jest-environment node
 *
 * #2263 in the kit: `parts.setAssetCare` stores warranty, life and
 * maintenance on a type, `parts.setWarrantyStart` gives one unit its own
 * start, `schedule.assetRegister` reads the register with each value's basis
 * and the missing counts, and `documents.assetRegisterSchedule` prints the
 * same rows live, MISSING for each value the model doesn't hold.
 */
import { DEFAULT_SETTINGS, gatedRecordFeatures, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, documents, equipment, kitDeclarations, parts, runScript, schedule, searchReference, sliceModel, units, type AssetHandoverWorkbook, type AssetRegister } from "../src";

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

function baseModel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "asset-register-kit", revision: 1 as Revision, elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];
const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

function place(ctx: Ctx): string {
  const space = building.space(ctx, { level: "L1", number: "P-01", name: "Plant room", outline: [at(0, 0), at(8000, 0), at(8000, 6000), at(0, 6000)], id: "sp-plant" });
  const pump = parts.part("Pump", { category: "mechanical_equipment", type: "Inline" });
  pump.box({ length: units.mm(400), width: units.mm(300), height: units.mm(300) });
  pump.param("manufacturer", { label: "Manufacturer", value: "Example Pumps" });
  pump.param("model_number", { label: "Model", value: "CP-2" });
  const panel = parts.part("Panel", { category: "electrical_equipment", type: "225 A" });
  panel.box({ length: units.mm(500), width: units.mm(150), height: units.mm(1200) });
  ctx.edit({ type: "save_part_types", types: [{ typeId: "t.pump", definition: pump.build() }, { typeId: "t.panel", definition: panel.build() }] });
  equipment.place(ctx, { level: "L1", type: "t.pump", at: at(1000, 1000), mark: "P-1" });
  equipment.place(ctx, { level: "L1", type: "t.pump", at: at(2000, 1000), mark: "P-2" });
  // Outside the plant room.
  equipment.place(ctx, { level: "L1", type: "t.panel", at: at(20_000, 20_000), mark: "LP-1" });
  return space;
}

async function run(body: (ctx: Ctx) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  return runScript(script, { slice: sliceModel(baseModel(), reads, [], FEATURES), values: {}, scriptHash: "sha256:asset-register-kit" });
}

describe("asset register in the kit (#2263)", () => {
  it("stores care, a per-unit start, reads the register and prints the same rows live", async () => {
    let reg: AssetRegister | undefined;
    let rows: ReturnType<typeof documents.scheduleRows> | undefined;
    await run((ctx) => {
      place(ctx);
      expect(parts.setAssetCare(ctx, "t.pump", { warrantyStartPerUnit: true, warrantyYears: 2, expectedLifeYears: 15, maintenance: [{ task: "Check seal", intervalMonths: 6, reference: "O&M 2" }] })).toEqual({ typeId: "t.pump" });
      expect(parts.setWarrantyStart(ctx, "P-1", "2027-07-15")).toEqual({ partId: expect.any(String) });
      reg = schedule.assetRegister(ctx);
      const view = documents.assetRegisterSchedule(ctx, { id: "view-assets" });
      rows = documents.scheduleRows(ctx, view);
    });
    expect(reg!.rows.map((r) => [r.mark, r.space.value?.number ?? null, r.warrantyEnd.value, r.warrantyEnd.basis, r.model.basis])).toEqual([
      ["LP-1", null, null, "missing", "missing"],
      ["P-1", "P-01", "2029-07-15", "instance", "type"],
      ["P-2", "P-01", null, "missing", "type"],
    ]);
    expect(reg!.missing).toMatchObject({ space: 1, manufacturer: 1, model: 1, warrantyEnd: 2, expectedLifeYears: 1 });
    expect(reg!.summary).toContain("2 of 3 assets (67 %) have no warranty end.");
    const printed = rows!.rows.map((r) => r.display);
    expect(printed.map((d) => d.mark)).toEqual(reg!.rows.map((r) => r.mark));
    expect(printed[0]).toMatchObject({ mark: "LP-1", space: "MISSING", manufacturer: "MISSING", warranty_end: "MISSING" });
    expect(printed[1]).toMatchObject({ mark: "P-1", manufacturer: "Example Pumps", model: "CP-2", warranty_end: "2029-07-15", life: "15", maintenance: "Check seal every 6 mo" });
  });

  it("keeps omitted and empty filters apart, and filters by space", async () => {
    await run((ctx) => {
      const space = place(ctx);
      expect(schedule.assetRegister(ctx).rows).toHaveLength(3);
      expect(schedule.assetRegister(ctx, { categories: [] }).rows).toEqual([]);
      const empty = documents.assetRegisterSchedule(ctx, { categories: [], id: "empty-assets" });
      expect(documents.scheduleRows(ctx, empty).rows).toEqual([]);
      expect(schedule.assetRegister(ctx, { spaces: [] }).rows).toEqual([]);
      expect(schedule.assetRegister(ctx, { spaces: [space] }).rows.map((r) => r.mark)).toEqual(["P-1", "P-2"]);
      for (const [i, spaces] of [[], ["  "], [space]].entries()) {
        const view = documents.assetRegisterSchedule(ctx, { spaces, id: `assets-${i}`, name: `Assets ${i}` });
        expect(documents.scheduleRows(ctx, view).rows.map((r) => r.display.mark)).toEqual(i === 2 ? ["P-1", "P-2"] : []);
      }
    });
  });

  it("checks the warranty options before reading a type or applying other changes", async () => {
    const typo = { warrantyYears: 2, expectedLifeYear: 15 };
    await expect(run((ctx) => { parts.setAssetCare(ctx, "missing", typo); }))
      .rejects.toThrow(/parts\.setAssetCare option "expectedLifeYear" .*did you mean "expectedLifeYears"/);
  });

  it("requires the placed ID when two units share a mark", async () => {
    await expect(run((ctx) => {
      place(ctx);
      parts.setAssetCare(ctx, "t.pump", { warrantyStartPerUnit: true });
      const pump = equipment.place(ctx, { level: "L1", type: "t.pump", at: at(3500, 1000), mark: "P-1" });
      expect(parts.setWarrantyStart(ctx, pump.id, "2027-01-01")).toEqual({ partId: pump.id });
      parts.setWarrantyStart(ctx, "P-1", "2027-06-01");
    })).rejects.toThrow(/more than one placed part has mark/);
  });

  it("refuses bad input in words", async () => {
    await expect(run((ctx) => { place(ctx); parts.setAssetCare(ctx, "t.pump", { warrantyStart: "soon" }); })).rejects.toThrow(/parts\.setAssetCare: Pump Inline: "soon" isn't a date written YYYY-MM-DD/);
    await expect(run((ctx) => { place(ctx); parts.setWarrantyStart(ctx, "P-1", "2027-01-01"); })).rejects.toThrow(/keeps one warranty start for every unit/);
    await expect(run((ctx) => { place(ctx); schedule.assetRegister(ctx, { categories: ["boiler" as never] }); })).rejects.toThrow(/"boiler" isn't a part category/);
    await expect(run((ctx) => { place(ctx); schedule.assetRegister(ctx, { space: ["x"] } as never); })).rejects.toThrow(/Unknown schedule\.assetRegister option "space" .*"spaces"/);
  });

  it("rejects schedule creation keys and arrays as filters before returning an unfiltered register", async () => {
    for (const read of [schedule.assetHandover, schedule.assetRegister]) {
      await expect(run((ctx) => { read(ctx, { id: "P-1" } as never); })).rejects.toThrow(/Unknown .* option "id"/);
      await expect(run((ctx) => { read(ctx, { name: "Pump" } as never); })).rejects.toThrow(/Unknown .* option "name"/);
      await expect(run((ctx) => { read(ctx, [] as never); })).rejects.toThrow(/options as an object/);
    }
    await run((ctx) => {
      place(ctx);
      expect(documents.assetRegisterSchedule(ctx, { id: "register", name: "Register" })).toBe("register");
    });
  });

  it("refuses to read the register from a slice that would make spaces or systems read missing", async () => {
    await expect(run((ctx) => {
      schedule.assetRegister(ctx);
    }, { kinds: ["part", "part_type"] })).rejects.toThrow(/add "level", "space", "room", "run_segment", "run_fitting", "mep_system", "service_link" to reads\.kinds/);
  });

  it("refuses a level or zone slice even when it holds every kind", async () => {
    const reads = { all: true } as const;
    const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => { schedule.assetRegister(ctx); } });
    const slice = sliceModel(baseModel(), reads, [], FEATURES, {}, { areaOnly: true });
    await expect(runScript(script, { slice, values: {}, scriptHash: "sha256:asset-register-area" })).rejects.toThrow(/without a level or zone/);
  });

  it("reads a transformer's system up its served-from feeder", async () => {
    let reg: AssetRegister | undefined;
    await run((ctx) => {
      building.space(ctx, { level: "L1", number: "P-01", name: "Plant room", outline: [at(0, 0), at(8000, 0), at(8000, 6000), at(0, 6000)], id: "sp-plant" });
      const mdp = equipment.place(ctx, { level: "L1", type: "builtin:switchboard-800-480@3", at: at(1500, 4500), mark: "MDP" });
      const t1 = equipment.place(ctx, { level: "L1", type: "builtin:transformer-75kva@1", at: at(4000, 4500), mark: "T-1" });
      ctx.edit({ type: "create_service_link", linkId: "fdr-t1", sourceId: mdp.id, positions: [2, 4, 6], members: [{ elementId: t1.id }], electrical: { ratingA: 125 } });
      reg = schedule.assetRegister(ctx, { categories: ["electrical_equipment"] });
    });
    const t1 = reg!.rows.find((r) => r.mark === "T-1")!;
    expect(t1.system).toMatchObject({ basis: "inferred", value: [{ id: "fdr-t1", name: "Power: MDP-2,4,6", via: "served_from", complete: true }] });
    expect(reg!.rows.find((r) => r.mark === "MDP")!.system.basis).toBe("missing");
    expect(reg!.problems).toEqual([]);
  });

  it("lays the same register out as a handover workbook's sheets", async () => {
    let reg: AssetRegister | undefined;
    let book: AssetHandoverWorkbook | undefined;
    await run((ctx) => {
      const space = place(ctx);
      parts.setAssetCare(ctx, "t.pump", { warrantyStartPerUnit: true, warrantyYears: 2, maintenance: [{ task: "Check seal", intervalMonths: 6 }] });
      parts.setWarrantyStart(ctx, "P-1", "2027-07-15");
      reg = schedule.assetRegister(ctx, { spaces: [space] });
      book = schedule.assetHandover(ctx, { spaces: [space] });
    });
    expect(book!.sheets.map((s) => s.name)).toEqual(["Contents", "Type", "Component", "System", "Job", "Gaps"]);
    const component = book!.sheets.find((s) => s.name === "Component")!;
    expect(component.rows.map((r) => r[0])).toEqual(reg!.rows.map((r) => r.mark));
    expect(component.rows[0]?.[component.columns.indexOf("WarrantyEndDate")]).toBe("2029-07-15");
    expect(component.rows[1]?.[component.columns.indexOf("WarrantyEndDate")]).toBe("MISSING");
    expect(book!.sheets.find((s) => s.name === "Job")!.rows).toEqual([["Check seal", "Pump: Inline", 6, "month", "", "t.pump#1"]]);
    await expect(run((ctx) => { schedule.assetHandover(ctx); }, { kinds: ["part", "part_type"] })).rejects.toThrow(/schedule\.assetHandover reads each part's type/);
    await expect(run((ctx) => { schedule.assetHandover(ctx, { categories: ["boiler" as never] }); })).rejects.toThrow(/schedule\.assetHandover: "boiler" isn't a part category/);
  });

  it("feeds procurement data from BOM and long-lead timeline when includeProcurement is enabled", async () => {
    let baseReg: AssetRegister | undefined;
    let procReg: AssetRegister | undefined;
    let book: AssetHandoverWorkbook | undefined;
    let schedRows: ReturnType<typeof documents.scheduleRows> | undefined;
    await run((ctx) => {
      place(ctx);
      // t.pump is selected; give it a 12-week lead time and a cut sheet.
      parts.setLeadTime(ctx, "t.pump", { weeks: 12, source: "Vendor quote Q-9" });
      // t.panel has no manufacturer; mark it explicitly as an allowance with 10-week lead time.
      parts.setProductSelection(ctx, "t.panel", { state: "allowance" });
      parts.setLeadTime(ctx, "t.panel", { weeks: 10, source: "Rep estimate" });
      // Stage P-1 for 2026-08-01 => orderBy 2026-05-09 (-23d vs 2026-06-01 => late).
      const pumpIds = ctx.model.ofKind("part").filter((p) => p.typeId === "t.pump").map((p) => p.id);
      const panelIds = ctx.model.ofKind("part").filter((p) => p.typeId === "t.panel").map((p) => p.id);
      schedule.addStage(ctx, { name: "Pump Set", plannedStart: "2026-08-01", plannedFinish: "2026-08-15", elementIds: pumpIds });
      // Stage LP-1 for 2026-08-17 => 10 wk = 70d => orderBy 2026-06-08 (+7d vs 2026-06-01 => at_risk).
      schedule.addStage(ctx, { name: "Panel Set", plannedStart: "2026-08-17", plannedFinish: "2026-08-30", elementIds: panelIds });

      baseReg = schedule.assetRegister(ctx);
      procReg = schedule.assetRegister(ctx, {
        includeProcurement: { longLeadOverWeeks: 8, statusDate: "2026-06-01", atRiskWindowDays: 14 },
      });
      book = schedule.assetHandover(ctx, {
        includeProcurement: { longLeadOverWeeks: 8, statusDate: "2026-06-01" },
      });
      const view = documents.assetRegisterSchedule(ctx, { id: "view-assets-proc", includeProcurement: { longLeadOverWeeks: 8 } });
      schedRows = documents.scheduleRows(ctx, view);
    });
    expect("procurement" in baseReg!).toBe(false);
    expect(procReg!.procurement).toEqual({
      bySelectionState: { selected: 2, allowance: 1, generic: 0 },
      longLeadCount: 3,
      withCutSheetCount: 0,
      missingLeadTimeCount: 0,
      byUrgency: { late: 2, orderNow: 0, atRisk: 1, ok: 0, scheduled: 0, noNeedDate: 0, noLeadTime: 0 },
      thresholdWeeks: 8,
      atRiskWindowDays: 14,
      statusDate: "2026-06-01",
    });
    const p1 = procReg!.rows.find((r) => r.mark === "P-1")!;
    expect(p1.procurement).toMatchObject({
      selectionState: "selected",
      leadTimeWeeks: 12,
      leadTimeSource: "Vendor quote Q-9",
      longLead: true,
      earliestNeedStage: "Pump Set",
      needDate: "2026-08-01",
      orderByDate: "2026-05-09",
      floatDays: -23,
      urgency: "late",
    });
    const lp1 = procReg!.rows.find((r) => r.mark === "LP-1")!;
    expect(lp1.procurement).toMatchObject({
      selectionState: "allowance",
      leadTimeWeeks: 10,
      leadTimeSource: "Rep estimate",
      longLead: true,
      earliestNeedStage: "Panel Set",
      needDate: "2026-08-17",
      orderByDate: "2026-06-08",
      floatDays: 7,
      urgency: "at_risk",
    });
    expect(book!.sheets.map((s) => s.name)).toContain("Procurement");
    expect(schedRows!.rows.find((r) => r.display.mark === "P-1")?.display).toMatchObject({
      selection_state: "selected",
      long_lead: "LONG LEAD",
      need_stage: "Pump Set",
      order_by: "2026-05-09",
    });
  });

  it("enforces submittal and construction_stage reads and refuses bad includeProcurement options", async () => {
    const baseKinds = ["part", "part_type", "level", "space", "room", "run_segment", "run_fitting", "mep_system", "service_link"] as const;
    // Put a construction_stage in the model so a slice with only baseKinds is incomplete.
    const stagedModel: ModelState = {
      ...baseModel(),
      elements: {
        ...baseModel().elements,
        "stg-1": { id: "stg-1", version: 1, authoredRev: {}, kind: "construction_stage", stage: { name: "Rough-in", order: 1, plannedStart: "2026-08-01", plannedFinish: "2026-09-01" } } as unknown as BimElement,
      },
    };
    const runStaged = (body: (ctx: Ctx) => void, reads: NonNullable<Parameters<typeof defineScript>[0]["reads"]>) => {
      const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
      return runScript(script, { slice: sliceModel(stagedModel, reads, [], FEATURES), values: {}, scriptHash: "sha256:asset-register-kit-staged" });
    };
    // Base kinds still suffice when includeProcurement is omitted.
    await expect(runStaged((ctx) => { ctx.report("reg", schedule.assetRegister(ctx)); }, { kinds: [...baseKinds] })).resolves.toBeDefined();
    // Enabling includeProcurement requires submittal and construction_stage in reads.kinds.
    await expect(runStaged((ctx) => { ctx.report("reg", schedule.assetRegister(ctx, { includeProcurement: true })); }, { kinds: [...baseKinds] }))
      .rejects.toThrow(/add "submittal", "construction_stage" to reads\.kinds/);
    // Unknown option key inside includeProcurement gets a typo hint.
    await expect(run((ctx) => { schedule.assetRegister(ctx, { includeProcurement: { statusDat: "2026-06-01" } as never }); }))
      .rejects.toThrow(/Unknown schedule\.assetRegister\.includeProcurement option "statusDat".*"statusDate"/);
    // Invalid calendar date and negative threshold are refused.
    await expect(run((ctx) => { schedule.assetRegister(ctx, { includeProcurement: { statusDate: "2026-02-30" } }); }))
      .rejects.toThrow(/valid calendar date/);
    await expect(run((ctx) => { schedule.assetRegister(ctx, { includeProcurement: { longLeadOverWeeks: -2 } }); }))
      .rejects.toThrow(/greater than 0/);
    await expect(run((ctx) => { schedule.assetRegister(ctx, { includeProcurement: { atRiskWindowDays: -5 } }); }))
      .rejects.toThrow(/0 or more/);
  });

  it("is in the reference and the declarations", () => {
    const decl = kitDeclarations();
    expect(decl).toContain("assetRegister(ctx: ScriptContext, options?: AssetRegisterReadOptions): AssetRegister");
    expect(decl).toContain("setAssetCare(ctx: ScriptContext, partTypeRef: string, input: AssetCareInput)");
    expect(decl).toContain("export interface AssetRegisterRow");
    expect(decl).toContain("export interface AssetRegisterRowProcurement");
    expect(decl).toContain("export interface AssetRegisterProcurementSummary");
    expect(decl).toContain("export interface AssetRegisterProcurementOptions");
    expect(decl).toContain("export type AssetProcurementUrgency");
    expect(decl).toContain("assetHandover(ctx: ScriptContext, options?: AssetRegisterReadOptions): AssetHandoverWorkbook");
    expect(decl).toContain("export interface AssetHandoverWorkbook");
    expect(searchReference("asset register handover spreadsheet cobie").map((h) => h.name)).toEqual(expect.arrayContaining(["schedule.assetHandover"]));
    expect(searchReference("asset register warranty handover").map((h) => h.name)).toEqual(expect.arrayContaining(["schedule.assetRegister"]));
    expect(searchReference("asset register procurement lead time").map((h) => h.name)).toEqual(expect.arrayContaining(["schedule.assetRegister"]));
    expect(searchReference("which PDF pages are linked", 3).map((h) => h.name)).toContain("documents.underlays");
  });
});
