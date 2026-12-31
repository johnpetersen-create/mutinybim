import { sha384Digest, utf8Bytes } from "@permitzip/bim-authorship";
import { canonicalJson } from "../canonical";
import { addMoney, convert, money, multiplyMoney, unitCandidates, zeroMoney, type MoneyAmount, type UnitCode } from "@permitzip/bim-units";
import { resolveClassification } from "../classification/resolve";
import { activePackSet, modelPackSet, withPackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { countAssumed, sumAssumed, withAssumed, type AssumedQuantity } from "../qto/assumed";
import { constructionStageIdOf, priceScopeOf, qtoGroupOf } from "../qto/group";
import { measureClassOf, measureElement } from "../qto/measure";
import { takeoffElementLines, takeoffElementsAlike, takeoffTotals, type TakeoffTotal } from "../qto/takeoff";
import type { CostBasis, CostBasisLevel, CostParty, CostProvenance, CostRate, CostRateBreakdown, CostSourceDef, Money } from "../qto/types";
import { activeClassRegistry } from "../registry";
import { elementValues, isLiveElement } from "../store";
import type { BimElement, ModelState } from "../types";
import { phaseWorkScope, type CostWork, type PhaseWorkScope } from "./phase-work";
import { costSourceFor, type ReaderCostSources, type ReaderParty } from "./sources";
import { checkRateBreakdown, type RateBreakdownGap } from "./rate-breakdown";

/** Extended cost-component breakdown computed for a line or entire takeoff when rates supply breakdowns. */
export interface PricedBreakdownTotals {
  readonly material: Money;
  readonly labor: Money;
  readonly laborHours: number;
  readonly crews?: readonly string[];
  readonly equipment: Money;
  readonly subcontract: Money;
  readonly indirects: Money;
  readonly markup: Money;
}

export interface PricedLine {
  /** "demolition": taking it out, at the list's demolition rate. Absent: new work. */
  readonly work?: "demolition";
  /** The takeoff line it priced (`TakeoffTotal.key`), after "demolition" for demolished work. */
  readonly takeoffKey: string;
  readonly system: string;
  readonly code: string;
  readonly classId?: string | null;
  readonly sizeGroup?: string | null;
  readonly systemId?: string | null;
  readonly systemKind?: string | null;
  readonly stageId: string | null;
  readonly typeId: string | null;
  readonly measure: string;
  /** In the rate's `per` unit. */
  readonly quantity: number;
  readonly per: string;
  /** What the quantity is measured from, in words, and how many elements it adds. */
  readonly quantityFrom: {
    readonly from: string;
    readonly elementCount: number;
    /** The elements among them whose quantity rests on a value nobody stated. Present only when there are some. */
    readonly assumed?: readonly AssumedQuantity[];
  };
  readonly unitRate: Money;
  readonly amount: Money;
  /** Present when the matched rate carries Material/Labor/Equipment/Subcontract/OH&P breakdown. */
  readonly breakdown?: PricedBreakdownTotals;
  readonly description?: string;
  readonly provenance: CostProvenance;
}

/** Completeness of a pricing run so callers never mistake `$0.00` for "nothing priced" or miss omitted scope. */
export type PricingCoverageStatus = "complete" | "partial" | "unpriced";

export interface PricingCoverage {
  readonly status: PricingCoverageStatus;
  readonly pricedCount: number;
  readonly unpricedCount: number;
}

export function pricingCoverage(pricedCount: number, unpricedCount: number): PricingCoverage {
  const status: PricingCoverageStatus = unpricedCount === 0 ? "complete" : pricedCount === 0 ? "unpriced" : "partial";
  return { status, pricedCount, unpricedCount };
}

/** A takeoff line no rate in the source priced, named so a person sees what is missing. */
export interface UnpricedLine {
  /** "demolition": taking it out, at the list's demolition rate. Absent: new work. */
  readonly work?: "demolition";
  readonly takeoffKey: string;
  readonly groupLabel: string;
  readonly measure: string;
  readonly reason: string;
  readonly system?: string;
  readonly code?: string;
  readonly classId?: string | null;
  readonly sizeGroup?: string | null;
  readonly systemId?: string | null;
  readonly systemKind?: string | null;
  readonly stageId?: string | null;
  readonly typeId?: string | null;
  readonly elementCount?: number;
  /** Set when the elements were left out because the source rates them in more than one code system: their codes in the other systems. */
  readonly alsoCoded?: readonly { readonly system: string; readonly code: string }[];
  /** The elements themselves, when `alsoCoded` or `unmeasured` is set, or when the rest of their group is priced. */
  readonly elementIds?: readonly string[];
  /**
   * Set when the takeoff has no quantity for the elements, so no rate can
   * price them: "failed" when measuring them threw an error, "no_quantity"
   * when nothing measures them.
   */
  readonly unmeasured?: "failed" | "no_quantity";
}

/**
 * Elements one code (or class or type) priced by more than one measure, such
 * as pipe charged by length and again by count. All of it is in the total,
 * because some price lists mean it; this names it so a person can check.
 */
export interface PricedTwice {
  /** "demolition": taking it out, at the list's demolition rate. Absent: new work. */
  readonly work?: "demolition";
  readonly system: string;
  readonly code: string;
  readonly classId: string | null;
  /** The `qto.*` measures that each priced these elements. */
  readonly measures: readonly string[];
  readonly elementIds: readonly string[];
  readonly message: string;
}

/**
 * Elements priced by a quantity that rests on a value nobody stated, such as
 * a thickness. They are in the total; this names them so a person can state it.
 */
export interface PricedAssumption {
  /** "demolition": taking it out, at the list's demolition rate. Absent: new work. */
  readonly work?: "demolition";
  readonly system: string;
  readonly code: string;
  readonly classId: string | null;
  readonly measure: string;
  /** What was assumed, in words. */
  readonly basis: string;
  readonly elementIds: readonly string[];
  readonly message: string;
}

export interface DerivedTotalProvenance extends CostProvenance {
  /** The priced lines it adds (`PricedLine.takeoffKey`). */
  readonly lines: readonly string[];
}

/**
 * A code or native takeoff group (and stage) that the source has no rate for at
 * all. Shown as "no price", never as zero, and never added to the total.
 */
export interface NoRateLine {
  /** "demolition": taking it out, at the list's demolition rate. Absent: new work. */
  readonly work?: "demolition";
  readonly system: string;
  readonly code: string;
  readonly stageId: string | null;
  readonly groupLabel: string;
  readonly elementCount: number;
  readonly sizeGroup?: string | null;
  readonly systemId?: string | null;
  readonly systemKind?: string | null;
}

/** Elements that were there before the work and stay. Listed so nobody wonders where they went; not a missing price. */
export interface ExistingLine {
  readonly system: string;
  readonly code: string;
  readonly groupLabel: string;
  readonly elementCount: number;
}

/** Elements built and demolished in the same phase, priced as new work and as demolition. */
export interface TemporaryWork {
  readonly elementIds: readonly string[];
  readonly message: string;
}

export interface PricedTakeoff {
  /** Identity of the exact rate snapshot used here. Absent on historical takeoffs. */
  readonly rateSnapshot?: string;
  /** When present, the one phase whose work is priced and pinned. */
  readonly phaseId?: string;
  readonly source: { readonly id: string; readonly party: CostParty; readonly basis: CostBasis; readonly basisLevel?: CostBasisLevel; readonly currency: string; readonly effectiveDate: string };
  readonly lines: readonly PricedLine[];
  readonly unpriced: readonly UnpricedLine[];
  /** Codes or native groups the model measures that the source has no rate for. */
  readonly noRate: readonly NoRateLine[];
  readonly total: Money;
  /** Whether every scoped takeoff group was priced, only some were priced, or none matched. */
  readonly coverage: PricingCoverage;
  /** Present when at least one priced line carries a structured Material/Labor/Equipment/OH&P breakdown. */
  readonly breakdownTotals?: PricedBreakdownTotals;
  /**
   * Rates that priced a line here whose breakdown doesn't add up to their unit rate (beyond rounding).
   * Present only when there is one. The amounts still use the unit rate; this says the breakdown shown beside them is off.
   */
  readonly breakdownGaps?: readonly RateBreakdownGap[];
  /** Elements priced by more than one measure of one code. Present only when there is one. */
  readonly pricedTwice?: readonly PricedTwice[];
  /** Elements priced by an assumed quantity. They don't change `coverage`: they have a price. Present only when there is one. */
  readonly assumed?: readonly PricedAssumption[];
  /** Existing work that stays, by code or native group: not priced, and not counted in `coverage`. Present only when there is some. */
  readonly existing?: readonly ExistingLine[];
  /** Present only when something is built and demolished in the same phase. */
  readonly temporary?: TemporaryWork;
  readonly totalProvenance: DerivedTotalProvenance;
}

export interface PriceTakeoffOptions {
  /** Sources held only in the reader's process (see `ReaderCostSources`). */
  readonly sources?: ReaderCostSources;
  /** Price this phase's work alone. Absent: every phase after Existing. */
  readonly phaseId?: string;
}

/** Canonical `(system, code)` identity for a native (non-classified) takeoff line. */
export function nativeLineIdentity(line: TakeoffTotal): { readonly system: string; readonly code: string } {
  if (line.classId) return { system: "class", code: line.classId };
  if (line.group.kind === "type") return { system: "type", code: line.typeId ?? line.group.key.slice("type:".length) };
  if (line.group.kind === "class") return { system: "class", code: line.group.key.slice("class:".length) };
  if (line.group.kind === "kind") return { system: "kind", code: line.group.key.slice("kind:".length) };
  return { system: line.group.classification?.system ?? "native", code: line.group.classification?.code ?? line.group.key };
}

/** What a rate is matched against: a takeoff line, or one part of a change. */
export type RateTarget = Pick<TakeoffTotal, "classId" | "sizeGroup" | "stageId" | "typeId" | "systemId" | "systemKind"> & {
  readonly group: { readonly key: string; readonly classification?: { readonly system: string; readonly code: string } };
  readonly measure: { readonly key: string };
};

/** The selector fields shared by cost rates and embodied carbon factors when matching takeoff or delta rows. */
export type RateSelector = Pick<
  CostRate,
  "classification" | "classId" | "groupKey" | "stageId" | "typeId" | "sizeGroup" | "systemId" | "systemKind" | "measure"
>;

/** The more a rate is limited, the higher: the most limited rate that matches wins. */
export function specificity(rate: RateSelector): number {
  return (
    (rate.groupKey !== undefined ? 64 : 0) +
    (rate.systemId !== undefined ? 32 : 0) +
    (rate.systemKind !== undefined ? 16 : 0) +
    (rate.sizeGroup !== undefined ? 8 : 0) +
    (rate.stageId !== undefined ? 4 : 0) +
    (rate.typeId !== undefined ? 2 : 0) +
    (rate.classId !== undefined ? 1 : 0)
  );
}

function matchesClass(rateClassId: string, line: RateTarget): boolean {
  return line.classId === rateClassId || line.group.key === `class:${rateClassId}`;
}

function filtersMatch(rate: RateSelector, line: RateTarget): boolean {
  if (rate.measure !== line.measure.key) return false;
  if (rate.stageId !== undefined && rate.stageId !== line.stageId) return false;
  if (rate.typeId !== undefined && rate.typeId !== line.typeId) return false;
  if (rate.sizeGroup !== undefined && rate.sizeGroup !== line.sizeGroup) return false;
  if (rate.systemId !== undefined && rate.systemId !== line.systemId) return false;
  if (rate.systemKind !== undefined && rate.systemKind !== line.systemKind) return false;
  return true;
}

/** Whether a rate for a code covers this quantity, with every limit the rate states. */
export function classificationRateMatches(rate: RateSelector, line: RateTarget): boolean {
  const rc = rate.classification;
  const lc = line.group.classification;
  if (!rc || !lc || lc.system !== rc.system || lc.code !== rc.code) return false;
  if (rate.groupKey !== undefined && rate.groupKey !== line.group.key) return false;
  if (rate.classId !== undefined && !matchesClass(rate.classId, line)) return false;
  return filtersMatch(rate, line);
}

function hasNativeSelector(rate: RateSelector): boolean {
  return (
    rate.classId !== undefined ||
    rate.groupKey !== undefined ||
    rate.typeId !== undefined ||
    rate.sizeGroup !== undefined ||
    rate.systemId !== undefined ||
    rate.systemKind !== undefined
  );
}

/** Whether a rate with no code (for a class, group, type, size or system) covers this quantity. */
export function selectorRateMatches(rate: RateSelector, line: RateTarget): boolean {
  if (rate.classification !== undefined || !hasNativeSelector(rate)) return false;
  if (rate.groupKey !== undefined && rate.groupKey !== line.group.key) return false;
  if (rate.classId !== undefined && !matchesClass(rate.classId, line)) return false;
  return filtersMatch(rate, line);
}

/** True when a native selector rate targets the same primary class/group/type as `rep` (ignoring measure/filter mismatches). */
function selectorTargetsGroup(rate: CostRate, rep: TakeoffTotal): boolean {
  if (rate.classification !== undefined || !hasNativeSelector(rate)) return false;
  if (rate.groupKey !== undefined) return rate.groupKey === rep.group.key;
  if (rate.classId !== undefined) return matchesClass(rate.classId, rep);
  if (rate.typeId !== undefined) return rate.typeId === rep.typeId;
  if (rate.systemId !== undefined) return rate.systemId === rep.systemId;
  if (rate.systemKind !== undefined) return rate.systemKind === rep.systemKind;
  if (rate.sizeGroup !== undefined) return rate.sizeGroup === rep.sizeGroup;
  return false;
}

function rateTargetLabel(rate: CostRate): string {
  if (rate.classification) return rate.classification.code;
  if (rate.groupKey) return rate.groupKey;
  const parts = [
    rate.classId,
    rate.typeId ? `type:${rate.typeId}` : undefined,
    rate.sizeGroup,
    rate.systemId ? `system:${rate.systemId}` : undefined,
    rate.systemKind,
  ].filter((p): p is string => p !== undefined && p !== "");
  return parts.length > 0 ? parts.join(" / ") : rate.measure;
}

function asUnit(code: string): UnitCode | null {
  return unitCandidates(code).find((c) => c === code) ?? null;
}

function moneyOf(m: Money): MoneyAmount {
  return money(m.minor, m.currency);
}

function priceBreakdown(breakdown: CostRateBreakdown, quantity: number, currency: string): PricedBreakdownTotals {
  const mat = breakdown.material ? multiplyMoney(moneyOf(breakdown.material), quantity) : zeroMoney(currency);
  const laborHours = breakdown.labor ? breakdown.labor.hoursPerUnit * quantity : 0;
  const lab = breakdown.labor ? multiplyMoney(moneyOf(breakdown.labor.ratePerHour), laborHours) : zeroMoney(currency);
  const eq = breakdown.equipment ? multiplyMoney(moneyOf(breakdown.equipment), quantity) : zeroMoney(currency);
  const sub = breakdown.subcontract ? multiplyMoney(moneyOf(breakdown.subcontract), quantity) : zeroMoney(currency);
  const direct = addMoney(addMoney(mat, lab), addMoney(eq, sub));
  const indirects = breakdown.indirectPct ? multiplyMoney(direct, breakdown.indirectPct / 100) : zeroMoney(currency);
  const subtotal = addMoney(direct, indirects);
  const markup = breakdown.markupPct ? multiplyMoney(subtotal, breakdown.markupPct / 100) : zeroMoney(currency);
  return {
    material: { minor: mat.minor, currency: mat.currency },
    labor: { minor: lab.minor, currency: lab.currency },
    laborHours: Math.round(laborHours * 100) / 100,
    ...(breakdown.labor?.crew ? { crews: [breakdown.labor.crew] } : {}),
    equipment: { minor: eq.minor, currency: eq.currency },
    subcontract: { minor: sub.minor, currency: sub.currency },
    indirects: { minor: indirects.minor, currency: indirects.currency },
    markup: { minor: markup.minor, currency: markup.currency },
  };
}

function sumBreakdowns(lines: readonly PricedLine[], currency: string): PricedBreakdownTotals | undefined {
  const breakdowns = lines.flatMap((l) => (l.breakdown === undefined ? [] : [l.breakdown]));
  if (breakdowns.length === 0) return undefined;
  let mat = zeroMoney(currency);
  let lab = zeroMoney(currency);
  let eq = zeroMoney(currency);
  let sub = zeroMoney(currency);
  let ind = zeroMoney(currency);
  let mk = zeroMoney(currency);
  let laborHours = 0;
  const crews = new Set<string>();
  for (const b of breakdowns) {
    mat = addMoney(mat, moneyOf(b.material));
    lab = addMoney(lab, moneyOf(b.labor));
    eq = addMoney(eq, moneyOf(b.equipment));
    sub = addMoney(sub, moneyOf(b.subcontract));
    ind = addMoney(ind, moneyOf(b.indirects));
    mk = addMoney(mk, moneyOf(b.markup));
    laborHours += b.laborHours;
    for (const c of b.crews ?? []) crews.add(c);
  }
  return {
    material: { minor: mat.minor, currency: mat.currency },
    labor: { minor: lab.minor, currency: lab.currency },
    laborHours: Math.round(laborHours * 100) / 100,
    ...(crews.size > 0 ? { crews: [...crews].sort() } : {}),
    equipment: { minor: eq.minor, currency: eq.currency },
    subcontract: { minor: sub.minor, currency: sub.currency },
    indirects: { minor: ind.minor, currency: ind.currency },
    markup: { minor: mk.minor, currency: mk.currency },
  };
}

function readableMeasure(key: string): string {
  return key.replace(/^qto\./, "").replace(/_/g, " ");
}

/** The takeoff lines of one priced group: never empty. */
type LineGroup = [TakeoffTotal, ...TakeoffTotal[]];

/** The line that stands for a group in a message: its count when it has one. */
function representative(group: Readonly<LineGroup>): TakeoffTotal {
  return group.find((l) => l.measure.key === "qto.count") ?? group[0];
}

function unpricedReasonForGroup(
  target: string,
  group: Readonly<LineGroup>,
  targetRates: readonly CostRate[],
  elementCount: number,
): string {
  const elemPhrase = elementCount === 1 ? "this element" : `these ${elementCount} elements`;
  const haveVerb = elementCount === 1 ? "has" : "have";
  const areVerb = elementCount === 1 ? "is" : "are";
  const availableMeasures = new Set(group.map((l) => l.measure.key));
  const [rep] = group;
  const measureMatches = targetRates.filter((r) => availableMeasures.has(r.measure));
  if (measureMatches.length === 0) {
    const expected = [...new Set(targetRates.map((r) => readableMeasure(r.measure)))].sort();
    const joined = expected.join(" or ");
    return `The book's ${target} rate is by ${joined}; ${elemPhrase} ${haveVerb} no ${joined}`;
  }
  const stageMatches = measureMatches.filter((r) => r.stageId === undefined || r.stageId === rep.stageId);
  if (stageMatches.length === 0) {
    const expectedStages = [...new Set(measureMatches.map((r) => r.stageId).filter((s): s is string => s !== undefined))].sort();
    const actualStage = rep.stageId ? `${areVerb} in stage ${rep.stageId}` : `${haveVerb} no stage`;
    return `The book only rates ${target} for stage ${expectedStages.join(", ")}; ${elemPhrase} ${actualStage}`;
  }
  const typeMatches = stageMatches.filter((r) => r.typeId === undefined || r.typeId === rep.typeId);
  if (typeMatches.length === 0) {
    const expectedTypes = [...new Set(stageMatches.map((r) => r.typeId).filter((t): t is string => t !== undefined))].sort();
    const actualType = rep.typeId ? `${areVerb} type ${rep.typeId}` : `${haveVerb} no type`;
    return `The book only rates ${target} for type ${expectedTypes.join(", ")}; ${elemPhrase} ${actualType}`;
  }
  const systemIdMatches = typeMatches.filter((r) => r.systemId === undefined || r.systemId === rep.systemId);
  if (systemIdMatches.length === 0) {
    const expectedSystems = [...new Set(typeMatches.map((r) => r.systemId).filter((s): s is string => s !== undefined))].sort();
    const actualSystem = rep.systemId ? `${areVerb} in system ${rep.systemId}` : `${haveVerb} no system`;
    return `The book only rates ${target} for system ${expectedSystems.join(", ")}; ${elemPhrase} ${actualSystem}`;
  }
  const systemKindMatches = systemIdMatches.filter((r) => r.systemKind === undefined || r.systemKind === rep.systemKind);
  if (systemKindMatches.length === 0) {
    const expectedKinds = [...new Set(systemIdMatches.map((r) => r.systemKind).filter((k): k is string => k !== undefined))].sort();
    const actualKind = rep.systemKind ? `${haveVerb} system kind ${rep.systemKind}` : `${haveVerb} no system kind`;
    return `The book only rates ${target} for system kind ${expectedKinds.join(", ")}; ${elemPhrase} ${actualKind}`;
  }
  const sizeMatches = systemKindMatches.filter((r) => r.sizeGroup === undefined || r.sizeGroup === rep.sizeGroup);
  if (sizeMatches.length === 0) {
    const expectedSizes = [...new Set(systemKindMatches.map((r) => r.sizeGroup).filter((s): s is string => s !== undefined))].sort();
    const actualSize = rep.sizeGroup ? `${haveVerb} size ${rep.sizeGroup}` : `${haveVerb} no size group`;
    return `The book only rates ${target} for size ${expectedSizes.join(", ")}; ${elemPhrase} ${actualSize}`;
  }
  return `No rate for ${target} in this book fits ${elemPhrase}`;
}

/** Rooms and spaces are areas to read, not work a code list leaves out. A list that rates them by class still prices them. */
export function isSpaceLine(line: TakeoffTotal, sourceKind?: string): boolean {
  // Code and class grouping can hide the original element kind when a class falls back to a generic type.
  if (sourceKind === "room" || sourceKind === "space") return true;
  const entity = line.classId ? activeClassRegistry().getClass(line.classId)?.ifc?.entity : undefined;
  return entity === "IfcSpace" || line.group.key === "kind:room" || line.group.key === "kind:space";
}

function nativeGroupBucketKey(line: TakeoffTotal): string {
  return `${line.group.key}\u0000${line.stageId ?? ""}\u0000${line.typeId ?? ""}\u0000${line.sizeGroup ?? ""}\u0000${line.systemId ?? ""}`;
}

function optionalLineMeta(line: TakeoffTotal): {
  readonly classId?: string;
  readonly sizeGroup?: string;
  readonly systemId?: string;
  readonly systemKind?: string;
} {
  return {
    ...(line.classId ? { classId: line.classId } : {}),
    ...(line.sizeGroup ? { sizeGroup: line.sizeGroup } : {}),
    ...(line.systemId ? { systemId: line.systemId } : {}),
    ...(line.systemKind ? { systemKind: line.systemKind } : {}),
  };
}

/** Takeoff totals for elements that carry no classification in `excludedSystems`, reading the full model for hosted/type/system context. */
function unclassifiedTotalsExcluding(
  elements: Readonly<Record<string, BimElement>>,
  excludedSystems: ReadonlySet<string>,
  only: ReadonlySet<string> | undefined,
): readonly TakeoffTotal[] {
  const set = activePackSet();
  const totals = new Map<string, TakeoffTotal>();
  for (const el of elementValues(elements)) {
    if (only && !only.has(el.id)) continue;
    if (resolveClassification(elements, el).some((c) => excludedSystems.has(c.system))) continue;
    const m = measureElement(elements, el, set);
    if (!m) continue;
    const group = qtoGroupOf(elements, el);
    const classId = measureClassOf(elements, el);
    const { stageId, typeId, systemId, systemKind } = priceScopeOf(elements, el);
    for (const measure of m.rule.measures) {
      const value = m.values[measure.key];
      if (value === undefined) continue;
      const key =
        systemId !== null
          ? [group.key, m.sizeGroup ?? "", stageId ?? "", typeId ?? "", measure.key, systemId].join("\u0000")
          : [group.key, m.sizeGroup ?? "", stageId ?? "", typeId ?? "", measure.key].join("\u0000");
      const basis = m.assumed?.[measure.key];
      const assumed = basis === undefined ? undefined : countAssumed([basis]);
      const prior = totals.get(key);
      if (prior) {
        totals.set(key, withAssumed({ ...prior, value: prior.value + value, elementCount: prior.elementCount + 1 }, sumAssumed(prior.assumed, assumed)));
      } else {
        totals.set(key, { key, group, classId, sizeGroup: m.sizeGroup, stageId, typeId, systemId, systemKind, measure, value, elementCount: 1, ...(assumed ? { assumed } : {}) });
      }
    }
  }
  return [...totals.values()];
}

interface UnmeasuredElement {
  readonly el: BimElement;
  readonly classId: string | null;
  readonly why: "failed" | "no_quantity";
}

/** Elements the takeoff has no line for: their rule threw, or nothing measures them. Types are definitions, and rooms and spaces are not built. */
function findUnmeasured(elements: Readonly<Record<string, BimElement>>): readonly UnmeasuredElement[] {
  const set = activePackSet();
  const out: UnmeasuredElement[] = [];
  for (const el of elementValues(elements)) {
    if (!isLiveElement(el) || el.kind === "element_type" || el.kind === "part_type" || el.kind === "room" || el.kind === "space") continue;
    const m = measureElement(elements, el, set);
    if (m && m.rule.measures.some((d) => m.values[d.key] !== undefined)) continue;
    out.push({ el, classId: measureClassOf(elements, el), why: m?.failed ? "failed" : "no_quantity" });
  }
  return out;
}

/**
 * The unmeasured elements a price must name. Most records are never measured
 * (levels, systems, notes), so one counts when it has a cost code, when the
 * list targets its class, type or group, or when a rule meant to measure it failed.
 */
function unmeasuredLines(
  elements: Readonly<Record<string, BimElement>>,
  unmeasured: readonly UnmeasuredElement[],
  systems: ReadonlySet<string>,
  selectors: readonly CostRate[],
  only: ReadonlySet<string> | undefined,
): readonly UnpricedLine[] {
  // A system or stage alone doesn't identify a billable item. Index explicit
  // targets so a long list is not scanned for every unmeasured record.
  const targets = new Map<string, CostRate[]>();
  for (const r of selectors) {
    const key = r.groupKey ?? (r.typeId ? `type:${r.typeId}` : r.classId ? `class:${r.classId}` : undefined);
    if (key === undefined) continue;
    const list = targets.get(key);
    if (list) list.push(r);
    else targets.set(key, [r]);
  }
  const found = new Map<string, { readonly line: Omit<UnpricedLine, "reason">; readonly why: UnmeasuredElement["why"]; readonly ids: string[] }>();
  for (const { el, classId, why } of unmeasured) {
    if (only && !only.has(el.id)) continue;
    const codes = resolveClassification(elements, el);
    const needsRate = codes.length === 0 && why !== "failed";
    if (needsRate && targets.size === 0) continue;
    const code = codes.find((c) => systems.has(c.system)) ?? codes[0];
    const group = qtoGroupOf(elements, el, code?.system);
    const scope = priceScopeOf(elements, el);
    const { stageId, typeId, systemId, systemKind } = scope;
    if (needsRate) {
      const keys = [group.key, ...(classId ? [`class:${classId}`] : []), ...(typeId ? [`type:${typeId}`] : [])];
      const matches = (r: CostRate) => selectorRateMatches(r, { ...scope, classId, group, sizeGroup: null, measure: { key: r.measure } });
      if (!keys.some((k) => targets.get(k)?.some(matches))) continue;
    }
    const key = ["unmeasured", why, group.key, classId ?? "", stageId ?? "", typeId ?? "", systemId ?? ""].join("\u0000");
    const seen = found.get(key);
    if (seen) {
      seen.ids.push(el.id);
      continue;
    }
    const identity = code ? { system: code.system, code: code.code } : classId !== null ? { system: "class", code: classId } : { system: "kind", code: el.kind };
    found.set(key, {
      why,
      ids: [el.id],
      line: {
        takeoffKey: key,
        groupLabel: group.label,
        measure: "qto.count",
        ...identity,
        ...(classId !== null ? { classId } : {}),
        ...(systemId !== null ? { systemId } : {}),
        ...(systemKind !== null ? { systemKind } : {}),
        stageId,
        typeId,
      },
    });
  }
  return [...found.values()].map(({ line, why, ids }) => {
    const what = ids.length === 1 ? "this element" : `these ${ids.length} elements`;
    return {
      ...line,
      reason: why === "failed" ? `Measuring ${what} failed, so there is no quantity to price` : `The takeoff has no quantity for ${what}, so no rate can price ${ids.length === 1 ? "it" : "them"}`,
      elementCount: ids.length,
      elementIds: ids.sort(),
      unmeasured: why,
    };
  });
}

/** What to take off one takeoff line. */
interface TakenOff {
  readonly value: number;
  readonly elementCount: number;
  readonly assumed?: readonly AssumedQuantity[];
}

interface AcrossSystems {
  /** Per system: what to take off each takeoff line, by key. */
  readonly remove: ReadonlyMap<string, ReadonlyMap<string, TakenOff>>;
  /** Per system: the elements taken off, because their code in another system prices them or conflicts. */
  readonly removedIds: ReadonlyMap<string, ReadonlySet<string>>;
  readonly conflicts: readonly UnpricedLine[];
  /** Elements left out because two systems rate them. */
  readonly conflictIds: ReadonlySet<string>;
  /** `system, code, stage` of elements priced through their code in another system. */
  readonly pricedElsewhere: ReadonlySet<string>;
}

const ONE_SYSTEM: AcrossSystems = { remove: new Map(), removedIds: new Map(), conflicts: [], conflictIds: new Set(), pricedElsewhere: new Set() };

/** One code in one stage, for one kind of work. */
export function codeAndStage(system: string, code: string, stageId: string | null, work?: "demolition"): string {
  return `${system}\u0000${code}\u0000${stageId ?? ""}\u0000${work ?? ""}`;
}

/**
 * Elements coded in more than one of the source's systems. One that a rate
 * reaches through two systems is a conflict: it is priced in neither, and
 * named. One that a rate reaches through a single system is priced there, and
 * its codes in the other systems are not missing a price.
 */
function resolveAcrossSystems(
  elements: Readonly<Record<string, BimElement>>,
  totalsBySystem: ReadonlyMap<string, readonly TakeoffTotal[]>,
  hasRate: (line: TakeoffTotal) => boolean,
  linesFor: (id: string, system: string) => ReturnType<typeof takeoffElementLines>,
  only: ReadonlySet<string> | undefined,
  work: "demolition" | undefined,
): AcrossSystems {
  if (totalsBySystem.size < 2) return ONE_SYSTEM;
  const ratedKeys = new Map([...totalsBySystem].map(([system, totals]) => [system, new Set(totals.filter(hasRate).map((l) => l.key))] as const));
  const remove = new Map([...totalsBySystem.keys()].map((system) => [system, new Map<string, TakenOff>()] as const));
  const removedIds = new Map([...totalsBySystem.keys()].map((system) => [system, new Set<string>()] as const));
  const pricedElsewhere = new Set<string>();
  const conflictIds = new Set<string>();
  const conflicts = new Map<string, { readonly codes: readonly { readonly system: string; readonly code: string }[]; readonly stageId: string | null; readonly ids: string[] }>();
  for (const el of elementValues(elements)) {
    if (only && !only.has(el.id)) continue;
    const codes = resolveClassification(elements, el)
      .filter((c) => totalsBySystem.has(c.system))
      .map(({ system, code }) => ({ system, code, lines: linesFor(el.id, system) }))
      .filter((c) => c.lines.length > 0);
    if (codes.length < 2) continue;
    const rated = codes.filter((c) => c.lines.some((l) => ratedKeys.get(c.system)?.has(l.key)));
    if (rated.length === 0) continue;
    const stageId = constructionStageIdOf(el);
    for (const c of codes) {
      if (rated.length === 1 && c === rated[0]) continue;
      const from = remove.get(c.system);
      if (!from) continue;
      removedIds.get(c.system)?.add(el.id);
      for (const line of c.lines) {
        const prior = from.get(line.key);
        const assumed = sumAssumed(prior?.assumed, line.assumed);
        from.set(line.key, { value: (prior?.value ?? 0) + line.value, elementCount: (prior?.elementCount ?? 0) + 1, ...(assumed ? { assumed } : {}) });
      }
      if (rated.length === 1) pricedElsewhere.add(codeAndStage(c.system, c.code, stageId, work));
    }
    if (rated.length === 1) continue;
    conflictIds.add(el.id);
    const named = rated.map(({ system, code }) => ({ system, code })).sort((a, b) => a.system.localeCompare(b.system));
    const key = [...named.map((c) => `${c.system}:${c.code}`), stageId ?? ""].join("\u0000");
    const seen = conflicts.get(key);
    if (seen) seen.ids.push(el.id);
    else conflicts.set(key, { codes: named, stageId, ids: [el.id] });
  }
  return {
    remove,
    removedIds,
    conflictIds,
    pricedElsewhere,
    conflicts: [...conflicts].map(([key, { codes, stageId, ids }]): UnpricedLine => ({
      takeoffKey: `conflict\u0000${key}`,
      groupLabel: codes.map((c) => c.code).join(" / "),
      measure: "qto.count",
      reason: `Coded ${codes.map((c) => `${c.code} in ${c.system}`).join(" and ")}, and this price list rates ${codes.length === 2 ? "both" : "all of them"}. Left out of the total so ${ids.length === 1 ? "it isn't" : "they aren't"} priced twice; keep one code or one rate`,
      ...codes[0],
      stageId,
      elementCount: ids.length,
      alsoCoded: codes.slice(1),
      elementIds: ids.sort(),
    })),
  };
}

function withoutElements(totals: readonly TakeoffTotal[], remove: ReadonlyMap<string, TakenOff> | undefined): readonly TakeoffTotal[] {
  if (!remove || remove.size === 0) return totals;
  return totals.flatMap((line) => {
    const out = remove.get(line.key);
    if (!out) return [line];
    const elementCount = line.elementCount - out.elementCount;
    return elementCount > 0 ? [withAssumed({ ...line, value: line.value - out.value, elementCount }, sumAssumed(line.assumed, out.assumed, -1))] : [];
  });
}

/** A group some rate prices, by the takeoff lines it holds. */
interface RatedGroup {
  readonly target: string;
  readonly identity: { readonly system: string; readonly code: string };
  readonly group: LineGroup;
  /** Only the rates that matched this group's type, stage and other filters can explain a missing measurement. */
  readonly rated: ReadonlyMap<string, CostRate>;
}

/**
 * Elements in a priced group that no rated line counts: a wall with no height
 * in a group rated by area is in the group's length, but not in its area. The
 * rest of the group prices, so without this nothing would say they are missing.
 * `alike`: ids by the lines they share, so a price reads each set once.
 * `skip`: elements accounted for in another grouping.
 */
function elementsLeftOut(
  alike: () => readonly (readonly string[])[],
  groups: readonly RatedGroup[],
  ownLines: (id: string) => ReturnType<typeof takeoffElementLines>,
  skip: (id: string) => boolean,
  only: ReadonlySet<string> | undefined,
): readonly UnpricedLine[] {
  const byLine = new Map<string, RatedGroup>();
  // When every line of a group is rated, all of its elements are counted.
  for (const g of groups) if (g.group.some((l) => !g.rated.has(l.key))) for (const l of g.group) byLine.set(l.key, g);
  if (byLine.size === 0) return [];
  const found = new Map<RatedGroup, { readonly keys: Set<string>; readonly ids: string[] }>();
  for (const all of alike()) {
    const own = all[0] === undefined ? [] : ownLines(all[0]);
    const g = own[0] && byLine.get(own[0].key);
    if (!g || own.some((l) => g.rated.has(l.key))) continue;
    const ids = all.filter((id) => (!only || only.has(id)) && !skip(id));
    if (ids.length === 0) continue;
    let seen = found.get(g);
    if (!seen) found.set(g, (seen = { keys: new Set<string>(), ids: [] }));
    for (const id of ids) seen.ids.push(id);
    for (const l of own) seen.keys.add(l.key);
  }
  return [...found].flatMap(([{ target, identity, group, rated }, { keys, ids }]) => {
    const [first, ...rest] = group.filter((l) => keys.has(l.key));
    if (!first) return [];
    const theirs: LineGroup = [first, ...rest];
    const rep = representative(theirs);
    return [{
      takeoffKey: rep.key,
      groupLabel: rep.group.label,
      measure: rep.measure.key,
      reason: unpricedReasonForGroup(target, theirs, [...rated.values()], ids.length),
      ...identity,
      ...optionalLineMeta(rep),
      stageId: rep.stageId,
      typeId: rep.typeId,
      elementCount: ids.length,
      elementIds: ids.sort(),
    }];
  });
}

/** Elements that more than one priced line of one code or native group counts. `priced`: by the system the lines are grouped in ("" for none), the priced lines by key. */
function findPricedTwice(
  elements: Readonly<Record<string, BimElement>>,
  priced: ReadonlyMap<string, ReadonlyMap<string, { readonly system: string; readonly code: string; readonly measure: string }>>,
  skip: ReadonlySet<string>,
  linesFor: (id: string, system: string) => ReturnType<typeof takeoffElementLines>,
  only: ReadonlySet<string> | undefined,
): readonly PricedTwice[] {
  const found = new Map<string, { readonly system: string; readonly code: string; readonly classId: string | null; readonly measures: readonly string[]; readonly ids: string[] }>();
  for (const [system, byKey] of priced) {
    const measuresOf = new Map<string, Set<string>>();
    for (const l of byKey.values()) {
      const k = `${l.system}\u0000${l.code}`;
      measuresOf.set(k, (measuresOf.get(k) ?? new Set<string>()).add(l.measure));
    }
    // Walk the elements only when some code was priced by two measures at all.
    if (![...measuresOf.values()].some((m) => m.size > 1)) continue;
    for (const el of elementValues(elements)) {
      if (skip.has(el.id) || (only && !only.has(el.id))) continue;
      const own = linesFor(el.id, system);
      const hits = own.flatMap((l) => byKey.get(l.key) ?? []);
      const first = hits[0];
      if (!first || hits.length < 2) continue;
      const classId = own[0]?.classId ?? null;
      const measures = hits.map((h) => h.measure).sort();
      const key = [first.system, first.code, classId ?? "", ...measures].join("\u0000");
      const seen = found.get(key);
      if (seen) seen.ids.push(el.id);
      else found.set(key, { system: first.system, code: first.code, classId, measures, ids: [el.id] });
    }
  }
  return [...found.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, { ids, ...f }]) => {
      const label = f.classId === null ? undefined : activeClassRegistry().getClass(f.classId)?.label;
      const what = `${ids.length} element${ids.length === 1 ? "" : "s"}${label ? ` (${label})` : ""}`;
      return {
        ...f,
        elementIds: ids.sort(),
        message: `${f.code}: ${what} ${ids.length === 1 ? "is" : "are"} priced by ${f.measures.map(readableMeasure).join(" and by ")}, and the total adds them. If that isn't meant, limit one of the rates to a class, type or size.`,
      };
    });
}

/** Elements whose priced quantity is assumed, by code, class, measure and what was assumed. `priced` is as `findPricedTwice` reads it. */
function findPricedAssumptions(
  elements: Readonly<Record<string, BimElement>>,
  priced: ReadonlyMap<string, ReadonlyMap<string, { readonly system: string; readonly code: string; readonly measure: string }>>,
  skip: ReadonlySet<string>,
  linesFor: (id: string, system: string) => ReturnType<typeof takeoffElementLines>,
  only: ReadonlySet<string> | undefined,
): readonly PricedAssumption[] {
  const found = new Map<string, Omit<PricedAssumption, "elementIds" | "message"> & { readonly ids: string[] }>();
  for (const [system, byKey] of priced) {
    for (const el of elementValues(elements)) {
      if (skip.has(el.id) || (only && !only.has(el.id))) continue;
      for (const line of linesFor(el.id, system)) {
        const hit = line.assumed && byKey.get(line.key);
        if (!hit) continue;
        for (const { basis } of line.assumed ?? []) {
          const key = [hit.system, hit.code, line.classId ?? "", hit.measure, basis].join("\u0000");
          const seen = found.get(key);
          if (seen) seen.ids.push(el.id);
          else found.set(key, { ...hit, classId: line.classId, basis, ids: [el.id] });
        }
      }
    }
  }
  return [...found.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, { ids, ...f }]) => {
      const label = f.classId === null ? undefined : activeClassRegistry().getClass(f.classId)?.label;
      const what = `${ids.length} element${ids.length === 1 ? "" : "s"}${label ? ` (${label})` : ""}`;
      return { ...f, elementIds: ids.sort(), message: `${f.code}: the ${readableMeasure(f.measure)} of ${what} isn't fully known: ${f.basis}` };
    });
}

/** Price the model's takeoff with source `sourceId`, as `reader` (who must be allowed to read it). */
export function priceTakeoff(model: ModelState, sourceId: string, reader: ReaderParty, options: PriceTakeoffOptions = {}): PricedTakeoff {
  return evaluatePriceTakeoff(model, sourceId, reader, options).priced;
}

/** Compare like-for-like scope only for the contributors a change can affect.
 * Reuse actual matches from the pricing pass, including class splits, phases and
 * competing classifications. A replacement rate may differ if it still prices
 * the same element by the same measure. An unpriced replacement is unknown. */
export function priceTakeoffWithScope(model: ModelState, sourceId: string, reader: ReaderParty, elementIds: ReadonlySet<string>, options: PriceTakeoffOptions = {}) {
  const scope = new Map<string, string>();
  const { priced } = evaluatePriceTakeoff(model, sourceId, reader, options, { elementIds, scope });
  return { priced, scope };
}

/** Work a price left out, with exactly which elements it is. */
export interface LeftOutWork {
  readonly work?: "demolition";
  readonly system: string | null;
  readonly code: string;
  readonly stageId: string | null;
  readonly elementIds: readonly string[];
  /** Set when only this measure of them was left out: its rate is in a unit that doesn't fit. */
  readonly measure?: string;
}

/** Elements a price covers alike: the code and stage it priced them under, and each measure it priced, once per rate. */
export interface CoveredWork {
  readonly work?: "demolition";
  readonly system: string;
  readonly code: string;
  readonly stageId: string | null;
  readonly measures: readonly string[];
  readonly elementIds: readonly string[];
}

interface PricedElements {
  readonly leftOut: () => readonly LeftOutWork[];
  readonly covered: () => readonly CoveredWork[];
}
const elementsByPrice = new WeakMap<PricedTakeoff, PricedElements>();

/**
 * The work this price left out for want of a rate. An `unpriced` or `noRate` row counts its elements and rarely lists
 * them, so this looks them up, when asked. Null for a copy of a price (one read back from a file): it isn't known.
 */
export function leftOutOf(priced: PricedTakeoff): readonly LeftOutWork[] | null {
  return elementsByPrice.get(priced)?.leftOut() ?? null;
}

/** The work this price covers, element by element. Looked up when asked; null for a copy of a price, as for `leftOutOf`. */
export function coveredBy(priced: PricedTakeoff): readonly CoveredWork[] | null {
  return elementsByPrice.get(priced)?.covered() ?? null;
}

interface PricingTrace {
  readonly elementIds: ReadonlySet<string>;
  readonly scope: Map<string, string>;
}

/** One model revision's takeoff by kind of work, shared by every price list priced against it. */
export interface PricingTakeoff {
  readonly scope: PhaseWorkScope | null;
  /** Classified totals by code system, for each kind of work. */
  readonly bySystem: Readonly<Record<CostWork, Map<string, readonly TakeoffTotal[]>>>;
  /** Existing work that stays, listed the first time a price asks. */
  existing?: readonly ExistingLine[];
  /** Elements with no takeoff line, found the first time a price asks. */
  unmeasured?: readonly UnmeasuredElement[];
  /** The whole model's ids by the lines they share, for each code system, listed the first time a price asks. */
  readonly alike: Map<string | undefined, readonly (readonly string[])[]>;
}

/** Per model record and pack set, by the phase priced (undefined for all of them): sorting a large renovation by phase reads every element. */
const pricingTakeoffs = new WeakMap<ModelState["elements"], WeakMap<PackSet, Map<string | undefined, PricingTakeoff>>>();

export function pricingTakeoff(model: ModelState, options: PriceTakeoffOptions): PricingTakeoff {
  const set = withPackSet(modelPackSet(model.modelId), activePackSet);
  let bySet = pricingTakeoffs.get(model.elements);
  if (!bySet) pricingTakeoffs.set(model.elements, (bySet = new WeakMap<PackSet, Map<string | undefined, PricingTakeoff>>()));
  let byPhase = bySet.get(set);
  if (!byPhase) bySet.set(set, (byPhase = new Map<string | undefined, PricingTakeoff>()));
  const key = options.phaseId;
  let takeoff = byPhase.get(key);
  if (!takeoff) byPhase.set(key, (takeoff = { scope: phaseWorkScope(model, options.phaseId), bySystem: { new: new Map(), demolition: new Map() }, alike: new Map() }));
  return takeoff;
}

/**
 * The takeoff of only some elements (a bid package's, #2284), for one comparison: the phase's work narrowed to
 * `ids`. Not cached, as the ids change from call to call; the phase scope under it is.
 */
export function scopedPricingTakeoff(model: ModelState, options: PriceTakeoffOptions, ids: ReadonlySet<string>): PricingTakeoff {
  const { scope: base, alike } = pricingTakeoff(model, options);
  const inside = (list: Iterable<string>) => [...list].filter((id) => ids.has(id));
  const scope: PhaseWorkScope = base === null
    ? { built: new Set(ids), demolished: new Set(), existing: [], temporary: [] }
    : { built: new Set(inside(base.built)), demolished: new Set(inside(base.demolished)), existing: inside(base.existing), temporary: inside(base.temporary) };
  return { scope, bySystem: { new: new Map(), demolition: new Map() }, alike };
}

/** The elements one kind of work covers; undefined for the whole model. */
export function elementsOfWork(scope: PhaseWorkScope | null, work: CostWork): ReadonlySet<string> | undefined {
  return work === "new" ? scope?.built : (scope?.demolished ?? new Set());
}

function existingLines(model: ModelState, ids: readonly string[]): readonly ExistingLine[] {
  const found = new Map<string, { system: string; code: string; groupLabel: string; elementCount: number }>();
  for (const line of takeoffTotals(model.elements, { only: new Set(ids) })) {
    if (isSpaceLine(line)) continue;
    const c = line.group.classification;
    const identity = c ? { system: c.system, code: c.code } : nativeLineIdentity(line);
    // A group's lines repeat once per measure, and once more per size, type, stage and system.
    const key = `${line.group.key}\u0000${line.measure.key}`;
    const seen = found.get(key);
    if (seen) seen.elementCount += line.elementCount;
    else found.set(key, { ...identity, groupLabel: line.group.label, elementCount: line.elementCount });
  }
  const byGroup = new Map<string, ExistingLine>();
  for (const l of found.values()) {
    const key = `${l.system}\u0000${l.code}`;
    if ((byGroup.get(key)?.elementCount ?? 0) < l.elementCount) byGroup.set(key, l);
  }
  return [...byGroup.values()].sort((a, b) => a.code.localeCompare(b.code) || a.system.localeCompare(b.system));
}

/** Bid comparison reuses the classified takeoff totals across books priced against the same model. */
export function evaluatePriceTakeoff(
  model: ModelState,
  sourceId: string,
  reader: ReaderParty,
  options: PriceTakeoffOptions,
  trace?: PricingTrace,
  /** A takeoff narrowed to some elements (`scopedPricingTakeoff`). Absent: the phase's whole work. */
  scopedTakeoff?: PricingTakeoff,
): { readonly priced: PricedTakeoff; readonly systems: ReadonlySet<string>; readonly usesNativeScope: boolean; readonly pricedElsewhere: ReadonlySet<string> } {
  return withPackSet(modelPackSet(model.modelId), () => {
    const set = activePackSet();
    const source = costSourceFor(set, sourceId, reader, options.sources ?? []);
    // The snapshot: one read of the party's rates; the rest of the call multiplies it.
    const rates: readonly CostRate[] = Object.freeze([...source.rates()]);
    for (const r of rates) {
      if (r.unitRate.currency !== source.currency) {
        throw new Error(`Price list ${source.id} is in ${source.currency} but a rate for ${rateTargetLabel(r)} is in ${r.unitRate.currency}. Fix the rate in the list.`);
      }
    }
    const takeoff = scopedTakeoff ?? pricingTakeoff(model, options);
    const { scope } = takeoff;
    // Both kinds of work are looked for in every code system the list uses, so a list with no demolition rates still names what has none.
    const systems = new Set(rates.flatMap((r) => (r.classification ? [r.classification.system] : [])));
    const usesNativeScope = rates.some((r) => !r.classification && hasNativeSelector(r));
    const unmeasured = (takeoff.unmeasured ??= findUnmeasured(model.elements));
    const price = (work: CostWork) =>
      priceWork(model, source, rates.filter((r) => (r.work ?? "new") === work), { work, trace, systems, usesNativeScope, only: elementsOfWork(scope, work), takeoffBySystem: takeoff.bySystem[work], unmeasured, alike: takeoff.alike });
    const passes = [price("new"), ...(scope && scope.demolished.size > 0 ? [price("demolition")] : [])];
    const lines = passes.flatMap((p) => p.lines);
    const unpriced = passes.flatMap((p) => p.unpriced);
    const noRate = passes.flatMap((p) => p.noRate);
    const pricedTwice = passes.flatMap((p) => p.pricedTwice);
    const assumed = passes.flatMap((p) => p.assumed);
    const breakdownGaps = passes.flatMap((p) => p.breakdownGaps);
    const total = passes.reduce((sum, p) => addMoney(sum, p.total), zeroMoney(source.currency));
    const breakdownTotals = sumBreakdowns(lines, source.currency);
    const existing = scope ? (takeoff.existing ??= existingLines(model, scope.existing)) : [];
    const temporary = (scope?.temporary ?? []).filter((id) => takeoffElementLines(model.elements, id).some((l) => !isSpaceLine({ ...l, elementCount: 1 }, model.elements[id]?.kind))).sort();
    const priced: PricedTakeoff = {
      // Same id and effective date need not mean the same rates. Include unused rates too,
      // so adding a measured group alone cannot change the reader's pricing basis.
      rateSnapshot: sha384Digest(utf8Bytes(canonicalJson([source.currency, rates]))),
      ...(options.phaseId !== undefined ? { phaseId: options.phaseId } : {}),
      source: {
        id: source.id,
        party: source.party,
        basis: source.basis,
        ...(source.basisLevel ? { basisLevel: source.basisLevel } : {}),
        currency: source.currency,
        effectiveDate: source.effectiveDate,
      },
      lines,
      unpriced,
      noRate,
      total: { minor: total.minor, currency: total.currency },
      coverage: pricingCoverage(lines.length, unpriced.length + noRate.length),
      ...(breakdownTotals ? { breakdownTotals } : {}),
      ...(breakdownGaps.length > 0 ? { breakdownGaps } : {}),
      ...(pricedTwice.length > 0 ? { pricedTwice } : {}),
      ...(assumed.length > 0 ? { assumed } : {}),
      ...(existing.length > 0 ? { existing } : {}),
      ...(temporary.length > 0
        ? {
            temporary: {
              elementIds: temporary,
              message: `${temporary.length} element${temporary.length === 1 ? " is" : "s are"} built and demolished in the same phase, so ${temporary.length === 1 ? "it counts" : "they count"} as new work and as demolition. If ${temporary.length === 1 ? "it was" : "they were"} there before the job, set the phase created to Existing.`,
            },
          }
        : {}),
      totalProvenance: { ownedBy: { party: source.party.id }, source: source.id, date: source.effectiveDate, lines: lines.map((l) => l.takeoffKey) },
    };
    elementsByPrice.set(priced, {
      leftOut: () => withPackSet(set, () => passes.flatMap((p) => p.leftOut())),
      covered: () => withPackSet(set, () => passes.flatMap((p) => p.covered())),
    });
    return { priced, systems, usesNativeScope, pricedElsewhere: new Set(passes.flatMap((p) => [...p.pricedElsewhere])) };
  });
}

interface WorkToPrice {
  readonly trace?: PricingTrace;
  readonly work: CostWork;
  /** Every code system the list rates, for either kind of work. */
  readonly systems: ReadonlySet<string>;
  readonly usesNativeScope: boolean;
  /** The elements this work covers. Absent: the whole model. */
  readonly only: ReadonlySet<string> | undefined;
  readonly takeoffBySystem: Map<string, readonly TakeoffTotal[]>;
  readonly unmeasured: readonly UnmeasuredElement[];
  readonly alike: PricingTakeoff["alike"];
}

interface PricedWork {
  readonly lines: readonly PricedLine[];
  readonly unpriced: readonly UnpricedLine[];
  readonly noRate: readonly NoRateLine[];
  readonly total: MoneyAmount;
  readonly pricedTwice: readonly PricedTwice[];
  readonly assumed: readonly PricedAssumption[];
  readonly breakdownGaps: readonly RateBreakdownGap[];
  readonly pricedElsewhere: ReadonlySet<string>;
  readonly leftOut: () => readonly LeftOutWork[];
  readonly covered: () => readonly CoveredWork[];
}

/** A whole takeoff group (or one line of it) with no price: the lines that hold it, in the code system they are grouped in ("" for none). */
interface LeftOutLines extends Omit<LeftOutWork, "work" | "elementIds"> {
  readonly groupedIn: string;
  readonly keys: ReadonlySet<string>;
}

/** Price one kind of work with the list's rates for it. */
function priceWork(model: ModelState, source: CostSourceDef, rates: readonly CostRate[], { work, trace, systems, usesNativeScope, only, takeoffBySystem, unmeasured, alike }: WorkToPrice): PricedWork {
  const demolition = work === "demolition" ? ({ work: "demolition" } as const) : {};
  const within = only ? { only } : {};
  const keyOf = (key: string): string => (work === "demolition" ? `demolition\u0000${key}` : key);
  const byKey = new Map<string, CostRate[]>();
  const ratesByCode = new Map<string, CostRate[]>();
  const selectorRates: CostRate[] = [];
  const selectorByMeasure = new Map<string, CostRate[]>();
  const ratedCodes = new Set<string>();
  const classCodes = new Map<string, Set<string>>();
  for (const r of rates) {
    if (r.classification) {
      const codeKey = `${r.classification.system}\u0000${r.classification.code}`;
      ratedCodes.add(codeKey);
      if (r.classId !== undefined) {
        const { system, code } = r.classification;
        classCodes.set(system, (classCodes.get(system) ?? new Set<string>()).add(code));
      }
      const byCode = ratesByCode.get(codeKey);
      if (byCode) byCode.push(r);
      else ratesByCode.set(codeKey, [r]);
      const k = `${codeKey}\u0000${r.measure}`;
      const list = byKey.get(k);
      if (list) list.push(r);
      else byKey.set(k, [r]);
    } else if (hasNativeSelector(r)) {
      selectorRates.push(r);
      const list = selectorByMeasure.get(r.measure);
      if (list) list.push(r);
      else selectorByMeasure.set(r.measure, [r]);
    }
  }

  const lines: PricedLine[] = [];
  const unpriced: UnpricedLine[] = [];
  const leftOutLines: LeftOutLines[] = [];
  const noteLeftOut = (groupedIn: string, group: readonly TakeoffTotal[], identity: { readonly system: string; readonly code: string }, stageId: string | null, measure?: string) =>
    leftOutLines.push({ groupedIn, system: identity.system, code: identity.code, stageId, keys: new Set(group.map((l) => l.key)), ...(measure ? { measure } : {}) });
  /** Rates that priced a line, in the order they first did (checked once each for a breakdown gap). */
  const usedRates = new Set<CostRate>();
  const noRate = new Map<
    string,
    {
      system: string;
      code: string;
      stageId: string | null;
      groupLabel: string;
      elementCount: number;
      sizeGroup?: string | null;
      systemId?: string | null;
      systemKind?: string | null;
    }
  >();
  let total = zeroMoney(source.currency);
  let classifiedGroupsSeen = 0;
  const systemTotalsCache = new Map<string, readonly TakeoffTotal[]>();
  /** Priced lines by the system they are grouped in ("" for none), then by key. */
  const pricedKeys = new Map<string, Map<string, { system: string; code: string; measure: string }>>();
  const notePriced = (groupedIn: string, line: TakeoffTotal, identity: { readonly system: string; readonly code: string }) => {
    let keys = pricedKeys.get(groupedIn);
    if (!keys) pricedKeys.set(groupedIn, (keys = new Map<string, { system: string; code: string; measure: string }>()));
    keys.set(line.key, { ...identity, measure: line.measure.key });
  };
  const classifiedRatesFor = (line: TakeoffTotal): readonly CostRate[] => {
    const c = line.group.classification;
    return c ? (byKey.get(`${c.system}\u0000${c.code}\u0000${line.measure.key}`) ?? []).filter((r) => classificationRateMatches(r, line)) : [];
  };

  const applyLineRate = (
    line: TakeoffTotal,
    rate: CostRate,
    identity: { readonly system: string; readonly code: string },
    groupedIn: string,
  ): "priced" | "unit_error" => {
    const from = asUnit(line.measure.unit);
    const per = asUnit(rate.per);
    const meta = optionalLineMeta(line);
    if (!from || !per) {
      unpriced.push({
        ...demolition,
        takeoffKey: keyOf(line.key),
        groupLabel: line.group.label,
        measure: line.measure.key,
        reason: `The rate is per "${rate.per}", which can't be compared with the quantity's ${line.measure.unit}`,
        system: identity.system,
        code: identity.code,
        ...meta,
        stageId: line.stageId,
        typeId: line.typeId,
        elementCount: line.elementCount,
      });
      noteLeftOut(groupedIn, [line], identity, line.stageId, line.measure.key);
      return "unit_error";
    }
    let quantity: number;
    try {
      quantity = convert(line.value, from, per);
    } catch (err) {
      console.error("[cost] a rate's unit doesn't convert from the quantity's", { sourceId: source.id, measure: line.measure.key, per: rate.per, err });
      unpriced.push({
        ...demolition,
        takeoffKey: keyOf(line.key),
        groupLabel: line.group.label,
        measure: line.measure.key,
        reason: `The rate is per ${rate.per}, which isn't a ${line.measure.kind}`,
        system: identity.system,
        code: identity.code,
        ...meta,
        stageId: line.stageId,
        typeId: line.typeId,
        elementCount: line.elementCount,
      });
      noteLeftOut(groupedIn, [line], identity, line.stageId, line.measure.key);
      return "unit_error";
    }
    const breakdown = rate.breakdown ? priceBreakdown(rate.breakdown, quantity, source.currency) : undefined;
    usedRates.add(rate);
    const amount = multiplyMoney(moneyOf(rate.unitRate), quantity);
    total = addMoney(total, amount);
    lines.push({
      ...demolition,
      takeoffKey: keyOf(line.key),
      system: identity.system,
      code: identity.code,
      ...meta,
      stageId: line.stageId,
      typeId: line.typeId,
      measure: line.measure.key,
      quantity,
      per: rate.per,
      quantityFrom: { from: line.measure.from, elementCount: line.elementCount, ...(line.assumed ? { assumed: line.assumed } : {}) },
      unitRate: { minor: rate.unitRate.minor, currency: rate.unitRate.currency },
      amount: { minor: amount.minor, currency: amount.currency },
      ...(breakdown ? { breakdown } : {}),
      ...(rate.description ? { description: rate.description } : {}),
      provenance: rate.provenance,
    });
    return "priced";
  };

  for (const system of systems) {
    let totals = takeoffBySystem.get(system);
    if (!totals) {
      totals = takeoffTotals(model.elements, { system, ...within });
      takeoffBySystem.set(system, totals);
    }
    const splitByClass = classCodes.get(system);
    if (splitByClass) totals = takeoffTotals(model.elements, { system, splitByClass, ...within });
    systemTotalsCache.set(system, totals);
    classifiedGroupsSeen += totals.filter((l) => l.group.classification).length;
  }
  const linesFor = (id: string, system: string) => {
    const splitByClass = classCodes.get(system);
    return takeoffElementLines(model.elements, id, system === "" ? {} : splitByClass ? { system, splitByClass } : { system });
  };
  const across = resolveAcrossSystems(model.elements, systemTotalsCache, (line) => classifiedRatesFor(line).length > 0, linesFor, only, demolition.work);
  unpriced.push(...across.conflicts.map((c) => ({ ...demolition, ...c, takeoffKey: keyOf(c.takeoffKey) })));
  unpriced.push(...unmeasuredLines(model.elements, unmeasured, systems, selectorRates, only).map((l) => ({ ...demolition, ...l, takeoffKey: keyOf(l.takeoffKey) })));

  const nameLeftOut = (leftOut: readonly UnpricedLine[]) => unpriced.push(...leftOut.map((l) => ({ ...demolition, ...l, takeoffKey: keyOf(l.takeoffKey) })));
  const alikeIn = (system: string | undefined) => () => {
    let sets = alike.get(system);
    if (!sets) alike.set(system, (sets = takeoffElementsAlike(model.elements, system)));
    return sets;
  };
  /** Elements already named under their code in one system, so another system doesn't name them again. */
  const namedIds = new Set<string>();

  for (const [system, all] of systemTotalsCache) {
    const ratedGroups = new Map<string, { readonly system: string; readonly code: string; readonly group: LineGroup }>();
    for (const line of withoutElements(all, across.remove.get(system))) {
      const c = line.group.classification;
      if (!c) continue;
      const codeKey = `${c.system}\u0000${c.code}`;
      if (!ratedCodes.has(codeKey)) {
        noteLeftOut(system, [line], c, line.stageId);
        const k = `${c.system}\u0000${c.code}\u0000${line.stageId ?? ""}`;
        const seen = noRate.get(k);
        // A code's lines repeat once per measure; its element count is the largest of them.
        if (!seen) noRate.set(k, { system: c.system, code: c.code, stageId: line.stageId, groupLabel: line.group.label, elementCount: line.elementCount });
        else if (line.elementCount > seen.elementCount) seen.elementCount = line.elementCount;
        continue;
      }
      const classKey = classCodes.get(system)?.has(c.code) ? line.classId ?? "" : "";
      const groupKey = `${codeKey}\u0000${line.stageId ?? ""}\u0000${line.typeId ?? ""}\u0000${line.sizeGroup ?? ""}\u0000${line.systemId ?? ""}\u0000${classKey}`;
      const bucket = ratedGroups.get(groupKey);
      if (bucket) bucket.group.push(line);
      else ratedGroups.set(groupKey, { system: c.system, code: c.code, group: [line] });
    }

    const partlyRated: RatedGroup[] = [];
    for (const { group, ...identity } of ratedGroups.values()) {
      const rated = new Map<string, CostRate>();
      const codeRates = () => ratesByCode.get(`${identity.system}\u0000${identity.code}`) ?? [];
      let pricedInGroup = 0;
      let reportedUnitError = false;
      for (const line of group) {
        const candidates = classifiedRatesFor(line);
        if (candidates.length === 0) continue;
        const rate = candidates.reduce((best, r) => (specificity(r) > specificity(best) ? r : best));
        rated.set(line.key, rate);
        const outcome = applyLineRate(line, rate, identity, system);
        if (outcome === "priced") {
          pricedInGroup += 1;
          notePriced(system, line, identity);
        } else reportedUnitError = true;
      }
      if (pricedInGroup === 0 && !reportedUnitError) {
        const rep = representative(group);
        const elementCount = group.reduce((max, l) => (l.elementCount > max ? l.elementCount : max), 0);
        unpriced.push({
          ...demolition,
          takeoffKey: keyOf(rep.key),
          groupLabel: rep.group.label,
          measure: rep.measure.key,
          reason: unpricedReasonForGroup(identity.code, group, codeRates(), elementCount),
          system: identity.system,
          code: identity.code,
          ...optionalLineMeta(rep),
          stageId: rep.stageId,
          typeId: rep.typeId,
          elementCount,
        });
        noteLeftOut(system, group, identity, rep.stageId);
      } else partlyRated.push({ target: identity.code, identity, group, rated });
    }
    const takenOff = across.removedIds.get(system);
    const leftOut = elementsLeftOut(alikeIn(system), partlyRated, (id) => linesFor(id, system), (id) => takenOff?.has(id) === true || namedIds.has(id), only);
    for (const l of leftOut) for (const id of l.elementIds ?? []) namedIds.add(id);
    nameLeftOut(leftOut);
  }

  /** What no rated code system covers, by type, class or kind. */
  const uncodedTotals = (): readonly TakeoffTotal[] => {
    if (systems.size === 0) return takeoffTotals(model.elements, within);
    if (systems.size > 1) return unclassifiedTotalsExcluding(model.elements, systems, only);
    return [...systems].flatMap((system) => systemTotalsCache.get(system) ?? []).filter((l) => !l.group.classification);
  };

  const onlySystemRated = systems.size === 1 ? [...systems].join("") : "";
  // An element coded in a system the list rates is priced by its code, whatever native group it is in.
  const codedInRated = (id: string) => {
    const el = model.elements[id];
    return el !== undefined && resolveClassification(model.elements, el).some((c) => systems.has(c.system));
  };
  if (usesNativeScope) {
    const nativeTotals = uncodedTotals();
    const nativeGroups = new Map<string, LineGroup>();
    for (const line of nativeTotals) {
      const gk = nativeGroupBucketKey(line);
      const bucket = nativeGroups.get(gk);
      if (bucket) bucket.push(line);
      else nativeGroups.set(gk, [line]);
    }

    const partlyRated: RatedGroup[] = [];
    for (const group of nativeGroups.values()) {
      const rated = new Map<string, CostRate>();
      let pricedInGroup = 0;
      let reportedUnitError = false;
      for (const line of group) {
        const candidates = (selectorByMeasure.get(line.measure.key) ?? []).filter((r) => selectorRateMatches(r, line));
        if (candidates.length === 0) continue;
        const rate = candidates.reduce((best, r) => (specificity(r) > specificity(best) ? r : best));
        rated.set(line.key, rate);
        const identity = nativeLineIdentity(line);
        const outcome = applyLineRate(line, rate, identity, onlySystemRated);
        if (outcome === "priced") {
          pricedInGroup += 1;
          notePriced(onlySystemRated, line, identity);
        } else reportedUnitError = true;
      }
      if (pricedInGroup === 0 && !reportedUnitError) {
        const rep = representative(group);
        const elementCount = group.reduce((max, l) => (l.elementCount > max ? l.elementCount : max), 0);
        const identity = nativeLineIdentity(rep);
        const targetRates = selectorRates.filter((r) => selectorTargetsGroup(r, rep));
        noteLeftOut(onlySystemRated, group, identity, rep.stageId);
        if (targetRates.length > 0) {
          unpriced.push({
            ...demolition,
            takeoffKey: keyOf(rep.key),
            groupLabel: rep.group.label,
            measure: rep.measure.key,
            reason: unpricedReasonForGroup(rep.group.label, group, targetRates, elementCount),
            system: identity.system,
            code: identity.code,
            ...optionalLineMeta(rep),
            stageId: rep.stageId,
            typeId: rep.typeId,
            elementCount,
          });
        } else {
          const k = `${identity.system}\u0000${identity.code}\u0000${rep.stageId ?? ""}\u0000${rep.sizeGroup ?? ""}\u0000${rep.systemId ?? ""}`;
          const seen = noRate.get(k);
          if (!seen) {
            noRate.set(k, {
              system: identity.system,
              code: identity.code,
              stageId: rep.stageId,
              groupLabel: rep.group.label,
              elementCount,
              ...(rep.sizeGroup ? { sizeGroup: rep.sizeGroup } : {}),
              ...(rep.systemId ? { systemId: rep.systemId } : {}),
              ...(rep.systemKind ? { systemKind: rep.systemKind } : {}),
            });
          } else if (elementCount > seen.elementCount) {
            seen.elementCount = elementCount;
          }
        }
      } else {
        const rep = representative(group);
        partlyRated.push({ target: rep.group.label, identity: nativeLineIdentity(rep), group, rated });
      }
    }
    nameLeftOut(elementsLeftOut(alikeIn(onlySystemRated || undefined), partlyRated, (id) => linesFor(id, onlySystemRated), codedInRated, only));
  } else {
    // A list with only code rates can't price an object that has no code, so name it: never "complete" beside measured, unpriced work.
    const uncoded = uncodedTotals();
    const built = uncoded.filter((l) => !isSpaceLine(l));
    const nativeTotals = built.length > 0 || classifiedGroupsSeen > 0 ? built : uncoded;
    if (nativeTotals.length > 0) {
      const nativeGroups = new Map<string, LineGroup>();
      for (const line of nativeTotals) {
        const gk = nativeGroupBucketKey(line);
        const bucket = nativeGroups.get(gk);
        if (bucket) bucket.push(line);
        else nativeGroups.set(gk, [line]);
      }
      const systemList = [...systems].sort().join(", ");
      for (const group of nativeGroups.values()) {
        const rep = representative(group);
        const elementCount = group.reduce((max, l) => (l.elementCount > max ? l.elementCount : max), 0);
        const identity = nativeLineIdentity(rep);
        const reason =
          systems.size > 0
            ? `Not classified in ${systemList}; assign a classification code or add a class/type rate for ${rep.group.label}`
            : `Price list "${source.id}" has no rates`;
        noteLeftOut(onlySystemRated, group, identity, rep.stageId);
        unpriced.push({
          ...demolition,
          takeoffKey: keyOf(rep.key),
          groupLabel: rep.group.label,
          measure: rep.measure.key,
          reason,
          system: identity.system,
          code: identity.code,
          ...optionalLineMeta(rep),
          stageId: rep.stageId,
          typeId: rep.typeId,
          elementCount,
        });
      }
    }
  }

  lines.sort(
    (a, b) =>
      a.code.localeCompare(b.code) ||
      (a.stageId ?? "").localeCompare(b.stageId ?? "") ||
      (a.sizeGroup ?? "").localeCompare(b.sizeGroup ?? "") ||
      (a.systemId ?? "").localeCompare(b.systemId ?? "") ||
      a.measure.localeCompare(b.measure) ||
      a.takeoffKey.localeCompare(b.takeoffKey),
  );
  unpriced.sort((a, b) => (a.code ?? a.groupLabel).localeCompare(b.code ?? b.groupLabel) || (a.stageId ?? "").localeCompare(b.stageId ?? "") || a.takeoffKey.localeCompare(b.takeoffKey));
  const breakdownGaps = [...usedRates].map((r) => checkRateBreakdown(r)).filter((g): g is RateBreakdownGap => g !== null);
  const noRateSorted: NoRateLine[] = [...noRate.values()]
    .map((l) => ({
      ...demolition,
      system: l.system,
      code: l.code,
      stageId: l.stageId,
      groupLabel: l.groupLabel,
      elementCount: l.elementCount,
      ...(l.sizeGroup ? { sizeGroup: l.sizeGroup } : {}),
      ...(l.systemId ? { systemId: l.systemId } : {}),
      ...(l.systemKind ? { systemKind: l.systemKind } : {}),
    }))
    .sort(
      (a, b) =>
        a.code.localeCompare(b.code) ||
        (a.stageId ?? "").localeCompare(b.stageId ?? "") ||
        (a.sizeGroup ?? "").localeCompare(b.sizeGroup ?? "") ||
        (a.systemId ?? "").localeCompare(b.systemId ?? ""),
    );
  if (trace) {
    for (const id of trace.elementIds) {
      if (only && !only.has(id)) continue;
      const measures: string[] = [];
      if (!across.conflictIds.has(id)) {
        for (const [system, keys] of pricedKeys) {
          for (const line of linesFor(id, system)) {
            if (keys.has(line.key)) measures.push(line.measure.key);
          }
        }
      }
      // A type-only book can omit a whole group without emitting a no-rate
      // line. Track the actual takeoff key (includes type) and SI amount.
      if (measures.length) trace.scope.set(keyOf(id), JSON.stringify(measures.sort()));
      else {
        const missing = linesFor(id, "").map((line) => [line.key, line.value]);
        if (missing.length) trace.scope.set(keyOf(id), JSON.stringify(missing));
      }
    }
  }
  /** Whether an element's lines in one grouping are priced or listed somewhere else, or are outside this price. */
  const elsewhere = (groupedIn: string) => {
    const takenOff = across.removedIds.get(groupedIn);
    return (id: string): boolean => (only !== undefined && !only.has(id)) || takenOff?.has(id) === true || (groupedIn === "" && codedInRated(id));
  };
  const covered = (): CoveredWork[] =>
    [...pricedKeys].flatMap(([groupedIn, keys]) => {
      const skip = elsewhere(groupedIn);
      return alikeIn(groupedIn || undefined)().flatMap((all): CoveredWork[] => {
        const hits = all[0] === undefined ? [] : linesFor(all[0], groupedIn).flatMap((l) => { const hit = keys.get(l.key); return hit ? [{ ...hit, stageId: l.stageId }] : []; });
        const first = hits[0];
        const elementIds = first ? all.filter((id) => !skip(id)) : [];
        if (!first || elementIds.length === 0) return [];
        return [{ ...demolition, system: first.system, code: first.code, stageId: first.stageId, measures: hits.map((h) => h.measure).sort(), elementIds }];
      });
    });
  const leftOut = (): LeftOutWork[] => {
    const listed = unpriced.flatMap((u): LeftOutWork[] =>
      u.elementIds ? [{ ...demolition, system: u.system ?? null, code: u.code ?? u.groupLabel, stageId: u.stageId ?? null, elementIds: u.elementIds }] : []);
    const found = new Map<LeftOutLines, string[]>();
    for (const groupedIn of new Set(leftOutLines.map((l) => l.groupedIn))) {
      const byLine = new Map<string, LeftOutLines[]>();
      for (const row of leftOutLines) if (row.groupedIn === groupedIn) for (const key of row.keys) byLine.set(key, [...(byLine.get(key) ?? []), row]);
      const skip = elsewhere(groupedIn);
      for (const all of alikeIn(groupedIn || undefined)()) {
        const own = all[0] === undefined ? [] : linesFor(all[0], groupedIn);
        const rows = new Set(own.flatMap((l) => byLine.get(l.key) ?? []));
        if (rows.size === 0) continue;
        const ids = all.filter((id) => !skip(id));
        for (const row of rows) {
          const seen = found.get(row);
          if (seen) for (const id of ids) seen.push(id);
          else found.set(row, [...ids]);
        }
      }
    }
    return [...listed, ...[...found].map(([{ groupedIn: _in, keys: _keys, ...row }, elementIds]) => ({ ...demolition, ...row, elementIds }))];
  };
  const pricedTwice = findPricedTwice(model.elements, pricedKeys, across.conflictIds, linesFor, only).map((t) => ({ ...demolition, ...t }));
  // Walk the elements only when a priced line holds an assumed quantity.
  const assumed = lines.some((l) => l.quantityFrom.assumed)
    ? findPricedAssumptions(model.elements, pricedKeys, across.conflictIds, linesFor, only).map((a) => ({ ...demolition, ...a }))
    : [];
  return { lines, unpriced, noRate: noRateSorted, total, pricedTwice, assumed, breakdownGaps, pricedElsewhere: across.pricedElsewhere, leftOut, covered };
}
