import { convert, unitCandidates, type UnitCode } from "@permitzip/bim-units";
import { changeWorkReader, idsMovedByPhaseList, type ChangeWork } from "../cost/phase-work";
import type { QuantityDelta } from "../graph/types";
import type { BimElement } from "../types";
import { countAssumed } from "./assumed";
import { carryHostedIndex, hostIdOf } from "./hosted";
import { measureClassOf, measureElement } from "./measure";
import { priceScopeOf, qtoGroupOf, type PriceScope, type QtoGroup } from "./group";
import { carryReaders, elementsToRemeasure } from "./readers";
import type { AssumedQuantity, MeasureDef } from "./types";

/**
 * What a change does to quantities, without prices: "+42 ft of 1-hour wall",
 * "-2 doors". Lane G's `dependsOn` carries these next to what a change
 * re-opens (NEXT-BATCH-7 §3 lane Q, "Impact in quantities").
 *
 * Measures only the given ids and the elements whose quantities read them,
 * before and after: never the whole model. `ids` must be every element that
 * differs between `before` and `after` (what a changeset or a scenario
 * overlay touched). An unlisted element is re-measured when what it reads
 * changed: a host's openings, its type's weight or cost code, a room a space
 * takes its area from, the level a column stops at.
 *
 * With `byWork`, rows are kept apart by phase the way a price is (cost/price):
 * new work, demolition, and what was there and stays. Demolishing something in
 * place changes no quantity of the model, so only these rows show it.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** The measured element accounting for part of a quantity change. */
export interface QuantityContributor {
  readonly elementId: string;
  /** Amount in this row's group and unit at each end. */
  readonly before: number;
  readonly after: number;
  /** An element may still exist even if it leaves this group. */
  readonly existsBefore: boolean;
  readonly existsAfter: boolean;
  /** Changed hosted elements that caused this element to be remeasured. */
  readonly changedHostedIds: readonly string[];
}

/** The share of a row's change in one type, stage, system and class. */
export interface QuantityDeltaPart extends PriceScope {
  readonly classId: string | null;
  readonly sizeGroup: string | null;
  readonly delta: number;
  /** The row's words for this share, naming its type, stage and system. */
  readonly label: string;
  /** As the row's `assumed`, for this share alone. */
  readonly assumed?: readonly AssumedQuantity[];
}

/** Separate from graph answers and their script declarations, which don't carry contributor details. */
export interface QuantityDeltaEvidence extends QuantityDelta {
  readonly contributors?: readonly QuantityContributor[];
  /**
   * The other measures that every contributor also has, whether or not they
   * changed. A price list that rates one of these already covers this row.
   */
  readonly alsoMeasured?: readonly string[];
  /** The contributors whose amount rests on a value nobody stated, before or after, by what was assumed. Present only when there are some. */
  readonly assumed?: readonly AssumedQuantity[];
  /** The class every contributor is, or null when they differ or have none. A rate for one class prices only its own rows. */
  readonly classId?: string | null;
  /**
   * The row's change split by what a rate can be limited to, for pricing
   * only. With every measure requested, offsetting parts can have a net
   * change of zero while their rates differ. Absent
   * when nothing in the row has a type, stage, system or size.
   */
  readonly parts?: readonly QuantityDeltaPart[];
}

export interface QuantityDeltaOptions {
  /** Include the measured elements that account for each row, without changing its digest. */
  readonly explain?: boolean;
  /** Every measure, not only each class's primary one (a wall's length, a door's count). Default false. */
  readonly all?: boolean;
  /** Group by this classification system's codes. Absent: each element's first code. */
  readonly system?: string;
  /** Keep new work, demolition and existing elements in separate rows (`QuantityDelta.work`). Default false: phases are not read. */
  readonly byWork?: boolean;
  /** How labels print numbers. Default `us` (ft, ft², ft³, lb). */
  readonly display?: "us" | "metric";
}

const US_UNIT: Readonly<Record<string, { readonly unit: UnitCode; readonly word: string }>> = {
  length: { unit: "ft", word: "ft" },
  area: { unit: "ft2", word: "ft²" },
  volume: { unit: "ft3", word: "ft³" },
  mass: { unit: "lb", word: "lb" },
};
const METRIC_WORD: Readonly<Record<string, string>> = { m: "m", m2: "m²", m3: "m³", kg: "kg" };

function rounded(v: number): string {
  const a = Math.abs(v);
  const r = a >= 10 ? Math.round(a) : Math.round(a * 10) / 10;
  return r.toLocaleString("en-US");
}

function groupWords(group: QtoGroup, n: number): string {
  const lower = group.kind === "class" || group.kind === "kind";
  let label = lower ? group.label.toLowerCase() : group.label;
  if (lower && Math.abs(n) === 1 && label.endsWith("s")) label = label.slice(0, -1);
  return label;
}

/** An amount in words without a sign or a group: "42 ft", "1,250 ft²", "3 ea". US display converts to feet and pounds. */
export function quantityAmountWords(def: MeasureDef, value: number, display: "us" | "metric" = "us"): string {
  if (def.kind === "count") return `${rounded(value)} ea`;
  const us = display === "us" ? US_UNIT[def.kind] : undefined;
  const from = unitCandidates(def.unit).find((c) => c === def.unit);
  if (us && from) {
    try {
      return `${rounded(convert(value, from, us.unit))} ${us.word}`;
    } catch (err) {
      console.error("[qto/delta] a measure's unit doesn't convert for display; shown in its own unit", { key: def.key, unit: def.unit, err });
    }
  }
  return `${rounded(value)} ${METRIC_WORD[def.unit] ?? def.unit}`;
}

/** "+42 ft of 1-hour wall", "-2 doors", "+1 × TEST-0100"; with `work`, "+42 ft of 1-hour wall to demolish" or "+42 ft of existing 1-hour wall". */
export function quantityDeltaLabel(def: MeasureDef, group: QtoGroup, delta: number, display: "us" | "metric" = "us", work?: ChangeWork): string {
  const sign = delta > 0 ? "+" : "-";
  const existing = work === "existing" ? "existing " : "";
  const after = work === "demolition" ? " to demolish" : "";
  if (def.kind === "count") {
    const n = rounded(delta);
    return group.kind === "class" || group.kind === "kind" ? `${sign}${n} ${existing}${groupWords(group, delta)}${after}` : `${sign}${n} × ${existing}${group.label}${after}`;
  }
  const us = display === "us" ? US_UNIT[def.kind] : undefined;
  let value = delta;
  let word = METRIC_WORD[def.unit] ?? def.unit;
  const from = unitCandidates(def.unit).find((c) => c === def.unit);
  if (us && from) {
    try {
      value = convert(delta, from, us.unit);
      word = us.word;
    } catch (err) {
      console.error("[qto/delta] a measure's unit doesn't convert for display; shown in its own unit", { key: def.key, unit: def.unit, err });
    }
  }
  return `${sign}${rounded(value)} ${word} of ${existing}${groupWords(group, 2)}${after}`;
}

/**
 * A size group's row label: `4" cast iron` + `Pipe` reads `4" cast iron Pipe`. A size
 * group that already names the group's word (a pack material printing
 * `15" Reinforced concrete pipe`) is the label on its own, so a change never
 * says "pipe pipe" (#2656). Case and a plural group word are ignored.
 */
export function sizedGroupLabel(sizeGroup: string, groupLabel: string): string {
  const size = sizeGroup.trim().toLowerCase();
  const word = groupLabel.trim().toLowerCase();
  const words = word.endsWith("s") ? [word, word.slice(0, -1)] : [word];
  return words.some((w) => w !== "" && (size === w || size.endsWith(` ${w}`))) ? sizeGroup : `${sizeGroup} ${groupLabel}`;
}

interface PartAcc extends PriceScope {
  readonly classId: string | null;
  readonly sizeGroup: string | null;
  /** The type's, stage's and system's names, for the label. */
  readonly names: readonly string[];
  readonly ids: Set<string>;
  delta: number;
}

interface Acc {
  def: MeasureDef;
  group: QtoGroup;
  delta: number;
  work: ChangeWork;
  pricingClass?: string | null;
  byElement?: Map<string, { before: number; after: number }>;
  /** The measures each element has in this group and size, shared by the group's rows. */
  measuredBy?: Map<string, Set<string>>;
  parts?: Map<string, PartAcc>;
  /** What each element's amount assumes, where it does, at either end. */
  assumedBy?: Map<string, Set<string>>;
}

function addMeasured(acc: Map<string, Acc>, elements: Elements, el: BimElement, sign: 1 | -1, works: readonly ChangeWork[], opts: QuantityDeltaOptions, measuredByGroup: Map<string, Map<string, Set<string>>>): void {
  const m = measureElement(elements, el);
  if (!m || works.length === 0) return;
  const group = qtoGroupOf(elements, el, opts.system);
  const keep = opts.all === true ? m.rule.measures : m.rule.measures.filter((d) => d.primary === true);
  // The review can price one class independently, even when two classes share
  // a code and their counts cancel. Keep the primary rows an order signs intact.
  const pricingClass = opts.all && group.classification ? measureClassOf(elements, el) : undefined;
  const scope = opts.explain ? { ...priceScopeOf(elements, el), classId: measureClassOf(elements, el), sizeGroup: m.sizeGroup } : undefined;
  const scopeKey = scope && [scope.typeId, scope.stageId, scope.systemId, scope.systemKind, scope.classId, scope.sizeGroup].map((v) => v ?? "").join("\u0000");
  for (const work of works) {
    const groupKey = `${group.key}\u0000${m.sizeGroup ?? ""}\u0000${pricingClass ?? ""}\u0000${work}`;
    let measuredBy: Map<string, Set<string>> | undefined;
    if (opts.explain) {
      measuredBy = measuredByGroup.get(groupKey);
      if (!measuredBy) measuredByGroup.set(groupKey, (measuredBy = new Map<string, Set<string>>()));
      const keys = measuredBy.get(el.id) ?? new Set<string>();
      for (const def of m.rule.measures) if (m.values[def.key] !== undefined) keys.add(def.key);
      measuredBy.set(el.id, keys);
    }
    for (const ruleDef of keep) {
      const v = m.values[ruleDef.key];
      if (v === undefined || v === 0) continue;
      const def = ruleDef;
      const key = `${ruleDef.key}\u0000${groupKey}`;
      let row = acc.get(key);
      if (row) row.delta += sign * v;
      else {
        row = { def: m.sizeGroup ? { ...def, from: `${def.from} (${m.sizeGroup})` } : def, group: m.sizeGroup ? { ...group, key: `${group.key}|${m.sizeGroup}`, label: sizedGroupLabel(m.sizeGroup, group.label) } : group, delta: sign * v, work };
        if (pricingClass !== undefined) row.pricingClass = pricingClass;
        if (measuredBy) {
          row.byElement = new Map();
          row.parts = new Map();
          row.assumedBy = new Map();
          row.measuredBy = measuredBy;
        }
        acc.set(key, row);
      }
      if (row.byElement) {
        const amounts = row.byElement.get(el.id) ?? { before: 0, after: 0 };
        amounts[sign === -1 ? "before" : "after"] += v;
        row.byElement.set(el.id, amounts);
      }
      if (row.parts && scope && scopeKey !== undefined) {
        const part = row.parts.get(scopeKey);
        if (part) {
          part.delta += sign * v;
          part.ids.add(el.id);
        } else row.parts.set(scopeKey, { ...scope, names: scopeNames(elements, scope), ids: new Set([el.id]), delta: sign * v });
      }
      const basis = m.assumed?.[ruleDef.key];
      if (basis !== undefined) row.assumedBy?.set(el.id, (row.assumedBy.get(el.id) ?? new Set<string>()).add(basis));
    }
  }
}

/** The names of a type, a stage and a system, where the element has them. */
function scopeNames(elements: Elements, { typeId, stageId, systemId }: PriceScope): string[] {
  return [typeId, stageId, systemId].flatMap((id) => {
    const record = id === null ? undefined : elements[id];
    const name: unknown = record && "name" in record ? record.name : undefined;
    return typeof name === "string" && name.trim() !== "" ? [name.trim()] : id === null ? [] : [id];
  });
}

/** A row's parts for pricing, or none when no rate could tell them apart from the whole row. */
function partsOf(acc: Acc, display: "us" | "metric", changed: ReadonlySet<string>): QuantityDeltaPart[] | undefined {
  const parts = [...(acc.parts?.entries() ?? [])].filter(([, p]) => Math.abs(p.delta) >= 1e-9).sort(([a], [b]) => a.localeCompare(b));
  if (!parts.some(([, p]) => p.typeId !== null || p.stageId !== null || p.systemId !== null || p.sizeGroup !== null)) return undefined;
  return parts.map(([, { names, ids, ...p }]) => {
    const assumed = assumedOf(acc, [...ids].filter((id) => changed.has(id)));
    return {
      ...p,
      label: `${quantityDeltaLabel(acc.def, acc.group, p.delta, display, acc.work)}${parts.length > 1 && names.length > 0 ? ` (${names.join(", ")})` : ""}`,
      ...(assumed ? { assumed } : {}),
    };
  });
}

function assumedOf(acc: Acc, ids: readonly string[]): readonly AssumedQuantity[] | undefined {
  return countAssumed(ids.flatMap((id) => [...(acc.assumedBy?.get(id) ?? [])]));
}

/** The measures in every one of `sets`, less `own`. */
function sharedMeasures(sets: readonly (ReadonlySet<string> | undefined)[], own: string): string[] {
  const [first, ...rest] = sets;
  return [...(first ?? [])].filter((key) => key !== own && rest.every((s) => s?.has(key))).sort();
}

const NEW_WORK: readonly ChangeWork[] = ["new"];

/**
 * The work an element's quantities count under at each end. When something
 * already there is marked for demolition (or no longer is), only the
 * demolition row moves: it was never new work, and it hasn't gone anywhere.
 */
function worksAtEnds(before: Elements, after: Elements, byWork: boolean | undefined): (b: BimElement | undefined, a: BimElement | undefined) => readonly [readonly ChangeWork[], readonly ChangeWork[]] {
  if (!byWork) return () => [NEW_WORK, NEW_WORK];
  const readBefore = changeWorkReader(before);
  const readAfter = changeWorkReader(after);
  return (b, a) => {
    const was = b ? readBefore(b) : [];
    const now = a ? readAfter(a) : [];
    return [now.includes("demolition") ? was.filter((w) => w !== "existing") : was, was.includes("demolition") ? now.filter((w) => w !== "existing") : now];
  };
}

function classIn(elements: Elements, id: string): string | null {
  const el = elements[id];
  return el ? measureClassOf(elements, el) : null;
}

/** Quantity changes between two records of a model over the elements `ids` (and those whose quantities read them). */
export function quantityDeltasBetween(before: Readonly<Record<string, BimElement>>, after: Readonly<Record<string, BimElement>>, ids: readonly string[], options: QuantityDeltaOptions = {}): QuantityDeltaEvidence[] {
  /** The changed elements hosted on each element, for `explain`. */
  const causes = options.explain ? new Map<string, Set<string>>() : undefined;
  if (causes) for (const id of ids) for (const host of [hostIdOf(before[id]), hostIdOf(after[id])]) {
    if (host === null) continue;
    const changed = causes.get(host) ?? new Set<string>();
    changed.add(id);
    causes.set(host, changed);
  }
  // An id listed but unchanged at both ends (an edit undone in the range) reaches nothing.
  const changedIds = ids.filter((id) => before[id] !== after[id]);
  carryHostedIndex(before, after, changedIds);
  const touched = elementsToRemeasure(before, after, changedIds);
  carryReaders(before, after, changedIds);
  if (options.byWork) for (const id of idsMovedByPhaseList(before, after)) touched.add(id);
  const worksOf = worksAtEnds(before, after, options.byWork);
  const acc = new Map<string, Acc>();
  const measuredByGroup = new Map<string, Map<string, Set<string>>>();
  for (const id of touched) {
    const b = before[id];
    const a = after[id];
    const [was, now] = worksOf(b, a);
    if (b) addMeasured(acc, before, b, -1, was, options, measuredByGroup);
    if (a) addMeasured(acc, after, a, 1, now, options, measuredByGroup);
  }
  const display = options.display ?? "us";
  const out: QuantityDeltaEvidence[] = [];
  for (const row of acc.values()) {
    const { def, group, delta, work, byElement, measuredBy, pricingClass } = row;
    const offset = Math.abs(delta) < 1e-9;
    // Keep offsetting scopes for pricing a replacement at different rates.
    // The primary rows an order signs still carry quantity changes alone.
    if (offset && (!options.all || !row.parts || row.parts.size < 2)) continue;
    const moved = byElement && [...byElement].filter(([, values]) => offset || values.before !== values.after);
    const movedIds = moved?.map(([id]) => id) ?? [];
    const parts = partsOf(row, display, new Set(movedIds));
    if (offset && (!parts || parts.length < 2)) continue;
    const assumed = assumedOf(row, movedIds);
    const contributors = moved && moved
      .sort(([x], [y]) => x.localeCompare(y))
      .map(([elementId, values]) => ({
        elementId,
        ...values,
        existsBefore: Boolean(before[elementId]),
        existsAfter: Boolean(after[elementId]),
        changedHostedIds: [...(causes?.get(elementId) ?? [])].sort(),
      }));
    const alsoMeasured = contributors && measuredBy && sharedMeasures(contributors.map((c) => measuredBy.get(c.elementId)), def.key);
    const classes = pricingClass === undefined
      ? new Set(contributors?.map(({ elementId }) => (after[elementId] ? classIn(after, elementId) : classIn(before, elementId))))
      : new Set([pricingClass]);
    const classification = group.kind === "classification" && group.classification ? { system: group.classification.system, code: group.classification.code } : undefined;
    out.push({
      measure: def.key,
      group: group.key,
      ...(classification ? { classification } : {}),
      ...(work === "new" ? {} : { work }),
      delta: offset ? 0 : delta,
      unit: def.unit,
      label: offset && parts ? parts.map((p) => p.label).join(", ") : quantityDeltaLabel(def, group, delta, display, work),
      ...(contributors ? { contributors } : {}),
      ...(alsoMeasured ? { alsoMeasured } : {}),
      ...(assumed ? { assumed } : {}),
      ...(parts ? { parts } : {}),
      ...(pricingClass !== undefined || contributors ? { classId: classes.size === 1 ? ([...classes][0] ?? null) : null } : {}),
    });
  }
  out.sort((x, y) => x.group.localeCompare(y.group) || x.measure.localeCompare(y.measure) || (x.classId ?? "").localeCompare(y.classId ?? "") || (x.work ?? "").localeCompare(y.work ?? ""));
  return out;
}
