// SPDX-License-Identifier: Apache-2.0
/**
 * Measured energy against predicted, month by month (#2297):
 * 1. Save a versioned `mechanical.measured_energy` model record with
 *    `thermal.saveMeasuredSeries` (preserving every reading's source pointer
 *    and explicit `null` missing months — never zero) and read it back with
 *    `thermal.listMeasuredSeries`.
 * 2. Compare stored + inline series with `thermal.compareMeasured`, including
 *    opt-in degree-day weather normalization (`weatherNormalization` using
 *    caller-supplied monthly HDD/CDD) and per-meter / per-`mep_system`
 *    breakdowns (`byMeter`, `bySystem`, `sharedMeters`, `unlinkedMeters`).
 * 3. Place a live calculation block bound to the stored record (`recordId`)
 *    and weather normalization on sheet `M-297` with `documents.placeMeasuredEnergy`.
 *
 * All readings, degree days, and predictions here are synthetic.
 * Run it: `npm run example -- measured-energy`.
 */
import {
  building,
  defineScript,
  documents,
  thermal,
  units,
  type MeasuredSeries,
  type PredictedRun,
  type WeatherNormalizationInput,
} from "@permitzip/bim-script";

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

/** Caller-supplied monthly degree days (base 65 degF, synthetic NY-area TMY vs 2026). */
const weatherNormalization: WeatherNormalizationInput = {
  baseTemp: { value: 65, unit: "degF_day" },
  source: "NOAA NCEI JFK synthetic 2026 vs TMY3",
  target: "predicted_weather",
  predictedHdd: [1010, 880, 720, 410, 145, 18, 0, 0, 42, 285, 555, 895],
  actualHdd: [1110, 950, 770, 440, 155, 20, 0, 0, 46, 310, 600, 980],
  predictedCdd: [0, 0, 0, 10, 68, 225, 380, 345, 155, 18, 0, 0],
  actualCdd: [0, 0, 0, 12, 75, 250, 425, 380, 170, 20, 0, 0],
  fuels: {
    electricity: { mode: "cooling", baseloadFraction: 0.65, coolingFraction: 0.35 },
    natural_gas: { mode: "heating", baseloadFraction: 0.15, heatingFraction: 0.85 },
  },
};

/** Synthetic electricity bills. April's bill is missing (`null`, never zero). */
const electricitySeries: MeasuredSeries = {
  meter: "EM-1 (synthetic)",
  fuel: "electricity",
  unit: "kWh",
  source: { ref: "utility-export-2026.csv (synthetic)", digest: BILL_DIGEST },
  months: {
    ...months([1250, 1120, 1160, null, 1240, 1530, 1780, 1700, 1390, 1180, 1150, 1260]),
    "2026-02": { value: 1120, source: "bill-2026-02.pdf#p2 (synthetic)" },
  },
};

/** Synthetic natural gas bills, optionally bound to Showcase gas meter `gm-1` when present. */
const gasSeries = (hasGm1: boolean): MeasuredSeries => ({
  meter: hasGm1 ? { element: "gm-1" } : "GM-1 (synthetic)",
  fuel: "natural_gas",
  unit: "therm",
  source: "gas-bills-2026.pdf (synthetic)",
  months: months([104, 90, 66, 35, 14, 6, 5, 5, 10, 31, 63, 99]),
});

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({
      publicNote:
        "Save versioned synthetic measured-energy series, compare with opt-in degree-day weather normalization and mep_system breakdown, and place a live block bound to the stored record.",
    });
    // Only seed an unlocated model.
    const site = building.siteLocation(ctx);
    if (!site.climate && !site.location) building.setSiteLocation(ctx, { climate: { climateZone: "4A" } });
    const level = building.level(ctx, { name: "Measured energy level", elevation: mm(0) });
    const outline = [at(0, 0), at(9000, 0), at(9000, 7000), at(0, 7000)];
    const walls = building.walls(ctx, {
      level,
      points: outline,
      closed: true,
      thickness: mm(278),
      height: mm(3000),
      values: { "material.layer_set": "architecture.ext_wall_stucco_r20", "architecture.is_external": true },
    });
    building.roof(ctx, {
      level,
      form: "flat",
      baseOffset: mm(3000),
      points: outline,
      values: { "material.layer_set": "architecture.roof_standing_seam_r30" },
    });
    for (const along of [1500, 4500, 7500]) {
      building.window(ctx, { wall: walls.element(1), along: mm(along), width: mm(1800), height: mm(1500), sill: mm(900) });
    }
    building.spaceInWalls(ctx, { level, inside: at(4500, 3500), number: "101", name: "Office" });

    // 1. Save versioned measured-energy records in the model.
    const hasGm1 = ctx.model.ofKind("part").some((p) => p.id === "gm-1");
    const savedElec = thermal.saveMeasuredSeries(ctx, {
      id: "me-example-elec-2026",
      series: electricitySeries,
      note: "Initial synthetic 2026 electricity bills (April missing)",
      recordedAt: "2026-12-31",
    });
    const savedGas = thermal.saveMeasuredSeries(ctx, {
      id: "me-example-gas-2026",
      series: gasSeries(hasGm1),
      note: "Initial synthetic 2026 natural gas bills",
      recordedAt: "2026-12-31",
    });
    const stored = thermal.listMeasuredSeries(ctx);

    // 2. Compare stored records with opt-in degree-day weather normalization and mep_system breakdowns.
    const cmp = thermal.compareMeasured(ctx, {
      predicted: run,
      recordIds: [savedElec.id, savedGas.id],
      weatherNormalization,
    });
    const kwh = (v: number) => Math.round(v);
    ctx.report("Measured against predicted", {
      storedRecords: stored.map((r) => ({ id: r.id, recordVersion: r.recordVersion, year: r.year, fuel: r.series.fuel })),
      measuredYear: cmp.measuredYear,
      weatherMismatch: cmp.weatherMismatch?.reason ?? null,
      annualRaw: cmp.annual.map((a) => ({
        fuel: a.fuel,
        predictedKwh: kwh(a.predictedKwh),
        measuredKwh: kwh(a.measuredKwh),
        percent: a.percent,
        monthsCompared: a.monthsCompared,
      })),
      annualNormalized: cmp.weatherNormalization?.annual.map((a) => ({
        fuel: a.fuel,
        formula: a.formula,
        normalizedMeasuredKwh: kwh(a.normalizedMeasuredKwh),
        normalizedPercent: a.normalizedPercent,
        monthsNormalized: a.monthsNormalized,
      })),
      bySystem: cmp.bySystem.map((s) => ({
        system: s.system.name,
        fuel: s.fuel,
        measuredKwh: kwh(s.measuredKwh),
        meters: s.meters,
      })),
      unlinkedMeters: cmp.unlinkedMeters.map((u) => ({ label: u.label, fuel: u.fuel, reason: u.reason })),
      skipped: cmp.skippedMonths.map((s) => `${s.month} ${s.fuel} ${s.meter ?? ""}: ${s.reason}`.replace(/\s+:/, ":")),
    });

    // 3. Place live measured-energy block bound to the stored record + degree-day weather normalization.
    const sheet = documents.sheet(ctx, { number: "M-297", name: "Measured against predicted energy" });
    documents.placeMeasuredEnergy(ctx, sheet, {
      recordId: savedElec.id,
      weatherNormalization,
      at: { x: mm(40), y: mm(30) },
    });
    const elec = cmp.annual.find((a) => a.fuel === "electricity");
    ctx.label(
      `Electricity ${elec?.percent ?? "—"}% raw over ${elec?.monthsCompared ?? 0} months; ${cmp.skippedMonths.length} skipped; ${cmp.bySystem.length} linked system(s)`,
    );
  },
});
