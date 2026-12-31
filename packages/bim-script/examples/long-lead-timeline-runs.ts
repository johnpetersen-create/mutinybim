// SPDX-License-Identifier: Apache-2.0
/**
 * Long-lead timeline with staged runs (busway and cable tray), per-size run
 * products, and an explicit "allowance" product selection state.
 *
 * A busway system carries two sizes with distinct products (8"x5" selected,
 * 10"x5" marked as an explicit allowance with its own budgetary quote); a
 * switchboard part type is also marked as an allowance with a quoted lead
 * time. Each item is assigned to a 4D construction stage so
 * `schedule.longLeadTimeline(..., { runs })` and
 * `documents.longLeadTimelineSchedule(..., { runs })` report earliest
 * order-by dates, total lengths and counts, and keep allowance items clearly
 * distinguished from selected and generic items without fabricating vendor
 * or model numbers.
 */
import { building, defineScript, documents, equipment, parts, routes, schedule, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "submittal", "construction_stage", "run_segment", "mep_system"] },
  parameters: {},
  notes: { publicNote: "Worked example: long-lead timeline including staged busway runs with per-size products and explicit allowance selection states." },
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });

    // An allowance equipment type: no manufacturer or model is fabricated.
    const board = parts.part("Switchboard", { category: "electrical_equipment", type: "2500 A, allowance" });
    board.box({ length: units.mm(1500), width: units.mm(600), height: units.mm(2200) });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.switchboard-allowance", definition: board.build() }] });
    parts.setProductSelection(ctx, "example.switchboard-allowance", { state: "allowance" });
    parts.setLeadTime(ctx, "example.switchboard-allowance", { weeks: 28, source: "Synthetic allowance quote AQ-2285-1 (example)", basis: "rule_of_thumb" });

    const sb1 = equipment.place(ctx, { level, type: "example.switchboard-allowance", at: { x: units.mm(0), y: units.mm(0) }, mark: "SB-A1" });

    // One busway system with two nominal sizes, each carrying its own product and lead time.
    ctx.edit({
      type: "route_run", idPrefix: "example-bus-8", levelId: level, domain: "profile", elevationMm: 3150,
      system: { id: "example-busway-main", kind: "electrical.busway_path", name: "Main busway" },
      size: { shape: "rect", width: 203.2, height: 127 },
      points: [{ x: 0, y: 2_000 }, { x: 12_000, y: 2_000 }],
    });
    ctx.edit({
      type: "route_run", idPrefix: "example-bus-10", levelId: level, domain: "profile", elevationMm: 3150,
      system: { id: "example-busway-main", kind: "electrical.busway_path", name: "Main busway" },
      size: { shape: "rect", width: 254, height: 127 },
      points: [{ x: 0, y: 4_000 }, { x: 8_000, y: 4_000 }],
    });

    routes.setSystemProduct(ctx, "example-busway-main", {
      size: '8"x5"',
      manufacturer: "Example Busway Co",
      model: "XB-4000",
      cutSheet: "cut-sheet:example-xb-4000",
      leadTime: { weeks: 34, source: "Synthetic quote SQ-2285-8 (example)", basis: "selected" },
    });
    routes.setSystemProduct(ctx, "example-busway-main", {
      size: '10"x5"',
      selectionState: "allowance",
      leadTime: { weeks: 22, source: "Synthetic allowance quote AQ-2285-10 (example)", basis: "rule_of_thumb" },
    });

    schedule.addStage(ctx, {
      name: "Example early power",
      plannedStart: "2027-01-04",
      plannedFinish: "2027-02-26",
      elementIds: [sb1.id, "example-bus-8-s1", "example-bus-10-s1"],
    });

    const kinds = ["electrical.busway_path", "electrical.data_tray"];
    const timeline = schedule.longLeadTimeline(ctx, { longLeadOver: { weeks: 12 }, runs: { systemKinds: kinds }, on: "2026-06-01" });
    ctx.report(
      "Long-lead timeline (parts & runs)",
      timeline.rows.map((r) => ({
        kind: r.kind,
        label: r.label,
        selectionState: r.selectionState,
        product: r.product,
        quantity: r.quantity,
        unit: r.measure.unit,
        leadTimeWeeks: r.leadTime.weeks,
        stage: r.stage?.name ?? null,
        needBy: r.needBy,
        orderBy: r.orderBy,
        daysToOrder: r.daysToOrder,
        late: r.late,
      })),
    );

    const view = documents.longLeadTimelineSchedule(ctx, { name: "Long-lead timeline (parts & runs)", longLeadOver: { weeks: 12 }, runs: { systemKinds: kinds } });
    ctx.report("Schedule", view);
  },
});
