// SPDX-License-Identifier: Apache-2.0

import {
  evaluatePerformanceCurve,
  paramValue,
  performanceCurveIssues,
  type LookupPerformanceCurveND,
  type ParamValue,
  type PartTypeDefinition,
  type PerformanceCurve,
} from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import {
  canExist, cellCount, cellOf, cellsOf, cellWords, correctedSensible, extrapolateMissing, fillImpossible, originsAround, possibleCount, repeatedAirflows, STANDARD_AIR_BTUH_PER_CFM_F,
  type CellCapacity, type CellOrigin, type CoolingGrid, type CoolingTableCells, type DryBulbCorrection,
} from "./cooling-table-cells";
import { BTUH_TO_W } from "./hvac-product-data";
import { known } from "./known";

/**
 * A manufacturer's expanded cooling performance table on a part type, by
 * compressor stage: total and sensible capacity at each published airflow,
 * entering wet bulb, entering dry bulb and outdoor temperature.
 *
 * The numbers are stored as the kernel's own `table_lookup_nd` curves on the
 * part type, in the published units, so a part keeps what the submittal says.
 * This module reads them, gives capacity at any condition inside the
 * published range, and fits them to an EnergyPlus `Coil:Cooling:DX`
 * (`CurveFit` speeds with `Table:Lookup` modifiers).
 *
 * Outside the published range nothing is worked out. A condition past the
 * table's edge is refused with how far out it is, and never verified. A stage's
 * airflow is one number for its whole run, and makers often print a table that
 * starts a little above the unit's own low fan speed. So an airflow within
 * `TABLE_AIRFLOW_TOLERANCE` of the table also gives the table's value at its
 * nearest airflow (`held`), for a caller that says so wherever it prints. An
 * EnergyPlus run in whole stages holds temperatures at the edge the same way,
 * minute by minute, and counts the hours.
 *
 * Blank cells: a maker prints nothing where the wet bulb would be above the
 * dry bulb, and may print a reheat table at one dry bulb with a correction to
 * others. `cooling-table-cells.ts` completes the grid EnergyPlus needs. What is
 * stored stays what was printed, and every value says where it comes from.
 *
 * Gross and net: a published net capacity has the indoor fan's heat taken
 * out of both total and sensible (AHRI 210/240, 340/360). Net tables carry
 * the fan power the publisher deducted; gross = net + fan heat.
 *
 * Dehumidification modes: a unit with a reheat coil publishes more tables,
 * one per mode. Subcooling puts liquid refrigerant through the reheat coil,
 * hot gas reheat puts discharge gas through it. Their capacities are for the
 * evaporator and reheat coil together, so sensible can be zero or negative
 * (the unit heats the air while it dries it) and latent is total less
 * sensible, as in normal cooling.
 */

export type CoolingMode = "cooling" | "subcooling" | "hot_gas_reheat";
export type DehumidificationMode = Exclude<CoolingMode, "cooling">;
export const DEHUMIDIFICATION_MODES: readonly DehumidificationMode[] = ["subcooling", "hot_gas_reheat"];
export const COOLING_MODE_LABELS: Readonly<Record<CoolingMode, string>> = { cooling: "normal cooling", subcooling: "subcooling reheat", hot_gas_reheat: "hot gas reheat" };

type TableQuantity = "total_capacity" | "sensible_capacity" | "compressor_power" | "fan_power";
/** Beside the quantities: which cells are estimates (1) and which published (0), and the maker's bypass factor by airflow. */
type TableRecord = "extrapolated_cells" | "bypass_factor";
const STORED: readonly (TableQuantity | TableRecord)[] = ["total_capacity", "sensible_capacity", "compressor_power", "fan_power", "extrapolated_cells", "bypass_factor"];

/** Curve keys on `PartTypeDefinition.curves`, by stage (1 is the lowest) and mode. */
export const coolingCapacityCurveKey = (stage: number, quantity: TableQuantity | TableRecord, mode: CoolingMode = "cooling"): string => `${mode}_${quantity}_stage_${stage}`;
/** Type parameters written with the tables. */
export const coolingStageAirflowParam = (stage: number): string => `cooling_stage_${stage}_airflow_cfm`;
export const COOLING_TABLE_SOURCE_PARAM = "cooling_capacity_source";
/** The room humidity above which the unit's controls call for a dehumidification mode, %. */
export const DEHUMIDIFICATION_SETPOINT_PARAM = "dehumidification_setpoint_rh_pct";
export const MAX_COOLING_STAGES = 4;

/** The rating point every EnergyPlus DX curve is normalised at: 80 °F db / 67 °F wb entering, 95 °F outdoors. */
export const DX_RATING_POINT = { edbF: 80, ewbF: 67, odbF: 95 } as const;

export type CoolingCapacityBasis = "gross" | "net";

/** One published point. Capacities are Btu/h; `compressorKw` is compressor plus outdoor fan, without the indoor fan. */
export interface CoolingCapacityRow {
  readonly airflowCfm: number;
  readonly ewbF: number;
  readonly edbF: number;
  readonly odbF: number;
  readonly totalBtuh: number;
  readonly sensibleBtuh: number;
  readonly compressorKw?: number;
}

/** One mode's published points at a stage. Dehumidification modes run at the stage's own airflow. */
export interface CoolingModeTableSpec {
  /** Leave out what the maker leaves blank. A wet bulb above the dry bulb can't happen and is never needed. */
  readonly rows: readonly CoolingCapacityRow[];
  /** Work out the other blank cells from the published cells in line with them. They are kept, and reported, as estimates. Without it a blank cell that can exist is refused. */
  readonly extrapolateMissing?: boolean;
  /**
   * For a table printed at one entering dry bulb: that dry bulb, and the
   * maker's bypass factor at each airflow. Other dry bulbs, those of the
   * stage's normal cooling, then follow the maker's correction: sensible
   * changes by 1.08 × cfm × (1 − bypass factor) × (dry bulb − table dry bulb),
   * never past total. Total stays the same.
   */
  readonly dryBulbCorrection?: { readonly tableDryBulbF: number; readonly bypassFactors: Readonly<Record<number, number>> };
  /** Net tables only: as on the stage, when this mode's table deducts a different fan power. */
  readonly indoorFanW?: number | Readonly<Record<number, number>>;
}

export interface CoolingCapacityStageSpec {
  /** The unit's supply airflow while this stage runs, cfm. */
  readonly airflowCfm: number;
  /** Leave out what the maker leaves blank. A wet bulb above the dry bulb can't happen and is never needed. */
  readonly rows: readonly CoolingCapacityRow[];
  /** As on a mode: work out the other blank cells and keep them as estimates. Each mode says so for itself. */
  readonly extrapolateMissing?: boolean;
  /** Net tables only: the indoor fan power the published capacity already has deducted, W, at each published airflow (or one value for all). */
  readonly indoorFanW?: number | Readonly<Record<number, number>>;
  /** Published capacity with the reheat coil fed by subcooled liquid, evaporator and reheat coil together. Omit when the unit has no such mode at this stage. */
  readonly subcooling?: CoolingModeTableSpec;
  /** Published capacity with the reheat coil fed by hot gas, evaporator and reheat coil together. Omit when the unit has no such mode at this stage. */
  readonly hotGasReheat?: CoolingModeTableSpec;
}

export interface CoolingCapacityTableSpec {
  readonly basis: CoolingCapacityBasis;
  /** Where the numbers come from: the submittal, table and date. */
  readonly source: string;
  /** Lowest stage first. */
  readonly stages: readonly CoolingCapacityStageSpec[];
}

export interface CoolingConditions {
  readonly airflowCfm: number;
  readonly ewbF: number;
  readonly edbF: number;
  readonly odbF: number;
}

/** One mode of one stage: what `coolingCapacityAt` and `fitCoolingStage` read. */
export interface CoolingModeTable {
  readonly stage: number;
  readonly mode: CoolingMode;
  readonly airflowCfm: number;
  readonly basis: CoolingCapacityBasis;
  readonly total: LookupPerformanceCurveND;
  readonly sensible: LookupPerformanceCurveND;
  readonly power?: LookupPerformanceCurveND;
  /** Fan power deducted from a net table, W, by airflow. */
  readonly fan?: PerformanceCurve;
  /** Where each cell comes from, when they are not all published. */
  readonly cells?: CoolingTableCells;
}

/** A stage in normal cooling, with the dehumidification modes published for it. */
export interface CoolingCapacityStage extends CoolingModeTable {
  readonly modes: Readonly<Partial<Record<DehumidificationMode, CoolingModeTable>>>;
}

export interface CoolingCapacityTables {
  readonly source: string;
  readonly stages: readonly CoolingCapacityStage[];
}

export interface CoolingCapacityValue {
  readonly grossTotalBtuh: number;
  readonly grossSensibleBtuh: number;
  readonly grossLatentBtuh: number;
  readonly compressorKw: number | null;
  /** The kinds of cell it is read from other than published ones. Left out when all are published. */
  readonly reads?: readonly Exclude<CellOrigin, "published">[];
}

/**
 * Gross capacity at one condition, or why the table does not give it. `held`:
 * only the airflow is outside, within `TABLE_AIRFLOW_TOLERANCE`, and this is the
 * table at its nearest airflow. It isn't published for the condition, so
 * whoever uses it says so (`airflowPastTable`) and verifies nothing with it.
 */
export type CoolingCapacityReading =
  | (CoolingCapacityValue & { readonly ok: true })
  | { readonly ok: false; readonly reason: string; readonly held?: CoolingCapacityValue };

const AXES = [
  { key: "airflowCfm", variable: "airflow", unit: "cfm", label: "airflow" },
  { key: "ewbF", variable: "entering_wet_bulb", unit: "degF", label: "entering wet bulb" },
  { key: "edbF", variable: "entering_dry_bulb", unit: "degF", label: "entering dry bulb" },
  { key: "odbF", variable: "outdoor_dry_bulb", unit: "degF", label: "outdoor temperature" },
] as const;

/** A condition as it prints: "1,090.5 cfm" or "515 L/s", "67 °F" or "19.4 °C". */
const axisText = (key: AxisKey, v: number, metric: boolean): string => `${axisNumber(key, v, metric)} ${axisUnit(key, metric)}`;
type AxisKey = (typeof AXES)[number]["key"];
const axisUnit = (key: AxisKey, metric: boolean): string => (key === "airflowCfm" ? (metric ? "L/s" : "cfm") : metric ? "°C" : "°F");
const axisNumber = (key: AxisKey, v: number, metric: boolean): string =>
  !metric ? n1(v) : key === "airflowCfm" ? Math.round(convert(v, "cfm", "L/s")).toLocaleString("en-US") : n1(convert(v, "degF", "degC"));

const ascending = (values: Iterable<number>): number[] => [...new Set(values)].sort((a, b) => a - b);
const pos = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const n1 = (v: number): string => (Math.round(v * 10) / 10).toLocaleString("en-US");

/** Curves and airflow parameters for a part type, or every reason the rows can't be a table. */
export function buildCoolingCapacityTables(
  spec: CoolingCapacityTableSpec,
): { readonly curves: Readonly<Record<string, PerformanceCurve>>; readonly stageAirflowCfm: readonly number[]; readonly issues: readonly string[] } {
  const issues: string[] = [];
  const curves: Record<string, PerformanceCurve> = {};
  if (spec.basis !== "gross" && spec.basis !== "net") issues.push('basis is "gross" or "net": say which capacity the table publishes.');
  if (typeof spec.source !== "string" || !spec.source.trim()) issues.push("source is required: the submittal, table and date the numbers come from.");
  if (spec.stages.length < 1 || spec.stages.length > MAX_COOLING_STAGES) issues.push(`give 1 to ${MAX_COOLING_STAGES} stages, lowest first (got ${spec.stages.length}).`);
  spec.stages.forEach((st, i) => {
    const stage = i + 1;
    const say = (m: string): void => void issues.push(`stage ${stage}: ${m}`);
    if (!pos(st.airflowCfm)) say("airflowCfm is the supply airflow while this stage runs, a positive number of cfm.");
    const below = spec.stages[i - 1];
    if (below && st.airflowCfm < below.airflowCfm) say("runs at less airflow than the stage below it; list stages lowest first.");
    addTable(stage, "cooling", st);
    for (const [mode, own] of [["subcooling", st.subcooling], ["hot_gas_reheat", st.hotGasReheat]] as const) {
      if (!own) continue;
      const indoorFanW = own.indoorFanW ?? st.indoorFanW;
      addTable(stage, mode, { ...own, ...(indoorFanW !== undefined ? { indoorFanW } : {}) });
      if (own.dryBulbCorrection && new Set([...st.rows.map((r) => r.edbF), own.dryBulbCorrection.tableDryBulbF]).size < 2) {
        issues.push(`stage ${stage}, ${COOLING_MODE_LABELS[mode]}: dryBulbCorrection takes its other dry bulbs from the stage's normal cooling, which has none.`);
      }
    }
  });

  function addTable(stage: number, mode: CoolingMode, st: CoolingModeTableSpec): void {
    const say = (m: string): void => void issues.push(`stage ${stage}${mode === "cooling" ? "" : `, ${COOLING_MODE_LABELS[mode]}`}: ${m}`);
    if (st.rows.length === 0) return say("has no rows.");
    const before = issues.length;
    const key = (q: TableQuantity | TableRecord): string => coolingCapacityCurveKey(stage, q, mode);
    st.rows.forEach((r, k) => {
      if (![r.airflowCfm, r.totalBtuh].every(pos) || ![r.sensibleBtuh, r.ewbF, r.edbF, r.odbF].every((v) => typeof v === "number" && Number.isFinite(v)) || (mode === "cooling" && !pos(r.sensibleBtuh))) {
        say(`row ${k + 1} needs positive airflow and capacities and finite temperatures${mode === "cooling" ? "" : " (sensible may be zero or negative in this mode)"}.`);
      } else {
        if (r.sensibleBtuh > r.totalBtuh) say(`row ${k + 1} (${cellWords(r)}): sensible capacity (${n1(r.sensibleBtuh)}) is more than total (${n1(r.totalBtuh)}), so the coil would add moisture to the air. Check it against the source. If it is printed that way, leave the row out; extrapolateMissing can then estimate it.`);
        if (r.ewbF > r.edbF) say(`row ${k + 1}: entering wet bulb (${r.ewbF} °F) is above dry bulb (${r.edbF} °F).`);
      }
      if (r.compressorKw !== undefined && !pos(r.compressorKw)) say(`row ${k + 1}: compressorKw is a positive number.`);
    });
    const withPower = st.rows.filter((r) => r.compressorKw !== undefined).length;
    if (withPower > 0 && withPower < st.rows.length) say(`compressorKw is on ${withPower} of ${st.rows.length} rows; give it on every row or none.`);
    if (issues.length > before) return;

    const listed = (key: (typeof AXES)[number]["key"]): number[] => ascending(st.rows.map((r) => r[key]));
    const grid: CoolingGrid = { airflowCfm: listed("airflowCfm"), ewbF: listed("ewbF"), edbF: listed("edbF"), odbF: listed("odbF") };
    const flows = grid.airflowCfm;
    const axes = AXES.map((a) => ({ variable: a.variable, unit: a.unit, values: [...grid[a.key]], interpolation: "linear" as const, extrapolation: "clamp" as const }));
    const cell = (c: CoolingConditions): string => `${c.airflowCfm}|${c.ewbF}|${c.edbF}|${c.odbF}`;
    const byCell = new Map<string, CoolingCapacityRow>();
    for (const r of st.rows) {
      if (byCell.has(cell(r))) say(`two rows at ${cellWords(r)}.`);
      byCell.set(cell(r), r);
    }
    // A sparse import can describe far more combinations than it supplies: count the blank cells, and visit only enough to name three.
    const possible = possibleCount(grid);
    const blank = possible - byCell.size;
    let ordered: readonly CellCapacity[] = [];
    let extrapolated: readonly number[] = [];
    if (blank > 0 && (st.extrapolateMissing !== true || blank > byCell.size)) {
      const named: string[] = [];
      for (const c of cellsOf(grid)) {
        if (canExist(c) && !byCell.has(cell(c))) named.push(cellWords(c));
        if (named.length === 3) break;
      }
      say(`the table is missing ${blank} of ${possible} combinations (${named.join("; ")}${blank > 3 ? "; …" : ""}). ${st.extrapolateMissing === true
        ? "That is more than it publishes, too many to extrapolate."
        : "Give every combination of the airflows and temperatures listed that can exist, or set extrapolateMissing to have them worked out from the published cells and marked as estimates."}`);
    } else {
      const published = [...cellsOf(grid)].map((c) => byCell.get(cell(c)));
      const filled = blank > 0 ? extrapolateMissing(grid, published, mode === "cooling") : { values: published, extrapolated: [] };
      if (typeof filled === "string") say(`${filled}`);
      else {
        ordered = fillImpossible(grid, filled.values, mode === "cooling");
        extrapolated = filled.extrapolated;
      }
    }

    const correction = st.dryBulbCorrection;
    if (correction) {
      const { tableDryBulbF, bypassFactors } = correction;
      if (grid.edbF.length > 1 || grid.edbF[0] !== tableDryBulbF) say(`dryBulbCorrection is for a table printed at one dry bulb, ${tableDryBulbF} °F, and the rows are at ${grid.edbF.join(", ")} °F.`);
      const bad = flows.filter((f) => { const v = bypassFactors[f]; return typeof v !== "number" || !(v >= 0 && v < 1); });
      if (bad.length > 0) say(`dryBulbCorrection needs the maker's bypass factor, from 0 up to 1, at every airflow (missing at ${bad.join(", ")} cfm).`);
    }

    if (spec.basis === "net") {
      const fanAt = (cfm: number): number | undefined => (typeof st.indoorFanW === "number" ? st.indoorFanW : st.indoorFanW?.[cfm]);
      const bad = flows.filter((f) => !pos(fanAt(f)));
      if (bad.length > 0) say(`a net table needs indoorFanW, the fan power the published capacity has deducted (missing at ${bad.join(", ")} cfm).`);
      else {
        curves[key("fan_power")] = {
          kind: "table_lookup", independentVar: "airflow", independentUnit: "cfm", dependentVar: "deducted_indoor_fan_power", dependentUnit: "W", interpolation: "linear", extrapolation: "clamp",
          points: flows.map((x) => ({ x, y: known(fanAt(x), "the fan power") })),
        };
      }
    } else if (st.indoorFanW !== undefined) say("indoorFanW belongs to a net table; a gross table has no fan heat deducted.");
    if (issues.length > before) return;

    const nd = (dependentVar: string, dependentUnit: string, pick: (r: CellCapacity, index: number) => number): PerformanceCurve => ({ kind: "table_lookup_nd", axes, dependentVar, dependentUnit, values: ordered.map(pick) });
    curves[key("total_capacity")] = nd(`${spec.basis}_total_cooling_capacity`, "Btu/h", (r) => r.totalBtuh);
    curves[key("sensible_capacity")] = nd(`${spec.basis}_sensible_cooling_capacity`, "Btu/h", (r) => r.sensibleBtuh);
    if (withPower > 0) curves[key("compressor_power")] = nd("compressor_and_outdoor_fan_power", "kW", (r) => known(r.compressorKw, "compressor power"));
    if (extrapolated.length > 0) {
      const estimates = new Set(extrapolated);
      curves[key("extrapolated_cells")] = nd("extrapolated", "1", (_, index) => (estimates.has(index) ? 1 : 0));
    }
    if (correction) {
      curves[key("bypass_factor")] = {
        kind: "table_lookup", independentVar: "airflow", independentUnit: "cfm", dependentVar: "coil_bypass_factor", dependentUnit: "1", interpolation: "linear", extrapolation: "clamp",
        points: flows.map((x) => ({ x, y: known(correction.bypassFactors[x], "the bypass factor") })),
      };
    }
  }
  return { curves, stageAirflowCfm: spec.stages.map((s) => s.airflowCfm), issues };
}

/** The tables on a part type: null when it has none, `issues` when what is there can't be used. */
export function readCoolingCapacityTables(input: {
  readonly def: Pick<PartTypeDefinition, "curves" | "typeParams" | "typeValues" | "instanceParams">;
  readonly values?: Readonly<Record<string, ParamValue>>;
}): { readonly tables: CoolingCapacityTables | null; readonly issues: readonly string[] } {
  const curves = input.def.curves ?? {};
  const has = (s: number, mode: CoolingMode): boolean => STORED.some((q) => curves[coolingCapacityCurveKey(s, q, mode)] !== undefined);
  const stagesWithData = Array.from({ length: MAX_COOLING_STAGES }, (_, i) => i + 1).filter((s) => has(s, "cooling") || DEHUMIDIFICATION_MODES.some((m) => has(s, m)));
  const read = (name: string): unknown => paramValue(input.def as PartTypeDefinition, input.values ?? {}, name);
  if (stagesWithData.length === 0) {
    const declared = read(COOLING_TABLE_SOURCE_PARAM) !== undefined || read(coolingStageAirflowParam(1)) !== undefined;
    return { tables: null, issues: declared ? ["Cooling capacity curves are missing from the part type. Restore the published table."] : [] };
  }
  const issues: string[] = [];
  const stages: CoolingCapacityStage[] = [];
  const readMode = (stage: number, mode: CoolingMode, airflowCfm: number, dryBulbs?: readonly number[]): CoolingModeTable | undefined => {
    const say = (m: string): undefined => void issues.push(`cooling stage ${stage}${mode === "cooling" ? "" : `, ${COOLING_MODE_LABELS[mode]}`}: ${m}`);
    const table = (q: "total_capacity" | "sensible_capacity" | "compressor_power" | "extrapolated_cells", required: boolean): LookupPerformanceCurveND | undefined => {
      const key = coolingCapacityCurveKey(stage, q, mode);
      const c = curves[key];
      if (c === undefined) {
        if (required) issues.push(`${key} is missing.`);
        return undefined;
      }
      if (typeof c === "string" || c.kind !== "table_lookup_nd" || c.axes.length !== 4 || AXES.some((a, k) => c.axes[k]?.variable !== a.variable || c.axes[k]?.unit !== a.unit)) {
        issues.push(`${key} must be a table over airflow (cfm), entering wet bulb, entering dry bulb and outdoor dry bulb (degF).`);
        return undefined;
      }
      const wrong = performanceCurveIssues(c);
      if (q === "extrapolated_cells") {
        if (wrong.length === 0 && c.values.every((v) => v === 0 || v === 1)) return c;
        return say(`${key} says which cells are estimates: 1 for those and 0 for published ones.`);
      }
      const signed = q === "sensible_capacity" && mode !== "cooling";
      if (wrong.length > 0 || (!signed && c.values.some((v) => !(v > 0)))) {
        issues.push(`${key}: ${wrong[0] ?? "every value must be positive."}`);
        return undefined;
      }
      if (c.dependentUnit !== (q === "compressor_power" ? "kW" : "Btu/h")) {
        issues.push(`${key} must be in ${q === "compressor_power" ? "kW" : "Btu/h"}.`);
        return undefined;
      }
      return c;
    };
    const total = table("total_capacity", true);
    const sensible = table("sensible_capacity", true);
    const power = table("compressor_power", false);
    const estimates = table("extrapolated_cells", false);
    if (!total || !sensible) return undefined;
    const grid = JSON.stringify(total.axes.map((a) => a.values));
    if ([sensible, power, estimates].some((c) => c && JSON.stringify(c.axes.map((a) => a.values)) !== grid)) return say("total, sensible and power tables must share one grid.");
    if (sensible.values.some((v, k) => v > (total.values[k] ?? 0))) return say("sensible capacity is more than total somewhere in the table.");
    const basis = total.dependentVar === "gross_total_cooling_capacity" ? "gross" : total.dependentVar === "net_total_cooling_capacity" ? "net" : null;
    if (!basis || sensible.dependentVar !== `${basis}_sensible_cooling_capacity`) return say("the tables must both say gross or both say net.");
    const fan = curves[coolingCapacityCurveKey(stage, "fan_power", mode)];
    const full = completed({ total, sensible, ...(power ? { power } : {}) }, estimates, curves[coolingCapacityCurveKey(stage, "bypass_factor", mode)], dryBulbs);
    if (typeof full === "string") return say(full);
    const data = { stage, mode, airflowCfm, basis, ...full } as const;
    if (basis === "gross") return fan === undefined ? data : say("a gross table cannot deduct fan power.");
    if (!fan || typeof fan === "string" || fan.kind !== "table_lookup") return say(`a net table needs the fan power it has deducted (${coolingCapacityCurveKey(stage, "fan_power", mode)}).`);
    const flows = known(total.axes[0], "the published airflow axis").values;
    if (fan.independentVar !== "airflow" || fan.independentUnit !== "cfm" || fan.dependentVar !== "deducted_indoor_fan_power" ||
        fan.dependentUnit !== "W" || performanceCurveIssues(fan).length || fan.points.length !== flows.length ||
        fan.points.some((point, i) => point.x !== flows[i] || !pos(point.y))) {
      return say("the deducted fan power must give positive W at every published airflow in cfm.");
    }
    return { ...data, fan };
  };
  stagesWithData.forEach((stage, i) => {
    if (stage !== i + 1) return void issues.push(`cooling stage ${i + 1} has no table but stage ${stage} does.`);
    const airflowCfm = read(coolingStageAirflowParam(stage));
    if (!pos(airflowCfm)) return void issues.push(`${coolingStageAirflowParam(stage)} is missing: the supply airflow while stage ${stage} runs.`);
    const cooling = readMode(stage, "cooling", airflowCfm);
    const modes = Object.fromEntries(DEHUMIDIFICATION_MODES.filter((m) => has(stage, m)).flatMap((m) => {
      const t = readMode(stage, m, airflowCfm, cooling?.total.axes[2]?.values);
      return t ? [[m, t] as const] : [];
    }));
    if (cooling) stages.push({ ...cooling, modes });
  });
  if (issues.length > 0) return { tables: null, issues };
  const source = read(COOLING_TABLE_SOURCE_PARAM);
  if (typeof source !== "string" || !source.trim()) return { tables: null, issues: ["Cooling capacity source is missing. Give the submittal, table and date."] };
  return { tables: { source: source.trim(), stages }, issues };
}

const gridOf = (table: LookupPerformanceCurveND): CoolingGrid => {
  const values = (k: number): readonly number[] => known(table.axes[k], "a table axis").values;
  return { airflowCfm: values(0), ewbF: values(1), edbF: values(2), odbF: values(3) };
};

type Capacities = Pick<CoolingModeTable, "total" | "sensible" | "power">;

/** The table as it is read: carried to other dry bulbs by the maker's correction when it has one, with where each cell comes from. Text is why it can't be. A corrected sensible can pass total here; every reader holds it. */
function completed(stored: Capacities, estimates: LookupPerformanceCurveND | undefined, bypass: PerformanceCurve | string | undefined, dryBulbs: readonly number[] | undefined): (Capacities & Pick<CoolingModeTable, "cells">) | string {
  const from = gridOf(stored.total);
  const size = cellCount(from);
  // No blank cell, no estimate and no correction: nothing to say about any cell but whether two airflows repeat.
  const origins: CellOrigin[] = Array.from({ length: size }, (_, i) => (!canExist(cellOf(from, i)) ? "impossible" : estimates?.values[i] === 1 ? "extrapolated" : "published"));
  const capacity = origins.map((_, i) => ({ totalBtuh: known(stored.total.values[i], "a total"), sensibleBtuh: known(stored.sensible.values[i], "a sensible") }));
  const repeated = repeatedAirflows(from, capacity, origins);
  if (bypass === undefined) {
    return repeated.length === 0 && origins.every((o) => o === "published") ? stored : { ...stored, cells: { origins, heldAtTotal: 0, repeatedAirflows: repeated } };
  }
  const tableDryBulbF = from.edbF[0];
  if (typeof bypass === "string" || bypass.kind !== "table_lookup" || bypass.independentVar !== "airflow" || bypass.independentUnit !== "cfm" || bypass.dependentVar !== "coil_bypass_factor" ||
      bypass.points.length !== from.airflowCfm.length || bypass.points.some((p, i) => p.x !== from.airflowCfm[i] || !(p.y >= 0 && p.y < 1))) {
    return "the bypass factor must be from 0 up to 1 at every published airflow in cfm.";
  }
  if (from.edbF.length !== 1 || tableDryBulbF === undefined) return "a bypass factor goes with a table published at one dry bulb.";
  if (!dryBulbs) return "its other dry bulbs come from the stage's normal cooling, which can't be read.";
  const to: CoolingGrid = { ...from, edbF: ascending([...dryBulbs, tableDryBulbF]) };
  const correction: DryBulbCorrection = { tableDryBulbF, bypassFactors: bypass.points.map((p) => ({ airflowCfm: p.x, factor: p.y })) };
  const cells: { origin: CellOrigin; total: number; sensible: number; power: number | undefined }[] = [];
  let heldAtTotal = 0;
  let index = -1;
  for (const cell of cellsOf(to)) {
    index += 1;
    const per = to.edbF.length * to.odbF.length;
    const source = Math.floor(index / per) * to.odbF.length + (index % to.odbF.length);
    const own = cell.edbF === tableDryBulbF;
    const total = known(stored.total.values[source], "a total");
    const printed = known(stored.sensible.values[source], "a sensible");
    const factor = known(bypass.points[from.airflowCfm.indexOf(cell.airflowCfm)], "a bypass factor").y;
    const moved = own ? printed : correctedSensible(printed, cell, tableDryBulbF, factor);
    if (moved > total && canExist(cell)) heldAtTotal += 1;
    const base = known(origins[source], "a cell's origin");
    cells.push({
      origin: !canExist(cell) ? "impossible" : own || base === "extrapolated" ? base : "makers_correction",
      // Kept past total here and held at it where it is read: holding the cells first would make latent capacity appear between two dry bulbs.
      total, sensible: moved, power: stored.power?.values[source],
    });
  }
  const spread = (c: LookupPerformanceCurveND, values: number[]): LookupPerformanceCurveND => ({ ...c, axes: c.axes.map((a, k) => (k === 2 ? { ...a, values: [...to.edbF] } : a)), values });
  return {
    total: spread(stored.total, cells.map((c) => c.total)),
    sensible: spread(stored.sensible, cells.map((c) => c.sensible)),
    ...(stored.power ? { power: spread(stored.power, cells.map((c) => known(c.power, "compressor power"))) } : {}),
    cells: { origins: cells.map((c) => c.origin), correction, heldAtTotal, repeatedAirflows: repeated },
  };
}

/** One cell of a table as it is read, on its own basis (gross or net), with where it comes from. */
export interface CoolingTableCell extends CoolingConditions {
  readonly totalBtuh: number;
  readonly sensibleBtuh: number;
  readonly origin: CellOrigin;
}

/** Every cell of a table, outdoor temperature fastest. */
export const coolingTableCells = (table: CoolingModeTable): readonly CoolingTableCell[] =>
  [...cellsOf(gridOf(table.total))].map((cell, i) => ({
    ...cell, totalBtuh: known(table.total.values[i], "a total"), sensibleBtuh: Math.min(known(table.total.values[i], "a total"), known(table.sensible.values[i], "a sensible")), origin: table.cells?.origins[i] ?? "published",
  }));

/** How much of one table is the maker's own, and what the rest is. */
export interface CoolingTableCoverage {
  readonly stage: number;
  readonly mode: CoolingMode;
  readonly published: number;
  /** Wet bulb above dry bulb: blank in the source, filled only to complete the grid. */
  readonly impossible: number;
  /** From the maker's own correction to other dry bulbs. */
  readonly corrected: number;
  readonly correction?: DryBulbCorrection;
  /** Corrected cells whose sensible is held at total. */
  readonly heldAtTotal: number;
  /** Every estimate: a cell that can exist, is blank in the source, and was extrapolated because the author asked. */
  readonly extrapolated: readonly CoolingConditions[];
  /** Neighbouring airflows with identical capacity in every row while others differ. */
  readonly repeatedAirflows: readonly (readonly [number, number])[];
}

export function coolingTableCoverage(table: CoolingModeTable): CoolingTableCoverage {
  const grid = gridOf(table.total);
  const origins = table.cells?.origins ?? table.total.values.map((): CellOrigin => "published");
  const count = (o: CellOrigin): number => origins.filter((x) => x === o).length;
  return {
    stage: table.stage, mode: table.mode,
    published: count("published"), impossible: count("impossible"), corrected: count("makers_correction"),
    ...(table.cells?.correction ? { correction: table.cells.correction } : {}),
    heldAtTotal: table.cells?.heldAtTotal ?? 0,
    extrapolated: origins.flatMap((o, i) => (o === "extrapolated" ? [cellOf(grid, i)] : [])),
    repeatedAirflows: table.cells?.repeatedAirflows ?? [],
  };
}

const cells = (n: number): string => `${n.toLocaleString("en-US")} ${n === 1 ? "cell" : "cells"}`;

const tableWords = (c: Pick<CoolingTableCoverage, "stage" | "mode">): string => `cooling stage ${c.stage}${c.mode === "cooling" ? "" : `, ${COOLING_MODE_LABELS[c.mode]}`}`;

/** How many of a table's cells are estimates, and where. Null when none are. */
export function coolingTableEstimates(table: CoolingModeTable, metric = false): string | null {
  if (!table.cells?.origins.includes("extrapolated")) return null;
  const c = coolingTableCoverage(table);
  return `${tableWords(c)}: ${cells(c.extrapolated.length)} of ${(c.published + c.corrected + c.extrapolated.length).toLocaleString("en-US")} ${c.extrapolated.length === 1 ? "is an estimate" : "are estimates"}, extrapolated from the published ones and not the maker's: ${c.extrapolated.slice(0, 3).map((x) => cellWords(x, metric)).join("; ")}${c.extrapolated.length > 3 ? `; and ${c.extrapolated.length - 3} more` : ""}`;
}

/**
 * How far a stage's airflow may be past its table's, as a share of the table's
 * nearest airflow, for the table to be held there. It is how close the airflow
 * must be to the rated one when a unit's capacity is measured: within 3 percent,
 * 10 CFR 431 Subpart F, Appendix A, (6)(i) (80 FR 79670, Dec. 23, 2015).
 */
export const TABLE_AIRFLOW_TOLERANCE = 0.03;
const TOLERANCE_WORDS = `${TABLE_AIRFLOW_TOLERANCE * 100}%, the airflow tolerance of the federal rating test (10 CFR 431 Subpart F, Appendix A, (6)(i), 80 FR 79670)`;

/** The airflow a table is held at, when the one asked for is outside it. */
interface AirflowEdge {
  readonly heldAtCfm: number;
  readonly pastPct: number;
  readonly side: "under the lowest" | "over the highest";
  readonly close: boolean;
}

function airflowEdge(table: CoolingModeTable, airflowCfm: number): AirflowEdge | null {
  const { lo, hi } = published(table, 0);
  if (!isOutside(airflowCfm, lo, hi)) return null;
  const heldAtCfm = airflowCfm < lo ? lo : hi;
  const past = Math.abs(airflowCfm - heldAtCfm) / heldAtCfm;
  return { heldAtCfm, pastPct: past * 100, side: airflowCfm < lo ? "under the lowest" : "over the highest", close: past <= TABLE_AIRFLOW_TOLERANCE + 1e-9 };
}

/** "1.3%", and never "0%" for an airflow that is outside. */
const smallPct = (v: number): string => (v > 0 && v < 0.05 ? "under 0.1%" : `${v.toFixed(1)}%`);

/**
 * What a reader must know of a stage that runs just past its table's airflows:
 * how far, that the table is held there, and how much capacity changes over
 * that much airflow at the table's edge. Null when the airflow is inside the
 * table, or too far out for it to be held.
 */
export function airflowPastTable(table: CoolingModeTable, metric = false): string | null {
  const edge = airflowEdge(table, table.airflowCfm);
  if (!edge?.close) return null;
  const flow = (cfm: number): string => axisText("airflowCfm", cfm, metric);
  const grid = gridOf(table.total);
  const flows = grid.airflowCfm;
  const low = edge.heldAtCfm === flows[0];
  const next = flows[low ? 1 : flows.length - 2];
  const told = `${tableWords(table)}: it runs at ${flow(table.airflowCfm)}, ${smallPct(edge.pastPct)} ${edge.side} airflow in its table. Its capacity is held at the table's ${flow(edge.heldAtCfm)}. That isn't published for its airflow, so it isn't verified`;
  if (next === undefined) return `${told}. The table has one airflow, so it doesn't show how much capacity changes with airflow`;
  // The change the table prints between its last two airflows, over the airflow that is missing.
  const share = Math.abs(table.airflowCfm - edge.heldAtCfm) / Math.abs(next - edge.heldAtCfm);
  const perAirflow = table.total.values.length / flows.length;
  const [at, beside] = [low ? 0 : (flows.length - 1) * perAirflow, (low ? 1 : flows.length - 2) * perAirflow];
  const most = (curve: LookupPerformanceCurveND): number => {
    let found = 0;
    for (let i = 0; i < perAirflow; i += 1) {
      if (!canExist(cellOf(grid, i))) continue;
      const value = (index: number): number => Math.min(known(table.total.values[index], "a total"), known(curve.values[index], "a capacity"));
      found = Math.max(found, (Math.abs(value(at + i) - value(beside + i)) / known(table.total.values[at + i], "a total")) * share * 100);
    }
    return found;
  };
  return `${told}. At the change the table prints from there to ${flow(next)}, total would differ by up to ${smallPct(most(table.total))} and sensible by up to ${smallPct(most(table.sensible))} of total`;
}

/** What in a stage's capacity isn't the maker's and must be seen first: estimated cells, and an airflow outside the table. */
export const coolingTableCautions = (table: CoolingModeTable, metric = false): readonly string[] =>
  [airflowPastTable(table, metric), coolingTableEstimates(table, metric)].filter((v): v is string => v !== null);

/** What a reader must know about a table that is not all the maker's, one sentence each. Empty for one that is. */
export function coolingTableNotes(table: CoolingModeTable): readonly string[] {
  const cautions = coolingTableCautions(table);
  if (!table.cells) return cautions;
  const c = coolingTableCoverage(table);
  const at = tableWords(c);
  return [
    ...cautions,
    ...(c.correction ? [`${at}: published at ${c.correction.tableDryBulbF} °F entering dry bulb only. ${cells(c.corrected)} at other dry bulbs follow the maker's correction, sensible changing by ${STANDARD_AIR_BTUH_PER_CFM_F} (sea level) × cfm × (1 − bypass factor) × the difference${c.heldAtTotal > 0 ? `; sensible is held at total in ${c.heldAtTotal}` : ""}`] : []),
    ...(c.impossible > 0 ? [`${at}: ${cells(c.impossible)} would have a wet bulb above the dry bulb, which can't happen. They are filled only because EnergyPlus needs a full grid`] : []),
    ...c.repeatedAirflows.map(([a, b]) => `${at}: ${a} and ${b} cfm have the same capacity in every row, and other airflows differ. Check the source for a column given twice`),
  ];
}

/** What a capacity was read from, in words, when it isn't all published. Null when it is. */
export function readsInWords(reads: readonly Exclude<CellOrigin, "published">[] | undefined): string | null {
  if (!reads || reads.length === 0) return null;
  const words = { extrapolated: "estimated cells the maker left blank", makers_correction: "the maker's dry bulb correction", impossible: "a filled cell past saturation" } as const;
  return (["extrapolated", "makers_correction", "impossible"] as const).filter((o) => reads.includes(o)).map((o) => words[o]).join(" and ");
}

/** Every table of a unit, normal cooling first in each stage. */
export const coolingModeTables = (tables: CoolingCapacityTables): readonly CoolingModeTable[] =>
  tables.stages.flatMap((st) => [st, ...DEHUMIDIFICATION_MODES.flatMap((m) => (st.modes[m] ? [st.modes[m]] : []))]);

/** The lowest and highest published value on one axis. */
function published(table: CoolingModeTable, axis: number): { readonly lo: number; readonly hi: number } {
  const values = known(table.total.axes[axis], "a table axis").values;
  return { lo: Math.min(...values), hi: Math.max(...values) };
}

/** Outside a published range, past the last digit of a converted temperature or airflow. */
function isOutside(v: number, lo: number, hi: number): boolean {
  const slack = 1e-6 * Math.max(1, Math.abs(hi));
  return !Number.isFinite(v) || v < lo - slack || v > hi + slack;
}

/** The highest cooling stage: the unit's full capacity. */
export function topCoolingStage(tables: CoolingCapacityTables): CoolingCapacityStage {
  return known(tables.stages[tables.stages.length - 1], "a cooling stage");
}

/** A saturated state worked out or printed to two decimals can have its wet bulb this far above its dry bulb, °F. */
const SATURATION_ROUNDING_F = 0.05;

/** Gross total and sensible capacity at one condition, interpolated between published points; refused outside them and where the air can't exist. `metric`: the units of a refusal's words. */
export function coolingCapacityAt(stage: CoolingModeTable, at: CoolingConditions, metric = false): CoolingCapacityReading {
  if (at.ewbF > at.edbF + SATURATION_ROUNDING_F) {
    return { ok: false, reason: `stage ${stage.stage}${stage.mode === "cooling" ? "" : ` ${COOLING_MODE_LABELS[stage.mode]}`}: entering wet bulb ${axisText("ewbF", at.ewbF, metric)} is above entering dry bulb ${axisText("edbF", at.edbF, metric)}, which can't happen` };
  }
  return gridCapacityAt(stage, at, metric);
}

/** As `coolingCapacityAt`, at any point of the grid. The EnergyPlus curves need values at its filled cells too. */
function gridCapacityAt(stage: CoolingModeTable, at: CoolingConditions, metric = false): CoolingCapacityReading {
  const outside: string[] = [];
  const edge = airflowEdge(stage, at.airflowCfm);
  AXES.forEach((a, k) => {
    const v = at[a.key];
    const { lo, hi } = published(stage, k);
    const how = edge && k === 0 ? `, ${smallPct(edge.pastPct)} ${edge.side}` : "";
    if (isOutside(v, lo, hi)) outside.push(`${a.label} ${axisText(a.key, v, metric)} is outside the published ${lo === hi ? "" : `${axisNumber(a.key, lo, metric)} to `}${axisText(a.key, hi, metric)}${how}`);
  });
  if (outside.length > 0) {
    const reason = `stage ${stage.stage}${stage.mode === "cooling" ? "" : ` ${COOLING_MODE_LABELS[stage.mode]}`}: ${outside.join("; ")}`;
    return edge?.close && outside.length === 1 ? { ok: false, reason, held: valueAt(stage, { ...at, airflowCfm: edge.heldAtCfm }) } : { ok: false, reason };
  }
  return { ok: true, ...valueAt(stage, at) };
}

/** The table at a condition inside it. */
function valueAt(stage: CoolingModeTable, at: CoolingConditions): CoolingCapacityValue {
  const coords = AXES.map((a) => at[a.key]);
  const total = known(evaluatePerformanceCurve(stage.total, coords), "total capacity");
  const sensible = Math.min(total, known(evaluatePerformanceCurve(stage.sensible, coords), "sensible capacity"));
  const fanBtuh = stage.fan ? known(evaluatePerformanceCurve(stage.fan, at.airflowCfm), "the deducted fan power") / BTUH_TO_W : 0;
  const power = stage.power ? evaluatePerformanceCurve(stage.power, coords) : null;
  const reads = stage.cells ? [...originsAround(gridOf(stage.total), stage.cells.origins, at)].filter((o): o is Exclude<CellOrigin, "published"> => o !== "published") : [];
  return { grossTotalBtuh: total + fanBtuh, grossSensibleBtuh: sensible + fanBtuh, grossLatentBtuh: total - sensible, compressorKw: power, ...(reads.length > 0 ? { reads } : {}) };
}

/** A capacity at the airflow a stage runs at, held at the table's edge when that is close enough, or what to do about it. For a simulation, which reports `coolingTableCautions` beside it. */
function atStageAirflow(got: CoolingCapacityReading): CoolingCapacityValue | string {
  if (got.ok) return got;
  return got.held ?? `${got.reason}. A table is held at its edge up to ${TOLERANCE_WORDS}. Correct the stage's airflow, or add the maker's rows for it`;
}

/** A table at the airflow its stage runs at, gross, over its own entering wet bulb, entering dry bulb and outdoor temperatures (outdoor fastest). */
export interface StageCapacityGrid {
  readonly ewbF: readonly number[];
  readonly edbF: readonly number[];
  readonly odbF: readonly number[];
  readonly totalBtuh: readonly number[];
  /** Can be more than total, as the table holds it. Hold it at total after interpolating, as `coolingCapacityAt` does. */
  readonly sensibleBtuh: readonly number[];
}

/** The whole table at the stage's own airflow, or why it doesn't cover that airflow. For a program that interpolates it itself. */
export function stageCapacityGrid(stage: CoolingModeTable): StageCapacityGrid | string {
  const { ewbF, edbF, odbF } = gridOf(stage.total);
  const [first, second, third] = [ewbF[0], edbF[0], odbF[0]];
  const covered = atStageAirflow(gridCapacityAt(stage, { airflowCfm: stage.airflowCfm, ewbF: known(first, "a wet bulb"), edbF: known(second, "a dry bulb"), odbF: known(third, "an outdoor temperature") }));
  if (typeof covered === "string") return covered;
  const airflowCfm = airflowEdge(stage, stage.airflowCfm)?.heldAtCfm ?? stage.airflowCfm;
  const fanBtuh = stage.fan ? known(evaluatePerformanceCurve(stage.fan, airflowCfm), "the deducted fan power") / BTUH_TO_W : 0;
  const read = (curve: LookupPerformanceCurveND): readonly number[] =>
    ewbF.flatMap((w) => edbF.flatMap((d) => odbF.map((o) => known(evaluatePerformanceCurve(curve, [airflowCfm, w, d, o]), "a capacity") + fanBtuh)));
  return { ewbF, edbF, odbF, totalBtuh: read(stage.total), sensibleBtuh: read(stage.sensible) };
}

/**
 * How far the EnergyPlus coil is from the published table, over every
 * published point and those from the maker's own correction: percent of the
 * published value. Estimates and impossible cells don't count. In a dehumidification mode
 * the sensible error is a percent of the published total, because the
 * published sensible passes through zero.
 */
export interface CoilFitResidual {
  readonly points: number;
  readonly totalMaxPct: number;
  readonly totalMeanPct: number;
  readonly sensibleMaxPct: number;
  readonly sensibleMeanPct: number;
  /** The published point where the sensible (or total) error is largest. */
  readonly worstAt: CoolingConditions;
}

export interface CoilFitStage {
  readonly stage: number;
  readonly mode: CoolingMode;
  readonly airflowCfm: number;
  /** Where the curves are 1: the DX rating point, or the nearest published condition to it when the table does not reach it. */
  readonly referenceAt: { readonly edbF: number; readonly ewbF: number; readonly odbF: number };
  /** Published points whose sensible is below zero. EnergyPlus holds this coil's sensible heat ratio at zero or more, so it leaves out that much heating. */
  readonly pointsBelowZeroSensible: number;
  /** The most heating left out at one of them, and where. Left out when there are none. */
  readonly mostHeatingLeftOut?: { readonly btuh: number; readonly at: CoolingConditions };
  /** Gross capacity at the reference condition and the stage's airflow. */
  readonly referenceGrossTotalBtuh: number;
  readonly referenceSensibleHeatRatio: number;
  /** Sensible heat ratio EnergyPlus is given as rated, with `curves.shrOfTemperature` and `shrOfFlow` as multipliers on it. */
  readonly ratedSensibleHeatRatio: number;
  /** Gross COP at the reference point from the table's own power, or null when the table has none. */
  readonly referenceCop: number | null;
  readonly residual: CoilFitResidual;
  readonly curves: {
    readonly capacityOfTemperature: PerformanceCurve;
    readonly capacityOfFlow: PerformanceCurve;
    readonly shrOfTemperature: PerformanceCurve;
    readonly shrOfFlow: PerformanceCurve;
    readonly eirOfTemperature?: PerformanceCurve;
    readonly eirOfFlow?: PerformanceCurve;
  };
}

const toC = (f: number): number => convert(f, "degF", "degC");

/**
 * EnergyPlus multiplies four separate modifiers: capacity by (entering wet
 * bulb, outdoor), capacity by flow, SHR by (entering wet bulb, entering dry
 * bulb) and SHR by flow. Each is read straight off the table through the
 * rating point, so the coil is exact along those lines; the residual says how
 * far it drifts everywhere else.
 */
export function fitCoolingStage(stage: CoolingModeTable): CoilFitStage | string {
  // The curves hold their edge value outside the table, so one normalised at the nearest published condition is still 1 at the rating point.
  const nearest = (axis: number, v: number): number => {
    const { lo, hi } = published(stage, axis);
    return Math.min(hi, Math.max(lo, v));
  };
  const ewbF = nearest(1, DX_RATING_POINT.ewbF);
  const edbF = nearest(2, DX_RATING_POINT.edbF);
  const odbF = nearest(3, DX_RATING_POINT.odbF);
  const cfm = stage.airflowCfm;
  const at = (c: Partial<CoolingConditions>): CoolingCapacityReading => gridCapacityAt(stage, { airflowCfm: cfm, edbF, ewbF, odbF, ...c });
  const ref = atStageAirflow(at({}));
  if (typeof ref === "string") return `the table does not cover the airflow the stage runs at: ${ref}`;
  const [flows, wbs, dbs, ods] = stage.total.axes.map((a) => a.values) as [number[], number[], number[], number[]];
  const got = (c: Partial<CoolingConditions>): CoolingCapacityValue => {
    const r = atStageAirflow(at(c));
    if (typeof r === "string") throw new Error(r);
    return r;
  };
  const refShr = ref.grossSensibleBtuh / ref.grossTotalBtuh;
  // EnergyPlus takes a rated sensible heat ratio of 0.1 or more. Below it (hot gas reheat) the temperature curve carries the ratio itself; the stage always runs at its own airflow, so that loses nothing in a run.
  const ratio = refShr >= 0.1;
  const ratedShr = ratio ? refShr : 1;
  const shr = (c: Partial<CoolingConditions>): number => {
    const r = got(c);
    return r.grossSensibleBtuh / r.grossTotalBtuh;
  };
  const table2 = (x: number[], y: number[], names: readonly [string, string], dependentVar: string, f: (x: number, y: number) => number): PerformanceCurve => ({
    kind: "table_lookup_nd",
    axes: [
      { variable: names[0], unit: "degC", values: x.map(toC), interpolation: "linear", extrapolation: "clamp" },
      { variable: names[1], unit: "degC", values: y.map(toC), interpolation: "linear", extrapolation: "clamp" },
    ],
    dependentVar,
    values: x.flatMap((a) => y.map((b) => f(a, b))),
  });
  const table1 = (dependentVar: string, f: (cfm: number) => number): PerformanceCurve => ({
    kind: "table_lookup", independentVar: "flow_fraction", dependentVar, interpolation: "linear", extrapolation: "clamp",
    // The stage's own airflow is a point, so the modifier is exactly 1 there.
    points: ascending([...flows, cfm]).map((v) => ({ x: v / cfm, y: f(v) })),
  });
  const capT = table2(wbs, ods, ["entering_wet_bulb", "outdoor_dry_bulb"], "capacity_ratio", (w, o) => got({ ewbF: w, odbF: o }).grossTotalBtuh / ref.grossTotalBtuh);
  const capF = table1("capacity_ratio", (v) => got({ airflowCfm: v }).grossTotalBtuh / ref.grossTotalBtuh);
  const shrT = table2(wbs, dbs, ["entering_wet_bulb", "entering_dry_bulb"], "shr_ratio", (w, d) => Math.max(0, shr({ ewbF: w, edbF: d })) / ratedShr);
  const shrF = table1("shr_ratio", (v) => ratio ? Math.max(0, shr({ airflowCfm: v })) / refShr : 1);
  const eir = (c: Partial<CoolingConditions>): number => {
    const r = got(c);
    return (known(r.compressorKw, "compressor power") * 1000) / (r.grossTotalBtuh * BTUH_TO_W);
  };
  const refCop = ref.compressorKw !== null ? 1 / eir({}) : null;

  const curve = (c: PerformanceCurve, x: number | readonly number[]): number => known(evaluatePerformanceCurve(c, x), "a fitted curve value");
  let index = -1;
  let n = 0;
  let below = 0;
  let most: CoilFitStage["mostHeatingLeftOut"];
  let tMax = 0;
  let tSum = 0;
  let sMax = 0;
  let sSum = 0;
  let worst = -1;
  let worstAt: CoolingConditions = { airflowCfm: cfm, edbF, ewbF, odbF };
  for (const f of flows) for (const w of wbs) for (const d of dbs) for (const o of ods) {
    const c = { airflowCfm: f, ewbF: w, edbF: d, odbF: o };
    index += 1;
    const origin = stage.cells?.origins[index];
    if (origin === "impossible" || origin === "extrapolated") continue;
    // Published points are the grid itself, in its row-major order: read them, don't interpolate.
    const fan = stage.fan ? known(evaluatePerformanceCurve(stage.fan, f), "the deducted fan power") / BTUH_TO_W : 0;
    const pub = { grossTotalBtuh: known(stage.total.values[index], "a published total") + fan, grossSensibleBtuh: Math.min(known(stage.total.values[index], "a published total"), known(stage.sensible.values[index], "a published sensible")) + fan };
    const total = ref.grossTotalBtuh * curve(capT, [toC(w), toC(o)]) * curve(capF, f / cfm);
    const sensible = total * Math.min(1, ratedShr * curve(shrT, [toC(w), toC(d)]) * curve(shrF, f / cfm));
    const te = (Math.abs(total - pub.grossTotalBtuh) / pub.grossTotalBtuh) * 100;
    const se = (Math.abs(sensible - pub.grossSensibleBtuh) / (stage.mode === "cooling" ? pub.grossSensibleBtuh : pub.grossTotalBtuh)) * 100;
    if (pub.grossSensibleBtuh < 0) {
      below += 1;
      if (-pub.grossSensibleBtuh > (most?.btuh ?? 0)) most = { btuh: Math.round(-pub.grossSensibleBtuh), at: c };
    }
    n += 1;
    tSum += te;
    sSum += se;
    tMax = Math.max(tMax, te);
    sMax = Math.max(sMax, se);
    if (Math.max(te, se) > worst) {
      worst = Math.max(te, se);
      worstAt = c;
    }
  }
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  return {
    stage: stage.stage,
    mode: stage.mode,
    referenceAt: { edbF, ewbF, odbF },
    pointsBelowZeroSensible: below,
    ...(most ? { mostHeatingLeftOut: most } : {}),
    airflowCfm: cfm,
    referenceGrossTotalBtuh: ref.grossTotalBtuh,
    referenceSensibleHeatRatio: refShr,
    ratedSensibleHeatRatio: ratedShr,
    referenceCop: refCop,
    residual: { points: n, totalMaxPct: r2(tMax), totalMeanPct: r2(tSum / n), sensibleMaxPct: r2(sMax), sensibleMeanPct: r2(sSum / n), worstAt },
    curves: {
      capacityOfTemperature: capT,
      capacityOfFlow: capF,
      shrOfTemperature: shrT,
      shrOfFlow: shrF,
      ...(refCop !== null
        ? {
            eirOfTemperature: table2(wbs, ods, ["entering_wet_bulb", "outdoor_dry_bulb"], "eir_ratio", (w, o) => eir({ ewbF: w, odbF: o }) * refCop),
            eirOfFlow: table1("eir_ratio", (v) => eir({ airflowCfm: v }) * refCop),
          }
        : {}),
    },
  };
}
