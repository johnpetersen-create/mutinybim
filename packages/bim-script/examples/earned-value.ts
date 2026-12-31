// SPDX-License-Identifier: Apache-2.0
/**
 * Earned value from priced installed quantity (#2291, later step 2).
 *
 * The script draws four walls in two construction stages, records two walls
 * installed by 2027-01-20 (one also inspected), builds an illustrative private
 * rate book in memory with `cost.sourceFromTable` (never stored in the model),
 * and calls `cost.earnedValue` on 2027-01-20.
 *
 * - Stage 1 ("Shell framing", 2027-01-01 to 2027-01-15) is 100% planned done by
 *   2027-01-20: one of its two 4 m walls is installed, so EV is half of PV
 *   (SPI = 0.5, negative SV).
 * - Stage 2 ("Interior partitions", 2027-01-10 to 2027-01-30) is 50% planned
 *   done on 2027-01-20: one of its two 4 m walls is installed, so EV matches
 *   PV (SPI = 1.0, SV = 0).
 *
 * A column in Stage 2 has no rate in the book, so `cost.earnedValue` lists it
 * transparently in `noRate` and marks coverage `"partial"` instead of
 * fabricating a $0 price.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- earned-value`.
 */
import { building, cost, defineScript, schedule, units } from "@permitzip/bim-script";

const { m, mm } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    on: { type: "text", label: "Valuation date (YYYY-MM-DD)", default: "2027-01-20", maxLength: 10 },
  },
  notes: { publicNote: "Worked example: earned value (BAC, PV, EV, SV, SPI) from priced installed quantities using a private in-memory rate book." },
  run(ctx, { on }) {
    const at = (x: number, y: number) => ({ x: mm(300_000 + x), y: mm(y) });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: m(0) });
    const wall = (x: number) => building.wall(ctx, { level, from: at(x, 0), to: at(x, 4000), thickness: mm(150), height: m(3) });
    const shellWalls = [wall(0), wall(3000)];
    const interiorWalls = [wall(6000), wall(9000)];
    const unpricedColumn = building.column(ctx, { level, at: at(12000, 2000), width: mm(300), depth: mm(300), height: m(3) });

    const shellStage = schedule.addStage(ctx, { name: "Shell framing", plannedStart: "2027-01-01", plannedFinish: "2027-01-15", elementIds: shellWalls });
    const interiorStage = schedule.addStage(ctx, {
      name: "Interior partitions",
      plannedStart: "2027-01-10",
      plannedFinish: "2027-01-30",
      elementIds: [...interiorWalls, unpricedColumn],
    });

    schedule.setInstallStatus(ctx, [shellWalls[0]!], { status: "installed", on: "2027-01-10", by: "Framing crew" });
    schedule.setInstallStatus(ctx, [shellWalls[0]!], { status: "inspected", on: "2027-01-12", by: "Field inspector" });
    schedule.setInstallStatus(ctx, [interiorWalls[0]!], { status: "installed", on: "2027-01-18", by: "Partitions crew" });

    // Synthetic private rate book held in memory only — never written to the model.
    const table = [
      "class,measure,per,rate,description",
      "arch.wall,qto.length,m,500.00,Illustrative wall rate ($500/m)",
    ].join("\n");
    const imported = cost.sourceFromTable(ctx, table, {
      id: "gc-synthetic-ev",
      party: { kind: "gc", id: "gc-1", label: "General Contractor (synthetic)" },
      basis: "estimate",
      currency: "USD",
      effectiveDate: on,
      visibility: { kind: "party_only" },
      target: { selector: "classId" },
      columns: { code: "class", measure: "measure", per: "per", rate: "rate", description: "description" },
    });

    const ev = cost.earnedValue(ctx, imported.source.id, "gc-1", {
      on,
      stages: [shellStage, interiorStage],
      sources: [imported.source],
    });
    const dollars = (minor: number | undefined | null) => (minor == null ? "n/a" : `$${(minor / 100).toFixed(2)}`);
    ctx.report("Earned value by stage", ev.stages.map((s) => ({
      stage: s.name,
      plannedPct: s.plannedPercent,
      bac: dollars(s.bac.minor),
      pv: dollars(s.pv?.minor),
      ev: dollars(s.ev.minor),
      sv: dollars(s.sv?.minor),
      spi: s.spi,
      coverage: s.coverage.status,
      noRateGroups: s.noRate.length,
    })));
    ctx.report("Earned value totals", {
      on: ev.on,
      bac: dollars(ev.totals.bac.minor),
      pv: dollars(ev.totals.pv?.minor),
      ev: dollars(ev.totals.ev.minor),
      sv: dollars(ev.totals.sv?.minor),
      spi: ev.totals.spi,
      coverage: ev.totals.coverage.status,
      unpricedGroups: ev.unpriced.length + ev.noRate.length,
    });
    ctx.label(`Earned value on ${on}: EV ${dollars(ev.totals.ev.minor)} vs PV ${dollars(ev.totals.pv?.minor)} (SPI ${ev.totals.spi ?? "n/a"})`);
  },
});
