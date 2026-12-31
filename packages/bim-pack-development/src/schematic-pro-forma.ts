// SPDX-License-Identifier: Apache-2.0
import {
  storedField,
  constructionStageIdOf,
  constructionStages,
  elementLevel,
  elementsOfKind,
  elementValues,
  groupIdOf,
  isFloorAreaSlab,
  measuredValue,
  organizationOf,
  phaseCreatedOf,
  phaseDemolishedOf,
  phasesWithWork,
  type BimElement,
  type ModelState,
} from "@permitzip/bim-kernel";
import { addMoney, convert, formatMoney, isCurrencyCode, measure, money, multiplyMoney, unitAllowed, zeroMoney, type Measure, type MoneyAmount, type UnitCode } from "@permitzip/bim-units";
import { DEVELOPMENT_VALUE } from "./ids";

/**
 * A schematic development pro forma worked from the model as it stands and
 * one party's private assumptions, in the reader's process only.
 *
 * From the model: gross floor area of every floor (`slab`) by its use tag
 * (`struct.occupancy` unless told otherwise), measured by the kernel's own
 * takeoff rule (`measuredValue(…, "qto.area")`, the number `cost.takeoff`
 * totals); dwelling units (any element tagged with a unit type) and parking
 * stalls (a stall count on a deck, bay or zone). Each lands in a column: its
 * design phase (`phaseCreated`), its 4D construction stage, its building, or
 * one column for the project.
 *
 * From the assumptions (passed in, never written to the model): per use, a
 * hard cost and a rent per area, per dwelling unit or per stall, the rentable
 * share, vacancy and operating cost; for the project, soft cost as a share of
 * hard cost, land, the cap rate and a target profit. Counts the model doesn't
 * hold come from the assumptions too, and `sources` says which is which.
 *
 *   hard cost        Σ use rate × GSF, units or stalls the job builds
 *   soft cost        hard cost × soft-cost share
 *   TDC              hard + soft + land
 *   GPR              Σ rent × rentable area, units or stalls, a year
 *   EGI              GPR − vacancy;  NOI  EGI − operating cost
 *   value            NOI ÷ cap rate;  yield on cost  NOI ÷ TDC
 *   profit           value − TDC;  margin  profit ÷ TDC
 *   residual land    what land could cost and still leave the target profit:
 *                    value ÷ (1 + share) − hard − soft  (profit on cost), or
 *                    value × (1 − share) − hard − soft  (profit on value)
 *
 * What was there before the job (the Existing phase or an earlier one) and
 * stays is not work: its area, units and stalls count and earn rent, and it
 * adds no hard cost. That is the rule `cost.price` follows. A count from the
 * assumptions is split between existing and new by the use's floor area, once
 * for the whole count, so the choice of columns never changes the cost.
 *
 * Money is integer minor units (`MoneyAmount`), rounded once per line half
 * away from zero. Deterministic: no clock, no locale-dependent sort.
 */

export type ProFormaColumnBy = "phase" | "stage" | "building" | "none";

/** A money rate: `amount` per area unit (`"ft2"`, `"m2"`), per dwelling `"unit"` or per parking `"stall"`. */
export interface ProFormaRate {
  readonly amount: MoneyAmount;
  readonly per: string;
}

/** A recurring rate: rent or operating cost per `per` each `"month"` or `"year"`. */
export interface ProFormaIncomeRate extends ProFormaRate {
  readonly period: "month" | "year";
}

/** Operating cost as a share of effective gross income, or as a rate. */
export type ProFormaOpex = { readonly shareOfIncome: number } | ProFormaIncomeRate;

/** A count for a use: a total (spread over the columns by the use's floor area) or one per column key. */
export type ProFormaCountInput = number | Readonly<Record<string, number>>;

export interface ProFormaUseInput {
  /** As printed ("Residential"). Absent: the use tag. */
  readonly label?: string;
  readonly hardCost?: ProFormaRate;
  readonly rent?: ProFormaIncomeRate;
  /** Rentable ÷ gross area, 0 to 1, for a rent per area. Absent: 1. */
  readonly efficiency?: number;
  /** Share of rent not collected, 0 to 1. Absent: the project's. */
  readonly vacancy?: number;
  /** Absent: the project's. */
  readonly opex?: ProFormaOpex;
  /** Dwelling units when the model has none tagged for this use. */
  readonly units?: ProFormaCountInput;
  /** Parking stalls when the model has none counted for this use. */
  readonly stalls?: ProFormaCountInput;
}

export interface ProFormaInput {
  /** ISO 4217 code every amount is in ("USD"). */
  readonly currency: string;
  /** One column per design phase (default), construction stage, building, or one for the project. */
  readonly columns?: ProFormaColumnBy;
  /** Assumptions per use tag ("residential", "parking_garage"): only floors with these tags count. */
  readonly uses: Readonly<Record<string, ProFormaUseInput>>;
  /** Net operating income ÷ value, more than 0 and less than 1. */
  readonly capRate: number;
  /** Share of rent not collected, 0 to 1. Absent: 0, with a warning. */
  readonly vacancy?: number;
  /** Absent: none, with a warning. */
  readonly opex?: ProFormaOpex;
  /** Soft cost as a share of hard cost (0.25 is 25%). Absent: 0, with a warning. */
  readonly softCostShare?: number;
  /** Land: a total (spread over the columns by floor area) or one amount per column key. Absent: none. */
  readonly land?: MoneyAmount | Readonly<Record<string, MoneyAmount>>;
  /** The profit the residual land value leaves: a share of total cost or of value. Absent: none. */
  readonly targetProfit?: { readonly share: number; readonly of: "cost" | "value" };
  /** Use tags to leave out without a warning ("struct.roof_ordinary"). */
  readonly ignore?: readonly string[];
  /** Only elements in these groups (ids) count. Absent: the whole model. */
  readonly groups?: readonly string[];
  /** Area unit the summary `table` prints. Absent: `"ft2"`. */
  readonly areaUnit?: string;
  /** Value key holding a floor's use. Absent: `struct.occupancy`. */
  readonly occupancyKey?: string;
  /** Value key that makes an element one dwelling unit of that type. Absent: `development.unit_type`. */
  readonly unitTypeKey?: string;
  /** Value keys holding a stall count, first found wins. Absent: `development.parking_stalls`, `civil.stall_count`. */
  readonly stallCountKeys?: readonly string[];
}

export type ProFormaSourceKind = "model" | "input" | "input_allocated" | "none";

export interface ProFormaSource {
  readonly quantity: "gsf" | "units" | "stalls" | "land";
  readonly column: string;
  readonly use?: string;
  readonly source: ProFormaSourceKind;
  /** Units or stalls; for land, minor units. */
  readonly count?: number;
  readonly area?: Measure;
  /** Up to 20 of the elements it was counted from. */
  readonly elementIds?: readonly string[];
  readonly elementCount?: number;
  readonly note?: string;
}

export interface ProFormaWarning {
  readonly code: "missing_occupancy" | "unmapped_occupancy" | "zero_area" | "count_conflict" | "missing_count" | "unassigned_count" | "demolished" | "unknown_column" | "no_target_profit" | "negative_count" | "no_opex" | "no_vacancy" | "no_soft_cost" | "existing";
  /** The count left out by an unassigned_count or negative_count warning. */
  readonly quantity?: "units" | "stalls";
  readonly message: string;
  readonly ids?: readonly string[];
}

export interface ProFormaAreaRow {
  readonly column: string;
  readonly building: string;
  readonly level: { readonly id: string; readonly name: string } | null;
  readonly use: string;
  readonly area: Measure;
  readonly floors: number;
  readonly elementIds: readonly string[];
}

/** The part of the area, units and stalls that was there before the job: it earns rent and adds no hard cost. */
export interface ProFormaExisting {
  readonly gsf: Measure;
  readonly units: number;
  readonly stalls: number;
  /** Its part of the net operating income, a year. */
  readonly noi: MoneyAmount;
}

export interface ProFormaUseLine {
  readonly use: string;
  readonly label: string;
  readonly gsf: Measure;
  readonly units: number;
  readonly stalls: number;
  readonly existing: ProFormaExisting;
  readonly hardCost: MoneyAmount;
  readonly grossPotentialRent: MoneyAmount;
  readonly vacancy: MoneyAmount;
  readonly effectiveGrossIncome: MoneyAmount;
  readonly operatingExpenses: MoneyAmount;
  readonly noi: MoneyAmount;
}

export interface ProFormaFigures {
  readonly gsf: Measure;
  readonly units: number;
  readonly stalls: number;
  readonly existing: ProFormaExisting;
  readonly hardCost: MoneyAmount;
  readonly softCost: MoneyAmount;
  readonly land: MoneyAmount;
  readonly totalDevelopmentCost: MoneyAmount;
  /** A year's rent at full occupancy. */
  readonly grossPotentialRent: MoneyAmount;
  readonly vacancy: MoneyAmount;
  readonly effectiveGrossIncome: MoneyAmount;
  readonly operatingExpenses: MoneyAmount;
  readonly noi: MoneyAmount;
  /** NOI ÷ TDC; null when TDC is 0. */
  readonly yieldOnCost: number | null;
  /** NOI ÷ cap rate. */
  readonly stabilizedValue: MoneyAmount;
  readonly profit: MoneyAmount;
  /** Profit ÷ TDC; null when TDC is 0. */
  readonly margin: number | null;
  readonly residualLandValue: MoneyAmount;
}

export interface ProFormaColumn extends ProFormaFigures {
  readonly key: string;
  readonly label: string;
  readonly byUse: readonly ProFormaUseLine[];
  /** Modelled dwelling units by type. */
  readonly unitMix: Readonly<Record<string, number>>;
}

export interface ProFormaReport {
  readonly basis: { readonly modelId: string; readonly revision: number };
  readonly currency: string;
  readonly columnBy: ProFormaColumnBy;
  readonly columns: readonly ProFormaColumn[];
  /** Worked from the summed lines of every column. */
  readonly total: ProFormaFigures & { readonly byUse: readonly ProFormaUseLine[]; readonly unitMix: Readonly<Record<string, number>> };
  readonly areas: readonly ProFormaAreaRow[];
  readonly sources: readonly ProFormaSource[];
  readonly warnings: readonly ProFormaWarning[];
  /** The assumptions it used, echoed for the printed summary. Nothing here is stored. */
  readonly assumptions: {
    readonly capRate: number;
    readonly vacancy: number;
    readonly softCostShare: number;
    readonly targetProfit: { readonly share: number; readonly of: "cost" | "value" } | null;
  };
  /** A printable summary: one row per figure, one cell per column and the total. */
  readonly table: { readonly header: readonly string[]; readonly rows: readonly (readonly string[])[] };
}

/** A pro forma input a person must fix. */
export class ProFormaInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProFormaInputError";
  }
}

const DEFAULT_OCCUPANCY_KEY = "struct.occupancy";
/** The civil add-on's parking bay stall count; read by key, the Development add-on imports no other add-on. */
const CIVIL_STALL_COUNT_KEY = "civil.stall_count";
const MAX_IDS = 20;
const ALL = "all";

type Raw = Readonly<Record<string, unknown>>;

function valuesOf(el: BimElement): Raw {
  const v = storedField(el, "values");
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Raw) : {};
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const capIds = (ids: readonly string[]): string[] => [...ids].sort(cmp).slice(0, MAX_IDS);

function share(name: string, v: unknown, { open = false }: { open?: boolean } = {}): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1 || (open && (v === 0 || v === 1))) {
    throw new ProFormaInputError(`${name} is a share ${open ? "more than 0 and less than 1" : "from 0 to 1"} (0.05 is 5%); got ${String(v)}.`);
  }
  return v;
}

function checkMoney(name: string, m: unknown, currency: string): MoneyAmount {
  const o = m as { minor?: unknown; currency?: unknown } | null;
  if (!o || typeof o !== "object" || typeof o.minor !== "number" || !Number.isSafeInteger(o.minor) || typeof o.currency !== "string") {
    throw new ProFormaInputError(`${name} is money: { minor, currency } in whole minor units (cents), like { minor: 25_000, currency: "${currency}" }.`);
  }
  if (o.currency !== currency) throw new ProFormaInputError(`${name} is in ${o.currency}; every amount must be in ${currency}.`);
  return money(o.minor, currency);
}

function checkRate(name: string, r: unknown, currency: string, period: boolean): void {
  const o = r as { amount?: unknown; per?: unknown; period?: unknown } | null;
  if (!o || typeof o !== "object") throw new ProFormaInputError(`${name} is { amount: { minor, currency }, per: "ft2" | "m2" | "unit" | "stall"${period ? ', period: "month" | "year"' : ""} }.`);
  checkMoney(`${name}.amount`, o.amount, currency);
  if (typeof o.per !== "string" || !(o.per === "unit" || o.per === "stall" || unitAllowed("area", o.per))) {
    throw new ProFormaInputError(`${name}.per is "unit", "stall" or an area unit ("ft2", "m2"); got ${JSON.stringify(o.per)}.`);
  }
  if (period && o.period !== "month" && o.period !== "year") throw new ProFormaInputError(`${name}.period is "month" or "year"; got ${JSON.stringify(o.period)}.`);
}

function checkOpex(name: string, o: unknown, currency: string): void {
  if (o && typeof o === "object" && "shareOfIncome" in o) share(`${name}.shareOfIncome`, (o as { shareOfIncome: unknown }).shareOfIncome);
  else checkRate(name, o, currency, true);
}

function checkCount(name: string, c: unknown): void {
  const ok = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  if (ok(c)) return;
  if (c && typeof c === "object" && !Array.isArray(c) && Object.values(c).every(ok)) return;
  throw new ProFormaInputError(`${name} is a count (60) or one per column ({ "phase-1": 40, "phase-2": 20 }); got ${JSON.stringify(c)}.`);
}

/** Refuses a malformed input with what to change. */
export function checkProFormaInput(input: ProFormaInput): void {
  if (!input || typeof input !== "object") throw new ProFormaInputError("Give the pro forma its assumptions: { currency, uses, capRate, … }.");
  if (typeof input.currency !== "string" || !isCurrencyCode(input.currency)) throw new ProFormaInputError(`currency is a three-letter ISO 4217 code ("USD"); got ${JSON.stringify(input.currency)}.`);
  const c = input.currency;
  if (input.columns !== undefined && !["phase", "stage", "building", "none"].includes(input.columns)) {
    throw new ProFormaInputError(`columns is "phase", "stage", "building" or "none"; got ${JSON.stringify(input.columns)}.`);
  }
  if (!input.uses || typeof input.uses !== "object" || Object.keys(input.uses).length === 0) {
    throw new ProFormaInputError('uses names at least one use tag and its assumptions: { residential: { hardCost, rent }, parking_garage: { … } }.');
  }
  share("capRate", input.capRate, { open: true });
  if (input.vacancy !== undefined) share("vacancy", input.vacancy);
  if (input.softCostShare !== undefined && (typeof input.softCostShare !== "number" || !Number.isFinite(input.softCostShare) || input.softCostShare < 0 || input.softCostShare > 5)) {
    throw new ProFormaInputError(`softCostShare is soft cost ÷ hard cost, from 0 to 5 (0.25 is 25%); got ${String(input.softCostShare)}.`);
  }
  if (input.opex !== undefined) checkOpex("opex", input.opex, c);
  if (input.land !== undefined) {
    if (input.land && typeof input.land === "object" && "minor" in input.land) checkMoney("land", input.land, c);
    else if (input.land && typeof input.land === "object") for (const [k, v] of Object.entries(input.land)) checkMoney(`land["${k}"]`, v, c);
    else throw new ProFormaInputError("land is money ({ minor, currency }) or one amount per column.");
  }
  if (input.targetProfit !== undefined) {
    const t = input.targetProfit as { share?: unknown; of?: unknown };
    if (t.of !== "cost" && t.of !== "value") throw new ProFormaInputError(`targetProfit.of is "cost" or "value"; got ${JSON.stringify(t.of)}.`);
    share("targetProfit.share", t.share);
  }
  if (input.areaUnit !== undefined && !unitAllowed("area", input.areaUnit)) throw new ProFormaInputError(`areaUnit is an area unit ("ft2", "m2"); got ${JSON.stringify(input.areaUnit)}.`);
  for (const [use, u] of Object.entries(input.uses)) {
    if (!u || typeof u !== "object") throw new ProFormaInputError(`uses["${use}"] is the use's assumptions: { hardCost, rent, … }.`);
    if (u.hardCost !== undefined) checkRate(`uses["${use}"].hardCost`, u.hardCost, c, false);
    if (u.rent !== undefined) checkRate(`uses["${use}"].rent`, u.rent, c, true);
    if (u.efficiency !== undefined) share(`uses["${use}"].efficiency`, u.efficiency);
    if (u.vacancy !== undefined) share(`uses["${use}"].vacancy`, u.vacancy);
    if (u.opex !== undefined) checkOpex(`uses["${use}"].opex`, u.opex, c);
    if (u.units !== undefined) checkCount(`uses["${use}"].units`, u.units);
    if (u.stalls !== undefined) checkCount(`uses["${use}"].stalls`, u.stalls);
  }
}

/** Splits a whole number over weights by largest remainder: the parts sum to it exactly. */
function apportion(total: number, keys: readonly string[], weightOf: (k: string) => number): Map<string, number> {
  const out = new Map<string, number>();
  if (keys.length === 0) return out;
  const weights = keys.map((k) => Math.max(0, weightOf(k)));
  const sum = weights.reduce((a, b) => a + b, 0);
  const w = sum > 0 ? weights : keys.map(() => 1);
  const wsum = sum > 0 ? sum : keys.length;
  const sign = total < 0 ? -1 : 1;
  const abs = Math.abs(total);
  const raw = w.map((x) => (abs * x) / wsum);
  const floors = raw.map(Math.floor);
  let left = abs - floors.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    floors[i] = (floors[i] ?? 0) + 1;
    left--;
  }
  keys.forEach((k, i) => out.set(k, sign * (floors[i] ?? 0)));
  return out;
}

const neg = (m: MoneyAmount): MoneyAmount => money(-m.minor, m.currency);
const sub = (a: MoneyAmount, b: MoneyAmount): MoneyAmount => addMoney(a, neg(b));
const roundMinor = (x: number): number => Math.sign(x) * Math.round(Math.abs(x));
const ratio = (a: MoneyAmount, b: MoneyAmount): number | null => (b.minor === 0 ? null : a.minor / b.minor);

interface Tally {
  m2: number;
  /** The part of `m2` that was there before the job. */
  existingM2: number;
  floors: string[];
}

interface Counted {
  count: number;
  /** The part of `count` that was there before the job. */
  existing: number;
  ids: string[];
  mix: Map<string, number>;
}

/** The schematic pro forma of the model as it stands. Reads only; nothing is written. */
export function schematicProForma(model: ModelState, input: ProFormaInput): ProFormaReport {
  checkProFormaInput(input);
  const currency = input.currency;
  const columnBy: ProFormaColumnBy = input.columns ?? "phase";
  const occKey = input.occupancyKey ?? DEFAULT_OCCUPANCY_KEY;
  const unitKey = input.unitTypeKey ?? DEVELOPMENT_VALUE.unitType;
  const stallKeys = input.stallCountKeys ?? [DEVELOPMENT_VALUE.parkingStalls, CIVIL_STALL_COUNT_KEY];
  const ignore = new Set(input.ignore ?? []);
  const groups = input.groups ? new Set(input.groups) : null;
  const uses = Object.keys(input.uses).sort(cmp);
  const useOf = (u: string) => {
    const use = input.uses[u];
    if (!use) throw new ProFormaInputError(`uses["${u}"] is the use's assumptions: { hardCost, rent, … }.`);
    return use;
  };
  const elements = model.elements;
  const org = organizationOf(model);
  const warnings: ProFormaWarning[] = [];

  // Columns: key, label and order.
  const columnMeta = new Map<string, { label: string; order: number }>();
  if (columnBy === "phase") org.phases.forEach((p, i) => columnMeta.set(p.id, { label: p.entry.name, order: i }));
  if (columnBy === "stage") {
    constructionStages(elements).forEach((s, i) => columnMeta.set(s.id, { label: s.stage.name, order: i }));
    columnMeta.set("unstaged", { label: "Unstaged", order: Number.MAX_SAFE_INTEGER });
  }
  if (columnBy === "none") columnMeta.set(ALL, { label: "Project", order: 0 });
  const buildingOf = (el: BimElement): string => text(valuesOf(el)[DEVELOPMENT_VALUE.building]) ?? org.groupById.get(groupIdOf(org, el))?.entry.name ?? "General";
  const columnOf = (el: BimElement): string => {
    switch (columnBy) {
      case "phase":
        return phaseCreatedOf(org, el);
      case "stage":
        return constructionStageIdOf(el) ?? "unstaged";
      case "building":
        return buildingOf(el);
      default:
        return ALL;
    }
  };
  const workPhases = new Set(phasesWithWork(model).map((p) => p.id));
  const isExistingPhase = (id: string): boolean => org.phaseIndex.has(id) && !workPhases.has(id);
  /** There before the job, and stays: callers have already left out what a phase demolishes. */
  const isExisting = (el: BimElement): boolean => isExistingPhase(phaseCreatedOf(org, el));
  const inScope = (el: BimElement): boolean => !groups || groups.has(groupIdOf(org, el));

  // 1. Gross floor area: every floor tagged with a use, measured by the takeoff's own rule.
  const tallies = new Map<string, Tally>(); // column \0 building \0 level \0 use
  const levelById = new Map<string, { id: string; name: string; elevationMm: number }>();
  const untagged: string[] = [];
  const unmapped = new Map<string, string[]>();
  const zero: string[] = [];
  const demolished: string[] = [];
  const existing = { floors: [] as string[], units: [] as string[], stalls: [] as string[] };
  for (const el of elementsOfKind(elements, "slab")) {
    if (!inScope(el) || !isFloorAreaSlab(elements, el)) continue;
    if (phaseDemolishedOf(org, el) !== null) {
      demolished.push(el.id);
      continue;
    }
    const use = text(valuesOf(el)[occKey]);
    if (use === null) {
      untagged.push(el.id);
      continue;
    }
    if (ignore.has(use)) continue;
    if (!input.uses[use]) {
      unmapped.set(use, [...(unmapped.get(use) ?? []), el.id]);
      continue;
    }
    const m2 = measuredValue(elements, el.id, "qto.area") ?? 0;
    if (!(m2 > 0)) {
      zero.push(el.id);
      continue;
    }
    const lvl = elementLevel(elements, el);
    if (lvl) levelById.set(lvl.id, { id: lvl.id, name: lvl.name, elevationMm: lvl.elevationMm });
    const key = [columnOf(el), buildingOf(el), lvl?.id ?? "", use].join("\u0000");
    const t = tallies.get(key) ?? { m2: 0, existingM2: 0, floors: [] };
    t.m2 += m2;
    if (isExisting(el)) {
      t.existingM2 += m2;
      if (useOf(use).hardCost) existing.floors.push(el.id);
    }
    t.floors.push(el.id);
    tallies.set(key, t);
  }
  if (untagged.length) warnings.push({ code: "missing_occupancy", message: `${untagged.length} floor${untagged.length === 1 ? " has" : "s have"} no use (${occKey}), so ${untagged.length === 1 ? "it is" : "they are"} left out of the area. Tag each floor with its use, or list the use under ignore.`, ids: capIds(untagged) });
  for (const [use, ids] of [...unmapped].sort((a, b) => cmp(a[0], b[0]))) {
    warnings.push({ code: "unmapped_occupancy", message: `${ids.length} floor${ids.length === 1 ? " is" : "s are"} "${use}", which has no assumptions in uses, so ${ids.length === 1 ? "it is" : "they are"} left out. Add uses["${use}"] or list it under ignore.`, ids: capIds(ids) });
  }
  if (zero.length) warnings.push({ code: "zero_area", message: `${zero.length} tagged floor${zero.length === 1 ? " measures" : "s measure"} no area; check ${zero.length === 1 ? "its" : "their"} outline.`, ids: capIds(zero) });
  if (demolished.length) warnings.push({ code: "demolished", message: `${demolished.length} floor${demolished.length === 1 ? " is" : "s are"} demolished in a phase and left out.`, ids: capIds(demolished) });

  // 2. Dwelling units and parking stalls the model counts.
  const singleUse = (per: string): string | null => {
    const hits = uses.filter((u) => [useOf(u).hardCost?.per, useOf(u).rent?.per, (useOf(u).opex as ProFormaRate | undefined)?.per].includes(per));
    return hits.length === 1 ? hits[0] ?? null : null;
  };
  const unitUse = singleUse("unit");
  const stallUse = singleUse("stall");
  const unitCounts = new Map<string, Counted>(); // column \0 use
  const stallCounts = new Map<string, Counted>();
  const unassignedUnits: string[] = [];
  const unassignedStalls: string[] = [];
  const negativeStalls: string[] = [];
  const add = (into: Map<string, Counted>, el: BimElement, use: string, n: number, type?: string) => {
    const key = `${columnOf(el)}\u0000${use}`;
    const c: Counted = into.get(key) ?? { count: 0, existing: 0, ids: [], mix: new Map() };
    c.count += n;
    if (n > 0 && isExisting(el)) {
      c.existing += n;
      if (useOf(use).hardCost) existing[into === unitCounts ? "units" : "stalls"].push(el.id);
    }
    c.ids.push(el.id);
    if (type !== undefined) c.mix.set(type, (c.mix.get(type) ?? 0) + n);
    into.set(key, c);
  };
  for (const el of elementValues(elements)) {
    const v = valuesOf(el);
    const unitType = text(v[unitKey]);
    let stalls: number | null = null;
    for (const k of stallKeys) {
      const n = v[k];
      if (typeof n === "number" && Number.isFinite(n)) {
        stalls = n;
        break;
      }
    }
    if (unitType === null && stalls === null) continue;
    if (!inScope(el) || phaseDemolishedOf(org, el) !== null) continue;
    const own = text(v[occKey]);
    if (unitType !== null) {
      const use = own !== null && input.uses[own] ? own : unitUse;
      if (use === null) unassignedUnits.push(el.id);
      else add(unitCounts, el, use, 1, unitType);
    }
    if (stalls !== null) {
      if (stalls < 0) {
        negativeStalls.push(el.id);
        continue;
      }
      const use = own !== null && input.uses[own] ? own : stallUse;
      if (use === null) unassignedStalls.push(el.id);
      else add(stallCounts, el, use, Math.round(stalls));
    }
  }
  if (unassignedUnits.length) warnings.push({ code: "unassigned_count", quantity: "units", message: `${unassignedUnits.length} dwelling unit${unassignedUnits.length === 1 ? "" : "s"} could not be given a use: tag ${unassignedUnits.length === 1 ? "it" : "them"} with ${occKey}, or price exactly one use per "unit".`, ids: capIds(unassignedUnits) });
  if (unassignedStalls.length) warnings.push({ code: "unassigned_count", quantity: "stalls", message: `${unassignedStalls.length} element${unassignedStalls.length === 1 ? "" : "s"} with a stall count could not be given a use: tag ${unassignedStalls.length === 1 ? "it" : "them"} with ${occKey}, or price exactly one use per "stall".`, ids: capIds(unassignedStalls) });
  if (negativeStalls.length) warnings.push({ code: "negative_count", quantity: "stalls", message: `${negativeStalls.length} stall count${negativeStalls.length === 1 ? " is" : "s are"} below zero and left out.`, ids: capIds(negativeStalls) });

  const existingIds = [...new Set([...existing.floors, ...existing.units, ...existing.stalls])];
  if (existingIds.length) {
    const some = (n: number, one: string, many: string) => (n === 0 ? [] : [`${n} ${n === 1 ? one : many}`]);
    // A deck that holds a stall count is already named as a floor.
    const floors = new Set(existing.floors);
    const what = [
      ...some(floors.size, "floor", "floors"),
      ...some(existing.units.filter((id) => !floors.has(id)).length, "dwelling unit", "dwelling units"),
      ...some(existing.stalls.filter((id) => !floors.has(id)).length, "element with a stall count", "elements with a stall count"),
    ].join(" and ");
    const one = existingIds.length === 1;
    const phases = org.phases.filter((p) => isExistingPhase(p.id)).map((p) => `"${p.entry.name}"`).join(" or ");
    warnings.push({ code: "existing", message: `${what} ${one ? "was" : "were"} there before the job (phase ${phases}), so ${one ? "it counts" : "they count"} toward area, units, stalls and rent and ${one ? "adds" : "add"} no hard cost. If the job builds ${one ? "it, move it" : "any of them, move those"} to a later phase.`, ids: capIds(existingIds) });
  }

  // 3. The columns: every key the model or an input names, in phase or stage order, then by name.
  const keys = new Set<string>();
  for (const counted of [tallies, unitCounts, stallCounts]) {
    for (const k of counted.keys()) {
      const [column = k] = k.split("\u0000");
      keys.add(column);
    }
  }
  const inputKeys = new Set<string>();
  for (const u of uses) {
    for (const c of [useOf(u).units, useOf(u).stalls]) if (c !== undefined && typeof c === "object") for (const k of Object.keys(c)) inputKeys.add(k);
  }
  if (input.land && !("minor" in input.land)) for (const k of Object.keys(input.land)) inputKeys.add(k);
  for (const k of inputKeys) {
    if (!keys.has(k) && !columnMeta.has(k)) {
      warnings.push({ code: "unknown_column", message: `An input names column "${k}", which is no ${columnBy === "none" ? `column (use "${ALL}")` : columnBy} in this model; it is shown as its own column.` });
    }
    keys.add(k);
  }
  if (columnBy === "none") keys.add(ALL);
  const order = (k: string) => columnMeta.get(k)?.order ?? Number.MAX_SAFE_INTEGER - 1;
  const columnKeys = [...keys].sort((a, b) => order(a) - order(b) || cmp(a, b));
  const labelOf = (k: string) => columnMeta.get(k)?.label ?? k;

  // GSF per (column, use) and per column.
  const gsf = new Map<string, number>();
  const existingGsf = new Map<string, number>();
  const gsfIds = new Map<string, string[]>();
  for (const [k, t] of tallies) {
    const [col, , , use] = k.split("\u0000");
    const key = `${col}\u0000${use}`;
    gsf.set(key, (gsf.get(key) ?? 0) + t.m2);
    existingGsf.set(key, (existingGsf.get(key) ?? 0) + t.existingM2);
    gsfIds.set(key, [...(gsfIds.get(key) ?? []), ...t.floors]);
  }
  const gsfOf = (col: string, use: string) => gsf.get(`${col}\u0000${use}`) ?? 0;
  const existingGsfOf = (col: string, use: string) => existingGsf.get(`${col}\u0000${use}`) ?? 0;
  const newGsfOf = (col: string, use: string) => Math.max(0, gsfOf(col, use) - existingGsfOf(col, use));
  const columnGsf = (col: string) => uses.reduce((a, u) => a + gsfOf(col, u), 0);

  const sources: ProFormaSource[] = [];
  for (const col of columnKeys) {
    for (const use of uses) {
      const m2 = gsfOf(col, use);
      if (m2 > 0) {
        const ids = gsfIds.get(`${col}\u0000${use}`) ?? [];
        sources.push({ quantity: "gsf", column: col, use, source: "model", area: measure("area", m2, "m2"), elementIds: capIds(ids), elementCount: ids.length });
      }
    }
  }

  // Units and stalls: the model's count, else the input's, and say which.
  /**
   * A count from the inputs says nothing of phases: the use's floor area says how much of it is existing. That is
   * worked once for the whole count and then shared among the columns, so how the report is split never changes what
   * the job builds. Columns keep their counts, except where a spread total put more on columns that are all existing
   * (or all new) than there is: `counts` is corrected in place.
   */
  const splitExisting = (counts: Map<string, number>, use: string, spread: boolean): Map<string, number> => {
    const cols = [...counts.keys()];
    const countOfCol = (c: string) => counts.get(c) ?? 0;
    const sum = (list: readonly string[], of: (c: string) => number) => list.reduce((a, c) => a + of(c), 0);
    const areaOf = new Map(cols.map((c) => [c, gsfOf(c, use)]));
    const area = sum(cols, (c) => areaOf.get(c) ?? 0);
    const existingShare = (c: string): number => {
      if (columnBy === "phase" && isExistingPhase(c)) return 1;
      const was = existingGsfOf(c, use);
      return was === 0 ? 0 : newGsfOf(c, use) === 0 ? 1 : was / gsfOf(c, use);
    };
    const total = sum(cols, countOfCol);
    // A spread total follows the floor area itself, not the rounded count each column got of it.
    const weight = (c: string) => (spread && area > 0 ? areaOf.get(c) ?? 0 : countOfCol(c));
    // To a millionth, so adding the same floors in another order can't tip a tie.
    const part = (of: (c: string) => number) => Math.round(sum(cols, (c) => weight(c) * of(c)) * 1e6);
    const parts: Readonly<Record<string, number>> = { existing: part(existingShare), new: part((c) => 1 - existingShare(c)) };
    const target = parts.existing ? apportion(total, ["existing", "new"], (k) => parts[k] ?? 0).get("existing") ?? 0 : 0;

    const most = (list: readonly string[], of: (c: string) => number): string | undefined => list.reduce<string | undefined>((best, c) => (best === undefined || of(c) > of(best) + 1e-9 ? c : best), undefined);
    const due = (c: string) => (area > 0 ? (total * (areaOf.get(c) ?? 0)) / area : countOfCol(c)) - countOfCol(c);
    const move = (from: readonly string[], to: readonly string[], n: number) => {
      for (let i = 0; i < n; i++) {
        const a = most(from.filter((c) => countOfCol(c) > 0), (c) => -due(c));
        const b = most(to, due);
        if (a === undefined || b === undefined) return;
        counts.set(a, countOfCol(a) - 1);
        counts.set(b, countOfCol(b) + 1);
      }
    };
    if (spread) {
      const allExisting = cols.filter((c) => existingShare(c) === 1);
      const allNew = cols.filter((c) => existingShare(c) === 0);
      move(allExisting, cols.filter((c) => existingShare(c) < 1), sum(allExisting, countOfCol) - target);
      move(allNew, cols.filter((c) => existingShare(c) > 0), target - (total - sum(allNew, countOfCol)));
    }

    const out = new Map(cols.map((c) => [c, Math.floor(countOfCol(c) * existingShare(c) + 1e-9)]));
    const got = (c: string) => out.get(c) ?? 0;
    const short = (c: string) => countOfCol(c) * existingShare(c) - got(c);
    for (let left = target - sum(cols, got); left !== 0; left -= Math.sign(left)) {
      const c = left > 0
        ? most(cols.filter((k) => existingShare(k) > 0 && got(k) < countOfCol(k)), short)
        : most(cols.filter((k) => existingShare(k) < 1 && got(k) > 0), (k) => -short(k));
      if (c === undefined) break;
      out.set(c, got(c) + Math.sign(left));
    }
    return out;
  };
  const resolveCount = (quantity: "units" | "stalls", counted: Map<string, Counted>, inputOf: (u: ProFormaUseInput) => ProFormaCountInput | undefined, perWord: string) => {
    const out = new Map<string, { count: number; existing: number }>();
    for (const use of uses) {
      const given = inputOf(useOf(use));
      const allocated = typeof given === "number" ? apportion(Math.round(given), columnKeys, (k) => gsfOf(k, use)) : null;
      if (typeof given === "number" && columnKeys.length > 1 && columnKeys.every((k) => gsfOf(k, use) === 0)) {
        warnings.push({ code: "missing_count", message: `uses["${use}"].${quantity} is a total, but the model has no "${use}" floor area to spread it by, so it is split evenly over the columns.` });
      }
      // The columns whose count comes from the inputs, and how much of each is existing. A modelled count wins.
      const inputCounts = new Map<string, number>();
      for (const col of columnKeys) {
        if ((counted.get(`${col}\u0000${use}`)?.count ?? 0) > 0) continue;
        const n = allocated ? allocated.get(col) : given !== undefined && typeof given === "object" ? given[col] : undefined;
        if (n !== undefined) inputCounts.set(col, Math.round(n));
      }
      const existingInputs = splitExisting(inputCounts, use, allocated !== null);
      const earns = [useOf(use).rent?.per, (useOf(use).opex as ProFormaRate | undefined)?.per].includes(perWord);
      for (const col of columnKeys) {
        const priced = earns || (useOf(use).hardCost?.per === perWord && newGsfOf(col, use) > 0);
        const model = counted.get(`${col}\u0000${use}`);
        const fromInput = inputCounts.get(col) ?? (allocated ? allocated.get(col) : given !== undefined && typeof given === "object" ? given[col] : undefined);
        const key = `${col}\u0000${use}`;
        if (model && model.count > 0) {
          out.set(key, { count: model.count, existing: model.existing });
          sources.push({ quantity, column: col, use, source: "model", count: model.count, elementIds: capIds(model.ids), elementCount: model.ids.length });
          if (fromInput !== undefined && Math.round(fromInput) !== model.count) {
            warnings.push({ code: "count_conflict", message: `${labelOf(col)}, ${useOf(use).label ?? use}: the model counts ${model.count} ${quantity}, the input says ${Math.round(fromInput)}. The model's count is used; update the model or the input.`, ids: capIds(model.ids) });
          }
        } else if (fromInput !== undefined && fromInput > 0) {
          const count = Math.round(fromInput);
          const was = existingInputs.get(col) ?? 0;
          out.set(key, { count, existing: was });
          const notes = [...(allocated ? [`${Math.round(given as number)} in all, spread by floor area`] : []), ...(was > 0 ? [`${was} existing, with no hard cost`] : [])];
          sources.push({ quantity, column: col, use, source: allocated ? "input_allocated" : "input", count, ...(notes.length ? { note: notes.join("; ") } : {}) });
        } else if (priced && gsfOf(col, use) > 0) {
          out.set(key, { count: 0, existing: 0 });
          sources.push({ quantity, column: col, use, source: "none", count: 0 });
          warnings.push({ code: "missing_count", message: `${labelOf(col)}, ${useOf(use).label ?? use}: a rate is per ${perWord}, but neither the model nor the input gives any ${quantity}. Tag them in the model or give uses["${use}"].${quantity}.` });
        }
      }
    }
    return out;
  };
  const units = resolveCount("units", unitCounts, (u) => u.units, "unit");
  const stalls = resolveCount("stalls", stallCounts, (u) => u.stalls, "stall");
  type Resolved = ReturnType<typeof resolveCount>;
  const countOf = (m: Resolved, col: string, use: string) => m.get(`${col}\u0000${use}`)?.count ?? 0;
  const existingCountOf = (m: Resolved, col: string, use: string) => m.get(`${col}\u0000${use}`)?.existing ?? 0;

  // Land per column.
  const landBy = new Map<string, MoneyAmount>();
  if (input.land && "minor" in input.land) {
    const total = input.land as MoneyAmount;
    const split = apportion(total.minor, columnKeys, columnGsf);
    for (const col of columnKeys) {
      const m = money(split.get(col) ?? 0, currency);
      landBy.set(col, m);
      sources.push({ quantity: "land", column: col, source: columnKeys.length > 1 ? "input_allocated" : "input", count: m.minor, ...(columnKeys.length > 1 ? { note: `${formatMoney(total)} in all, spread by floor area` } : {}) });
    }
  } else if (input.land) {
    const per = input.land as Readonly<Record<string, MoneyAmount>>;
    for (const col of columnKeys) {
      if (per[col]) {
        landBy.set(col, money(per[col].minor, currency));
        sources.push({ quantity: "land", column: col, source: "input", count: per[col].minor });
      }
    }
  }

  // 4. Money.
  const zeroM = zeroMoney(currency);
  const qtyFor = (rate: ProFormaRate, col: string, use: string, areaShare: number): number => {
    if (rate.per === "unit") return countOf(units, col, use);
    if (rate.per === "stall") return countOf(stalls, col, use);
    return convert(gsfOf(col, use) * areaShare, "m2", rate.per as UnitCode);
  };
  /** The same, for only what was there before the job. */
  const existingFor: typeof qtyFor = (rate, col, use, areaShare) => {
    if (rate.per === "unit") return existingCountOf(units, col, use);
    if (rate.per === "stall") return existingCountOf(stalls, col, use);
    return convert(existingGsfOf(col, use) * areaShare, "m2", rate.per as UnitCode);
  };
  /** What a hard cost rate multiplies: only what the job builds. */
  const builtFor = (rate: ProFormaRate, col: string, use: string): number => {
    if (rate.per === "unit") return countOf(units, col, use) - existingCountOf(units, col, use);
    if (rate.per === "stall") return countOf(stalls, col, use) - existingCountOf(stalls, col, use);
    return convert(newGsfOf(col, use), "m2", rate.per as UnitCode);
  };
  const perYear = (r: ProFormaIncomeRate) => (r.period === "month" ? 12 : 1);
  const vacancyShare = input.vacancy ?? 0;
  const softShare = input.softCostShare ?? 0;
  /** A year's income from what `qty` counts: all of a use, or only its existing part. */
  const incomeOf = (col: string, use: string, qty: typeof qtyFor) => {
    const u = useOf(use);
    const grossPotentialRent = u.rent ? multiplyMoney(checkMoney("rent", u.rent.amount, currency), qty(u.rent, col, use, u.efficiency ?? 1) * perYear(u.rent)) : zeroM;
    const vacancy = multiplyMoney(grossPotentialRent, u.vacancy ?? vacancyShare);
    const effectiveGrossIncome = sub(grossPotentialRent, vacancy);
    const opex = u.opex ?? input.opex;
    const operatingExpenses = !opex ? zeroM : "shareOfIncome" in opex ? multiplyMoney(effectiveGrossIncome, opex.shareOfIncome) : multiplyMoney(checkMoney("opex", opex.amount, currency), qty(opex, col, use, 1) * perYear(opex));
    return { grossPotentialRent, vacancy, effectiveGrossIncome, operatingExpenses, noi: sub(effectiveGrossIncome, operatingExpenses) };
  };
  const useLine = (col: string, use: string): ProFormaUseLine => {
    const u = useOf(use);
    const hardCost = u.hardCost ? multiplyMoney(checkMoney("hardCost", u.hardCost.amount, currency), builtFor(u.hardCost, col, use)) : zeroM;
    return {
      use,
      label: u.label ?? use,
      gsf: measure("area", gsfOf(col, use), "m2"),
      units: countOf(units, col, use),
      stalls: countOf(stalls, col, use),
      existing: { gsf: measure("area", existingGsfOf(col, use), "m2"), units: existingCountOf(units, col, use), stalls: existingCountOf(stalls, col, use), noi: incomeOf(col, use, existingFor).noi },
      hardCost,
      ...incomeOf(col, use, qtyFor),
    };
  };
  const cap = input.capRate;
  const target = input.targetProfit ?? null;
  if (!target) warnings.push({ code: "no_target_profit", message: "No targetProfit given, so the residual land value leaves no developer profit." });
  // A cost nobody gave is not a cost of zero: the figures stand, and say what they leave out. A given 0 is an answer.
  const earning = uses.filter((u) => useOf(u).rent);
  const named = (list: readonly string[]) => list.map((u) => useOf(u).label ?? u).join(", ");
  const noOpex = input.opex ? [] : earning.filter((u) => !useOf(u).opex);
  if (noOpex.length) warnings.push({ code: "no_opex", message: `No opex given for ${named(noOpex)}, so net operating income and value take off no operating cost.` });
  const noVacancy = input.vacancy !== undefined ? [] : earning.filter((u) => useOf(u).vacancy === undefined);
  if (noVacancy.length) warnings.push({ code: "no_vacancy", message: `No vacancy given for ${named(noVacancy)}, so all of the rent counts as collected.` });
  if (input.softCostShare === undefined && uses.some((u) => useOf(u).hardCost)) warnings.push({ code: "no_soft_cost", message: "No softCostShare given, so total development cost has no soft cost." });
  const existingIn = (lines: readonly ProFormaUseLine[]): ProFormaExisting => ({
    gsf: measure("area", lines.reduce((a, l) => a + l.existing.gsf.value, 0), "m2"),
    units: lines.reduce((a, l) => a + l.existing.units, 0),
    stalls: lines.reduce((a, l) => a + l.existing.stalls, 0),
    noi: lines.reduce((a, l) => addMoney(a, l.existing.noi), zeroM),
  });
  const figures = (lines: readonly ProFormaUseLine[], land: MoneyAmount): ProFormaFigures => {
    const sum = (pick: (l: ProFormaUseLine) => MoneyAmount) => lines.reduce((a, l) => addMoney(a, pick(l)), zeroM);
    const hardCost = sum((l) => l.hardCost);
    const softCost = multiplyMoney(hardCost, softShare);
    const totalDevelopmentCost = addMoney(addMoney(hardCost, softCost), land);
    const noi = sum((l) => l.noi);
    const stabilizedValue = money(roundMinor(noi.minor / cap), currency);
    const profit = sub(stabilizedValue, totalDevelopmentCost);
    const buildCost = addMoney(hardCost, softCost);
    const residualLandValue = !target
      ? sub(stabilizedValue, buildCost)
      : target.of === "cost"
        ? sub(money(roundMinor(stabilizedValue.minor / (1 + target.share)), currency), buildCost)
        : sub(multiplyMoney(stabilizedValue, 1 - target.share), buildCost);
    return {
      gsf: measure("area", lines.reduce((a, l) => a + l.gsf.value, 0), "m2"),
      units: lines.reduce((a, l) => a + l.units, 0),
      stalls: lines.reduce((a, l) => a + l.stalls, 0),
      existing: existingIn(lines),
      hardCost,
      softCost,
      land,
      totalDevelopmentCost,
      grossPotentialRent: sum((l) => l.grossPotentialRent),
      vacancy: sum((l) => l.vacancy),
      effectiveGrossIncome: sum((l) => l.effectiveGrossIncome),
      operatingExpenses: sum((l) => l.operatingExpenses),
      noi,
      yieldOnCost: ratio(noi, totalDevelopmentCost),
      stabilizedValue,
      profit,
      margin: ratio(profit, totalDevelopmentCost),
      residualLandValue,
    };
  };
  const mixOf = (counted: Iterable<[string, Counted]>, col: string | null): Record<string, number> => {
    const mix = new Map<string, number>();
    for (const [k, c] of counted) {
      if (col !== null && k.split("\u0000")[0] !== col) continue;
      for (const [t, n] of c.mix) mix.set(t, (mix.get(t) ?? 0) + n);
    }
    return Object.fromEntries([...mix].sort((a, b) => cmp(a[0], b[0])));
  };
  const columns: ProFormaColumn[] = columnKeys.map((key) => {
    const byUse = uses.map((u) => useLine(key, u));
    return { key, label: labelOf(key), byUse, unitMix: mixOf(unitCounts, key), ...figures(byUse, landBy.get(key) ?? zeroM) };
  });
  const totalByUse: ProFormaUseLine[] = uses.map((use) => {
    const of = columns.map((c) => useLineOf(c.byUse, use));
    const s = (pick: (l: ProFormaUseLine) => MoneyAmount) => of.reduce((a, l) => addMoney(a, pick(l)), zeroM);
    return {
      use,
      label: useOf(use).label ?? use,
      gsf: measure("area", of.reduce((a, l) => a + l.gsf.value, 0), "m2"),
      units: of.reduce((a, l) => a + l.units, 0),
      stalls: of.reduce((a, l) => a + l.stalls, 0),
      existing: existingIn(of),
      hardCost: s((l) => l.hardCost),
      grossPotentialRent: s((l) => l.grossPotentialRent),
      vacancy: s((l) => l.vacancy),
      effectiveGrossIncome: s((l) => l.effectiveGrossIncome),
      operatingExpenses: s((l) => l.operatingExpenses),
      noi: s((l) => l.noi),
    };
  });
  const totalLand = columns.reduce((a, c) => addMoney(a, c.land), zeroM);
  const total = { byUse: totalByUse, unitMix: mixOf(unitCounts, null), ...figures(totalByUse, totalLand) };

  // 5. Areas by building and level, for the printed breakdown.
  const areas: ProFormaAreaRow[] = [...tallies]
    .map(([k, t]) => {
      const [column, building, levelId, use] = k.split("\u0000") as [string, string, string, string];
      const lvl = levelId ? levelById.get(levelId) : undefined;
      return { column, building, level: lvl ? { id: lvl.id, name: lvl.name } : null, use, area: measure("area", t.m2, "m2"), floors: t.floors.length, elementIds: capIds(t.floors), elevation: lvl?.elevationMm ?? 0 };
    })
    .sort((a, b) => order(a.column) - order(b.column) || cmp(a.column, b.column) || cmp(a.building, b.building) || a.elevation - b.elevation || cmp(a.level?.id ?? "", b.level?.id ?? "") || cmp(a.use, b.use))
    .map(({ elevation: _e, ...row }) => row);

  return {
    basis: { modelId: model.modelId, revision: model.revision as number },
    currency,
    columnBy,
    columns,
    total,
    areas,
    sources,
    warnings,
    assumptions: { capRate: cap, vacancy: vacancyShare, softCostShare: softShare, targetProfit: target },
    table: summaryTable(columns, total, uses.map((u) => ({ use: u, label: useOf(u).label ?? u })), input.areaUnit ?? "ft2"),
  };
}

const pct = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(2)}%`);
const whole = (n: number) => Math.round(n).toLocaleString("en-US");

/** A use's line of a column. Leaving one out would lower the totals, so a missing line stops the pro forma. */
function useLineOf(lines: readonly ProFormaUseLine[], use: string): ProFormaUseLine {
  const line = lines.find((l) => l.use === use);
  if (!line) throw new Error(`The pro forma has a column with no line for "${use}".`);
  return line;
}

function summaryTable(columns: readonly ProFormaColumn[], total: ProFormaFigures & { readonly byUse: readonly ProFormaUseLine[] }, uses: readonly { use: string; label: string }[], areaUnit: string) {
  const all: readonly (ProFormaFigures & { readonly byUse: readonly ProFormaUseLine[] })[] = [...columns, total];
  const unitLabel = areaUnit === "ft2" ? "SF" : areaUnit === "m2" ? "m²" : areaUnit;
  const area = (m: Measure) => whole(convert(m.value, "m2", areaUnit as UnitCode));
  const row = (label: string, cell: (f: ProFormaFigures & { readonly byUse: readonly ProFormaUseLine[] }) => string): string[] => [label, ...all.map(cell)];
  const rows: string[][] = [
    ...uses.map(({ use, label }) => row(`GSF ${label} (${unitLabel})`, (f) => area(useLineOf(f.byUse, use).gsf))),
    row(`GSF total (${unitLabel})`, (f) => area(f.gsf)),
    row("Dwelling units", (f) => whole(f.units)),
    row("Parking stalls", (f) => whole(f.stalls)),
    // Only when there is any: these explain a hard cost lower than the rate times the area, units or stalls above.
    ...(total.existing.gsf.value > 0 ? [row(`Existing GSF, no hard cost (${unitLabel})`, (f) => area(f.existing.gsf))] : []),
    ...(total.existing.units > 0 ? [row("Existing units, no hard cost", (f) => whole(f.existing.units))] : []),
    ...(total.existing.stalls > 0 ? [row("Existing stalls, no hard cost", (f) => whole(f.existing.stalls))] : []),
    row("Hard cost", (f) => formatMoney(f.hardCost)),
    row("Soft cost", (f) => formatMoney(f.softCost)),
    row("Land", (f) => formatMoney(f.land)),
    row("Total development cost", (f) => formatMoney(f.totalDevelopmentCost)),
    row("Gross potential rent / yr", (f) => formatMoney(f.grossPotentialRent)),
    row("Vacancy", (f) => formatMoney(f.vacancy)),
    row("Effective gross income", (f) => formatMoney(f.effectiveGrossIncome)),
    row("Operating expenses", (f) => formatMoney(f.operatingExpenses)),
    row("Net operating income", (f) => formatMoney(f.noi)),
    row("Yield on cost", (f) => pct(f.yieldOnCost)),
    row("Stabilized value", (f) => formatMoney(f.stabilizedValue)),
    row("Profit", (f) => formatMoney(f.profit)),
    row("Margin on cost", (f) => pct(f.margin)),
    row("Residual land value", (f) => formatMoney(f.residualLandValue)),
  ];
  return { header: ["Line item", ...columns.map((c) => c.label), "Total"], rows };
}
