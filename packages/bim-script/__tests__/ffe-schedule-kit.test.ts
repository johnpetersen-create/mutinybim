// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { FFE_ITEM_CODE_KEY, FFE_LEAD_TIME_KEY, FFE_SOURCE_KEY, FFE_TAG_KEY, FFE_VENDOR_WIDTH_KEY } from "@permitzip/bim-pack-architecture";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import example from "../examples/ffe-schedule";
import { building, defineScript, documents, runScript, sliceModel, units, type FfeScheduleSpec, type FfeValuesSpec, type ScriptDefinition, type ScriptOutput } from "../src";
import { searchReference } from "../src/reference";

beforeAll(() => installFirstPartyAddOns());
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(twoLevels("ffe-schedule-kit").head, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:ffe-schedule-kit" }));
}
const script = (body: Parameters<typeof defineScript>[0]["run"]) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: body });

describe("building.ffeValues, building.ffeSchedule and documents.ffeSchedule", () => {
  it.each(["FF&E schedule", "furniture schedule with vendor and item code", "which furniture has no item code", "furniture lead times"])("%s finds it", (query) => {
    expect(searchReference(query, 6).map((h) => h.name)).toContain("building.ffeSchedule");
  });

  it("keys the values by parameter, the vendor's size in mm", () => {
    expect(building.ffeValues({ tag: "CH-1", itemCode: "TC-200", vendorSize: { width: units.in(26) } })).toEqual({ [FFE_TAG_KEY]: "CH-1", [FFE_ITEM_CODE_KEY]: "TC-200", [FFE_VENDOR_WIDTH_KEY]: 660.4 });
    expect(() => building.ffeValues({ price: 100 } as FfeValuesSpec)).toThrow(/price/);
    expect(() => building.ffeValues({ vendorSize: { width: units.of("angle", 3, "deg") } })).toThrow(/is a length/);
    expect(() => building.ffeValues({ finish: " " })).toThrow(/a blank is never stored/);
  });

  it("runs its example: quantities by inferred room, the missing item code counted, a live schedule on A-1161", async () => {
    const out = await run(example);
    const [rows, missing, supply] = (out.report ?? []).map((r) => r.value);
    expect(rows).toEqual([
      { tag: "CH-1", item: "Task chair", vendor: "Example Seating Co.", itemCode: "TC-200", finish: "Graphite mesh", quantity: 7, rooms: ["FFE-201 Open office x3 (inferred)", "FFE-202 Meeting x4 (inferred)"] },
      { tag: "DK-1", item: "Workstation desk", vendor: "Example Office Works", itemCode: "WD-1560", finish: "White laminate", quantity: 3, rooms: ["FFE-201 Open office x3 (inferred)"] },
      { tag: "TB-1", item: "Meeting table", vendor: "Example Tables Ltd.", itemCode: null, finish: "White oak", quantity: 1, rooms: ["FFE-202 Meeting x1 (inferred)"] },
    ]);
    expect(missing).toEqual({ tag: 0, vendor: 0, itemCode: 1, finish: 0, fabric: 2, vendorSize: 1 });
    expect(supply).toEqual([
      { tag: "CH-1", leadTime: units.of("time", 6, "wk"), source: "Example quote Q-118", sourceStatus: "current", missing: [] },
      { tag: "DK-1", leadTime: units.of("time", 10, "wk"), source: "Example quote Q-204", sourceStatus: "stale", missing: [] },
      { tag: "TB-1", leadTime: null, source: null, sourceStatus: "no_source", missing: ["leadTime", "source", "sourceRevision"] },
    ]);
    const edits = JSON.stringify(out.kind === "edits" ? out.batches : []);
    expect(edits).toContain('"heading":"ITEM CODE"');
    expect(edits).toContain('"heading":"LEAD TIME"');
    expect(edits).toContain('"number":"A-1161"');
  });

  it("takes a lead time as a time, with its source", () => {
    expect(building.ffeValues({ leadTime: units.of("time", 14, "d"), source: "Quote 118" })).toEqual({ [FFE_LEAD_TIME_KEY]: 2, [FFE_SOURCE_KEY]: "Quote 118" });
    expect(() => building.ffeValues({ leadTime: units.of("time", 6, "wk") })).toThrow(/building.ffeValues: leadTimeWeeks needs its source/);
    expect(() => building.ffeValues({ leadTime: units.in(6), source: "Quote 118" })).toThrow(/leadTime is a time/);
  });

  it("refuses in plain words", async () => {
    await expect(run(script((ctx) => { building.ffeSchedule(ctx, { current: "B" } as unknown as FfeScheduleSpec); }))).rejects.toThrow(/current must be a list/);
    await expect(run(script((ctx) => { documents.ffeSchedule(ctx, { procurement: "yes" } as unknown as { procurement: boolean }); }))).rejects.toThrow(/procurement must be true or false/);
    await expect(run(script((ctx) => { building.ffeSchedule(ctx, { rooms: ["999"] }); }))).rejects.toThrow(/building.ffeSchedule: no space "999"/);
    await expect(run(script((ctx) => { building.ffeSchedule(ctx, { level: "L1" } as FfeScheduleSpec); }))).rejects.toThrow(/level/);
    await expect(run(script((ctx) => { documents.ffeSchedule(ctx, { rooms: ["999"] }); }))).rejects.toThrow(/documents.ffeSchedule: no space "999"/);
  });
});
