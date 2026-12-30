import { defineExtensionPoint } from "../packs/contract";
import type { BimElement, ModelState, ParamValue } from "../types";

/**
 * What someone who came in by a guest link gets of one kind of record.
 *
 * A guest walks, uses things and plays in the real building without being in
 * the project, so their copy holds only what a walk reads. The kind's own row
 * says what that is (`ElementKindItem.play`), and nothing else is sent: a
 * field nobody listed is left out, and so is a kind without the face.
 */
export interface KindPlayFace {
  /** Stored fields sent as they are. Only what a walk draws, collides with, uses or shows. */
  readonly fields: readonly string[];
  /** Fields that readers expect on every record and a guest has no use for, with what stands in their place. */
  readonly blank?: Readonly<Record<string, unknown>>;
  /** What picking whole fields can't do. Its answer replaces the fields it names. Null: this record stays out. */
  shape?(el: BimElement, ctx: PlayContext): Readonly<Record<string, unknown>> | null;
  /** How many of this record's pictures stay behind, for the host to be told. */
  picturesLeft?(el: BimElement, ctx: Pick<PlayContext, "usesType">): number;
}

/** What one record's play copy may depend on besides the record. */
export interface PlayContext {
  /** Every record read here is noted: when it changes, this one is looked at again. */
  readonly elements: ModelState["elements"];
  /** The saved view a guest starts in. */
  readonly startViewId: string | null;
  /** The saved views a guest gets: that one, and every one with a game to play. */
  readonly viewIds: ReadonlySet<string>;
  /** Which of those views leave this record out by their Show only (`guestShowOnly`). */
  leftOutOf(el: BimElement, elements: ModelState["elements"]): readonly string[];
  /** Whether this record is in their copy at all. */
  sent(id: string): boolean;
  /** Whether a placed part, a person or a game uses this part type. */
  usesType(typeId: string): boolean;
  /** Every word those views' games and courses say: ids and parameter names among them. */
  readonly viewWords: ReadonlySet<string>;
}

/** Values an add-on's bodies, doors and other usables read, so a guest's copy keeps them. `material.*` and `use.*` always go. */
export interface PlayValuesRow {
  /** `<pack>.<name>`. */
  readonly id: string;
  readonly keys: readonly string[];
  /** What to send of a value that says more than a walk reads. Null: nothing. Values it isn't asked about go whole. */
  readonly read?: (key: string, value: ParamValue) => ParamValue | null;
  /** Values for one class only. Resolve references through the tracked elements, never by sharing these keys globally. */
  readonly forClass?: {
    readonly classId: string;
    readonly keys: readonly string[];
    readonly read: (el: BimElement, elements: ModelState["elements"]) => Readonly<Record<string, ParamValue>>;
  };
  /** Record kinds of this add-on that are never part of the building, so nobody is told they are missing. */
  readonly unseenKinds?: readonly string[];
}

/** The `values` a walk reads (v1). */
export const PLAY_VALUES_POINT = defineExtensionPoint<PlayValuesRow>({
  id: "kernel.play_values",
  version: 1,
  label: "Values a guest's walk reads",
  idOf: (row) => row.id,
});

/** Problems with these rows (pack conformance), in words. */
export function playValuesRowProblems(rows: readonly PlayValuesRow[]): string[] {
  return rows.flatMap((row) => [
    ...(row.keys.length === 0 && !row.forClass?.keys.length && !row.unseenKinds?.length ? [`play values ${row.id} names no values`] : []),
    ...[...row.keys, ...(row.forClass?.keys ?? [])].filter((key) => key.trim() === "" || key.endsWith("*")).map((key) => `play values ${row.id}: "${key}" must be one whole key`),
  ]);
}
