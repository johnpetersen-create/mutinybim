/**
 * @jest-environment node
 *
 * #2286 in the kit: `documents.checklist` expands a template to one row per
 * matching element per check, and `documents.checklistSchedule` prints the
 * same elements live, a box per check, NO ROOM / NO SHEET where the model has
 * none. Templates the model can't read are refused in words.
 */
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, documents, equipment, kitDeclarations, parts, runScript, searchReference, sliceModel, units, type Checklist, type ChecklistTemplate } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);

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

  it("is in the reference and the declarations", () => {
    const decl = kitDeclarations();
    expect(decl).toContain("checklist(ctx: ScriptContext, template: ChecklistTemplate): Checklist");
    expect(decl).toContain("checklistSchedule(ctx: ScriptContext, input: ChecklistScheduleInput): string");
    expect(decl).toContain("export interface ChecklistRow");
    expect(searchReference("inspection checklist close-in").map((h) => h.name)).toEqual(expect.arrayContaining(["documents.checklist"]));
  });
});
