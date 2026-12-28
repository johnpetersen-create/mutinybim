// SPDX-License-Identifier: Apache-2.0
/**
 * Measured energy against predicted, month by month: one small office unit,
 * a named EnergyPlus run's monthly results, and a year of utility bills.
 *
 * `thermal.compareMeasured` lines each meter up against the prediction per
 * fuel: predicted, measured, difference and percent for each month in kWh
 * (therms and GJ are converted), and the totals of the months both sides
 * have. Every reading carries its source: a bill page, or an export file and
 * its sha384 digest. The run and the bills here are made up and labelled as
 * synthetic.
 *
 * April's electricity bill is missing, so April is skipped and named, never
 * read as zero. The run used typical-year weather and the bills are from
 * 2026, so the report flags the weather mismatch. Nothing is adjusted for
 * weather and nothing is written to the model.
 *
 * `documents.placeMeasuredEnergy` puts the electricity meter on a sheet as a
 * live block against the model's own analytical estimate, drawn from the
 * model each time the sheet is.
 *
 * Run it: `npm run example -- measured-energy`.
 */
import { building, defineScript, documents, thermal, units, type MeasuredSeries, type PredictedRun } from "@permitzip/bim-script";

const { mm } = units;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: mm(250000 + x), y: mm(260000 + y) });

/** A synthetic run's monthly results, as read from its meter output. */
const run: PredictedRun = {
  run: "eplus-run-2026-08 (synthetic)",
  weatherFile: "USA_NY_New.York-JFK.TMY3.epw",
  weatherYear: "typical",
  fuels: [
    { fuel: "electricity", unit: "kWh", months: [1180, 1050, 1100, 1060, 1190, 1420, 1610, 1580, 1300, 1120, 1090, 1170] },
    { fuel: "natural_gas", unit: "therm", months: [96, 82, 61, 30, 12, 6, 5, 5, 9, 28, 58, 90] },
  ],
};

const BILL_DIGEST = `sha384:${"3c".repeat(48)}`;
const months = (values: readonly (number | null)[]) => Object.fromEntries(values.map((v, i) => [`2026-${String(i + 1).padStart(2, "0")}`, v]));

/** A synthetic year of bills. April's electricity bill is missing. */
const measured: MeasuredSeries[] = [
  {
    meter: "EM-1 (synthetic)",
    fuel: "electricity",
    unit: "kWh",
    source: { ref: "utility-export-2026.csv (synthetic)", digest: BILL_DIGEST },
    months: { ...months([1250, 1120, 1160, null, 1240, 1530, 1780, 1700, 1390, 1180, 1150, 1260]), "2026-02": { value: 1120, source: "bill-2026-02.pdf#p2 (synthetic)" } },
  },
  {
    meter: "GM-1 (synthetic)",
    fuel: "natural_gas",
    unit: "therm",
    source: "gas-bills-2026.pdf (synthetic)",
    months: months([104, 90, 66, 35, 14, 6, 5, 5, 10, 31, 63, 99]),
  },
];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Compare a synthetic year of utility bills with a synthetic energy run, month by month, and put the electricity meter on a sheet against the model's own estimate." });
    // Only seed an unlocated model.
    const site = building.siteLocation(ctx);
    if (!site.climate && !site.location) building.setSiteLocation(ctx, { climate: { climateZone: "4A" } });
    const level = building.level(ctx, { name: "Measured energy level", elevation: mm(0) });
    const outline = [at(0, 0), at(9000, 0), at(9000, 7000), at(0, 7000)];
    const walls = building.walls(ctx, { level, points: outline, closed: true, thickness: mm(278), height: mm(3000), values: { "material.layer_set": "architecture.ext_wall_stucco_r20", "architecture.is_external": true } });
    building.roof(ctx, { level, form: "flat", baseOffset: mm(3000), points: outline, values: { "material.layer_set": "architecture.roof_standing_seam_r30" } });
    for (const along of [1500, 4500, 7500]) building.window(ctx, { wall: walls.element(1), along: mm(along), width: mm(1800), height: mm(1500), sill: mm(900) });
    building.spaceInWalls(ctx, { level, inside: at(4500, 3500), number: "101", name: "Office" });

    const cmp = thermal.compareMeasured(ctx, { predicted: run, measured });
    const kwh = (v: number) => Math.round(v);
    ctx.report("Measured against predicted", {
      measuredYear: cmp.measuredYear,
      weatherMismatch: cmp.weatherMismatch?.reason ?? null,
      annual: cmp.annual.map((a) => ({ fuel: a.fuel, predictedKwh: kwh(a.predictedKwh), measuredKwh: kwh(a.measuredKwh), percent: a.percent, monthsCompared: a.monthsCompared })),
      skipped: cmp.skippedMonths.map((s) => `${s.month} ${s.fuel} ${s.meter ?? ""}: ${s.reason}`.replace(/\s+:/, ":")),
      january: cmp.months.filter((m) => m.month === "2026-01").map((m) => ({ fuel: m.fuel, predictedKwh: kwh(m.predictedKwh), measuredKwh: kwh(m.measuredKwh), percent: m.percent, source: m.sources[0]?.ref })),
    });

    const sheet = documents.sheet(ctx, { number: "M-297", name: "Measured against predicted energy" });
    const [electricity] = measured;
    if (electricity) documents.placeMeasuredEnergy(ctx, sheet, { measured: electricity, at: { x: mm(40), y: mm(30) } });
    const elec = cmp.annual.find((a) => a.fuel === "electricity");
    ctx.label(`Electricity ${elec?.percent ?? "—"}% over ${elec?.monthsCompared ?? 0} months; ${cmp.skippedMonths.length} month skipped; weather ${cmp.weatherMismatch ? "differs" : "matches"}`);
  },
});
