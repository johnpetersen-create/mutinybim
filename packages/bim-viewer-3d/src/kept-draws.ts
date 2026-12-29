import type * as THREE from "three";
import type { ElementId } from "@permitzip/bim-kernel";
import type { Solid } from "./native-geometry";

/** One object to draw: everything it is made from, and how to make it. */
export interface Draw<T> {
  /** What it shows, in order. At least one, and no solid is in two draws. */
  readonly solids: readonly Solid[];
  readonly material: THREE.Material;
  /** Whatever else decides how it looks, in words. */
  readonly look: string;
  /** How it draws many solids: as pieces that each show and hide on their own, or joined into one mesh. */
  readonly many?: "pieces" | "joined";
  readonly make: () => T;
}

/**
 * What stands in the scene, so that a redraw makes only what it changes. An
 * object made from the same solids, material and look would come out the same,
 * so it stays. Every redraw looks at each solid once; what is made and sent to
 * the graphics card grows with the change.
 */
export class KeptDraws<T> {
  /** Found by the first solid. */
  private standing = new Map<Solid | undefined, { readonly draw: Draw<T>; readonly made: T }>();

  /**
   * `clear` lets go of what isn't wanted any more, before anything new takes up memory. The answer is in the order of
   * `draws`. `later` gives something to stand for those of the new ones that can be made another time.
   */
  redraw(draws: readonly Draw<T>[], clear: (gone: readonly T[], kept: readonly T[]) => void, later?: (fresh: readonly Draw<T>[]) => ReadonlyMap<Draw<T>, T>): T[] {
    const kept = draws.map((draw) => {
      const was = this.standing.get(draw.solids[0]);
      if (!was || was.draw.material !== draw.material || was.draw.look !== draw.look) return null;
      return sameDrawSolids(draw.solids, was.draw.solids) ? was : null;
    });
    const staying = new Set(kept);
    clear([...this.standing.values()].filter((one) => !staying.has(one)).map(({ made }) => made), kept.flatMap((one) => (one ? [one.made] : [])));
    // Should one fail to be made, the next redraw knows that the old ones are gone.
    this.standing = new Map(kept.flatMap((one) => (one ? [[one.draw.solids[0], one]] : [])));
    const waiting = later?.(draws.filter((_, i) => !kept[i]));
    const all = draws.map((draw, i) => kept[i] ?? { draw, made: waiting?.get(draw) ?? draw.make() });
    this.standing = new Map(all.map((one) => [one.draw.solids[0], one]));
    return all.map(({ made }) => made);
  }
}

/** Settled solids keep object identity until their geometry or appearance changes. */
export function sameDrawSolids(a: readonly Solid[], b: readonly Solid[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Whether two plain values hold the same: numbers, words, lists and records of them. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if ((a instanceof Float32Array && b instanceof Float32Array) || (a instanceof Uint32Array && b instanceof Uint32Array)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
  }
  const p = Object.entries(a), q = Object.entries(b);
  return a.constructor === b.constructor && p.length === q.length && p.every(([name, value], i) => name === q[i]?.[0] && same(value, q[i]?.[1]));
}

/**
 * `solids`, with those that came out as they were given back as the very
 * solids of last time (`before`, by element). Some elements are worked out
 * again at every edit, because they depend on their neighbours.
 */
export function settled(solids: readonly Solid[], before: ReadonlyMap<string, readonly Solid[]>): Solid[] {
  const seen = new Map<ElementId, number>();
  return solids.map((solid) => {
    const nth = seen.get(solid.elementId) ?? 0;
    seen.set(solid.elementId, nth + 1);
    const was = before.get(solid.elementId)?.[nth];
    return was && same(solid, was) ? was : solid;
  });
}
