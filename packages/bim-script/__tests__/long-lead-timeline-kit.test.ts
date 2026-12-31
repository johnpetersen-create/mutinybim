/**
 * @jest-environment node
 *
 * #2285, second step, in the kit: `schedule.longLeadTimeline` sets each
 * long-lead type against the 4D stage that first needs it, with need-by and
 * order-by dates, and `documents.longLeadTimelineSchedule` prints the same
 * dates live. A threshold is required, a status date is only taken from the
 * script, and the read refuses a slice without the stages.
 */
import { DEFAULT_SETTINGS, gatedRecordFeatures, longLeadTimeline, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { commit } from "../../bim-kernel/__tests__/q7-fixtures";
import example from "../examples/long-lead-timeline";
import runsExample from "../examples/long-lead-timeline-runs";
import { defineScript, documents, equipment, kitDeclarations, parts, routes, runScript, schedule, searchReference, sliceModel, units, type LongLeadTimeline } from "../src";

// Construction stages are a gated record kind: the peer must store them.
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

function baseModel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "long-lead-timeline-kit", revision: 1 as Revision, elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];

function placeStaged(ctx: Ctx): void {
  const board = parts.part("Switchboard", { category: "electrical_equipment", type: "800 A" });
  board.box({ length: units.mm(1500), width: units.mm(600), height: units.mm(2200) });
  board.param("manufacturer", { label: "Manufacturer", value: "Example Electric" });
  const fan = parts.part("Exhaust fan", { category: "mechanical_equipment", type: "Generic" });
  fan.box({ length: units.mm(600), width: units.mm(600), height: units.mm(400) });
  ctx.edit({ type: "save_part_types", types: [{ typeId: "t.board", definition: board.build() }, { typeId: "t.fan", definition: fan.build() }] });
  const sb1 = equipment.place(ctx, { level: "L1", type: "t.board", at: { x: units.mm(0), y: units.mm(0) }, mark: "SB-1" });
  const sb2 = equipment.place(ctx, { level: "L1", type: "t.board", at: { x: units.mm(3000), y: units.mm(0) }, mark: "SB-2" });
  const ef1 = equipment.place(ctx, { level: "L1", type: "t.fan", at: { x: units.mm(0), y: units.mm(4000) }, mark: "EF-1" });
  schedule.addStage(ctx, { id: "st-early", name: "Early power", plannedStart: "2027-01-04", plannedFinish: "2027-02-26", elementIds: [sb1.id] });
  schedule.addStage(ctx, { id: "st-fit", name: "Fit-out", plannedStart: "2027-03-01", plannedFinish: "2027-06-30", elementIds: [sb2.id, ef1.id] });
}

async function run(body: (ctx: Ctx) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  return runScript(script, { slice: sliceModel(baseModel(), reads, [], FEATURES), values: {}, scriptHash: "sha256:long-lead-timeline-kit" });
}

describe("long-lead timeline in the kit (#2285)", () => {
  it("reads the order-by date against the first stage that needs the type and prints it live", async () => {
    let timeline: LongLeadTimeline | undefined;
    let rows: ReturnType<typeof documents.scheduleRows> | undefined;
    await run((ctx) => {
      placeStaged(ctx);
      parts.setLeadTime(ctx, "t.board", { weeks: 30, source: "Quote Q-200" });
      parts.setLeadTime(ctx, "t.fan", { weeks: 6, source: "Quote Q-201" });
      timeline = schedule.longLeadTimeline(ctx, { longLeadOver: { weeks: 12 }, on: "2026-05-01" });
      const view = documents.longLeadTimelineSchedule(ctx, { longLeadOver: { weeks: 12 }, id: "view-timeline" });
      rows = documents.scheduleRows(ctx, view);
    });
    // The fan's 6 weeks is under the threshold: it is not listed.
    expect(timeline!.rows.map((r) => [r.label, r.stage?.name, r.needBy, r.orderBy, r.daysToOrder, r.late, r.undated])).toEqual([
      ["Switchboard: 800 A", "Early power", "2027-01-04", "2026-06-08", 38, false, null],
    ]);
    expect(timeline!.statusDate).toBe("2026-05-01");
    // One row per type and stage: the early board orders first, the fit-out board later.
    expect(rows!.rows.map((r) => r.display)).toEqual([
      expect.objectContaining({ family: "Switchboard", construction_stage_name: "Early power", stage_need_by: "2027-01-04", lead_order_by: "2026-06-08", "own.lead_time_weeks": "30.00", "own.lead_time_source": "Quote Q-200", count: "1 ea" }),
      expect.objectContaining({ family: "Switchboard", construction_stage_name: "Fit-out", stage_need_by: "2027-03-01", lead_order_by: "2026-08-03", count: "1 ea" }),
    ]);
  });

  it("needs a threshold and a real status date", async () => {
    await expect(run((ctx) => {
      placeStaged(ctx);
      schedule.longLeadTimeline(ctx, {} as never);
    })).rejects.toThrow(/give longLeadOver: \{ weeks \}/);
    await expect(run((ctx) => {
      placeStaged(ctx);
      schedule.longLeadTimeline(ctx, { longLeadOver: { weeks: 12 }, on: "next week" });
    })).rejects.toThrow(/on must be a date written YYYY-MM-DD/);
    await expect(run((ctx) => {
      documents.longLeadTimelineSchedule(ctx, { longLeadOver: { weeks: -1 } });
    })).rejects.toThrow(/0 or more/);
  });

  it("refuses to read without the stages", async () => {
    await expect(run((ctx) => {
      schedule.longLeadTimeline(ctx, { longLeadOver: { weeks: 12 } });
    }, { kinds: ["part", "part_type", "submittal"] })).rejects.toThrow(/add "construction_stage" to reads\.kinds/);
  });

  it("is in the reference and the declarations", () => {
    const decl = kitDeclarations();
    expect(decl).toContain("longLeadTimeline(ctx: ScriptContext, options: LongLeadTimelineReadOptions): LongLeadTimeline");
    expect(decl).toContain("export interface LongLeadTimelineRow");
    const hits = searchReference("long lead order by stage").map((h) => h.name);
    expect(hits).toEqual(expect.arrayContaining(["schedule.longLeadTimeline"]));
  });

  it("keeps fractional quotes visible and allows enough calendar days", async () => {
    let timeline: LongLeadTimeline | undefined;
    let rows: ReturnType<typeof documents.scheduleRows> | undefined;
    await run((ctx) => {
      placeStaged(ctx);
      parts.setLeadTime(ctx, "t.board", { weeks: 12.2, source: "Revised quote" });
      const options = { longLeadOver: { weeks: 12 } };
      timeline = schedule.longLeadTimeline(ctx, options);
      rows = documents.scheduleRows(ctx, documents.longLeadTimelineSchedule(ctx, options));
    });
    // 12.2 weeks = 85.4 days. Ordering 85 days before the stage is too late.
    expect(timeline!.rows[0]?.orderBy).toBe("2026-10-10");
    expect(rows!.rows[0]?.display).toMatchObject({ "own.lead_time_weeks": "12.20", lead_order_by: "2026-10-10" });
  });

  it("rejects unknown nested threshold options before reading or creating a view", async () => {
    const options = { longLeadOver: { weeks: 12, days: 4 } };
    await expect(run((ctx) => { schedule.longLeadTimeline(ctx, options); })).rejects.toThrow(/days/);
    await expect(run((ctx) => { documents.longLeadTimelineSchedule(ctx, options); })).rejects.toThrow(/days/);
  });

  it("runs the worked example with its declared slice and checks the committed dates", async () => {
    const empty = { ...baseModel(), elements: {} };
    const output = await runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], FEATURES), values: {}, scriptHash: "timeline-example" });
    if (output.kind !== "edits") throw new Error("Expected a long-lead schedule and its equipment");
    expect(output.report?.find((entry) => entry.label === "Long-lead timeline")?.value).toEqual([
      expect.objectContaining({ stage: "Example early power", needBy: "2027-01-04", orderBy: "2026-06-08", daysToOrder: 38, late: false }),
    ]);
    const committed = output.batches.reduce<ModelState>((head, batch) => commit(head, batch), empty);
    const rows = longLeadTimeline(committed.elements, { longLeadOverWeeks: 12 }).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.partIds).toHaveLength(3);
    expect(rows[0]?.orderBy).toBe("2026-06-08");
  });

  it("reads staged runs, per-size products and allowance selection states through the kit and runs the worked example", async () => {
    const empty = { ...baseModel(), elements: {} };
    const output = await runScript(runsExample, { slice: sliceModel(empty, runsExample.manifest.reads, [], FEATURES), values: {}, scriptHash: "timeline-runs-example" });
    if (output.kind !== "edits") throw new Error("Expected a long-lead timeline with runs and allowance items");
    const report = output.report?.find((entry) => entry.label === "Long-lead timeline (parts & runs)")?.value as Array<Record<string, unknown>>;
    expect(report).toEqual([
      expect.objectContaining({ kind: "run", label: 'Main busway (8"x5")', selectionState: "selected", product: "Example Busway Co XB-4000", quantity: 12, unit: "m", orderBy: "2026-05-11", late: true }),
      expect.objectContaining({ kind: "part", label: "Switchboard: 2500 A, allowance", selectionState: "allowance", product: "Allowance, not selected", quantity: 1, unit: "ea", orderBy: "2026-06-22", late: false }),
      expect.objectContaining({ kind: "run", label: 'Main busway (10"x5")', selectionState: "allowance", product: "Allowance, not selected", quantity: 8, unit: "m", orderBy: "2026-08-03", late: false }),
    ]);

    // Refuses longLeadTimeline with runs when run_segment or mep_system is missing from reads.kinds.
    await expect(run((ctx) => {
      schedule.longLeadTimeline(ctx, { longLeadOver: { weeks: 12 }, runs: {} });
    }, { kinds: ["part", "part_type", "submittal", "construction_stage"] })).rejects.toThrow(/add "run_segment", "mep_system" to reads\.kinds/);

    // Refuses marking a part type with a manufacturer as an allowance through parts.setProductSelection.
    await expect(run((ctx) => {
      placeStaged(ctx);
      parts.setProductSelection(ctx, "t.board", { state: "allowance" });
    })).rejects.toThrow(/parts\.setProductSelection:.*no selected manufacturer/);

    // Refuses marking a run system with a manufacturer as an allowance through routes.setSystemProduct.
    await expect(run((ctx) => {
      ctx.edit({
        type: "route_run", idPrefix: "bus", levelId: "L1", domain: "profile", elevationMm: 3000,
        system: { id: "sys-bus", kind: "electrical.busway_path", name: "Busway A" },
        size: { shape: "rect", width: 203.2, height: 127 },
        points: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }],
      });
      routes.setSystemProduct(ctx, "sys-bus", { manufacturer: "Example Busway Co" });
      routes.setSystemProduct(ctx, "sys-bus", { selectionState: "allowance" });
    })).rejects.toThrow(/routes\.setSystemProduct: Busway A:.*no selected manufacturer/);
  });
});
