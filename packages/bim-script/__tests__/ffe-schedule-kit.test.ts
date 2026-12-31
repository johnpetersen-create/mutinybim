// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { parseScheduleCsv } from "@permitzip/bim-kernel/schedules";
import { FFE_ITEM_CODE_KEY, FFE_LEAD_TIME_KEY, FFE_SOURCE_KEY, FFE_TAG_KEY, FFE_VENDOR_WIDTH_KEY } from "@permitzip/bim-pack-architecture";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import example from "../examples/ffe-schedule";
import { building, checkScriptOutput, defineScript, documents, runScript, sliceModel, units, type FfeFinishLegendSpec, type FfeScheduleSpec, type FfeScheduleViewSpec, type FfeValuesSpec, type ScriptDefinition, type ScriptOutput } from "../src";
import { searchReference } from "../src/reference";

beforeAll(() => installFirstPartyAddOns());
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(twoLevels("ffe-schedule-kit").head, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:ffe-schedule-kit" }));
}
const script = (body: Parameters<typeof defineScript>[0]["run"]) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: body });

describe("building.ffeValues, building.ffeSchedule, building.ffeFinishLegend and documents.ffeSchedule", () => {
  it.each([
    ["FF&E schedule", "building.ffeSchedule"],
    ["furniture schedule with vendor and item code", "building.ffeSchedule"],
    ["which furniture has no item code", "building.ffeSchedule"],
    ["furniture lead times", "building.ffeSchedule"],
    ["FF&E schedule including library parts", "building.ffeSchedule"],
    ["FF&E finish legend", "building.ffeFinishLegend"],
    ["summarize furniture finishes", "building.ffeFinishLegend"],
    ["export FF&E schedule to CSV", "documents.ffeSchedule"],
  ])("%s finds %s", (query, expected) => {
    expect(searchReference(query, 6).map((h) => h.name)).toContain(expected);
  });

  it("keys the values by parameter, the vendor's size in mm", () => {
    expect(building.ffeValues({ tag: "CH-1", itemCode: "TC-200", vendorSize: { width: units.in(26) } })).toEqual({ [FFE_TAG_KEY]: "CH-1", [FFE_ITEM_CODE_KEY]: "TC-200", [FFE_VENDOR_WIDTH_KEY]: 660.4 });
    expect(() => building.ffeValues({ price: 100 } as FfeValuesSpec)).toThrow(/price/);
    expect(() => building.ffeValues({ vendorSize: { width: units.of("angle", 3, "deg") } })).toThrow(/is a length/);
    expect(() => building.ffeValues({ finish: " " })).toThrow(/a blank is never stored/);
  });

  it("runs its example: furniture + library part, long-lead flags, finish legend, CSV preview and live sheet A-1161", async () => {
    const base = twoLevels("ffe-schedule-kit").head;
    const slice = sliceModel(base, example.manifest.reads, [], serverProtocol().features);
    const out = await withUpgradePolicy(() => true, () => runScript(example, { slice, values: {}, scriptHash: "sha256:ffe-schedule-kit" }));
    const [rows, missing, supply, legend, csvSummary] = (out.report ?? []).map((r) => r.value);
    expect(rows).toEqual([
      { tag: "CH-1", item: "Task chair", sourceKind: "furniture", vendor: "Example Seating Co.", itemCode: "TC-200", finish: "Graphite mesh", quantity: 7, rooms: ["FFE-201 Open office x3 (inferred)", "FFE-202 Meeting x4 (inferred)"] },
      { tag: "CR-1", item: "Storage credenza: Two-bay oak", sourceKind: "library_part", vendor: "Example Millwork Co.", itemCode: "MW-160", finish: "White oak", quantity: 1, rooms: ["FFE-202 Meeting x1 (inferred)"] },
      { tag: "DK-1", item: "Workstation desk", sourceKind: "furniture", vendor: "Example Office Works", itemCode: "WD-1560", finish: "White laminate", quantity: 3, rooms: ["FFE-201 Open office x3 (inferred)"] },
      { tag: "TB-1", item: "Meeting table", sourceKind: "furniture", vendor: "Example Tables Ltd.", itemCode: null, finish: "White oak", quantity: 1, rooms: ["FFE-202 Meeting x1 (inferred)"] },
    ]);
    expect(missing).toEqual({ tag: 0, vendor: 0, itemCode: 1, finish: 0, fabric: 3, vendorSize: 1 });
    expect(supply).toEqual([
      { tag: "CH-1", leadTime: units.of("time", 6, "wk"), source: "Example quote Q-118", sourceStatus: "current", longLead: false, missing: [] },
      { tag: "CR-1", leadTime: units.of("time", 12, "wk"), source: "Example millwork quote Q-310", sourceStatus: "not_checked", longLead: true, missing: ["sourceRevision"] },
      { tag: "DK-1", leadTime: units.of("time", 10, "wk"), source: "Example quote Q-204", sourceStatus: "stale", longLead: true, missing: [] },
      { tag: "TB-1", leadTime: null, source: null, sourceStatus: "no_source", longLead: false, missing: ["leadTime", "source", "sourceRevision"] },
    ]);
    expect(legend).toEqual([
      { finish: "Graphite mesh", tags: ["CH-1"], vendors: ["Example Seating Co."], quantity: 7 },
      { finish: "White laminate", tags: ["DK-1"], vendors: ["Example Office Works"], quantity: 3 },
      { finish: "White oak", tags: ["CR-1", "TB-1"], vendors: ["Example Millwork Co.", "Example Tables Ltd."], quantity: 2 },
    ]);
    expect(csvSummary).toMatchObject({
      rows: 5,
      headings: expect.arrayContaining(["TAG", "ITEM", "VENDOR", "ITEM CODE", "FINISH", "LEAD TIME (wk)", "SOURCE", "SOURCE REV.", "LONG LEAD (OVER 8 WK)", "ROOM (BY LOCATION)", "QTY (ea)"]),
    });
    const edits = JSON.stringify(out.kind === "edits" ? out.batches : []);
    expect(edits).toContain('"heading":"ITEM CODE"');
    expect(edits).toContain('"heading":"LEAD TIME"');
    expect(edits).toContain('"heading":"LONG LEAD (OVER 8 WK)"');
    expect(edits).toContain('"template":"architecture.ffe_finish_legend"');
    expect(edits).toContain('"number":"A-1161"');

    // Apply example edits and verify the real csv export target (`exportTo("csv", ...)`) exports both native furniture and placed library parts with lead times.
    let after: ModelState | undefined;
    const checked = withUpgradePolicy(() => true, () =>
      checkScriptOutput(base, out, { features: serverProtocol().features, pictures: false, onAfterEdits(m) { after = m; } }));
    expect(checked.ok).toBe(true);
    if (!after) throw new Error("Expected applied model");
    const schedView = Object.values(after.elements).find((el) => el.kind === "view" && el.name === "FF&E schedule (sample)");
    if (!schedView) throw new Error("Expected FF&E schedule view");
    const exported = exportTo("csv", { model: after, scope: { kind: "view", viewId: schedView.id }, project: { id: "ffe-sample", name: "FF&E sample" }, timeStamp: "2026-01-01T00:00:00Z" });
    const csvText = new TextDecoder().decode(exported.bytes);
    const parsed = parseScheduleCsv(csvText);
    const header = parsed[0]?.fields ?? [];
    expect(header).toEqual(expect.arrayContaining(["TAG", "ITEM", "VENDOR", "LEAD TIME (wk)", "LONG LEAD (OVER 8 WK)", "QTY (ea)"]));
    const idx = (h: string) => header.indexOf(h);
    const dataRows = parsed.slice(1).map((r) => r.fields);
    expect(dataRows).toHaveLength(5);
    expect(dataRows.map((r) => r[idx("TAG")])).toEqual(["CH-1", "CH-1", "CR-1", "DK-1", "TB-1"]);
    const credenzaRow = dataRows.find((r) => r[idx("TAG")] === "CR-1");
    expect(credenzaRow?.[idx("ITEM")]).toBe("Storage credenza: Two-bay oak");
    expect(credenzaRow?.[idx("LEAD TIME (wk)")]).toBe("12");
    expect(credenzaRow?.[idx("LONG LEAD (OVER 8 WK)")]).toBe("LONG LEAD");
    const tableRow = dataRows.find((r) => r[idx("TAG")] === "TB-1");
    expect(tableRow?.[idx("LEAD TIME (wk)")]).toBe("");
    expect(tableRow?.[idx("LONG LEAD (OVER 8 WK)")]).toBe("");
  });

  it("takes a lead time as a time, with its source", () => {
    expect(building.ffeValues({ leadTime: units.of("time", 14, "d"), source: "Quote 118" })).toEqual({ [FFE_LEAD_TIME_KEY]: 2, [FFE_SOURCE_KEY]: "Quote 118" });
    expect(() => building.ffeValues({ leadTime: units.of("time", 6, "wk") })).toThrow(/building.ffeValues: leadTimeWeeks needs its source/);
    expect(() => building.ffeValues({ leadTime: units.in(6), source: "Quote 118" })).toThrow(/leadTime is a time/);
  });

  it("refuses in plain words", async () => {
    await expect(run(script((ctx) => { building.ffeSchedule(ctx, { current: "B" } as unknown as FfeScheduleSpec); }))).rejects.toThrow(/current must be a list/);
    await expect(run(script((ctx) => { building.ffeSchedule(ctx, { longLeadOver: units.in(8) }); }))).rejects.toThrow(/longLeadOver is a time/);
    await expect(run(script((ctx) => { building.ffeSchedule(ctx, { longLeadOver: units.of("time", -1, "wk") }); }))).rejects.toThrow(/0 to 520 weeks/);
    await expect(run(script((ctx) => { building.ffeFinishLegend(ctx, { rooms: ["999"] }); }))).rejects.toThrow(/building.ffeFinishLegend: no space "999"/);
    await expect(run(script((ctx) => { building.ffeFinishLegend(ctx, { bogus: true } as unknown as FfeFinishLegendSpec); }))).rejects.toThrow(/bogus/);
    await expect(run(script((ctx) => { documents.ffeSchedule(ctx, { procurement: "yes" } as unknown as FfeScheduleViewSpec); }))).rejects.toThrow(/procurement must be true or false/);
    await expect(run(script((ctx) => { documents.ffeSchedule(ctx, { longLeadOver: units.in(8) }); }))).rejects.toThrow(/longLeadOver is a time/);
    await expect(run(script((ctx) => { building.ffeSchedule(ctx, { rooms: ["999"] }); }))).rejects.toThrow(/building.ffeSchedule: no space "999"/);
    await expect(run(script((ctx) => { building.ffeSchedule(ctx, { level: "L1" } as FfeScheduleSpec); }))).rejects.toThrow(/level/);
    await expect(run(script((ctx) => { documents.ffeSchedule(ctx, { rooms: ["999"] }); }))).rejects.toThrow(/documents.ffeSchedule: no space "999"/);
  });
});
