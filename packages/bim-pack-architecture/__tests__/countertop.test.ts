// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { findImpactedSheets, projectMaterialRecordId, readModelSnapshot, renderFieldBlock, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { COUNTERTOP_MEASURE_RULE, countertopReports, countertopSheetSpec, COUNTERTOP_SHEET_ID, type CountertopReport } from "../src";

beforeAll(() => installFirstPartyAddOns());

const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const cabinet = (id: string, x: number, height = 860): Command => ({
  type: "create_element", kind: "component", elementId: id, levelId: "L1", category: "casework", label: "Base cabinet", size: { widthMm: 600, depthMm: 600, heightMm: height },
  placement: { kind: "point", position: { x, y: 300 }, rotationDeg: 0 },
});
/** 1,840 x 640 x 30 over three 600 mm cabinets: 20 mm past each end and 40 mm past the front, with a 500 x 400 cutout. */
const top = (over: { holes?: unknown[]; base?: number; values?: Record<string, unknown> } = {}): Command => ({
  type: "create_element", kind: "architecture.countertop", elementId: "top", levelId: "L1", size: { thicknessMm: 30 },
  placement: { kind: "area", outline: box(-20, 0, 1840, 640), holes: over.holes ?? [box(650, 100, 500, 400)] },
  values: { "architecture.base_offset_mm": over.base ?? 860, "material.id": "architecture.quartz_counter", mark: "CT-1", ...over.values },
}) as unknown as Command;
const sink = (id: string, x: number, y: number, bottom: number, height: number, w = 480, d = 380): Command => ({
  type: "create_element", kind: "component", elementId: id, levelId: "L1", category: "furniture", label: id, size: { widthMm: w, depthMm: d, heightMm: height },
  placement: { kind: "point", position: { x, y }, rotationDeg: 0 }, baseOffsetMm: bottom,
});
function model(...commands: Command[]): ModelState {
  return withUpgradePolicy(() => true, () => { const m = twoLevels("countertop"); for (const c of commands) m.ok(c); return m.head; });
}
const cabinets = [cabinet("c1", 300), cabinet("c2", 900), cabinet("c3", 1500)];
const read = (m: ModelState, options?: Parameters<typeof countertopReports>[1]): CountertopReport => {
  const out = countertopReports(m, options);
  if ("refused" in out) throw new Error(out.refused);
  const [one] = out;
  if (!one) throw new Error("no top");
  return one;
};
const kinds = (r: CountertopReport) => r.problems.map((p) => p.problem);

describe("countertopReports", () => {
  it("measures a top, its cutout and its overhang", () => {
    const m = model(...cabinets, top(), sink("sink", 900, 300, 700, 190));
    const r = read(m, { maxReachMm: 50, minStripMm: 90 });
    // 1.84 x 0.64 = 1.1776, less 0.5 x 0.4 = 0.2.
    expect(r).toMatchObject({ mark: "CT-1", heightMm: 890, thicknessMm: 30, outerEdgeMm: 4960, cutoutEdgeMm: 1800, onIds: ["c1", "c2", "c3"], standingIds: [], problems: [] });
    expect(r.grossM2).toBeCloseTo(1.1776, 9);
    expect(r.areaM2).toBeCloseTo(0.9776, 9);
    // The cabinets cover 1.8 x 0.6 of it: 1.1776 - 1.08.
    expect(r.unsupportedM2).toBeCloseTo(0.0976, 6);
    // The corner is 20 past the end and 40 past the front.
    expect(r.furthestMm).toBe(Math.round(Math.hypot(20, 40)));
    expect(r.cutouts).toEqual([{ lengthMm: 500, widthMm: 400, areaM2: 0.2, stripMm: 100, itemIds: ["sink"] }]);
    const el = m.elements.top;
    if (!el) throw new Error("no top");
    expect(COUNTERTOP_MEASURE_RULE.measure(el, m.elements)["qto.area"]).toBeCloseTo(0.9776, 9);
  });

  it("does not count a cabinet wholly under an opening as support or as a fixture", () => {
    const small = { ...cabinet("cab", 900), size: { widthMm: 450, depthMm: 380, heightMm: 860 } } as Command;
    const r = read(model(small, top()));
    expect(r).toMatchObject({ onIds: [], furthestMm: null, cutouts: [{ itemIds: [] }] });
    expect(kinds(r)).toEqual(["nothing_under", "empty_cutout"]);
    expect(r.unsupportedM2).toBeCloseTo(r.areaM2, 9);
    // When it reaches solid material at each side of the opening it does support the top.
    const wider = { ...small, size: { widthMm: 600, depthMm: 380, heightMm: 860 } } as Command;
    const supported = read(model(wider, top()));
    expect(supported.onIds).toEqual(["cab"]);
    expect(supported.unsupportedM2).toBeCloseTo(r.areaM2 - 0.1 * 0.38, 6);
  });

  it("keeps a fixture clear above a cutout from filling it", () => {
    const r = read(model(...cabinets, top(), sink("overhead", 900, 300, 910, 300)));
    expect(r.cutouts[0]?.itemIds).toEqual([]);
    expect(kinds(r)).toEqual(["empty_cutout"]);
  });

  it("finds a gap between cabinets and a reach past them", () => {
    // Without the middle cabinet its middle is 300 mm from either neighbour.
    const r = read(model(cabinet("c1", 300), cabinet("c3", 1500), top({ holes: [] })), { maxReachMm: 250 });
    expect(r.furthestMm).toBeGreaterThanOrEqual(295);
    expect(r.furthestMm).toBeLessThanOrEqual(305);
    expect(kinds(r)).toEqual(["reaches_too_far"]);
    expect(r.unsupportedM2).toBeCloseTo(1.1776 - 0.72, 6);
  });

  it("checks the reach along narrow strips left beside a cutout", () => {
    // Two base cabinets spanning x = 0–600 and 1200–1800. The two 4 mm strips
    // along the opening still have to bridge the 600 mm gap between them.
    const counter = { ...top(), placement: { kind: "area", outline: box(0, 0, 1800, 600), holes: [box(600, 4, 600, 592)] } } as Command;
    const m = model(cabinet("c1", 300), cabinet("c3", 1500), counter);
    const r = read(m, { maxReachMm: 250 });
    expect(r.unsupportedM2).toBeCloseTo(2 * 4 * 600 / 1e6, 9);
    expect(r.furthestMm).toBe(300);
    expect(kinds(r)).toContain("reaches_too_far");
    const block = countertopSheetSpec(m, { options: { maxReachMm: 250 } });
    if ("refused" in block) throw new Error(block.refused);
    expect(block.sections?.at(-1)?.rows).toContainEqual(["CT-1", expect.stringContaining("past the casework")]);
  });

  it("reports what doesn't fit", () => {
    expect(kinds(read(model(...cabinets, top({ base: 870 }))))).toEqual(["nothing_under", "empty_cutout"]);
    expect(kinds(read(model(...cabinets, top()), { minStripMm: 120 }))).toEqual(["empty_cutout", "strip_too_thin"]);
    const through = read(model(...cabinets, top({ holes: [] }), sink("sink", 900, 300, 700, 190)));
    expect(through.problems).toEqual([{ problem: "runs_into", ids: ["sink"], message: "sink runs into the top where there is no cutout." }]);
    expect(kinds(read(model(...cabinets, top({ holes: [], values: { "material.id": "" } }))))).toEqual(["no_material"]);
    expect(countertopReports(model(...cabinets), { ids: ["c1"] })).toEqual({ refused: "c1 isn't a countertop in this model." });
  });

  it("refuses invalid limits equally in the report and the sheet", () => {
    const m = model(...cabinets, top());
    for (const options of [{ maxReachMm: -1 }, { minStripMm: Number.NaN }]) {
      const result = countertopReports(m, options);
      expect(result).toMatchObject({ refused: expect.stringContaining("0 or more") });
      expect(countertopSheetSpec(m, { options })).toEqual(result);
    }
  });

  it("lists what stands on it", () => {
    const r = read(model(...cabinets, top({ holes: [] }), sink("mixer", 300, 300, 890, 400, 250, 250)));
    expect(r).toMatchObject({ standingIds: ["mixer"], problems: [] });
  });

  it("is placed again with its cutouts, keeps its values, and says so when it leaves its cabinets", () => {
    const m = model(...cabinets, top(), { type: "set_element_placement", elementId: "top", placement: { kind: "area", levelId: "L1", outline: box(-20, 5000, 1840, 640), holes: [box(650, 5100, 500, 400)], offsetMm: 0, vertical: "bottom" } });
    expect(m.elements.top).toMatchObject({ outline: box(-20, 5000, 1840, 640), holes: [box(650, 5100, 500, 400)], values: { mark: "CT-1" } });
    expect(kinds(read(m))).toEqual(["nothing_under", "empty_cutout"]);
  });

  it("refuses a top without a thickness or height, and a cutout outside it", () => {
    const bad = (command: Command) => () => model(command);
    expect(bad({ ...top(), size: {} } as Command)).toThrow(/thickness/);
    expect(bad(top({ holes: [box(1700, 100, 500, 400)] }))).toThrow();
    expect(bad(top({ values: { "architecture.base_offset_mm": "high" } }))).toThrow(/underside/);
  });
});

describe("the countertop block", () => {
  it("prints each top, and redraws when a sink is added", () => {
    const spec = countertopSheetSpec(model(...cabinets, top()), { options: { minStripMm: 50 } });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.map((s) => s.title)).toEqual(["Tops", "What holds it", "Cutouts", "To sort out"]);
    expect(spec.sections?.at(-1)?.rows).toEqual([["CT-1", "Nothing stands in cutout 1."]]);
    const sheet: Command[] = [{ type: "create_sheet", sheetId: "s", number: "A-1", name: "TOPS", discipline: "architecture" } as Command, { type: "add_field_block", itemId: "b", sheetId: "s", at: { x: 20, y: 20 }, block: { template: "Tops", calc: { template: COUNTERTOP_SHEET_ID, options: {} } } } as Command];
    expect(findImpactedSheets(model(...cabinets, top(), ...sheet), model(...cabinets, top(), ...sheet, sink("sink", 900, 300, 700, 190))).map((x) => x.sheetId)).toContain("s");
  });

  it("refreshes the live material name on rename, reload and undo without watching unrelated records", () => {
    const m = twoLevels("countertop-material");
    const save = (id: string, name: string) => m.ok({ type: "save_catalog_entry", entry: { type: "material", id, name, category: "stone", color: "#b9d7ef" } });
    const block = (state: ModelState) => {
      const item = state.elements.b;
      if (item?.kind !== "drawing_item" || !item.block) throw new Error("Missing countertop block");
      return renderFieldBlock(state, item.block);
    };
    const impacted = (before: ModelState) => findImpactedSheets(before, m.head).map((s) => s.sheetId);
    save("project.stone", "Local stone");
    save("project.other", "Marble");
    m.ok(top({ values: { "material.id": "project.stone" } }));
    m.ok({ type: "create_sheet", sheetId: "s", number: "A-1", name: "TOPS", discipline: "architecture" });
    m.ok({ type: "add_field_block", itemId: "b", sheetId: "s", at: { x: 20, y: 20 }, block: { template: "Tops", calc: { template: COUNTERTOP_SHEET_ID, options: {} } } });
    const before = m.head;
    expect(block(before).text).toContain("Local stone");
    const change = save("project.stone", "River stone");
    expect(m.head.elements.top).toEqual(before.elements.top);
    expect(impacted(before)).toEqual(["s"]);
    expect(block(m.head).dependsOn).toEqual(expect.arrayContaining(["project.stone", projectMaterialRecordId("project.stone")]));
    expect(block(m.head).text).toContain("River stone");
    const reload = readModelSnapshot(JSON.stringify(m.head), "countertop-material");
    expect(block(reload)).toEqual(block(m.head));
    m.ok({ type: "undo", revision: change.revision });
    expect(impacted(reload)).toEqual(["s"]);
    expect(block(m.head).text).toContain("Local stone");
    const restored = m.head;
    save("project.other", "Granite");
    expect(impacted(restored)).toEqual([]);
  });

  it("refuses in words", () => {
    const m = model(...cabinets, top());
    const refused = (options: Record<string, unknown>) => { const s = countertopSheetSpec(m, { options }); return "refused" in s ? s.refused : ""; };
    expect(refused({ id: "top" })).toMatch(/id is not an option/);
    expect(refused({ ids: 3 })).toMatch(/commas between/);
    expect(refused({ minStripMm: -1 })).toMatch(/0 or more/);
    expect(refused({ ids: "c1" })).toMatch(/isn't a countertop/);
    expect(countertopSheetSpec(model(...cabinets), {})).toEqual({ refused: "There is no countertop in this model." });
  });
});
