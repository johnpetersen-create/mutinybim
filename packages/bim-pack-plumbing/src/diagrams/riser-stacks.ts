import { drainSystemKinds } from "@permitzip/bim-kernel";
import type { BimElement, DiagramNode, ElementId } from "@permitzip/bim-kernel";
import { chainAt } from "../plumbing/chains";
import { namedVerticalRuns } from "../plumbing/element";
import { stackChainAt, stackFilter } from "../plumbing/stacks";
import { getPlumbingNodeMeta, setPlumbingNodeMeta } from "./plumbing-topology";

type Elements = Readonly<Record<string, BimElement>>;

export interface NamedStack {
  readonly recordId: ElementId;
  readonly number: string;
}

const byNumber = (a: string, b: string) => a.localeCompare(b, "en-US", { numeric: true });

const cache = new WeakMap<Elements, ReadonlyMap<string, NamedStack>>();

/**
 * The named stack each pipe and joint is part of, once per model state. A stack
 * whose pipe is gone has none. Two names on one stack: the first by number, as
 * its tag prints.
 */
export function namedStackByMember(elements: Elements): ReadonlyMap<string, NamedStack> {
  const hit = cache.get(elements);
  if (hit) return hit;
  const out = new Map<string, NamedStack>();
  for (const r of [...namedVerticalRuns(elements)].sort((a, b) => byNumber(a.number, b.number))) {
    const chain = chainAt(elements, r.pipeId, stackFilter);
    if (!chain || chain.pieces.some((id) => out.has(id))) continue;
    const stack: NamedStack = { recordId: r.id, number: r.number };
    for (const id of [...chain.pieces, ...chain.offsets, ...chain.fittings]) out.set(id, stack);
  }
  cache.set(elements, out);
  return out;
}

/** The named stacks among some pipes, in the pipes' order. */
export function namedStacksIn(elements: Elements, ids: readonly string[]): NamedStack[] {
  const named = namedStackByMember(elements);
  if (named.size === 0) return [];
  return [...new Set(ids.flatMap((id) => named.get(id) ?? []))];
}

/**
 * Write on each fixture of a system's tree the numbers of the stacks its pipe
 * runs through, before trees are joined (a joined vent tree no longer runs from
 * its roof). A drain goes through every stack down to the outfall. A vent takes
 * the first stack it meets: beyond that is the header it shares with the others,
 * and an unnamed stack there has no number to print.
 * Returns the records read.
 */
export function markStackNumbers(elements: Elements, root: DiagramNode): ElementId[] {
  const named = namedStackByMember(elements);
  if (named.size === 0) return [];
  const drain = drainSystemKinds().has(root.service);
  const read = new Set<ElementId>();
  /** The stacks along a pipe from the root out; "unnamed" where a vent meets one with no number. */
  type Met = NamedStack | "unnamed";
  const metOn = (ids: readonly ElementId[]): Met[] =>
    ids.flatMap((id): Met[] => {
      const stack = named.get(id);
      return stack ? [stack] : !drain && stackChainAt(elements, id) ? ["unnamed"] : [];
    });

  const visit = (stations: readonly DiagramNode[], above: readonly Met[]) => {
    let path = above;
    for (const s of stations) {
      // Each station's pipe carries on from the one before it.
      const more = metOn(s.feed?.elementIds ?? []).filter((m, i, all) => m !== (i > 0 ? all[i - 1] : path[path.length - 1]));
      if (more.length > 0) path = [...path, ...more];
      if (s.role === "terminal") {
        const near = drain ? [...path].reverse() : path.slice(-1);
        const stacks = near.filter((m) => m !== "unnamed");
        for (const m of stacks) read.add(m.recordId);
        if (stacks.length > 0) setPlumbingNodeMeta(s, { ...getPlumbingNodeMeta(s), stackNumbers: [...new Set(stacks.map((m) => m.number))] });
      }
      visit(s.children, path);
    }
  };
  visit(root.children, []);
  return [...read];
}

/** A bare 1 beside a pipe reads as a size. Keep the word STACK with a numeric identifier. */
const numeric = (number: string) => /^\d+$/.test(number);

export function stackText(number: string): string {
  return numeric(number) ? `STACK ${number}` : number;
}

/** Combined risers also identify unnamed and alphanumeric stacks with a separate STACK line. */
export function stackLines(numbers: readonly string[], size: string): string[] {
  return [numbers.map(stackText).join(", "), size, numbers.some(numeric) ? "" : "STACK"].filter(Boolean);
}

/** The stack numbers a drawn stack line stands for, from the fixtures on it. */
export function stackNumbers(fixtures: Iterable<DiagramNode | undefined>): string[] {
  const numbers = new Set<string>();
  for (const f of fixtures) for (const n of (f && getPlumbingNodeMeta(f)?.stackNumbers) ?? []) numbers.add(n);
  return [...numbers].sort(byNumber);
}
