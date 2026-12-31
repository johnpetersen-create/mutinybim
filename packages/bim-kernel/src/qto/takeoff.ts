import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { registerRevisionCarry } from "../revision-carry";
import { elementValues } from "../store";
import type { BimElement } from "../types";
import { sumAssumed, withAssumed } from "./assumed";
import { priceScopeOf, qtoGroupOf, type QtoGroup } from "./group";
import { carryHostedIndex } from "./hosted";
import { measureClassOf, measureElement } from "./measure";
import { carryReaders, elementsToRemeasure, warmReaders } from "./readers";
import type { AssumedQuantity, MeasureDef } from "./types";

/**
 * The model's takeoff: every measured quantity totalled by classification
 * code (or type, or class), size, construction stage, type and system. Built
 * once per element record and code system, then carried to the next revision by
 * re-measuring only the changed elements and those whose quantities read them
 * (`readers.ts`: a host, a type's instances, a space made from rooms) or, when
 * a system changed, its members; totals move by the difference. This is
 * what a takeoff schedule summarises and what a price source multiplies (in the
 * reader's process only, `cost/price.ts`).
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface TakeoffTotal {
  /** Stable key of the line: group, size, stage, type, measure, optional system and (when requested) class. */
  readonly key: string;
  readonly group: QtoGroup;
  /** Element class id resolved for this line, or null when unclassed. */
  readonly classId: string | null;
  readonly sizeGroup: string | null;
  readonly stageId: string | null;
  readonly typeId: string | null;
  /** System record id when the measured elements belong to a system, else null. */
  readonly systemId: string | null;
  /** System kind read from the referenced system record, else null. */
  readonly systemKind: string | null;
  readonly measure: MeasureDef;
  /** SI, in `measure.unit`. */
  readonly value: number;
  /** Elements contributing. */
  readonly elementCount: number;
  /** The contributing elements whose quantity rests on a value nobody stated, by what was assumed. Present only when there are some. */
  readonly assumed?: readonly AssumedQuantity[];
}

interface Contribution {
  readonly lineKeys: readonly string[];
  readonly lines: readonly Omit<TakeoffTotal, "elementCount">[];
  /** Names the lines and the class, made the first time `takeoffElementsAlike` asks. Kept across edits. */
  shape?: string;
}

const MAX_DEPTH = 32;

interface Layer {
  readonly parent: Layer | null;
  readonly own: ReadonlyMap<string, Contribution | null>;
  readonly depth: number;
}

interface TakeoffIndex {
  readonly set: PackSet;
  readonly lines: Layer;
  readonly totals: ReadonlyMap<string, TakeoffTotal>;
}

const cache = new WeakMap<Elements, Map<string, TakeoffIndex>>();

function contributionOf(layer: Layer, id: string): Contribution | null {
  for (let l: Layer | null = layer; l; l = l.parent) if (l.own.has(id)) return l.own.get(id) ?? null;
  return null;
}

function fold(layer: Layer): Layer {
  const chain: Layer[] = [];
  for (let l: Layer | null = layer; l; l = l.parent) chain.push(l);
  const own = new Map<string, Contribution | null>();
  for (let i = chain.length - 1; i >= 0; i--) for (const [k, v] of chain[i]?.own ?? []) own.set(k, v);
  for (const [k, v] of own) if (v === null) own.delete(k);
  return { parent: null, own, depth: 0 };
}

function hasSystemKind(el: BimElement | undefined): boolean {
  return el !== undefined && "systemKind" in el;
}

function contribute(elements: Elements, el: BimElement, set: PackSet, system: string | undefined): Contribution | null {
  const m = measureElement(elements, el, set);
  if (!m) return null;
  const group = qtoGroupOf(elements, el, system);
  const classId = measureClassOf(elements, el);
  const { stageId, typeId, systemId, systemKind } = priceScopeOf(elements, el);
  const lineKeys: string[] = [];
  const lines: Omit<TakeoffTotal, "elementCount">[] = [];
  for (const ruleDef of m.rule.measures) {
    const value = m.values[ruleDef.key];
    if (value === undefined) continue;
    const measure = ruleDef;
    const key =
      systemId !== null
        ? [group.key, m.sizeGroup ?? "", stageId ?? "", typeId ?? "", ruleDef.key, systemId].join("\u0000")
        : [group.key, m.sizeGroup ?? "", stageId ?? "", typeId ?? "", ruleDef.key].join("\u0000");
    lineKeys.push(key);
    const basis = m.assumed?.[ruleDef.key];
    lines.push({ key, group, classId, sizeGroup: m.sizeGroup, stageId, typeId, systemId, systemKind, measure, value, ...(basis !== undefined ? { assumed: [{ basis, elementCount: 1 }] } : {}) });
  }
  return lines.length === 0 ? null : { lineKeys, lines };
}

function apply(totals: Map<string, TakeoffTotal>, c: Contribution | null, sign: 1 | -1): void {
  if (!c) return;
  for (const line of c.lines) {
    const prior = totals.get(line.key);
    const value = (prior?.value ?? 0) + sign * line.value;
    const elementCount = (prior?.elementCount ?? 0) + sign;
    if (elementCount <= 0) totals.delete(line.key);
    else {
      const total: TakeoffTotal = {
        ...(prior ?? line),
        group: sign > 0 ? line.group : (prior?.group ?? line.group),
        classId: sign > 0 ? line.classId : (prior?.classId ?? line.classId),
        systemKind: sign > 0 ? line.systemKind : (prior?.systemKind ?? line.systemKind),
        measure: line.measure,
        value,
        elementCount,
      };
      totals.set(line.key, withAssumed(total, sumAssumed(prior?.assumed, line.assumed, sign)));
    }
  }
}

function build(elements: Elements, set: PackSet, system: string | undefined): TakeoffIndex {
  const own = new Map<string, Contribution | null>();
  const totals = new Map<string, TakeoffTotal>();
  for (const el of elementValues(elements)) {
    const c = contribute(elements, el, set, system);
    if (!c) continue;
    own.set(el.id, c);
    apply(totals, c, 1);
  }
  warmReaders(elements, set);
  return { set, lines: { parent: null, own, depth: 0 }, totals };
}

/** What an edit at `changedIds` may have changed the lines of: every measure that reads a changed record, and the members of a changed system (a line names its system's kind). */
export function affectedTakeoffIds(from: Elements, to: Elements, changedIds: readonly string[], set: PackSet = activePackSet()): Set<string> {
  const dirty = elementsToRemeasure(from, to, changedIds, set);
  for (const id of changedIds) {
    if (hasSystemKind(from[id]) || hasSystemKind(to[id])) {
      // A system record edit reaches every element assigned to that system.
      for (const el of elementValues(to)) if ("systemId" in el && el.systemId === id) dirty.add(el.id);
      for (const el of elementValues(from)) if ("systemId" in el && el.systemId === id) dirty.add(el.id);
    }
  }
  return dirty;
}

function derive(index: TakeoffIndex, from: Elements, to: Elements, changedIds: readonly string[], system: string | undefined): TakeoffIndex {
  const own = new Map<string, Contribution | null>();
  const totals = new Map(index.totals);
  for (const id of affectedTakeoffIds(from, to, changedIds, index.set)) {
    const was = contributionOf(index.lines, id);
    const el = to[id];
    const now = el ? contribute(to, el, index.set, system) : null;
    if (was === now) continue;
    apply(totals, was, -1);
    apply(totals, now, 1);
    own.set(id, now);
  }
  const layer: Layer = { parent: index.lines, own, depth: index.lines.depth + 1 };
  return { set: index.set, lines: layer.depth > MAX_DEPTH ? fold(layer) : layer, totals };
}

function systemKey(system: string | undefined): string {
  return system ?? "";
}

interface TakeoffOptions {
  readonly system?: string;
  /** Keep contributors of different classes separate for these codes in the selected system. */
  readonly splitByClass?: ReadonlySet<string>;
  /** Total only these elements. Absent: the whole model. */
  readonly only?: ReadonlySet<string>;
}

function splitContribution(c: Contribution | null, codes: ReadonlySet<string> | undefined): Contribution | null {
  const code = c?.lines[0]?.group.classification?.code;
  if (!c || code === undefined || !codes?.has(code)) return c;
  const lines = c.lines.map((l) => ({ ...l, key: `${l.key}\u0000class\u0000${l.classId ?? ""}` }));
  return { lines, lineKeys: lines.map((l) => l.key) };
}

/** The takeoff totals of a model record in the set in force. `system`: group codes from this classification system; absent, each element's first code. */
export function takeoffTotals(elements: Elements, options: TakeoffOptions = {}): readonly TakeoffTotal[] {
  const index = indexFor(elements, options.system);
  const codes = options.splitByClass;
  if (options.only) {
    const some = new Map<string, TakeoffTotal>();
    for (const id of options.only) apply(some, splitContribution(contributionOf(index.lines, id), codes), 1);
    return [...some.values()];
  }
  if (!codes?.size) return [...index.totals.values()];
  // Reuse the measured contributions. A class filter in one book must not change the shared totals.
  const totals = new Map(index.totals);
  for (const [key, line] of totals) {
    const c = line.group.classification;
    if (c && codes.has(c.code)) totals.delete(key);
  }
  if (totals.size === index.totals.size) return [...totals.values()];
  const contributions = index.lines.parent ? fold(index.lines).own : index.lines.own;
  for (const c of contributions.values()) {
    const split = splitContribution(c, codes);
    if (split !== c) apply(totals, split, 1);
  }
  return [...totals.values()];
}

function indexFor(elements: Elements, system?: string): TakeoffIndex {
  const set = activePackSet();
  let bySystem = cache.get(elements);
  if (!bySystem) {
    bySystem = new Map();
    cache.set(elements, bySystem);
  }
  const k = systemKey(system);
  let index = bySystem.get(k);
  if (!index || index.set !== set) {
    index = build(elements, set, system);
    bySystem.set(k, index);
  }
  return index;
}

/** What one element adds to each takeoff line, in the same grouping as `takeoffTotals`. Empty when it isn't measured. */
export function takeoffElementLines(elements: Elements, elementId: string, options: TakeoffOptions = {}): readonly Omit<TakeoffTotal, "elementCount">[] {
  return splitContribution(contributionOf(indexFor(elements, options.system).lines, elementId), options.splitByClass)?.lines ?? [];
}

function shapeOf(c: Contribution): string {
  return (c.shape ??= [c.lines[0]?.classId ?? "", ...c.lineKeys].join("\u0001"));
}

/** Every measured element's id, listed with the others that share its class and all of its takeoff lines. */
export function takeoffElementsAlike(elements: Elements, system?: string): readonly (readonly string[])[] {
  // Edits sit in small layers over the first build: gather those, then read the build once.
  const edited = new Map<string, Contribution | null>();
  let layer = indexFor(elements, system).lines;
  for (; layer.parent; layer = layer.parent) for (const [id, c] of layer.own) if (!edited.has(id)) edited.set(id, c);
  const alike = new Map<string, string[]>();
  const add = (id: string, c: Contribution) => {
    const shape = shapeOf(c);
    const ids = alike.get(shape);
    if (ids) ids.push(id);
    else alike.set(shape, [id]);
  };
  for (const [id, c] of layer.own) if (c && !edited.has(id)) add(id, c);
  for (const [id, c] of edited) if (c) add(id, c);
  return [...alike.values()];
}

/** Look up one measured line for a named contributor without materializing
 * the reverse list for every takeoff line in the model. */
export function takeoffContribution(elements: Elements, elementId: string, key: string, options: TakeoffOptions = {}) {
  return takeoffElementLines(elements, elementId, options).find((line) => line.key === key);
}

/** Requested evidence only: materialize the contributors without adding work to ordinary schedule reads. */
export function takeoffWithContributors(elements: Elements): readonly (TakeoffTotal & {
  readonly contributors: readonly { readonly elementId: string; readonly value: number; readonly assumed?: string }[];
})[] {
  const index = indexFor(elements);
  const byLine = new Map<string, { elementId: string; value: number; assumed?: string }[]>();
  const contributions = index.lines.parent ? fold(index.lines).own : index.lines.own;
  for (const [elementId, contribution] of contributions) {
    for (const line of contribution?.lines ?? []) {
      const entries = byLine.get(line.key) ?? [];
      const basis = line.assumed?.[0]?.basis;
      entries.push({ elementId, value: line.value, ...(basis !== undefined ? { assumed: basis } : {}) });
      byLine.set(line.key, entries);
    }
  }
  return [...index.totals.values()].sort((a, b) => a.key.localeCompare(b.key)).map((row) => ({
    ...row, contributors: (byLine.get(row.key) ?? []).sort((a, b) => a.elementId.localeCompare(b.elementId)),
  }));
}

/** Make `to`'s takeoff from `from`'s when `to` was made outside the command core (a scenario, a preview). No-op without a `from` takeoff. */
export function carryTakeoff(from: Elements, to: Elements, changedIds: readonly string[]): void {
  const bySystem = cache.get(from);
  if (!bySystem || from === to) return;
  carryHostedIndex(from, to, changedIds);
  carryReaders(from, to, changedIds);
  let next = cache.get(to);
  if (!next) {
    next = new Map();
    cache.set(to, next);
  }
  for (const [k, index] of bySystem) {
    if (next.has(k)) continue;
    next.set(k, derive(index, from, to, changedIds, k === "" ? undefined : k));
  }
}

registerRevisionCarry("qto.takeoff", (from, to, changedIds) => carryTakeoff(from, to, changedIds));
