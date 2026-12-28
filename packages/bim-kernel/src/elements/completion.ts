import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import { GLOBAL_PARTITION } from "../partition";
import { asElementId, type BimElement, type ElementTypeElement, type ParamValue } from "../types";

/**
 * Element completion (`kernel.element_completion` v1): what an add-on finishes on an element the moment it is drawn,
 * in the same edit, so one Undo takes both away.
 *
 * A row says which drawn elements it finishes (`applies`, cheap and pure) and what they get (`complete`): an existing
 * type to name, or a new type to add, and any values the drawing left out. It never changes what the command said:
 * an element drawn with a type of its own, or a value of its own, keeps it. The kernel carries the row and adopts the
 * answer; what a type is made of is the add-on's.
 */
export interface ElementCompletionContext {
  /** The model as it stood before the command: indexed, never copied. */
  readonly elements: Readonly<Record<string, BimElement>>;
  /** Types and elements this same command already added, which `elements` doesn't hold yet. */
  readonly added: readonly BimElement[];
}

export interface ElementCompletion {
  /** The type the element names: the id of one the model already has, or a record to add. */
  readonly type?: string | ElementTypeCompletion;
  /** Values the element lacks and should carry. A value the drawing gave is kept. */
  readonly values?: Readonly<Record<string, ParamValue>>;
}

/** A type to add with the element: its id, name and values, for kinds it types. */
export interface ElementTypeCompletion {
  readonly id: string;
  readonly name: string;
  readonly forKinds: readonly string[];
  readonly classId?: string;
  readonly values: Readonly<Record<string, ParamValue>>;
}

export interface ElementCompletionRow {
  /** Stable id: `<trade>.<what>` (for example, `example.item_type`). */
  readonly id: string;
  /** Whether this row finishes the drawn element. Called for every drawn element, so keep it to a field or two. */
  applies(el: BimElement): boolean;
  /** What the element gets, or null for nothing. */
  complete(context: ElementCompletionContext, el: BimElement): ElementCompletion | null;
}

export const ELEMENT_COMPLETION_POINT = defineExtensionPoint<ElementCompletionRow>({
  id: "kernel.element_completion",
  version: 1,
  label: "Element completion on drawing",
  idOf: (row) => row.id,
  namespaced: false,
});

/** Problems with completion rows (pack conformance), in words. */
export function elementCompletionRowProblems(rows: readonly ElementCompletionRow[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!/^[a-z]+\.[a-z0-9_]+$/.test(row.id)) out.push(`element completion ${row.id}: its id must look like trade.what`);
    if (seen.has(row.id)) out.push(`element completion ${row.id} is declared twice`);
    seen.add(row.id);
  }
  return out;
}

/** Every completion row of the set in force, in set order. */
export function elementCompletionRows(): readonly ElementCompletionRow[] {
  return activePackSet().items(ELEMENT_COMPLETION_POINT);
}

/** The type record an add-on's completion becomes in a model. */
export function completionTypeRecord(type: ElementTypeCompletion): ElementTypeElement {
  return {
    id: asElementId(type.id),
    version: 0,
    authoredRev: {},
    partition: GLOBAL_PARTITION,
    kind: "element_type",
    name: type.name,
    forKinds: [...type.forKinds],
    ...(Object.keys(type.values).length > 0 ? { values: { ...type.values } } : {}),
    ...(type.classId !== undefined ? { classId: type.classId } : {}),
  };
}
