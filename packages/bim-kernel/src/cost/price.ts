import { addMoney, convert, money, multiplyMoney, unitCandidates, zeroMoney, type MoneyAmount, type UnitCode } from "@permitzip/bim-units";
import { resolveClassification } from "../classification/resolve";
import { activePackSet, modelPackSet, withPackSet } from "../packs/scope";
import { constructionStageIdOf, qtoGroupOf } from "../qto/group";
import { measureClassOf, measureElement } from "../qto/measure";
import { takeoffElementLines, takeoffTotals, type TakeoffTotal } from "../qto/takeoff";
import type { CostBasis, CostBasisLevel, CostParty, CostProvenance, CostRate, CostRateBreakdown, Money } from "../qto/types";
import { activeClassRegistry } from "../registry";
import { elementValues } from "../store";
import type { BimElement, ModelState } from "../types";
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
  /** The takeoff line it priced (`TakeoffTotal.key`). */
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
  readonly quantityFrom: { readonly from: string; readonly elementCount: number };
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
  /** The elements themselves, when `alsoCoded` is set. */
  readonly elementIds?: readonly string[];
}

/**
 * Elements one code (or class or type) priced by more than one measure, such
 * as pipe charged by length and again by count. All of it is in the total,
 * because some price lists mean it; this names it so a person can check.
 */
export interface PricedTwice {
  readonly system: string;
  readonly code: string;
  readonly classId: string | null;
  /** The `qto.*` measures that each priced these elements. */
  readonly measures: readonly string[];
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
  readonly system: string;
  readonly code: string;
  readonly stageId: string | null;
  readonly groupLabel: string;
  readonly elementCount: number;
  readonly sizeGroup?: string | null;
  readonly systemId?: string | null;
  readonly systemKind?: string | null;
}

export interface PricedTakeoff {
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
  readonly totalProvenance: DerivedTotalProvenance;
}

export interface PriceTakeoffOptions {
  /** Sources held only in the reader's process (see `ReaderCostSources`). */
  readonly sources?: ReaderCostSources;
}

/** Canonical `(system, code)` identity for a native (non-classified) takeoff line. */
export function nativeLineIdentity(line: TakeoffTotal): { readonly system: string; readonly code: string } {
  if (line.classId) return { system: "class", code: line.classId };
  if (line.group.kind === "type") return { system: "type", code: line.typeId ?? line.group.key.slice("type:".length) };
  if (line.group.kind === "class") return { system: "class", code: line.group.key.slice("class:".length) };
  if (line.group.kind === "kind") return { system: "kind", code: line.group.key.slice("kind:".length) };
  return { system: line.group.classification?.system ?? "native", code: line.group.classification?.code ?? line.group.key };
}

function specificity(rate: CostRate): number {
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

function matchesClass(rateClassId: string, line: TakeoffTotal): boolean {
  return line.classId === rateClassId || line.group.key === `class:${rateClassId}`;
}

function filtersMatch(rate: CostRate, line: TakeoffTotal): boolean {
  if (rate.measure !== line.measure.key) return false;
  if (rate.stageId !== undefined && rate.stageId !== line.stageId) return false;
  if (rate.typeId !== undefined && rate.typeId !== line.typeId) return false;
  if (rate.sizeGroup !== undefined && rate.sizeGroup !== line.sizeGroup) return false;
  if (rate.systemId !== undefined && rate.systemId !== line.systemId) return false;
  if (rate.systemKind !== undefined && rate.systemKind !== line.systemKind) return false;
  return true;
}

function classificationRateMatches(rate: CostRate, line: TakeoffTotal): boolean {
  const rc = rate.classification;
  const lc = line.group.classification;
  if (!rc || !lc || lc.system !== rc.system || lc.code !== rc.code) return false;
  if (rate.groupKey !== undefined && rate.groupKey !== line.group.key) return false;
  if (rate.classId !== undefined && !matchesClass(rate.classId, line)) return false;
  return filtersMatch(rate, line);
}

function hasNativeSelector(rate: CostRate): boolean {
  return (
    rate.classId !== undefined ||
    rate.groupKey !== undefined ||
    rate.typeId !== undefined ||
    rate.sizeGroup !== undefined ||
    rate.systemId !== undefined ||
    rate.systemKind !== undefined
  );
}

function selectorRateMatches(rate: CostRate, line: TakeoffTotal): boolean {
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

function classifiedRateKey(rate: CostRate): string {
  const c = rate.classification!;
  return `${c.system}\u0000${c.code}\u0000${rate.measure}`;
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
  const withBd = lines.filter((l) => l.breakdown !== undefined);
  if (withBd.length === 0) return undefined;
  let mat = zeroMoney(currency);
  let lab = zeroMoney(currency);
  let eq = zeroMoney(currency);
  let sub = zeroMoney(currency);
  let ind = zeroMoney(currency);
  let mk = zeroMoney(currency);
  let laborHours = 0;
  const crews = new Set<string>();
  for (const l of withBd) {
    const b = l.breakdown!;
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

function unpricedReasonForGroup(
  target: string,
  group: readonly TakeoffTotal[],
  targetRates: readonly CostRate[],
  elementCount: number,
): string {
  const elemPhrase = elementCount === 1 ? "this element" : `these ${elementCount} elements`;
  const haveVerb = elementCount === 1 ? "has" : "have";
  const areVerb = elementCount === 1 ? "is" : "are";
  const availableMeasures = new Set(group.map((l) => l.measure.key));
  const rep = group[0]!;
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
function isSpaceLine(line: TakeoffTotal): boolean {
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

function typeIdOf(el: BimElement): string | null {
  if (!("typeId" in el)) return null;
  const t: unknown = el.typeId;
  return typeof t === "string" && t !== "" ? t : null;
}

function systemIdOf(el: BimElement): string | null {
  if (!("systemId" in el)) return null;
  const s: unknown = el.systemId;
  return typeof s === "string" && s !== "" ? s : null;
}

function systemKindOf(elements: Readonly<Record<string, BimElement>>, systemId: string | null): string | null {
  if (systemId === null) return null;
  const sys = elements[systemId];
  if (!sys || !("systemKind" in sys)) return null;
  const k: unknown = sys.systemKind;
  return typeof k === "string" && k !== "" ? k : null;
}

/** Takeoff totals for elements that carry no classification in `excludedSystems`, reading the full model for hosted/type/system context. */
function unclassifiedTotalsExcluding(
  elements: Readonly<Record<string, BimElement>>,
  excludedSystems: ReadonlySet<string>,
): readonly TakeoffTotal[] {
  const set = activePackSet();
  const totals = new Map<string, TakeoffTotal>();
  for (const el of elementValues(elements)) {
    if (resolveClassification(elements, el).some((c) => excludedSystems.has(c.system))) continue;
    const m = measureElement(elements, el, set);
    if (!m) continue;
    const group = qtoGroupOf(elements, el);
    const classId = measureClassOf(elements, el);
    const stageId = constructionStageIdOf(el);
    const typeId = typeIdOf(el);
    const systemId = systemIdOf(el);
    const systemKind = systemKindOf(elements, systemId);
    for (const measure of m.rule.measures) {
      const value = m.values[measure.key];
      if (value === undefined) continue;
      const key =
        systemId !== null
          ? [group.key, m.sizeGroup ?? "", stageId ?? "", typeId ?? "", measure.key, systemId].join("\u0000")
          : [group.key, m.sizeGroup ?? "", stageId ?? "", typeId ?? "", measure.key].join("\u0000");
      const prior = totals.get(key);
      if (prior) {
        totals.set(key, { ...prior, value: prior.value + value, elementCount: prior.elementCount + 1 });
      } else {
        totals.set(key, { key, group, classId, sizeGroup: m.sizeGroup, stageId, typeId, systemId, systemKind, measure, value, elementCount: 1 });
      }
    }
  }
  return [...totals.values()];
}

interface AcrossSystems {
  /** Per system: what to take off each takeoff line, by key. */
  readonly remove: ReadonlyMap<string, ReadonlyMap<string, { readonly value: number; readonly elementCount: number }>>;
  readonly conflicts: readonly UnpricedLine[];
  /** Elements left out because two systems rate them. */
  readonly conflictIds: ReadonlySet<string>;
  /** `system, code, stage` of elements priced through their code in another system. */
  readonly pricedElsewhere: ReadonlySet<string>;
}

const ONE_SYSTEM: AcrossSystems = { remove: new Map(), conflicts: [], conflictIds: new Set(), pricedElsewhere: new Set() };

function codeAndStage(system: string, code: string, stageId: string | null): string {
  return `${system}\u0000${code}\u0000${stageId ?? ""}`;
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
): AcrossSystems {
  if (totalsBySystem.size < 2) return ONE_SYSTEM;
  const ratedKeys = new Map([...totalsBySystem].map(([system, totals]) => [system, new Set(totals.filter(hasRate).map((l) => l.key))] as const));
  const remove = new Map([...totalsBySystem.keys()].map((system) => [system, new Map<string, { value: number; elementCount: number }>()] as const));
  const pricedElsewhere = new Set<string>();
  const conflictIds = new Set<string>();
  const conflicts = new Map<string, { readonly codes: readonly { readonly system: string; readonly code: string }[]; readonly stageId: string | null; readonly ids: string[] }>();
  for (const el of elementValues(elements)) {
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
      for (const line of c.lines) {
        const prior = from.get(line.key);
        from.set(line.key, { value: (prior?.value ?? 0) + line.value, elementCount: (prior?.elementCount ?? 0) + 1 });
      }
      if (rated.length === 1) pricedElsewhere.add(codeAndStage(c.system, c.code, stageId));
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

function withoutElements(totals: readonly TakeoffTotal[], remove: ReadonlyMap<string, { readonly value: number; readonly elementCount: number }> | undefined): readonly TakeoffTotal[] {
  if (!remove || remove.size === 0) return totals;
  return totals.flatMap((line) => {
    const out = remove.get(line.key);
    if (!out) return [line];
    const elementCount = line.elementCount - out.elementCount;
    return elementCount > 0 ? [{ ...line, value: line.value - out.value, elementCount }] : [];
  });
}

/** Elements that more than one priced line of one code or native group counts. `priced`: by the system the lines are grouped in ("" for none), the priced lines by key. */
function findPricedTwice(
  elements: Readonly<Record<string, BimElement>>,
  priced: ReadonlyMap<string, ReadonlyMap<string, { readonly system: string; readonly code: string; readonly measure: string }>>,
  skip: ReadonlySet<string>,
  linesFor: (id: string, system: string) => ReturnType<typeof takeoffElementLines>,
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
      if (skip.has(el.id)) continue;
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

/** Price the model's takeoff with source `sourceId`, as `reader` (who must be allowed to read it). */
export function priceTakeoff(model: ModelState, sourceId: string, reader: ReaderParty, options: PriceTakeoffOptions = {}): PricedTakeoff {
  return evaluatePriceTakeoff(model, sourceId, reader, options).priced;
}

/** Bid comparison reuses the classified takeoff totals across books priced against the same model. */
export function evaluatePriceTakeoff(
  model: ModelState,
  sourceId: string,
  reader: ReaderParty,
  options: PriceTakeoffOptions,
  takeoffBySystem?: Map<string, readonly TakeoffTotal[]>,
): { readonly priced: PricedTakeoff; readonly systems: ReadonlySet<string>; readonly usesNativeScope: boolean; readonly pricedElsewhere: ReadonlySet<string> } {
  return withPackSet(modelPackSet(model.modelId), () => {
    const set = activePackSet();
    const source = costSourceFor(set, sourceId, reader, options.sources ?? []);
    // The snapshot: one read of the party's rates; the rest of the call multiplies it.
    const rates: readonly CostRate[] = Object.freeze([...source.rates()]);
    const byKey = new Map<string, CostRate[]>();
    const ratesByCode = new Map<string, CostRate[]>();
    const selectorRates: CostRate[] = [];
    const selectorByMeasure = new Map<string, CostRate[]>();
    const systems = new Set<string>();
    const ratedCodes = new Set<string>();
    const classCodes = new Map<string, Set<string>>();
    for (const r of rates) {
      if (r.unitRate.currency !== source.currency) {
        throw new Error(`Price list ${source.id} is in ${source.currency} but a rate for ${rateTargetLabel(r)} is in ${r.unitRate.currency}. Fix the rate in the list.`);
      }
      if (r.classification) {
        systems.add(r.classification.system);
        const codeKey = `${r.classification.system}\u0000${r.classification.code}`;
        ratedCodes.add(codeKey);
        if (r.classId !== undefined) {
          const { system, code } = r.classification;
          classCodes.set(system, (classCodes.get(system) ?? new Set<string>()).add(code));
        }
        const byCode = ratesByCode.get(codeKey);
        if (byCode) byCode.push(r);
        else ratesByCode.set(codeKey, [r]);
        const k = classifiedRateKey(r);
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
    ): "priced" | "unit_error" => {
      const from = asUnit(line.measure.unit);
      const per = asUnit(rate.per);
      const meta = optionalLineMeta(line);
      if (!from || !per) {
        unpriced.push({
          takeoffKey: line.key,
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
        return "unit_error";
      }
      let quantity: number;
      try {
        quantity = convert(line.value, from, per);
      } catch (err) {
        console.error("[cost] a rate's unit doesn't convert from the quantity's", { sourceId, measure: line.measure.key, per: rate.per, err });
        unpriced.push({
          takeoffKey: line.key,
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
        return "unit_error";
      }
      const breakdown = rate.breakdown ? priceBreakdown(rate.breakdown, quantity, source.currency) : undefined;
      usedRates.add(rate);
      const amount = multiplyMoney(moneyOf(rate.unitRate), quantity);
      total = addMoney(total, amount);
      lines.push({
        takeoffKey: line.key,
        system: identity.system,
        code: identity.code,
        ...meta,
        stageId: line.stageId,
        typeId: line.typeId,
        measure: line.measure.key,
        quantity,
        per: rate.per,
        quantityFrom: { from: line.measure.from, elementCount: line.elementCount },
        unitRate: { minor: rate.unitRate.minor, currency: rate.unitRate.currency },
        amount: { minor: amount.minor, currency: amount.currency },
        ...(breakdown ? { breakdown } : {}),
        ...(rate.description ? { description: rate.description } : {}),
        provenance: rate.provenance,
      });
      return "priced";
    };

    for (const system of systems) {
      let totals = takeoffBySystem?.get(system);
      if (!totals) {
        totals = takeoffTotals(model.elements, { system });
        takeoffBySystem?.set(system, totals);
      }
      const splitByClass = classCodes.get(system);
      if (splitByClass) totals = takeoffTotals(model.elements, { system, splitByClass });
      systemTotalsCache.set(system, totals);
      classifiedGroupsSeen += totals.filter((l) => l.group.classification).length;
    }
    const linesFor = (id: string, system: string) => {
      const splitByClass = classCodes.get(system);
      return takeoffElementLines(model.elements, id, system === "" ? {} : splitByClass ? { system, splitByClass } : { system });
    };
    const across = resolveAcrossSystems(model.elements, systemTotalsCache, (line) => classifiedRatesFor(line).length > 0, linesFor);
    unpriced.push(...across.conflicts);

    for (const [system, all] of systemTotalsCache) {
      const ratedGroups = new Map<string, TakeoffTotal[]>();
      for (const line of withoutElements(all, across.remove.get(system))) {
        const c = line.group.classification;
        if (!c) continue;
        const codeKey = `${c.system}\u0000${c.code}`;
        if (!ratedCodes.has(codeKey)) {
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
        if (bucket) bucket.push(line);
        else ratedGroups.set(groupKey, [line]);
      }

      for (const group of ratedGroups.values()) {
        let pricedInGroup = 0;
        let reportedUnitError = false;
        for (const line of group) {
          const c = line.group.classification!;
          const candidates = classifiedRatesFor(line);
          if (candidates.length === 0) continue;
          const rate = candidates.reduce((best, r) => (specificity(r) > specificity(best) ? r : best));
          const identity = { system: c.system, code: c.code };
          const outcome = applyLineRate(line, rate, identity);
          if (outcome === "priced") {
            pricedInGroup += 1;
            notePriced(system, line, identity);
          } else reportedUnitError = true;
        }
        if (pricedInGroup === 0 && !reportedUnitError) {
          const rep = group.find((l) => l.measure.key === "qto.count") ?? group[0]!;
          const c = rep.group.classification!;
          const elementCount = group.reduce((max, l) => (l.elementCount > max ? l.elementCount : max), 0);
          const codeRates = ratesByCode.get(`${c.system}\u0000${c.code}`) ?? [];
          unpriced.push({
            takeoffKey: rep.key,
            groupLabel: rep.group.label,
            measure: rep.measure.key,
            reason: unpricedReasonForGroup(c.code, group, codeRates, elementCount),
            system: c.system,
            code: c.code,
            ...optionalLineMeta(rep),
            stageId: rep.stageId,
            typeId: rep.typeId,
            elementCount,
          });
        }
      }
    }

    /** What no rated code system covers, by type, class or kind. */
    const uncodedTotals = (): readonly TakeoffTotal[] => {
      if (systems.size === 0) return takeoffTotals(model.elements);
      if (systems.size > 1) return unclassifiedTotalsExcluding(model.elements, systems);
      const [onlySystem] = systems;
      return (systemTotalsCache.get(onlySystem!) ?? []).filter((l) => !l.group.classification);
    };

    const usesNativeScope = selectorRates.length > 0;
    const onlySystemRated = systems.size === 1 ? [...systems].join("") : "";
    if (usesNativeScope) {
      const nativeTotals = uncodedTotals();
      const nativeGroups = new Map<string, TakeoffTotal[]>();
      for (const line of nativeTotals) {
        const gk = nativeGroupBucketKey(line);
        const bucket = nativeGroups.get(gk);
        if (bucket) bucket.push(line);
        else nativeGroups.set(gk, [line]);
      }

      for (const group of nativeGroups.values()) {
        let pricedInGroup = 0;
        let reportedUnitError = false;
        for (const line of group) {
          const candidates = (selectorByMeasure.get(line.measure.key) ?? []).filter((r) => selectorRateMatches(r, line));
          if (candidates.length === 0) continue;
          const rate = candidates.reduce((best, r) => (specificity(r) > specificity(best) ? r : best));
          const identity = nativeLineIdentity(line);
          const outcome = applyLineRate(line, rate, identity);
          if (outcome === "priced") {
            pricedInGroup += 1;
            notePriced(onlySystemRated, line, identity);
          } else reportedUnitError = true;
        }
        if (pricedInGroup === 0 && !reportedUnitError) {
          const rep = group.find((l) => l.measure.key === "qto.count") ?? group[0]!;
          const elementCount = group.reduce((max, l) => (l.elementCount > max ? l.elementCount : max), 0);
          const identity = nativeLineIdentity(rep);
          const targetRates = selectorRates.filter((r) => selectorTargetsGroup(r, rep));
          if (targetRates.length > 0) {
            unpriced.push({
              takeoffKey: rep.key,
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
        }
      }
    } else {
      // A list with only code rates can't price an object that has no code, so name it: never "complete" beside measured, unpriced work.
      const uncoded = uncodedTotals();
      const built = uncoded.filter((l) => !isSpaceLine(l));
      const nativeTotals = built.length > 0 || classifiedGroupsSeen > 0 ? built : uncoded;
      if (nativeTotals.length > 0) {
        const nativeGroups = new Map<string, TakeoffTotal[]>();
        for (const line of nativeTotals) {
          const gk = nativeGroupBucketKey(line);
          const bucket = nativeGroups.get(gk);
          if (bucket) bucket.push(line);
          else nativeGroups.set(gk, [line]);
        }
        const systemList = [...systems].sort().join(", ");
        for (const group of nativeGroups.values()) {
          const rep = group.find((l) => l.measure.key === "qto.count") ?? group[0]!;
          const elementCount = group.reduce((max, l) => (l.elementCount > max ? l.elementCount : max), 0);
          const identity = nativeLineIdentity(rep);
          const reason =
            systems.size > 0
              ? `Not classified in ${systemList}; assign a classification code or add a class/type rate for ${rep.group.label}`
              : `Price list "${source.id}" has no rates`;
          unpriced.push({
            takeoffKey: rep.key,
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
    const breakdownTotals = sumBreakdowns(lines, source.currency);
    const breakdownGaps = [...usedRates].map((r) => checkRateBreakdown(r)).filter((g): g is RateBreakdownGap => g !== null);
    const noRateSorted: NoRateLine[] = [...noRate.values()]
      .map((l) => ({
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
    const pricedTwice = findPricedTwice(model.elements, pricedKeys, across.conflictIds, linesFor);
    const priced: PricedTakeoff = {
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
      noRate: noRateSorted,
      total: { minor: total.minor, currency: total.currency },
      coverage: pricingCoverage(lines.length, unpriced.length + noRateSorted.length),
      ...(breakdownTotals ? { breakdownTotals } : {}),
      ...(breakdownGaps.length > 0 ? { breakdownGaps } : {}),
      ...(pricedTwice.length > 0 ? { pricedTwice } : {}),
      totalProvenance: { ownedBy: { party: source.party.id }, source: source.id, date: source.effectiveDate, lines: lines.map((l) => l.takeoffKey) },
    };
    return { priced, systems, usesNativeScope, pricedElsewhere: across.pricedElsewhere };
  });
}
