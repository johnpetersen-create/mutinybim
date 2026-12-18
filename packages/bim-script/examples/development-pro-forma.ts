// SPDX-License-Identifier: Apache-2.0
/**
 * A schematic development pro forma that follows the model: two buildings built
 * in two construction stages, a residential wrap round a three-level garage and a
 * smaller liner beside a two-level garage. cost.proForma reads each floor's use and
 * area, the dwelling units drawn as rooms and the stalls counted on each deck, then
 * works cost, NOI, yield on cost, value and residual land value per stage.
 *
 * The assumptions below are PLACEHOLDERS: the party's own rents, costs, cap rate,
 * vacancy and land stay in this script and are never written to the model. The
 * liner's units and stalls aren't modelled, so they come from the assumptions, and
 * the report's `sources` says so. Leave "sheet" on to print the summary on a sheet.
 *
 * npm run example -- development-pro-forma
 */
import { building, cost, defineScript, documents, schedule, units, type ProFormaInput } from "@permitzip/bim-script";

const { ft } = units;
const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
// Plan in feet, clear of anything else in the model.
const at = (x: number, y: number) => ({ x: ft(2000 + x), y: ft(2000 + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
// The massing goes in its own group, and the pro forma reads only that group, so
// floors and stalls elsewhere in the model stay out of these figures.
const MASSING = "group-pf-massing";

// PLACEHOLDER assumptions, for illustration only. Replace every figure with your own.
const assumptions = (phase2: string): ProFormaInput => ({
  currency: "USD",
  columns: "stage",
  groups: [MASSING],
  capRate: 0.055,
  vacancy: 0.05,
  opex: { shareOfIncome: 0.35 },
  softCostShare: 0.25,
  land: usd(3_000_000),
  targetProfit: { share: 0.15, of: "cost" },
  uses: {
    residential: {
      label: "Residential",
      hardCost: { amount: usd(185), per: "ft2" },
      rent: { amount: usd(2_600), per: "unit", period: "month" },
      // The liner's 9 units aren't drawn yet; the wrap's are, so the model's count wins there.
      units: { [phase2]: 9 },
    },
    parking_garage: {
      label: "Structured parking",
      hardCost: { amount: usd(22_000), per: "stall" },
      rent: { amount: usd(90), per: "stall", period: "month" },
      stalls: { [phase2]: 56 },
      vacancy: 0.1,
    },
  },
  // Floors with these uses are left out without a warning.
  ignore: ["struct.roof_ordinary"],
});

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    sheet: { type: "boolean", label: "Print the summary on a sheet", default: true },
  },
  run(ctx, { sheet }) {
    ctx.label("Schematic pro forma for a two-building, two-stage massing");
    ctx.note({ publicNote: "Draw a sample residential wrap and liner with their garages, and print a schematic pro forma worked from placeholder assumptions." });
    // Use the model's Level 1 to 3 where they exist; make them 10 ft apart where they don't.
    const levels = [0, 1, 2].map((i) => {
      const name = `Level ${i + 1}`;
      const found = ctx.model.levels().find((l) => l.kind === "level" && l.name === name);
      return found ? found.id : building.level(ctx, { name, elevation: ft(i * 10) });
    });
    const floor = (level: string, points: ReturnType<typeof rect>, occupancy: string, bldg: string, extra: Record<string, number> = {}, holes?: ReturnType<typeof rect>[]) =>
      building.floor(ctx, { level, points, thickness: units.in(10), occupancy, values: { "development.building": bldg, ...extra }, ...(holes ? { holes } : {}) });

    // Building 1, the wrap: a 120 x 60 ft garage core (40 stalls a deck) ringed by 30 ft deep apartments, three levels.
    const wrap: string[] = [];
    const core = rect(30, 30, 150, 90);
    for (const level of levels) {
      wrap.push(floor(level, core, "parking_garage", "Building 1", { "development.parking_stalls": 40 }));
      wrap.push(floor(level, rect(0, 0, 180, 120), "residential", "Building 1", {}, [core]));
      // Sixteen 30 x 30 ft units tile the ring: six along each long side, two at each end.
      const cells = [
        ...[0, 1, 2, 3, 4, 5].flatMap((i) => [[i * 30, 0], [i * 30, 90]]),
        [0, 30], [0, 60], [150, 30], [150, 60],
      ];
      const rooms = cells.map(([x, y], i) => building.room(ctx, { level, number: `${levels.indexOf(level) + 1}${String(i + 1).padStart(2, "0")}`, name: "Unit", outline: rect(x!, y!, x! + 30, y! + 30) }));
      ctx.edit({ type: "set_element_values", elementIds: rooms.filter((_, i) => i % 4 !== 0), values: { "development.unit_type": "1BR", "development.building": "Building 1" } });
      ctx.edit({ type: "set_element_values", elementIds: rooms.filter((_, i) => i % 4 === 0), values: { "development.unit_type": "2BR", "development.building": "Building 1" } });
      wrap.push(...rooms);
    }
    // Building 2, the liner: a 90 x 60 ft garage on two levels and a 90 x 30 ft residential bar on three. Not yet unitized.
    const liner: string[] = [];
    levels.forEach((level, i) => {
      if (i < 2) liner.push(floor(level, rect(220, 0, 310, 60), "parking_garage", "Building 2"));
      liner.push(floor(level, rect(220, 60, 310, 90), "residential", "Building 2"));
    });
    // A roof over the wrap: its use has no assumptions, so it's listed under ignore.
    const roof = floor(levels[2]!, rect(0, 0, 180, 120), "struct.roof_ordinary", "Building 1");
    if (!ctx.model.find(MASSING)) ctx.edit({ type: "create_group", groupId: MASSING, name: "Pro forma massing" });
    ctx.edit({ type: "assign_elements_to_group", groupId: MASSING, ids: [...wrap, ...liner, roof] });

    schedule.addStage(ctx, { id: "stage-pf-phase-1", name: "Phase 1 — Wrap and garage", elementIds: wrap });
    const phase2 = schedule.addStage(ctx, { id: "stage-pf-phase-2", name: "Phase 2 — Liner and garage", elementIds: liner });

    // One column per stage. Edit the massing and run it again: the figures follow the model.
    const report = cost.proForma(ctx, assumptions(phase2));
    ctx.report("Pro forma by stage", report.columns.map((c) => ({
      stage: c.label,
      gsf_sf: Math.round(units.in_(c.gsf, "ft2")),
      units: c.units,
      stalls: c.stalls,
      tdc: c.totalDevelopmentCost,
      noi: c.noi,
      yield_on_cost: c.yieldOnCost,
      value: c.stabilizedValue,
      residual_land: c.residualLandValue,
    })));
    ctx.report("Where each count came from", report.sources.filter((s) => s.quantity !== "gsf").map((s) => `${s.column} ${s.use ?? ""} ${s.quantity}: ${s.source}${s.count !== undefined ? ` (${s.count})` : ""}`));
    ctx.report("Warnings", report.warnings.map((w) => w.message));

    if (sheet) {
      const sheetId = documents.sheet(ctx, { number: "G-950", name: "SCHEMATIC PRO FORMA (PLACEHOLDER ASSUMPTIONS)" });
      const row = (cells: readonly string[], bold = false) => ({ runs: [{ text: cells.join(" | "), bold }] });
      ctx.edit({
        type: "create_text_note", itemId: "note-schematic-pro-forma", ownerId: sheetId, at: { x: 25, y: 25 }, width: 360, textSize: 2.2,
        paragraphs: [
          row(["SCHEMATIC PRO FORMA BY STAGE — PLACEHOLDER ASSUMPTIONS"], true),
          row(report.table.header, true),
          ...report.table.rows.map((r) => row(r)),
          row([`Model revision ${report.basis.revision}. Areas, units and stalls from the model where drawn; rents, costs, cap rate (${(report.assumptions.capRate * 100).toFixed(2)}%), vacancy and land are the script's own and are not saved in the model. Not for underwriting.`]),
        ],
      });
    }
  },
});
