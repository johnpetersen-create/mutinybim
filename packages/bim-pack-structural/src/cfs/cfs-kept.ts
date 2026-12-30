// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, hostedIds, withElementReads, type BimElement, type UnitSystem } from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import type { CfsHole } from "./cfs-strength";
import type { CfsShape } from "./cfs-section";

/**
 * What cold-formed steel framing keeps between reads, and how it knows that it
 * still holds. Three things are kept.
 *
 * What a set of framing was worked out from (`Asked`): each question it put to
 * the model, with the answer. After an edit the same questions are put again
 * to the new model. While every answer is the same, so is what follows from
 * them, and nothing is laid out again. Asking again also shows a reader that
 * notes what is read (a guest's copy, a quantity) everything this depends on,
 * which handing back a kept answer would hide from it.
 *
 * What a section was worked out to be (`keptBySection`): properties and
 * buckling stresses, which come from its size, a stress or a length and a hole
 * and nothing else. Loads, factors, the method and the edition are not inputs
 * of these, so none can be served to a check that has others.
 *
 * What a beam was worked out to be (`keptByInputs`), by every input it has.
 */

type Elements = Readonly<Record<string, BimElement>>;

const counts = { sets: { kept: 0, worked: 0 }, sections: { kept: 0, worked: 0 }, beams: { kept: 0, worked: 0 } };
/** How often something kept was used, and how often it was worked out. For measuring. */
export const cfsKeptCounts = (): typeof counts => structuredClone(counts);

/** The same value all the way down. Two functions are the same only when they are one. */
export function sameAnswer(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameAnswer(x, b[i]));
  // A map, a set or anything else with contents its fields don't show is never taken as the same.
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => Object.hasOwn(y, k) && sameAnswer(x[k], y[k]));
}

type Kind = BimElement["kind"];
/** It went through the whole model, so any edit may matter. */
const never = (): boolean => false;
/** Apart from the asking, so that what is kept for later has no hold on the model it came from. */
const sameRecords = (ids: readonly (readonly [string, BimElement | undefined])[], hosts: readonly (readonly [string, readonly string[]])[], kinds: readonly Kind[], listed: readonly BimElement[]) => (now: Elements): boolean =>
  ids.every(([id, el]) => now[id] === el) && hosts.every(([id, list]) => sameAnswer([...hostedIds(now, id)], list)) && (!kinds.length || sameAnswer(elementsOfKind(now, ...kinds), listed));

/** Questions put to a model, and whether another model answers them the same. It never holds the model. */
export class Asked {
  private readonly again: ((elements: Elements) => boolean)[] = [];
  private readonly packs = activePackSet();
  private model: Elements | null;

  constructor(elements: Elements) { this.model = elements; }

  /**
   * Ask, and keep the answer to compare. The question gets the model as an argument and must take it from there.
   * `by` gives what to compare where the answer holds functions: all that they depend on.
   */
  of<T>(question: (elements: Elements) => T, by: (answer: T, elements: Elements) => unknown = (x) => x): T {
    const elements = this.from();
    const answer = question(elements);
    const was = by(answer, elements);
    this.again.push((now) => sameAnswer(by(question(now), now), was));
    return answer;
  }

  /** Ask something long, and compare the records it read rather than work it out again. */
  read<T>(question: (elements: Elements) => T): T {
    const elements = this.from();
    const { result, reads } = withElementReads(elements, question);
    if (reads.all) { this.again.push(never); return result; }
    const ids = [...reads.ids].map((id) => [id, elements[id]] as const);
    const hosts = [...(reads.hosts ?? [])].map((id) => [id, [...hostedIds(elements, id)]] as const);
    const kinds = [...reads.kinds] as Kind[];
    const listed = elementsOfKind(elements, ...kinds);
    this.again.push(sameRecords(ids, hosts, kinds, listed));
    return result;
  }

  /** Nothing more is asked: let the model go. */
  done(): this { this.model = null; return this; }

  /** Whether this model gives every answer again. */
  stands(elements: Elements): boolean { return this.samePacks() && this.again.every((same) => same(elements)); }
  /** Whether the add-ons in force are the ones it was asked under. */
  samePacks(): boolean { return this.packs === activePackSet(); }

  private from(): Elements {
    if (!this.model) throw new Error("This steel framing asked the model something after it was worked out.");
    return this.model;
  }
}

interface Kept<R, L> { model: Elements; readonly asked: Asked; readonly laid: L | undefined; readonly reads: { readonly metric?: R; readonly imperial?: R } }
/** Works a set out by asking. `laid` is its layout where one was laid already: only the words are to be made again. */
export type Work<R, L> = (ask: Asked, laid: L | undefined) => { readonly read?: R; readonly laid?: L | undefined };

/**
 * The last layout of each set, and its reads in each unit system. The layout is
 * millimetres whatever the project reads in, so there is one of it: a read in
 * other units differs only in its words. A set that was edited is another
 * element, and has nothing here.
 */
export class KeptFraming<R, L> {
  private readonly bySet = new WeakMap<BimElement, Kept<R, L>>();

  read(elements: Elements, set: BimElement, units: UnitSystem | undefined, work: Work<R, L>): R {
    const text = units === "metric" ? "metric" : "imperial";
    const kept = this.standing(elements, set);
    const had = kept?.reads[text];
    if (had) { counts.sets.kept += 1; return had; }
    const { read } = this.work(elements, set, text, kept, work);
    if (!read) throw new Error(`Steel framing ${set.id} was laid out and not read.`);
    return read;
  }

  /** The layout alone, without a design. */
  layout(elements: Elements, set: BimElement, work: Work<R, L>): L | undefined {
    const kept = this.standing(elements, set);
    return kept ? kept.laid : this.work(elements, set, "imperial", undefined, work).laid;
  }

  private standing(elements: Elements, set: BimElement): Kept<R, L> | undefined {
    const kept = this.bySet.get(set);
    if (!kept || !(kept.model === elements ? kept.asked.samePacks() : kept.asked.stands(elements))) return undefined;
    kept.model = elements;
    return kept;
  }

  private work(elements: Elements, set: BimElement, text: "metric" | "imperial", kept: Kept<R, L> | undefined, work: Work<R, L>): { readonly read?: R; readonly laid?: L | undefined } {
    counts.sets.worked += 1;
    const asked = new Asked(elements);
    const { read, laid } = work(asked, kept?.laid);
    asked.done();
    // Every way of reading a set asks the same questions, so the first ones stand for them all.
    this.bySet.set(set, { model: elements, asked: kept?.asked ?? asked, laid: kept?.laid ?? laid, reads: { ...kept?.reads, ...(read ? { [text]: read } : {}) } });
    return { ...(read ? { read } : {}), laid: kept?.laid ?? laid };
  }
}

/** The most answers kept for one section. Then it starts over: a design uses a few dozen. */
const MOST = 512;

/** What these calculations read of a hole. */
const holeKey = (h: CfsHole | undefined): string => (h ? `|${h.depthIn}|${h.lengthIn}|${h.spacingIn}|${h.endClearIn}` : "");

/**
 * Keep a calculation by its section, its numbers and its hole. The section is
 * told by identity, so only one that can't change is kept (see `frozenShape`),
 * and the rest are worked out each time. An answer is frozen, since it is shared.
 */
export function keptBySection<A extends readonly (number | string | undefined)[], R>(work: (s: CfsShape, hole: CfsHole | undefined, ...args: A) => R): (s: CfsShape, hole: CfsHole | undefined, ...args: A) => R {
  const bySection = new WeakMap<CfsShape, Map<string, R>>();
  return (s, hole, ...args) => {
    if (!Object.isFrozen(s)) return work(s, hole, ...args);
    let of = bySection.get(s);
    if (!of) bySection.set(s, of = new Map<string, R>());
    const key = args.join("|") + holeKey(hole);
    const had = of.get(key);
    if (had !== undefined) { counts.sections.kept += 1; return had; }
    counts.sections.worked += 1;
    const answer = Object.freeze(work(s, hole, ...args));
    if (of.size >= MOST) of.clear();
    of.set(key, answer);
    return answer;
  };
}

/** The most beams kept. Then they start over: a floor has a dozen or two of its own. */
const MOST_BEAMS = 2000;

/**
 * Keep a calculation by all of its inputs, exactly as given: nothing is rounded, so what comes back never depends on
 * what was worked out before it. The inputs are plain values. Numbers that aren't finite all read as null in a key, so
 * inputs with one are worked out each time. The answer is frozen, since it is shared.
 */
export function keptByInputs<A extends readonly unknown[], R extends object>(work: (...inputs: A) => R): (...inputs: A) => R {
  const by = new Map<string, R>();
  return (...inputs) => {
    const key = JSON.stringify(inputs);
    const had = by.get(key);
    if (had) { counts.beams.kept += 1; return had; }
    counts.beams.worked += 1;
    const answer = freezeAll(work(...inputs));
    if (/[:,[]null/.test(key)) return answer;
    if (by.size >= MOST_BEAMS) by.clear();
    by.set(key, answer);
    return answer;
  };
}

function freezeAll<T>(v: T): T {
  if (typeof v !== "object" || v === null || Object.isFrozen(v)) return v;
  Object.values(v).forEach(freezeAll);
  return Object.freeze(v);
}

/** A section that can't change, so that what is worked out for it can be kept. */
export function frozenShape(s: CfsShape): CfsShape { Object.freeze(s.basis); return Object.freeze(s); }
