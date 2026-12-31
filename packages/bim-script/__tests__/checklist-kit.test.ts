/**
 * @jest-environment node
 *
 * #2286 in the kit: `documents.checklist` expands a template to one row per
 * matching element per check, and `documents.checklistSchedule` prints the
 * same elements live, a box per check, NO ROOM / NO SHEET where the model has
 * none. Templates the model can't read are refused in words.
 */
import { DEFAULT_SETTINGS, gatedRecordFeatures, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, documents, equipment, kitDeclarations, parts, runScript, schedule, searchReference, sliceModel, units, type Checklist, type ChecklistRollup, type ChecklistTemplate } from "../src";

// Construction stages are a gated record kind: the test server stores them.
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

function baseModel(extra: Record<string, BimElement> = {}): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "checklist-kit", revision: 1 as Revision, elements: { L1: level, ...extra }, connections: [], settings: DEFAULT_SETTINGS };
}

type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];
const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

const TEMPLATE: ChecklistTemplate = {
  name: "Above-ceiling, before close-in",
  filter: { classes: ["mep.duct_accessory"], levels: ["Level 1"] },
  items: ["Installed as shown", "Access door within reach"],
};

function place(ctx: Ctx): void {
  const l2 = building.level(ctx, { name: "Level 2", elevation: units.mm(4000), id: "L2" });
  building.space(ctx, { level: "L1", number: "110", name: "Corridor", outline: [at(0, 0), at(10_000, 0), at(10_000, 3000), at(0, 3000)], id: "sp-110" });
  const fd = parts.part("Fire damper", { category: "duct_accessory", type: "12x12" });
  fd.box({ length: units.mm(350), width: units.mm(350), height: units.mm(300) });
  const ahu = parts.part("Air handler", { category: "mechanical_equipment", type: "AHU" });
  ahu.box({ length: units.mm(1000), width: units.mm(800), height: units.mm(1000) });
  ctx.edit({ type: "save_part_types", types: [{ typeId: "t.fd", definition: fd.build() }, { typeId: "t.ahu", definition: ahu.build() }] });
  equipment.place(ctx, { level: "L1", type: "t.fd", at: at(2000, 1500), mark: "FD-2" });
  equipment.place(ctx, { level: "L1", type: "t.fd", at: at(1000, 1500), mark: "FD-1" });
  equipment.place(ctx, { level: "L1", type: "t.fd", at: at(30_000, 30_000), mark: "FD-9" });
  equipment.place(ctx, { level: l2, type: "t.fd", at: at(1000, 1500), mark: "FD-20" });
  equipment.place(ctx, { level: "L1", type: "t.ahu", at: at(5000, 1500), mark: "AHU-1" });
  const sheet = documents.sheet(ctx, { number: "M-101", name: "LEVEL 1 MECHANICAL", discipline: "mechanical" });
  const plan = documents.planView(ctx, { level: "L1", name: "Level 1 mechanical", discipline: "mechanical" });
  documents.place(ctx, sheet, plan, at(200, 140));
}

async function run(body: (ctx: Ctx) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }, extra: Record<string, BimElement> = {}) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  return runScript(script, { slice: sliceModel(baseModel(extra), reads, [], FEATURES), values: {}, scriptHash: "sha256:checklist-kit" });
}

describe("checklists in the kit (#2286)", () => {
  it("reads one row per element per check and prints the same elements live", async () => {
    let list: Checklist | undefined;
    let rows: ReturnType<typeof documents.scheduleRows> | undefined;
    await run((ctx) => {
      place(ctx);
      list = documents.checklist(ctx, TEMPLATE);
      const view = documents.checklistSchedule(ctx, { ...TEMPLATE, id: "view-checklist" });
      expect(view).toBe("view-checklist");
      rows = documents.scheduleRows(ctx, view);
    });
    expect(list!.elements.map((e) => e.tag)).toEqual(["FD-9", "FD-1", "FD-2"]);
    expect(list!.rows.map((r) => `${r.tag}#${r.itemNumber}`)).toEqual(["FD-9#1", "FD-9#2", "FD-1#1", "FD-1#2", "FD-2#1", "FD-2#2"]);
    expect(list!.rows[2]).toMatchObject({ tag: "FD-1", item: "Installed as shown", level: "Level 1", room: "110 Corridor", sheet: "M-101" });
    expect(list!.summary).toEqual(["3 elements × 2 checks = 6 rows.", "1 of 3 elements is in no room."]);
    const printed = rows!.rows.map((r) => r.display);
    expect(printed.map((d) => d.tag)).toEqual(list!.elements.map((e) => e.tag));
    expect(printed[0]).toMatchObject({ tag: "FD-9", room: "NO ROOM", sheet: "M-101", check_1: "[   ]", check_2: "[   ]" });
    expect(printed[1]).toMatchObject({ tag: "FD-1", family: "Fire damper", type: "12x12", level: "Level 1", room: "110 Corridor" });
  });

  it("keeps omitted and empty lists apart", async () => {
    await run((ctx) => {
      place(ctx);
      expect(documents.checklist(ctx, { ...TEMPLATE, filter: { classes: ["mep.duct_accessory"] } }).elements).toHaveLength(4);
      expect(documents.checklist(ctx, { ...TEMPLATE, filter: { classes: ["mep.duct_accessory"], levels: [] } }).rows).toEqual([]);
      const empty = documents.checklistSchedule(ctx, { ...TEMPLATE, filter: { classes: ["mep.duct_accessory"], families: [] }, id: "empty" });
      expect(documents.scheduleRows(ctx, empty).rows).toEqual([]);
      expect(documents.checklist(ctx, { ...TEMPLATE, filter: { classes: ["mep.duct_accessory", "mep.mechanical_equipment"], families: ["air handler"] } }).elements.map((e) => e.tag)).toEqual(["AHU-1"]);
    });
  });

  it("refuses a template it can't read, in words", async () => {
    await expect(run((ctx) => { place(ctx); documents.checklist(ctx, { ...TEMPLATE, filter: { classes: ["mep.damper"] } }); })).rejects.toThrow(/documents\.checklist: "mep\.damper" isn't a class; did you mean/);
    await expect(run((ctx) => { place(ctx); documents.checklist(ctx, { ...TEMPLATE, items: [] }); })).rejects.toThrow(/at least one check/);
    await expect(run((ctx) => { place(ctx); documents.checklistSchedule(ctx, { ...TEMPLATE, filter: { classes: ["mep.duct_accessory"], levels: ["Roof"] } }); })).rejects.toThrow(/documents\.checklistSchedule: "Roof" isn't a level here/);
    await expect(run((ctx) => { place(ctx); documents.checklistSchedule(ctx, { ...TEMPLATE, title: "x" } as never); })).rejects.toThrow(/title isn't part of a checklist/);
  });

  it("needs the whole model to read: a partial slice is refused, not read short", async () => {
    // A room the slice leaves out would read as "no room".
    const room = { id: "r-1", version: 1, authoredRev: {}, kind: "room", number: "1", name: "Room", levelId: "L1", outline: [], areaSqM: 0 } as unknown as BimElement;
    await expect(run((ctx) => { documents.checklist(ctx, TEMPLATE); }, { kinds: ["part", "part_type", "level"] }, { "r-1": room })).rejects.toThrow(/set reads: \{ all: true \}/);
  });

  it("narrows to a construction stage and a grid location, and the schedule prints the same with a GRID column", async () => {
    let list: Checklist | undefined;
    let printed: readonly Readonly<Record<string, unknown>>[] = [];
    await run((ctx) => {
      place(ctx);
      building.grid(ctx, { level: "L1", label: "1", from: at(1000, -2000), to: at(1000, 8000) });
      building.grid(ctx, { level: "L1", label: "2", from: at(5000, -2000), to: at(5000, 8000) });
      building.grid(ctx, { level: "L1", label: "A", from: at(-2000, 1500), to: at(8000, 1500) });
      const stage = schedule.addStage(ctx, { id: "st-rough", name: "Rough-in", plannedStart: "2027-02-01", plannedFinish: "2027-02-20" });
      // Level 1's dampers go in the stage.
      schedule.assignElements(ctx, stage, documents.checklist(ctx, TEMPLATE).elements.map((e) => e.elementId));
      const template: ChecklistTemplate = { ...TEMPLATE, filter: { classes: ["mep.duct_accessory"], levels: ["Level 1"], stages: ["rough-in"], grids: ["A/1"] } };
      list = documents.checklist(ctx, template);
      printed = documents.scheduleRows(ctx, documents.checklistSchedule(ctx, { ...template, id: "walk" })).rows.map((r) => r.display);
    });
    // FD-1 and FD-2 stand nearer 1/A than 2/A; FD-9 is past every line's end, so it has no grid location.
    expect(list!.elements.map((e) => [e.tag, e.stage?.name, e.grid])).toEqual([["FD-1", "Rough-in", "1/A"], ["FD-2", "Rough-in", "1/A"]]);
    expect(list!.problems).toEqual([]);
    expect(printed.map((d) => [d.tag, d.grid])).toEqual([["FD-1", "1/A"], ["FD-2", "1/A"]]);
  });

  it("finds the stages and grid lines the schedule names only when the slice holds them", async () => {
    const reads = { kinds: ["part", "part_type", "level"] };
    // The model holds a stage and two grid lines the slice leaves out.
    const extra = {
      "st-rough": { id: "st-rough", version: 1, authoredRev: {}, kind: "construction_stage", stage: { name: "Rough-in", order: 1 } },
      g1: { id: "g1", version: 1, authoredRev: {}, kind: "grid", levelId: "L1", label: "1", start: { x: 0, y: -1000 }, end: { x: 0, y: 5000 } },
      ga: { id: "ga", version: 1, authoredRev: {}, kind: "grid", levelId: "L1", label: "A", start: { x: -1000, y: 0 }, end: { x: 5000, y: 0 } },
    } as unknown as Record<string, BimElement>;
    await expect(run((ctx) => { documents.checklistSchedule(ctx, { ...TEMPLATE, filter: { classes: ["mep.duct_accessory"], stages: ["Rough-in"] } }); }, reads, extra))
      .rejects.toThrow(/finds the construction stages the template names: add "construction_stage" to reads\.kinds/);
    await expect(run((ctx) => { documents.checklistSchedule(ctx, { ...TEMPLATE, filter: { classes: ["mep.duct_accessory"], grids: ["1/A"] } }); }, reads, extra))
      .rejects.toThrow(/finds the grid lines the template names: add "grid" to reads\.kinds/);
  });

  it("rolls up checklists per level and construction stage, and builds a live rollup block", async () => {
    let rollup: ChecklistRollup | undefined;
    let asOf: ChecklistRollup | undefined;
    await run((ctx) => {
      place(ctx);
      const stage = schedule.addStage(ctx, { id: "st-rough", name: "Rough-in", plannedStart: "2027-02-01", plannedFinish: "2027-02-20" });
      const allTemplate: ChecklistTemplate = { ...TEMPLATE, filter: { classes: ["mep.duct_accessory"] } };
      const all = documents.checklist(ctx, allTemplate);
      const byTag = new Map(all.elements.map((e) => [e.tag, e.elementId]));
      schedule.assignElements(ctx, stage, [byTag.get("FD-1")!, byTag.get("FD-2")!]);
      schedule.setInstallStatus(ctx, [byTag.get("FD-1")!, byTag.get("FD-2")!], { status: "installed", on: "2027-02-05", by: "Crew A" });
      schedule.setInstallStatus(ctx, [byTag.get("FD-1")!], { status: "inspected", on: "2027-02-08", by: "QC" });
      schedule.setInstallStatus(ctx, [byTag.get("FD-20")!], { status: "installed", on: "2027-02-15", by: "Crew B" });

      rollup = documents.checklistRollup(ctx, allTemplate);
      asOf = documents.checklistRollup(ctx, allTemplate, { on: "2027-02-10" });

      const sheet = documents.sheet(ctx, { number: "M-102", name: "CHECKLIST ROLLUP", discipline: "mechanical" });
      const block = documents.checklistRollupBlock({ template: allTemplate, on: "2027-02-10" });
      expect(block.template).toBe("kernel.checklist_rollup");
      expect(block.options.on).toBe("2027-02-10");
      documents.placeCalcBlock(ctx, sheet, block.template, at(19, 30), { title: "ROLLUP (LIVE)", options: block.options });
    });
    expect(rollup!.overall).toMatchObject({ elements: 4, checks: 8, installed: 3, inspected: 1, notInspected: 3, percentInstalled: 75, percentInspected: 25 });
    expect(rollup!.byLevel.map((l) => [l.level, l.elements, l.installed, l.inspected])).toEqual([
      ["Level 1", 3, 2, 1],
      ["Level 2", 1, 1, 0],
    ]);
    expect(rollup!.byStage.map((s) => [s.stage, s.elements, s.installed, s.inspected])).toEqual([
      ["Rough-in", 2, 2, 1],
      [null, 2, 1, 0],
    ]);
    expect(asOf!.overall).toMatchObject({ elements: 4, installed: 2, inspected: 1 });
    expect(asOf!.recordedAfter).toHaveLength(1);
  });

  it("refuses unknown options on checklistRollup and checklistRollupBlock and requires full reads", async () => {
    const room = { id: "r-1", version: 1, authoredRev: {}, kind: "room", number: "1", name: "Room", levelId: "L1", outline: [], areaSqM: 0 } as unknown as BimElement;
    await expect(run((ctx) => { documents.checklistRollup(ctx, TEMPLATE, { badKey: 1 } as never); })).rejects.toThrow(/badKey/);
    await expect(run((ctx) => { documents.checklistRollup(ctx, TEMPLATE, { on: "bad" }); })).rejects.toThrow(/is not a date/);
    await expect(run((ctx) => { documents.checklistRollup(ctx, TEMPLATE); }, { kinds: ["part", "part_type", "level"] }, { "r-1": room })).rejects.toThrow(/set reads: \{ all: true \}/);
    expect(() => documents.checklistRollupBlock({ template: TEMPLATE, extra: true } as never)).toThrow(/extra/);
    expect(() => documents.checklistRollupBlock({ template: TEMPLATE, on: "bad" })).toThrow(/is not a date/);
  });

  it("is in the reference and the declarations", () => {
    const decl = kitDeclarations();
    expect(decl).toContain("checklist(ctx: ScriptContext, template: ChecklistTemplate): Checklist");
    expect(decl).toContain("checklistSchedule(ctx: ScriptContext, input: ChecklistScheduleInput): string");
    expect(decl).toContain("checklistRollup(ctx: ScriptContext, template: ChecklistTemplate, options?: ChecklistRollupOptions): ChecklistRollup");
    expect(decl).toContain("checklistRollupBlock(spec: ChecklistRollupBlockSpec): ChecklistRollupBlock");
    expect(decl).toContain("export interface ChecklistRow");
    expect(decl).toContain("export interface ChecklistRollup");
    expect(searchReference("inspection checklist close-in").map((h) => h.name)).toEqual(expect.arrayContaining(["documents.checklist"]));
    expect(searchReference("inspection checklist rollup level stage").map((h) => h.name)).toEqual(expect.arrayContaining(["documents.checklistRollup"]));
  });
});
