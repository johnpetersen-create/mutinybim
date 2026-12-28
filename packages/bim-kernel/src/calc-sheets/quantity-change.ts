import { unitSystemOf } from "../display-units";
import { activePackSet } from "../packs/scope";
import { draftElements, isLiveElement } from "../store";
import type { PackRefusal } from "../packs/points";
import { carryHostedIndex } from "../qto/hosted";
import { measureReadIds } from "../qto/measure";
import { carryReaders, elementsToRemeasure, warmReaders } from "../qto/readers";
import { quantityDeltasBetween, type QuantityDeltaEvidence } from "../qto/delta";
import { compareModelSnapshots, modelDiffCountsByKind, modelDiffElementCounts, type ModelDiffKindCounts } from "../graph/model-diff";
import type { BimElement, ElementId, ModelState } from "../types";
import type { CalcSheetBuildRequest, CalcSheetTemplateRow } from "./point";
import type { CalcSheetSpec } from "./types";

/**
 * The quantity change a set of elements makes, as a live calculation block
 * (#2274, Showcase G-935). The block stores only what it compares: the two
 * issue names it prints and the elements the later issue added. Each time the
 * sheet draws or prints, the earlier issue is worked as this model without
 * those elements and the lines are measured again with the kernel measure
 * `cost.versionDelta` uses between saved versions. Edit one of the elements,
 * delete it or undo that, and the sheet follows; nothing is kept between draws
 * except the answer for the same model state.
 *
 * It is not a comparison of two saved versions: those live in a model
 * server's history, which a sheet can't read while it draws. The block says
 * so in its own rows, and a script reads saved versions with
 * `cost.versionDelta`.
 *
 * The kernel's own template (every trade's), so it needs no add-on. It is not
 * in Insert › Calculation: it needs the elements named, which a script passes
 * (`cost.quantityChangeBlock` with `documents.placeCalcBlock`).
 */

export const QUANTITY_CHANGE_SHEET_ID = "kernel.quantity_change";

/** What a quantity change block compares. */
export interface QuantityChangeInput {
  /** The earlier issue's name, as printed ("Issue 1"). */
  readonly from: string;
  /** The later issue's name, as printed ("Issue 2"). */
  readonly to: string;
  /** The elements the later issue added. The earlier issue is this model without them. */
  readonly added: readonly string[];
}

/** The most elements one block names (its option is one comma-separated string). */
export const QUANTITY_CHANGE_MAX_ELEMENTS = 2000;

function namedElements(ids: readonly string[]): string[] {
  return [...new Set(ids.map((id) => id.trim()).filter((id) => id !== ""))];
}

/** A block's flat options for `input` (block options are flat: the ids are one comma-separated string). */
export function quantityChangeSheetOptions(input: QuantityChangeInput): Readonly<Record<string, string>> {
  return { from: input.from, to: input.to, added: input.added.join(",") };
}

/** The input back from a block's options, or the reason in words. */
export function quantityChangeInputFromOptions(options: Readonly<Record<string, unknown>> | undefined): QuantityChangeInput | PackRefusal {
  const o = options ?? {};
  const text = (key: string) => (typeof o[key] === "string" ? (o[key] as string).trim() : "");
  const from = text("from");
  const to = text("to");
  if (from === "" || to === "") return { refused: "A quantity change block names the two issues it compares (options from and to)." };
  const added = namedElements(text("added").split(","));
  if (added.length === 0) return { refused: `A quantity change block names the elements ${to} added (option added, ids separated by commas).` };
  if (added.length > QUANTITY_CHANGE_MAX_ELEMENTS) return { refused: `A quantity change block names at most ${QUANTITY_CHANGE_MAX_ELEMENTS} elements; this one names ${added.length}.` };
  return { from, to, added };
}

/** The quantity change the named elements make to the model as it stands. */
export interface QuantityChange {
  /** The named elements in the model now, in the order named. */
  readonly present: readonly string[];
  /** Named elements that aren't in the model any more. */
  readonly missing: readonly string[];
  /** One line per measure and group, with the elements behind it. */
  readonly lines: readonly QuantityDeltaEvidence[];
  /** Elements added, modified and removed per kind, from the model diff of the same two sides. */
  readonly elementCounts: readonly ModelDiffKindCounts[];
}

type Elements = Readonly<Record<string, BimElement>>;

/** The answer per model state and named set: a redraw of an unchanged model doesn't measure again. */
function answersForPackSet() {
  return new WeakMap<Elements, Map<string, QuantityChange>>();
}

/**
 * What `added` contributes to the model: the model without them against the
 * model as it is, measured through the active rules and their dependencies.
 */
export function quantityChangeOf(model: Pick<ModelState, "elements" | "settings">, added: readonly string[]): QuantityChange {
  const elements = model.elements;
  const display = unitSystemOf(model) === "metric" ? "metric" : "us";
  const ids = namedElements(added);
  const key = JSON.stringify([display, ids]);
  const answers = activePackSet().memo("kernel.quantity_change#answers", answersForPackSet);
  const cached = answers.get(elements)?.get(key);
  if (cached) return cached;
  const present: string[] = [], missing: string[] = [];
  for (const id of ids) (Object.hasOwn(elements, id) && isLiveElement(elements[id]) ? present : missing).push(id);
  const before = draftElements(elements);
  for (const id of present) delete before[id];
  // Derive both indexes so a redraw on a changed model needn't rescan every record.
  carryHostedIndex(elements, before, present);
  warmReaders(elements);
  carryReaders(elements, before, present);
  const lines = quantityDeltasBetween(before, elements, present, { explain: true, display });
  const elementCounts = modelDiffCountsByKind(compareModelSnapshots(before, elements, { ids: present, maxFieldsPerElement: 1 }));
  const answer: QuantityChange = { present, missing, lines, elementCounts };
  let byKey = answers.get(elements);
  if (!byKey) {
    byKey = new Map();
    answers.set(elements, byKey);
  }
  byKey.set(key, answer);
  return answer;
}

const MEASURE_WORDS: Readonly<Record<string, string>> = { "qto.count": "Count", "qto.length": "Length", "qto.area": "Area", "qto.volume": "Volume", "qto.weight": "Weight" };

/** A measure key in words for a sheet row: "Count", "Length", "Net face area". */
export function quantityMeasureWord(measure: string): string {
  const known = MEASURE_WORDS[measure];
  if (known) return known;
  const bare = measure.replace(/^qto\./, "").replace(/_/g, " ");
  return bare.charAt(0).toUpperCase() + bare.slice(1);
}

/** A kind id in words for a sheet row: "storm structure" for storm_structure. */
export function elementKindWords(kind: string): string {
  return kind.replace(/_/g, " ");
}

/**
 * The element count rows a change summary prints beside its quantity lines:
 * one per kind, then the total. Counts, not measures: a wall that moved is one
 * modified wall whatever its length did.
 */
export function elementCountRows(counts: readonly ModelDiffKindCounts[]): string[][] {
  if (counts.length === 0) return [["No element changed", "0", "0", "0"]];
  const total = modelDiffElementCounts(counts);
  const rows = counts.map((c) => [elementKindWords(c.kind), String(c.added), String(c.modified), String(c.removed)]);
  return [...rows, ["Total", String(total.added), String(total.modified), String(total.removed)]];
}

function markOf(elements: Elements, id: string): string {
  const el = elements[id] as (BimElement & { readonly mark?: unknown }) | undefined;
  return el && typeof el.mark === "string" && el.mark !== "" ? el.mark : id;
}

/** Follow the same readers as a delta, including instances of a named type, then the records their rules read. */
function quantityChangeReads(elements: Elements, added: readonly string[]): readonly ElementId[] {
  const measured = elementsToRemeasure(elements, elements, added);
  const reads = new Set(measured);
  for (const id of measured) {
    const el = Object.hasOwn(elements, id) ? elements[id] : undefined;
    if (el) for (const dep of measureReadIds(elements, el)) reads.add(dep);
  }
  return [...reads] as ElementId[];
}

/** The sheet the block draws for `input` on `model` (exported for tests and the Showcase). */
export function quantityChangeSheetSpec(model: Pick<ModelState, "elements" | "settings">, input: QuantityChangeInput): CalcSheetSpec {
  const change = quantityChangeOf(model, input.added);
  const rows = change.lines.map((l) => [l.label, quantityMeasureWord(l.measure), (l.contributors ?? []).map((c) => markOf(model.elements, c.elementId)).join(", ")]);
  const named = change.present.length + change.missing.length;
  const basis = [
    `${change.present.length} of the ${named} element${named === 1 ? "" : "s"} ${input.to} added, as they are in the model now`,
    `${input.from} is this model without them, not a saved copy`,
    ...(change.missing.length > 0 ? [`no longer in the model: ${change.missing.join(", ")}`] : []),
  ].join("; ");
  return {
    template: QUANTITY_CHANGE_SHEET_ID,
    title: `Quantity change from ${input.from} to ${input.to}`,
    inputs: [{ key: "elements", label: "Elements changed", unit: "1", bind: { from: "typed", value: change.present.length }, basis }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [],
    sections: [
      { title: "Quantity change summary", headers: ["Change", "Kind", "Elements"], rows: rows.length > 0 ? rows : [["No quantity change", "—", "—"]] },
      { title: "Elements changed by kind", headers: ["Element kind", "Added", "Modified", "Removed"], rows: elementCountRows(change.elementCounts) },
    ],
    result: { key: "elements", label: "Elements changed" },
    // Every named element, here or not: an edit, a delete or its undo redraws the sheet.
    reads: quantityChangeReads(model.elements, [...change.present, ...change.missing]),
  };
}

export const QUANTITY_CHANGE_SHEET: CalcSheetTemplateRow = {
  id: QUANTITY_CHANGE_SHEET_ID,
  label: "Quantity change between issues",
  discipline: "general",
  additionalReads(model, request) {
    const input = quantityChangeInputFromOptions(request.options);
    if ("refused" in input) return () => true;
    const named = new Set(input.added);
    const measured = elementsToRemeasure(model.elements, model.elements, named);
    const hasColumn = [...measured].some((id) => model.elements[id]?.kind === "column");
    // A new storey can change column heights. New instances and other readers
    // of a named record can enter the comparison after the sheet was drawn.
    return (el) => (hasColumn && el.kind === "level") || measureReadIds(model.elements, el).some((id) => named.has(id));
  },
  build(model: ModelState, request: CalcSheetBuildRequest) {
    const input = quantityChangeInputFromOptions(request.options);
    if ("refused" in input) return input;
    return quantityChangeSheetSpec(model, input);
  },
};
