// SPDX-License-Identifier: Apache-2.0
import { isUnitCode, unitAllowed } from "@permitzip/bim-units";
import { COMPONENT_METRICS, openComponentCatalog, type ComponentMetric, type PinnedComponentCatalog } from "../documents/component-catalog";
import { inUnit } from "../documents/component-units";
import { isReadonlyArray } from "../is-readonly-array";
import type { BimElement } from "../types";
import { indexSubmittalPages, type SubmittalPageIndex, type SubmittalPagePin } from "./page-digests";
import { submittalsIn } from "./records";
import { labelOf, live, typeIdOf } from "./selection";
import type { SubmittalReviewState } from "./types";

/**
 * Submittal line review (#2346, first slice): one supplier submittal's bill
 * lines against the parts and types the design selected, and each line's
 * stated catalog variant against a design need at one design condition.
 *
 * - **The script states the lines.** Nothing is read out of a PDF. Each line
 *   names model parts, a type or both, and the catalog variant the author
 *   says it is. The variant is never guessed from a name or the geometry.
 * - **The selection** defaults to what the submittal record is offered for
 *   (its own and its items' elements and types). A script may give its own.
 * - **A cover that disagrees with the bill** is listed with both values and
 *   no winner.
 * - **A rating meets** only when the catalog has a comparable rating at the
 *   exact design condition and its conservative bound (minimum for "at
 *   least", maximum for "at most") clears the need. A condition outside the
 *   tested extent reads `outside_tested_range`; anything else the catalog
 *   can't answer reads `no_rating` with the catalog's own reason.
 *
 * Reads only. It never sets a review state, approves a submittal or picks
 * equipment.
 */

type Elements = Readonly<Record<string, BimElement>>;

export type SubmittalLineSelection = "matches_selection" | "not_in_selection" | "selection_not_in_bill";
export type SubmittalLineRating = "meets" | "does_not_meet" | "outside_tested_range" | "no_rating" | "not_checked";

export interface SubmittalAmount {
  readonly value: number;
  readonly unit: string;
}

/** What the design needs of one line, read at the review's design condition. Give atLeast, atMost or both. */
export interface SubmittalLineNeed {
  readonly metric: ComponentMetric;
  readonly atLeast?: SubmittalAmount;
  readonly atMost?: SubmittalAmount;
}

/** One bill of materials line, as the author reads it off the submittal. */
export interface SubmittalBillLine {
  /** Unique within the review ("1", "2.1"). */
  readonly id: string;
  readonly label?: string;
  /** Model parts the line is for. */
  readonly partIds?: readonly string[];
  /** The model type the line is for. */
  readonly typeId?: string;
  /** The catalog variant the author says the line is. Never inferred. */
  readonly variantId?: string;
  readonly quantity?: number;
  readonly need?: SubmittalLineNeed;
}

/** What the cover sheet says about one bill line. */
export interface SubmittalCoverLine {
  readonly lineId: string;
  readonly variantId?: string;
  readonly quantity?: number;
}

export interface SubmittalLineReviewInput {
  readonly submittalId: string;
  readonly lines: readonly SubmittalBillLine[];
  readonly cover?: { readonly summary?: string; readonly lines?: readonly SubmittalCoverLine[] };
  /** The selected parts and types. Absent: what the submittal record is offered for. */
  readonly selection?: { readonly partIds?: readonly string[]; readonly typeIds?: readonly string[] };
  /** The rating catalog, pinned by its digest (documents.componentCatalogDigest). */
  readonly catalog?: PinnedComponentCatalog;
  /** The design condition each line's need is read at. */
  readonly condition?: ComponentConditionsInput;
  /** Optional pinned page digests (prefer sha384 or sha512) to track and deduplicate byte-identical pages. */
  readonly pages?: readonly SubmittalPagePin[];
}

/** The design condition, as documents.reviewComponentRatings takes it. */
export interface ComponentConditionsInput {
  readonly mode: "heating" | "cooling" | "delivery" | "standby" | "dimensions";
  readonly ambient: SubmittalAmount | null;
  readonly inletTemperature: SubmittalAmount | null;
  readonly pressure: SubmittalAmount | null;
  readonly installation?: {
    readonly environment: "interior" | "exterior" | "sheltered_exterior";
    readonly orientation: "horizontal" | "vertical";
    readonly mounting: "freestanding" | "surface_mounted" | "suspended" | "inline";
  };
}

export interface SubmittalLineRatingResult {
  readonly status: SubmittalLineRating;
  readonly metric?: ComponentMetric;
  /** The need, in the metric's own unit. */
  readonly need?: { readonly atLeast: number | null; readonly atMost: number | null; readonly unit: string };
  /** The catalog range at the design condition, when there is one. */
  readonly rated?: { readonly minimum: number | null; readonly typical: number | null; readonly maximum: number | null; readonly unit: string };
  /** The catalog's own word when it gives no comparable rating (`missing`, `conditions_differ`, ...). */
  readonly catalogStatus?: string;
  readonly words: string;
}

export interface SubmittalLineReviewRow {
  readonly id: string;
  readonly label: string;
  readonly partIds: readonly string[];
  readonly typeId: string | null;
  readonly variantId: string | null;
  readonly quantity: number | null;
  readonly selection: Exclude<SubmittalLineSelection, "selection_not_in_bill">;
  /** Whether the cover agrees with this line. Null when no cover lines are given. */
  readonly cover: "agrees" | "disagrees" | "not_on_cover" | null;
  readonly rating: SubmittalLineRatingResult;
  readonly notes: readonly string[];
}

/** A selected part or type no bill line names. */
export interface SubmittalSelectionNotInBill {
  readonly selection: "selection_not_in_bill";
  readonly ref: { readonly partId: string } | { readonly typeId: string };
  readonly label: string;
}

/** One value on which the cover and the bill disagree. Both are listed; neither wins. */
export interface SubmittalCoverDisagreement {
  readonly lineId: string;
  readonly field: "line" | "variantId" | "quantity";
  readonly cover: string;
  readonly bill: string;
}

export interface SubmittalLineReview {
  readonly submittal: { readonly id: string; readonly title: string; readonly revision: string; readonly state: SubmittalReviewState };
  readonly coverSummary: string | null;
  readonly selection: { readonly partIds: readonly string[]; readonly typeIds: readonly string[]; readonly from: "submittal" | "script" };
  readonly lines: readonly SubmittalLineReviewRow[];
  readonly selectionNotInBill: readonly SubmittalSelectionNotInBill[];
  readonly coverDisagrees: readonly SubmittalCoverDisagreement[];
  /** Present when optional `pages` are given: pinned pages and byte-identical page groups. */
  readonly pageDigests?: SubmittalPageIndex;
  readonly totals: {
    readonly lines: number;
    readonly matchesSelection: number;
    readonly notInSelection: number;
    readonly selectionNotInBill: number;
    readonly meets: number;
    readonly doesNotMeet: number;
    readonly outsideTestedRange: number;
    readonly noRating: number;
    readonly notChecked: number;
    readonly coverDisagrees: number;
  };
  readonly limits: readonly string[];
}

function idList(v: unknown, what: string): string[] {
  if (v === undefined) return [];
  if (!isReadonlyArray(v)) throw new Error(`${what} must be a list of ids`);
  const ids = new Set<string>();
  for (const id of v) {
    if (typeof id !== "string" || !id.trim()) throw new Error(`${what} must be a list of ids`);
    ids.add(id);
  }
  return [...ids];
}

function inMetricUnit(amount: SubmittalAmount, metric: ComponentMetric, what: string): number {
  const { kind, unit } = COMPONENT_METRICS[metric];
  if (typeof amount?.value !== "number" || !Number.isFinite(amount.value) || !isUnitCode(amount.unit) || !unitAllowed(kind, amount.unit)) {
    throw new Error(`${what} needs a finite value in a ${kind} unit, such as ${unit}`);
  }
  return inUnit(amount.value, amount.unit, kind, unit);
}

const fmt = (n: number) => String(n);

function rateLine(line: SubmittalBillLine, input: SubmittalLineReviewInput, catalog: ReturnType<typeof openComponentCatalog> | null): SubmittalLineRatingResult {
  if (!line.variantId) return { status: "not_checked", words: "No catalog variant stated for this line" };
  if (!line.need) return { status: "not_checked", words: "No design need stated for this line" };
  const { metric } = line.need;
  if (!Object.hasOwn(COMPONENT_METRICS, metric)) throw new Error(`Line ${line.id}: ${String(metric)} is not a catalog metric`);
  if (line.need.atLeast === undefined && line.need.atMost === undefined) throw new Error(`Line ${line.id}: a need gives atLeast, atMost or both`);
  const unit = COMPONENT_METRICS[metric].unit;
  const atLeast = line.need.atLeast === undefined ? null : inMetricUnit(line.need.atLeast, metric, `Line ${line.id}'s atLeast`);
  const atMost = line.need.atMost === undefined ? null : inMetricUnit(line.need.atMost, metric, `Line ${line.id}'s atMost`);
  if (atLeast !== null && atMost !== null && atLeast > atMost) throw new Error(`Line ${line.id}: atLeast exceeds atMost`);
  const need = { atLeast, atMost, unit };
  if (!catalog || !input.condition) return { status: "not_checked", metric, need, words: "No catalog or design condition given" };
  if (!catalog.hasVariant(line.variantId)) return { status: "no_rating", metric, need, catalogStatus: "variant_not_in_catalog", words: `${line.variantId} is not in the catalog` };
  const review = catalog.review({ variantId: line.variantId, metrics: [metric], conditions: input.condition, purpose: "design_comparison" });
  const field = review.fields[0];
  if (!field) return { status: "no_rating", metric, need, catalogStatus: "missing", words: `No ${metric} rating for ${line.variantId}` };
  if (field.status === "outside_tested_extent") {
    return { status: "outside_tested_range", metric, need, catalogStatus: field.status, words: `The design condition is outside the tested range of ${line.variantId}` };
  }
  if (field.status !== "comparable" || !field.range) {
    return { status: "no_rating", metric, need, catalogStatus: field.status, words: `No comparable ${metric} rating for ${line.variantId} at the design condition (${field.status})` };
  }
  const rated = { minimum: field.range.minimum, typical: field.range.typical, maximum: field.range.maximum, unit: field.range.unit };
  // Each direction requires its own bound. A known failure takes precedence
  // over missing evidence for a second requirement.
  const { minimum, maximum } = rated;
  const shortOf: string[] = [];
  if (atLeast !== null && minimum !== null && minimum < atLeast) shortOf.push(`rated ${fmt(minimum)} ${unit}, needs at least ${fmt(atLeast)} ${unit}`);
  if (atMost !== null && maximum !== null && maximum > atMost) shortOf.push(`rated ${fmt(maximum)} ${unit}, needs at most ${fmt(atMost)} ${unit}`);
  if (shortOf.length > 0) return { status: "does_not_meet", metric, need, rated, words: shortOf.join("; ") };
  const missing = [atLeast !== null && minimum === null ? "minimum" : null, atMost !== null && maximum === null ? "maximum" : null].filter(Boolean);
  if (missing.length > 0) return { status: "no_rating", metric, need, rated, catalogStatus: "missing_bound", words: `The catalog gives no ${missing.join(" or ")} ${metric} at the design condition` };
  const shown = [atLeast !== null ? `at least ${fmt(atLeast)}` : null, atMost !== null ? `at most ${fmt(atMost)}` : null].filter(Boolean).join(" and ");
  const bounds = [atLeast !== null && minimum !== null ? fmt(minimum) : null, atMost !== null && maximum !== null ? fmt(maximum) : null].filter(Boolean).join(" to ");
  return { status: "meets", metric, need, rated, words: `Rated ${bounds} ${unit} at the design condition, needs ${shown} ${unit}` };
}

/** One submittal's bill lines against the selected parts and types, and each line's stated variant against its need. */
export function submittalLineReview(elements: Elements, input: SubmittalLineReviewInput): SubmittalLineReview {
  const record = submittalsIn(elements).find((s) => s.id === input.submittalId);
  if (!record) throw new Error(`No submittal ${String(input.submittalId)} in the model`);
  if (!isReadonlyArray(input.lines) || input.lines.length === 0) throw new Error("Give the submittal's bill lines");
  const ids = new Set<string>();
  for (const line of input.lines) {
    if (typeof line?.id !== "string" || !line.id.trim()) throw new Error("Each bill line needs an id");
    if (ids.has(line.id)) throw new Error(`Two bill lines are both ${line.id}`);
    ids.add(line.id);
    if (line.quantity !== undefined && (!Number.isSafeInteger(line.quantity) || line.quantity < 0)) throw new Error(`Line ${line.id}'s quantity must be a whole number`);
  }

  // The selection: what the script says, or what the submittal and its items are offered for.
  const body = record.submittal;
  const fromRecord = input.selection === undefined;
  const selectedParts = fromRecord
    ? [...new Set([...(body.offeredFor.elementIds ?? []), ...body.items.flatMap((i) => i.offeredFor?.elementIds ?? [])].map(String))]
    : idList(input.selection?.partIds, "selection.partIds");
  const selectedTypes = fromRecord
    ? [...new Set([...(body.offeredFor.typeIds ?? []), ...body.items.flatMap((i) => i.offeredFor?.typeIds ?? [])].map(String))]
    : idList(input.selection?.typeIds, "selection.typeIds");
  const selectedByType = new Map<string, number>();
  for (const id of selectedParts) {
    const typeId = typeIdOf(live(elements, id));
    if (typeId) selectedByType.set(typeId, (selectedByType.get(typeId) ?? 0) + 1);
  }
  // Type-only rows can split a quantity across variants. Compare their sum
  // with the selected instances left over after explicitly named parts.
  const byType = new Map<string, number>();
  const incomplete = new Set<string>();
  const named = new Set<string>();
  for (const line of input.lines) {
    if (line.partIds?.length) {
      for (const id of idList(line.partIds, `Line ${line.id}'s partIds`)) named.add(id);
    } else if (line.typeId) {
      if (line.quantity === undefined) incomplete.add(line.typeId);
      else byType.set(line.typeId, (byType.get(line.typeId) ?? 0) + line.quantity);
    }
  }
  const remaining = new Map(selectedByType);
  for (const id of selectedParts) {
    if (!named.has(id)) continue;
    const key = typeIdOf(live(elements, id));
    if (key) remaining.set(key, (remaining.get(key) ?? 0) - 1);
  }
  const partSet = new Set(selectedParts);
  const typeSet = new Set(selectedTypes);
  // Even a missing variant is a claim about the pinned revision.
  const catalog = input.catalog ? openComponentCatalog(input.catalog) : null;

  const coverLines = input.cover?.lines;
  const coverById = new Map<string, SubmittalCoverLine>();
  for (const c of coverLines ?? []) {
    if (typeof c?.lineId !== "string" || !c.lineId.trim()) throw new Error("Each cover line names the bill line it is about (lineId)");
    if (coverById.has(c.lineId)) throw new Error(`Two cover rows name line ${c.lineId}`);
    if (c.quantity !== undefined && (!Number.isSafeInteger(c.quantity) || c.quantity < 0)) throw new Error(`Cover line ${c.lineId}'s quantity must be a whole number`);
    coverById.set(c.lineId, c);
  }
  const coverDisagrees: SubmittalCoverDisagreement[] = [];
  for (const c of coverLines ?? []) {
    if (!ids.has(c.lineId)) coverDisagrees.push({ lineId: c.lineId, field: "line", cover: "listed", bill: "absent" });
  }

  const billedParts = new Set<string>();
  const billedTypes = new Set<string>();
  const rows: SubmittalLineReviewRow[] = input.lines.map((line) => {
    const partIds = idList(line.partIds, `Line ${line.id}'s partIds`);
    const typeId = line.typeId ?? null;
    if (partIds.length === 0 && !typeId) throw new Error(`Line ${line.id} names no part and no type`);
    const notes: string[] = [];
    let inSelection = true;
    for (const partId of partIds) {
      billedParts.add(partId);
      const el = live(elements, partId);
      const modelType = typeIdOf(el);
      if (modelType) billedTypes.add(modelType);
      if (!el) { inSelection = false; notes.push(`${partId} is not in the model`); continue; }
      if (typeId && modelType !== typeId) { inSelection = false; notes.push(`${labelOf(el, partId)} is ${modelType ?? "untyped"} in the model, the line says ${typeId}`); }
      if (!partSet.has(partId) && !(modelType && typeSet.has(modelType))) { inSelection = false; notes.push(`${labelOf(el, partId)} is not selected`); }
    }
    if (typeId) {
      billedTypes.add(typeId);
      if (!live(elements, typeId)) { inSelection = false; notes.push(`${typeId} is not in the model`); }
      else if (partIds.length === 0 && !typeSet.has(typeId) && !selectedByType.has(typeId)) {
        inSelection = false;
        notes.push(`${labelOf(elements[typeId], typeId)} is not selected`);
      }
    }
    const expected = partIds.length || (typeId && !typeSet.has(typeId) ? remaining.get(typeId) : undefined);
    const supplied = partIds.length || !typeId ? line.quantity : byType.get(typeId);
    // An omitted quantity cannot undo a known excess. A shortage is only
    // conclusive when every line contributing to the subtotal is complete.
    const partial = !partIds.length && typeId != null && incomplete.has(typeId);
    if (supplied != null && expected !== undefined && (partial ? supplied > expected : supplied !== expected)) {
      inSelection = false;
      notes.push(`Quantity ${supplied} for ${expected} ${partIds.length ? "named" : "remaining selected"} part${expected === 1 ? "" : "s"}`);
    }
    if (line.variantId && catalog && !catalog.hasVariant(line.variantId)) notes.push(`Variant ${line.variantId} is not in the catalog`);

    let cover: SubmittalLineReviewRow["cover"] = null;
    if (coverLines) {
      const c = coverById.get(line.id);
      if (!c) cover = "not_on_cover";
      else {
        const before = coverDisagrees.length;
        if (c.variantId !== undefined && c.variantId !== line.variantId) coverDisagrees.push({ lineId: line.id, field: "variantId", cover: c.variantId, bill: line.variantId ?? "not stated" });
        if (c.quantity !== undefined && c.quantity !== line.quantity) coverDisagrees.push({ lineId: line.id, field: "quantity", cover: String(c.quantity), bill: line.quantity === undefined ? "not stated" : String(line.quantity) });
        cover = coverDisagrees.length > before ? "disagrees" : "agrees";
        for (const d of coverDisagrees.slice(before)) notes.push(`Cover says ${d.field === "variantId" ? "variant" : d.field} ${d.cover}, the bill says ${d.bill}`);
      }
    }
    return {
      id: line.id,
      label: line.label ?? (typeId ? labelOf(elements[typeId], typeId) : partIds.map((p) => labelOf(elements[p], p)).join(", ")),
      partIds,
      typeId,
      variantId: line.variantId ?? null,
      quantity: line.quantity ?? null,
      selection: inSelection ? "matches_selection" : "not_in_selection",
      cover,
      rating: rateLine(line, input, catalog),
      notes,
    };
  });

  // Selected parts no line names (directly, or by a type-only line for their type), and selected types no line names.
  const typeOnlyLines = new Set(input.lines.filter((l) => !l.partIds?.length && l.typeId).map((l) => l.typeId as string));
  const selectionNotInBill: SubmittalSelectionNotInBill[] = [
    ...selectedParts
      .filter((p) => !billedParts.has(p) && !typeOnlyLines.has(typeIdOf(live(elements, p)) ?? ""))
      .map((partId) => ({ selection: "selection_not_in_bill" as const, ref: { partId }, label: labelOf(elements[partId], partId) })),
    ...selectedTypes
      .filter((t) => !billedTypes.has(t))
      .map((typeId) => ({ selection: "selection_not_in_bill" as const, ref: { typeId }, label: labelOf(elements[typeId], typeId) })),
  ];

  const pageDigests = input.pages !== undefined ? indexSubmittalPages(input.pages, "the submittal") : undefined;

  const count = (pred: (r: SubmittalLineReviewRow) => boolean) => rows.filter(pred).length;
  return {
    submittal: { id: record.id, title: body.title, revision: body.revision, state: body.review.state },
    coverSummary: input.cover?.summary ?? null,
    selection: { partIds: selectedParts, typeIds: selectedTypes, from: fromRecord ? "submittal" : "script" },
    lines: rows,
    selectionNotInBill,
    coverDisagrees,
    ...(pageDigests !== undefined ? { pageDigests } : {}),
    totals: {
      lines: rows.length,
      matchesSelection: count((r) => r.selection === "matches_selection"),
      notInSelection: count((r) => r.selection === "not_in_selection"),
      selectionNotInBill: selectionNotInBill.length,
      meets: count((r) => r.rating.status === "meets"),
      doesNotMeet: count((r) => r.rating.status === "does_not_meet"),
      outsideTestedRange: count((r) => r.rating.status === "outside_tested_range"),
      noRating: count((r) => r.rating.status === "no_rating"),
      notChecked: count((r) => r.rating.status === "not_checked"),
      coverDisagrees: coverDisagrees.length,
    },
    limits: [
      "The lines and their catalog variants are what the script states. Nothing is read from the submittal's files, and no variant is inferred.",
      "Meets means the catalog's conservative bound at the exact design condition clears the need. It is not an approval or a certification.",
      ...(pageDigests !== undefined
        ? ["Page digests are as the script states them; identical-page groups match exact recorded digests (use one algorithm such as sha384 or sha512 across a package)."]
        : []),
      "Reads only: it never sets a review state, approves the submittal or picks equipment.",
    ],
  };
}
