import type { z } from "zod";
import type { PartIssue, PartTypeDefinition } from "../parts";
import type { ParamValue } from "../types";

/**
 * What a part type does besides stand there: how a person drives it, how it
 * moves when one wears it. Each is one entry of the type's `behaviors`, said
 * by its `kind`, and one row (`PART_BEHAVIOR_POINT`) that reads and checks it.
 * So a new behaviour, an add-on's included, is a row: no new field on a part
 * type, no new gate on writing one and no new feature between peers.
 *
 * A behaviour is play. It never edits the model.
 */

/** A peer that advertises this stores part types with behaviours, whatever their kinds; an older one would drop them. */
export const PARTS_BEHAVIORS_FEATURE = "parts:behaviors_1";

/** One behaviour as it is stored. A reader keeps a kind it doesn't know and does nothing with it. */
export type PartBehavior = { readonly kind: string } & { readonly [field: string]: unknown };

export interface BehavingDefinition {
  readonly behaviors?: readonly PartBehavior[] | undefined;
}

/** The part type a behaviour is on, as its row's checks ask about it. */
export interface PartBehaviorSubject {
  readonly definition: PartTypeDefinition;
  /** It has bodies and joints. */
  readonly moves: boolean;
  /** Setting this parameter changes a body's drawn shape, so it can't be moved every frame. */
  redraws(param: string): boolean;
  /** Why a placed part can't stand at these values by its joints alone. `what` begins each message, `field` says where in the behaviour. */
  standsAt(values: Readonly<Record<string, ParamValue>>, field: string, what: string): readonly PartIssue[];
  /** Its longest side as placed, millimetres. Null while the type has something else to fix. */
  spanMm(): number | null;
  /** A length in the units people read. */
  length(mm: number): string;
}

export interface PartBehaviorRow<T = unknown> {
  /** `<pack>.<name>`; the kernel's own are bare. */
  readonly kind: string;
  /** What a person calls it ("Can be driven"). */
  readonly label: string;
  /** Reads what is stored. Keep it loose, so a newer version's fields survive an older reader. */
  readonly schema: z.ZodType<T>;
  /** What the behaviour says that the part can't do. Each `field` is a place in the behaviour, empty for all of it. */
  issues?(spec: T, part: PartBehaviorSubject): readonly PartIssue[];
}

/** Reads one kind of behaviour off a part type, null when it has none. Checked once, then the same object every time. */
export function behaviorReader<T extends object>(row: PartBehaviorRow<T>): (definition: BehavingDefinition) => T | null {
  const read = new WeakMap<object, T | null>();
  return ({ behaviors }) => {
    const stored = behaviors?.find((b) => b.kind === row.kind);
    if (!stored) return null;
    let own = read.get(stored);
    if (own === undefined) {
      const parsed = row.schema.safeParse(stored);
      own = parsed.success ? parsed.data : null;
      read.set(stored, own);
    }
    return own;
  };
}
