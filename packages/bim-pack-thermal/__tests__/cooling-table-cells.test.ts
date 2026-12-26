// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Tables the way makers print them: blank where the wet bulb would pass the
 * dry bulb, reheat at one dry bulb with a correction, a few cells missing, a
 * row or column that can't be right. Every number is made up.
 */
import {
  buildCoolingCapacityTables, coolingCapacityAt, coolingCapacityCurveKey, coolingModeTables, coolingTableCells, coolingTableCoverage, coolingTableNotes, fitCoolingStage, readCoolingCapacityTables,
  type CoilFitStage, type CoolingCapacityRow, type CoolingCapacityTableSpec, type CoolingModeTable, type CoolingModeTableSpec,
} from "../src";
import { partTypeWith, tablesOf } from "./synthetic-unit-table";

const FLOWS = [1500, 2000, 2500];
const WET = [61, 66, 71, 77];
const DRY = [75, 80, 86];
const OUT = [80, 95, 110];
/** Straight lines on every axis, so an extrapolated value can be worked out by hand. */
const total = (cfm: number, wb: number, od: number): number => 60_000 + 6 * (cfm - 2000) + 700 * (wb - 66) - 300 * (od - 95);
const sensible = (cfm: number, wb: number, db: number, od: number): number => 40_000 + 5 * (cfm - 2000) - 1_500 * (wb - 66) + 1_600 * (db - 80) - 100 * (od - 95);
const row = (airflowCfm: number, ewbF: number, edbF: number, odbF: number): CoolingCapacityRow => {
  const t = total(airflowCfm, ewbF, odbF);
  return { airflowCfm, ewbF, edbF, odbF, totalBtuh: t, sensibleBtuh: Math.min(t, sensible(airflowCfm, ewbF, edbF, odbF)) };
};
const grid = (dry = DRY, wet = WET): CoolingCapacityRow[] => FLOWS.flatMap((f) => wet.flatMap((w) => dry.flatMap((d) => (w > d ? [] : OUT.map((o) => row(f, w, d, o))))));
/** Reheat at one dry bulb: the coil puts 30,000 Btu/h back. */
const REHEAT = grid([80]).map((r) => ({ ...r, totalBtuh: r.totalBtuh - 30_000, sensibleBtuh: r.sensibleBtuh - 30_000 }));
const BYPASS = { 1500: 0.05, 2000: 0.08, 2500: 0.12 };

const unit = (table: CoolingModeTableSpec, reheat?: CoolingModeTableSpec): CoolingCapacityTableSpec => ({
  basis: "gross", source: "Made-up table", stages: [{ airflowCfm: 2000, rows: table.rows, ...(table.extrapolateMissing ? { extrapolateMissing: true } : {}), ...(reheat ? { hotGasReheat: reheat } : {}) }],
});
const issues = (spec: CoolingCapacityTableSpec): string => buildCoolingCapacityTables(spec).issues.join("\n");
const table = (spec: CoolingCapacityTableSpec, mode: "cooling" | "hot_gas_reheat" = "cooling"): CoolingModeTable => coolingModeTables(tablesOf(spec)).find((t) => t.mode === mode)!;
const at = (airflowCfm: number, ewbF: number, edbF: number, odbF: number) => ({ airflowCfm, ewbF, edbF, odbF });

describe("cells the maker leaves blank", () => {
  it("loads a grid with no value where the wet bulb is above the dry bulb, and says they are filled", () => {
    const t = table(unit({ rows: grid() }));
    expect(coolingTableCoverage(t)).toMatchObject({ published: 99, impossible: 9, corrected: 0, extrapolated: [], repeatedAirflows: [] });
    expect(coolingTableNotes(t)).toEqual(["cooling stage 1: 9 cells would have a wet bulb above the dry bulb, which can't happen. They are filled only because EnergyPlus needs a full grid"]);
    // A real condition near saturation, between published cells and a filled one, stays on the line.
    const near = coolingCapacityAt(t, at(2000, 74, 76, 95));
    expect(near).toMatchObject({ ok: true, reads: ["impossible"] });
    expect(near.ok && near.grossTotalBtuh).toBeCloseTo(total(2000, 74, 95), 6);
    expect(near.ok && near.grossSensibleBtuh).toBeCloseTo(sensible(2000, 74, 76, 95), 6);
    expect(coolingCapacityAt(t, at(2000, 66, 80, 95))).not.toHaveProperty("reads");
  });

  it("does not count filled cells in the EnergyPlus fit's error", () => {
    expect((fitCoolingStage(table(unit({ rows: grid() }))) as CoilFitStage).residual.points).toBe(99);
  });

  it("still refuses a row stated at an impossible condition", () => {
    expect(issues(unit({ rows: [...grid(), row(2000, 77, 75, 95)] }))).toMatch(/entering wet bulb \(77 °F\) is above dry bulb \(75 °F\)/);
  });

  it("leaves a fully published table exactly as it was, with nothing to report", () => {
    const built = buildCoolingCapacityTables(unit({ rows: grid([80, 86]) }));
    expect(Object.keys(built.curves)).toEqual(["cooling_total_capacity_stage_1", "cooling_sensible_capacity_stage_1"]);
    const t = table(unit({ rows: grid([80, 86]) }));
    expect(t).not.toHaveProperty("cells");
    expect(coolingTableNotes(t)).toEqual([]);
  });
});

describe("blank cells that can exist", () => {
  const gone = (r: CoolingCapacityRow) => r.ewbF === 77 && r.edbF === 86 && r.odbF === 110;
  const rows = grid().filter((r) => !gone(r));

  it("are refused and named, without counting the impossible ones", () => {
    expect(issues(unit({ rows }))).toMatch(/missing 3 of 99 combinations \(1500 cfm, 77 °F wb, 86 °F db, 110 °F outdoors; .*set extrapolateMissing/);
  });

  it("are worked out when the author asks, stored as estimates and reported by condition", () => {
    const spec = unit({ rows, extrapolateMissing: true });
    const t = table(spec);
    const coverage = coolingTableCoverage(t);
    expect(coverage).toMatchObject({ published: 96, impossible: 9, extrapolated: FLOWS.map((f) => at(f, 77, 86, 110)) });
    expect(coolingTableNotes(t)[0]).toBe("cooling stage 1: 3 cells of 99 are estimates, extrapolated from the published ones and not the maker's: 1500 cfm, 77 °F wb, 86 °F db, 110 °F outdoors; 2000 cfm, 77 °F wb, 86 °F db, 110 °F outdoors; 2500 cfm, 77 °F wb, 86 °F db, 110 °F outdoors");
    const got = coolingCapacityAt(t, at(2000, 77, 86, 110));
    expect(got).toMatchObject({ ok: true, reads: ["extrapolated"] });
    expect(got.ok && [got.grossTotalBtuh, got.grossSensibleBtuh].map(Math.round)).toEqual([total(2000, 77, 110), sensible(2000, 77, 86, 110)]);
    expect((fitCoolingStage(t) as CoilFitStage).residual.points).toBe(96);
    // The mark is on the part type, so it is still there in a model saved and read later.
    expect(buildCoolingCapacityTables(spec).curves[coolingCapacityCurveKey(1, "extrapolated_cells")]).toMatchObject({ dependentVar: "extrapolated" });
  });

  it("are not extrapolated from other estimates, or when most of the table is blank", () => {
    const corner = [row(1500, 61, 75, 80), row(2000, 66, 80, 95)];
    expect(issues(unit({ rows: corner, extrapolateMissing: true }))).toMatch(/missing 14 of 16 combinations .*more than it publishes/);
    const alone = [row(1500, 61, 80, 80), row(2000, 61, 80, 80), row(1500, 66, 80, 80)];
    expect(issues(unit({ rows: alone, extrapolateMissing: true }))).toMatch(/2000 cfm, 66 °F wb, 80 °F db, 80 °F outdoors can't be extrapolated: no two published cells are in line with it/);
  });

  it("refuses a damaged record of which cells are estimates", () => {
    const built = buildCoolingCapacityTables(unit({ rows, extrapolateMissing: true }));
    const key = coolingCapacityCurveKey(1, "extrapolated_cells");
    const mask = built.curves[key];
    if (mask?.kind !== "table_lookup_nd") throw new Error("no mask");
    const read = readCoolingCapacityTables({ def: partTypeWith({ ...built.curves, [key]: { ...mask, values: mask.values.map((v) => v * 2) } }, built.stageAirflowCfm) });
    expect(read.tables).toBeNull();
    expect(read.issues.join()).toMatch(/which cells are estimates/);
  });
});

describe("a reheat table printed at one dry bulb", () => {
  const spec = unit({ rows: grid() }, { rows: REHEAT, dryBulbCorrection: { tableDryBulbF: 80, bypassFactors: BYPASS } });

  it("stores what is printed and carries it to the other dry bulbs by the maker's rule", () => {
    const built = buildCoolingCapacityTables(spec);
    const stored = built.curves[coolingCapacityCurveKey(1, "total_capacity", "hot_gas_reheat")];
    expect(stored?.kind === "table_lookup_nd" && stored.axes[2]!.values).toEqual([80]);
    const t = table(spec, "hot_gas_reheat");
    const printed = coolingCapacityAt(t, at(2000, 66, 80, 95));
    expect(printed).toEqual({ ok: true, grossTotalBtuh: 30_000, grossSensibleBtuh: 10_000, grossLatentBtuh: 20_000, compressorKw: null });
    // 10,000 − 1.08 × 2,000 × (1 − 0.08) × 5 = 64 Btu/h, by hand.
    const cooler = coolingCapacityAt(t, at(2000, 66, 75, 95));
    expect(cooler).toMatchObject({ ok: true, grossTotalBtuh: 30_000, reads: ["makers_correction"] });
    expect(cooler.ok && cooler.grossSensibleBtuh).toBeCloseTo(64, 6);
    expect(coolingTableCoverage(t)).toMatchObject({ published: 36, corrected: 63, impossible: 9, correction: { tableDryBulbF: 80, bypassFactors: [{ airflowCfm: 1500, factor: 0.05 }, { airflowCfm: 2000, factor: 0.08 }, { airflowCfm: 2500, factor: 0.12 }] } });
    expect(coolingTableNotes(t)[0]).toContain("published at 80 °F entering dry bulb only. 63 cells at other dry bulbs follow the maker's correction, sensible changing by 1.08 (sea level)");
  });

  it("loads rows that heat the air while they dry it, and carries them on below zero", () => {
    // Another 25,000 Btu/h back from the reheat coil: many rows heat the air, and total is still above zero.
    const heating = REHEAT.map((r) => ({ ...r, sensibleBtuh: r.sensibleBtuh - 25_000 }));
    const warm = unit({ rows: grid() }, { rows: heating, dryBulbCorrection: { tableDryBulbF: 80, bypassFactors: BYPASS } });
    const stored = buildCoolingCapacityTables(warm).curves[coolingCapacityCurveKey(1, "sensible_capacity", "hot_gas_reheat")];
    expect(stored?.kind === "table_lookup_nd" && stored.values).toEqual(heating.map((r) => r.sensibleBtuh));
    expect(heating.filter((r) => r.sensibleBtuh < 0).length).toBeGreaterThan(10);
    const t = table(warm, "hot_gas_reheat");
    const at80 = coolingCapacityAt(t, at(2000, 66, 80, 95));
    expect(at80.ok && at80.grossSensibleBtuh).toBe(-15_000);
    // −15,000 ∓ 1.08 × 2,000 × (1 − 0.08) × 5 or 6 Btu/h, by hand.
    const [cooler, warmer] = [75, 86].map((db) => coolingCapacityAt(t, at(2000, 66, db, 95)));
    expect(cooler!.ok && cooler!.grossSensibleBtuh).toBeCloseTo(-15_000 - 9_936, 6);
    expect(cooler!.ok && cooler!.grossLatentBtuh).toBeCloseTo(30_000 + 24_936, 6);
    expect(warmer!.ok && warmer!.grossSensibleBtuh).toBeCloseTo(-15_000 + 11_923.2, 6);
    // EnergyPlus holds them at zero sensible: how many points, and the most heating left out at one.
    const f = fitCoolingStage(t) as CoilFitStage;
    const corrected = coolingModeTables(tablesOf(warm)).find((x) => x.mode === "hot_gas_reheat")!;
    const real = corrected.sensible.values.filter((_, i) => corrected.cells!.origins[i] !== "impossible");
    expect(f.pointsBelowZeroSensible).toBe(real.filter((v) => v < 0).length);
    expect(f.mostHeatingLeftOut?.btuh).toBe(Math.round(-Math.min(...real)));
    const most = coolingCapacityAt(t, f.mostHeatingLeftOut!.at);
    expect(most.ok && Math.round(-most.grossSensibleBtuh)).toBe(f.mostHeatingLeftOut!.btuh);
  });

  it("estimates a row left out because its sensible is above total, below zero too, and lists it by condition", () => {
    const bad = (r: CoolingCapacityRow) => r.airflowCfm === 2500 && r.ewbF === 77 && r.odbF === 80;
    const heating = REHEAT.map((r) => ({ ...r, sensibleBtuh: r.sensibleBtuh - 25_000 }));
    const spec2 = unit({ rows: grid() }, { rows: heating.filter((r) => !bad(r)), extrapolateMissing: true, dryBulbCorrection: { tableDryBulbF: 80, bypassFactors: BYPASS } });
    const t = table(spec2, "hot_gas_reheat");
    const left = heating.find(bad)!;
    const got = coolingCapacityAt(t, at(2500, 77, 80, 80));
    expect(got).toMatchObject({ ok: true, reads: ["extrapolated"] });
    expect(got.ok && got.grossSensibleBtuh).toBeCloseTo(left.sensibleBtuh, 6);
    expect(left.sensibleBtuh).toBeLessThan(0);
    // The estimate and what the correction carries it to stay estimates.
    expect(coolingTableCoverage(t).extrapolated).toEqual([at(2500, 77, 80, 80), at(2500, 77, 86, 80)]);
    expect(coolingTableNotes(t)[0]).toBe("cooling stage 1, hot gas reheat: 2 cells of 99 are estimates, extrapolated from the published ones and not the maker's: 2500 cfm, 77 °F wb, 80 °F db, 80 °F outdoors; 2500 cfm, 77 °F wb, 86 °F db, 80 °F outdoors");
  });

  it("holds sensible at total", () => {
    const dry = REHEAT.map((r) => ({ ...r, sensibleBtuh: r.totalBtuh - 1_000 }));
    const t = table(unit({ rows: grid() }, { rows: dry, dryBulbCorrection: { tableDryBulbF: 80, bypassFactors: BYPASS } }), "hot_gas_reheat");
    expect(coolingTableCoverage(t).heldAtTotal).toBe(36);
    const got = coolingCapacityAt(t, at(2000, 66, 86, 95));
    expect(got.ok && got.grossLatentBtuh).toBe(0);
    // Between two dry bulbs the correction comes first and the limit last. At 81 °F: 29,000 + 1.08 × 2,000 × 0.92 × 1 is past 30,000, so there is no latent.
    expect(coolingCapacityAt(t, at(2000, 66, 81, 95))).toMatchObject({ ok: true, grossTotalBtuh: 30_000, grossSensibleBtuh: 30_000, grossLatentBtuh: 0 });
    // At 80.3 °F it is not there yet: 29,000 + 596.16.
    const below = coolingCapacityAt(t, at(2000, 66, 80.3, 95));
    expect(below.ok && below.grossSensibleBtuh).toBeCloseTo(29_596.16, 6);
    // The sheet's cells and the points EnergyPlus's curves are fitted to stay at or below total. Fitted to sensible past total, this error would differ.
    for (const cell of coolingTableCells(t)) expect(cell.sensibleBtuh).toBeLessThanOrEqual(cell.totalBtuh);
    expect((fitCoolingStage(t) as CoilFitStage).residual.sensibleMaxPct).toBe(10.49);
  });

  it("refuses a wet bulb above the dry bulb, though the grid has a filled cell there", () => {
    for (const mode of ["cooling", "hot_gas_reheat"] as const) {
      expect(coolingCapacityAt(table(spec, mode), at(2000, 77, 75, 95))).toMatchObject({ ok: false, reason: expect.stringContaining("entering wet bulb 77 °F is above entering dry bulb 75 °F, which can't happen") });
    }
    expect(coolingCapacityAt(table(spec), at(2000, 74.2, 74, 95)).ok).toBe(false);
    // Saturated air, with the last digits rounded.
    expect(coolingCapacityAt(table(spec), at(2000, 75.02, 75, 95)).ok).toBe(true);
  });

  it("without the correction stays at its own dry bulb and refuses the others", () => {
    const t = table(unit({ rows: grid() }, { rows: REHEAT }), "hot_gas_reheat");
    expect(t).not.toHaveProperty("cells");
    expect(coolingCapacityAt(t, at(2000, 66, 75, 95))).toMatchObject({ ok: false, reason: expect.stringContaining("entering dry bulb 75 °F is outside the published 80 °F") });
  });

  it("needs its dry bulb to match the rows, and a bypass factor at every airflow", () => {
    const wrong = (dryBulbCorrection: CoolingModeTableSpec["dryBulbCorrection"], rows = REHEAT) => issues(unit({ rows: grid() }, { rows, dryBulbCorrection: dryBulbCorrection! }));
    expect(wrong({ tableDryBulbF: 75, bypassFactors: BYPASS })).toMatch(/hot gas reheat: dryBulbCorrection is for a table printed at one dry bulb, 75 °F, and the rows are at 80 °F/);
    expect(wrong({ tableDryBulbF: 80, bypassFactors: { 1500: 0.05, 2500: 1.2 } })).toMatch(/at every airflow \(missing at 2000, 2500 cfm\)/);
    expect(wrong({ tableDryBulbF: 80, bypassFactors: BYPASS }, grid())).toMatch(/the rows are at 75, 80, 86 °F/);
  });
});

describe("rows that can't be right", () => {
  it("refuses a reheat row whose total is zero or less", () => {
    const rows = REHEAT.map((r, i) => (i === 4 ? { ...r, totalBtuh: 0, sensibleBtuh: -500 } : r));
    expect(issues(unit({ rows: grid() }, { rows }))).toMatch(/hot gas reheat: row 5 needs positive airflow and capacities/);
  });

  it("refuses a reheat row that adds moisture, and names it", () => {
    const rows = REHEAT.map((r, i) => (i === 4 ? { ...r, sensibleBtuh: r.totalBtuh + 500 } : r));
    expect(issues(unit({ rows: grid() }, { rows }))).toMatch(/hot gas reheat: row 5 \(1500 cfm, 66 °F wb, 80 °F db, 95 °F outdoors\): sensible capacity .* is more than total .* would add moisture/);
  });

  it("says when two neighbouring airflows repeat and the others differ, and only then", () => {
    const repeated = grid().map((r) => (r.airflowCfm === 2000 ? { ...grid().find((x) => x.airflowCfm === 1500 && x.ewbF === r.ewbF && x.edbF === r.edbF && x.odbF === r.odbF)!, airflowCfm: 2000 } : r));
    expect(coolingTableNotes(table(unit({ rows: repeated }))).at(-1)).toBe("cooling stage 1: 1500 and 2000 cfm have the same capacity in every row, and other airflows differ. Check the source for a column given twice");
    const flat = grid().map((r) => ({ ...r, totalBtuh: total(2000, r.ewbF, r.odbF), sensibleBtuh: Math.min(total(2000, r.ewbF, r.odbF), sensible(2000, r.ewbF, r.edbF, r.odbF)) }));
    expect(coolingTableCoverage(table(unit({ rows: flat }))).repeatedAirflows).toEqual([]);
  });
});
