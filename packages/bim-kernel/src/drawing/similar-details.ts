// SPDX-License-Identifier: Apache-2.0
import { categoryOf } from "../annotation/detailing";
import { keynoteOf } from "../annotation/keynotes";
import { resolveViewProps, type DrawingItem } from "../documents";
import { MATERIAL_LAYER_SET_KEY } from "../elements/material-layers";
import { elementTypeValue } from "../elements/types";
import { questionsWithStatus } from "../questions/question-index";
import { elementsOfKind } from "../store";
import { asElementId, type BimElement, type ElementId, type ViewElement } from "../types";

/**
 * "Details like this one" inside one model (#2265). Given one drafting detail
 * view or drafting detail group (`detailGroup` on drawing items), every other
 * detail in scope is compared with it property by property: components (placed
 * component symbols, non-masking region fills, and insulation batts), drafting
 * categories, drawing item shapes, keynotes, tags, linked element and part
 * types, discipline, and drawing scale.
 *
 * The caller states the weights; none ship as the right ones. Every match
 * explains why each weighted property matched or stayed `not_compared`, and a
 * missing property never inflates a sparse detail's weighted mean. A read: it
 * saves nothing and reads only what the model holds.
 */

export const SIMILAR_DETAIL_PROPERTIES = [
  "components",
  "categories",
  "shapes",
  "keynotes",
  "tags",
  "linkedTypes",
  "discipline",
  "scale",
] as const;
export type SimilarDetailProperty = (typeof SIMILAR_DETAIL_PROPERTIES)[number];
export type SimilarDetailWeights = Readonly<Partial<Record<SimilarDetailProperty, number>>>;

export const SIMILAR_DETAIL_SCOPES = ["views", "groups", "all"] as const;
export type SimilarDetailScope = (typeof SIMILAR_DETAIL_SCOPES)[number];

export const SIMILAR_DETAIL_UNITS: Readonly<Record<SimilarDetailProperty, string>> = {
  components: "",
  categories: "",
  shapes: "",
  keynotes: "",
  tags: "",
  linkedTypes: "",
  discipline: "",
  scale: "ratio",
};

export const SIMILAR_DETAIL_LABELS: Readonly<Record<SimilarDetailProperty, string>> = {
  components: "Components",
  categories: "Categories",
  shapes: "Shapes",
  keynotes: "Keynotes",
  tags: "Tags",
  linkedTypes: "Linked types",
  discipline: "Discipline",
  scale: "Scale",
};

export const SIMILAR_DETAILS_DEFAULT_LIMIT = 5;
export const SIMILAR_DETAILS_MAX_LIMIT = 50;

export type DetailTargetKind = "detail_view" | "detail_group";

/** One property of one detail: its value summary, or why it has none. */
export type DetailTrait =
  | { readonly value: number | string; readonly missing?: undefined }
  | { readonly value: null; readonly missing: string };

export interface SimilarDetailQuestion {
  readonly id: ElementId;
  readonly number: string;
  readonly text: string;
}

export interface DetailTraits {
  /** Detail view id, or `group:<viewId>:<detailGroup>` for a drafting detail group. */
  readonly detailId: string;
  readonly kind: DetailTargetKind;
  readonly viewId: ElementId;
  readonly detailGroup: string | null;
  readonly name: string;
  readonly discipline: string | null;
  readonly scale: number | null;
  readonly sheetNumber: string | null;
  readonly detailNumber: string | null;
  readonly refCode: string | null;
  readonly detailSourceId: string | null;
  readonly itemCount: number;
  readonly traits: Readonly<Record<SimilarDetailProperty, DetailTrait>>;
  /** Sorted distinct component/fill/batt tokens present in this detail. */
  readonly components: readonly string[];
  /** Sorted distinct linked element/part/layer-set type labels referenced by this detail. */
  readonly linkedTypes: readonly string[];
  /** Sorted distinct keynote keys referenced by this detail. */
  readonly keynotes: readonly string[];
  readonly openQuestions: readonly SimilarDetailQuestion[];
}

/** One property of one detail match beside the query. */
export interface SimilarDetailComparison {
  readonly name: SimilarDetailProperty;
  readonly unit: string;
  readonly weight: number;
  readonly status: "compared" | "not_compared";
  readonly query: number | string | null;
  readonly match: number | string | null;
  /** 0 to 1, three decimals: 1 the same, 0 nothing alike. Null when `not_compared`. */
  readonly close: number | null;
  /** Which side can't give the property, and why (present when `not_compared`). */
  readonly missing?: { readonly side: "query" | "match" | "both"; readonly reason: string };
  /** Tokens present on both sides (for set/multiset properties). */
  readonly shared?: readonly string[];
  /** Tokens present only in the query detail. */
  readonly onlyInQuery?: readonly string[];
  /** Tokens present only in the matched detail. */
  readonly onlyInMatch?: readonly string[];
  /** Plain-language explanation of why this property got its closeness or stayed not compared. */
  readonly explanation: string;
}

export interface SimilarDetailMatch {
  readonly detailId: string;
  readonly kind: DetailTargetKind;
  readonly viewId: ElementId;
  readonly detailGroup: string | null;
  readonly name: string;
  readonly discipline: string | null;
  readonly scale: number | null;
  readonly sheetNumber: string | null;
  readonly detailNumber: string | null;
  readonly refCode: string | null;
  readonly itemCount: number;
  /** Sum of weight × closeness over the stated weights, a `not_compared` property counting 0, three decimals. The order, printed. */
  readonly weighted: number;
  readonly properties: readonly SimilarDetailComparison[];
  /** The weighted properties that could not be compared on either side. */
  readonly missing: readonly SimilarDetailProperty[];
  /** What this detail has that the query doesn't: components, linked types, keynotes, and open questions on it. */
  readonly extra: {
    readonly components: readonly string[];
    readonly linkedTypes: readonly string[];
    readonly keynotes: readonly string[];
    readonly openQuestions: readonly SimilarDetailQuestion[];
  };
}

export interface SimilarDetails {
  readonly query: DetailTraits;
  readonly scope: SimilarDetailScope;
  /** The weights compared, each above 0, in property order. */
  readonly weights: Readonly<Partial<Record<SimilarDetailProperty, number>>>;
  readonly results: readonly SimilarDetailMatch[];
  /** How many details were compared (before the limit). */
  readonly compared: number;
  /** Details left out, and why (e.g. a group inside the query view, or the view holding the query group). */
  readonly excluded: readonly { readonly detailId: string; readonly kind: DetailTargetKind; readonly name: string; readonly reason: string }[];
}

export interface SimilarDetailsOptions {
  readonly weights: SimilarDetailWeights;
  readonly limit?: number;
  /** Candidate pool: `"views"` (drafting detail views), `"groups"` (drafting detail groups), or `"all"`. Default matches the query's kind. */
  readonly scope?: SimilarDetailScope;
}

type Elements = Readonly<Record<string, BimElement>>;

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Canonical identifier for a drafting detail group inside a view. */
export function detailGroupTargetId(viewId: string, detailGroup: string): string {
  return `group:${viewId}:${detailGroup}`;
}

/** Parse a `group:<viewId>:<detailGroup>` identifier, or return null when not a group id. */
export function parseDetailGroupTargetId(targetId: string): { readonly viewId: string; readonly detailGroup: string } | null {
  if (!targetId.startsWith("group:")) return null;
  const rest = targetId.slice("group:".length);
  const sep = rest.indexOf(":");
  if (sep <= 0 || sep >= rest.length - 1) return null;
  return { viewId: rest.slice(0, sep), detailGroup: rest.slice(sep + 1) };
}

/** Validate weights for `similarDetails`, returning an explanation when invalid or null when valid. */
export function similarDetailWeightsProblem(weights: unknown): string | null {
  if (weights === undefined || weights === null) {
    return `Give the weights: by: { components: 1, linkedTypes: 1 } with any of ${SIMILAR_DETAIL_PROPERTIES.join(", ")}. None ship as the right ones.`;
  }
  if (typeof weights !== "object" || Array.isArray(weights)) {
    return "The weights are an object of property names and numbers: by: { components: 1, discipline: 0.5 }.";
  }
  const entries = Object.entries(weights as Record<string, unknown>);
  for (const [name, w] of entries) {
    if (!(SIMILAR_DETAIL_PROPERTIES as readonly string[]).includes(name)) {
      return `There is no property "${name}" to compare. Use ${SIMILAR_DETAIL_PROPERTIES.join(", ")}.`;
    }
    if (typeof w !== "number" || !Number.isFinite(w) || w < 0) {
      return `The weight for ${name} must be a number 0 or above (0 leaves it out); it is ${JSON.stringify(w) ?? String(w)}.`;
    }
  }
  if (!entries.some(([, w]) => (w as number) > 0)) {
    return "Give at least one weight above 0: by: { components: 1, linkedTypes: 1 }. An empty or all-zero list compares nothing.";
  }
  return null;
}

const missingTrait = (reason: string): DetailTrait => ({ value: null, missing: reason });
const hasTrait = (value: number | string): DetailTrait => ({ value });

function inc(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/** Weighted Jaccard (Ruzicka) closeness over positive token counts: 1 identical, 0 disjoint. */
function multisetCloseness(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number {
  let less = 0;
  let more = 0;
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key) ?? 0;
    const y = b.get(key) ?? 0;
    less += Math.min(x, y);
    more += Math.max(x, y);
  }
  return more > 0 ? round3(less / more) : 1;
}

/** Jaccard closeness over distinct token sets: |A ∩ B| / |A ∪ B|. */
function setCloseness(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let shared = 0;
  for (const key of a) if (b.has(key)) shared++;
  const union = a.size + b.size - shared;
  return union > 0 ? round3(shared / union) : 1;
}

function numericCloseness(a: number, b: number): number {
  if (a === b) return 1;
  const hi = Math.max(Math.abs(a), Math.abs(b));
  return hi > 0 ? round3(Math.min(Math.abs(a), Math.abs(b)) / hi) : 1;
}

function formatCountSummary(counts: ReadonlyMap<string, number>, maxShown = 6): string {
  const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1] || COLLATOR.compare(a[0], b[0]));
  const head = ordered.slice(0, maxShown).map(([k, n]) => (n > 1 ? `${k} ×${n}` : k));
  return ordered.length > maxShown ? `${head.join(", ")} +${ordered.length - maxShown} more` : head.join(", ");
}

function formatSetSummary(values: readonly string[], maxShown = 6): string {
  const head = values.slice(0, maxShown);
  return values.length > maxShown ? `${head.join(", ")} +${values.length - maxShown} more` : head.join(", ");
}

function describeTokenDiff(shared: readonly string[], onlyInQuery: readonly string[], onlyInMatch: readonly string[], close: number): string {
  if (close === 1 && onlyInQuery.length === 0 && onlyInMatch.length === 0) {
    return `identical (${shared.length} ${shared.length === 1 ? "item" : "items"})`;
  }
  if (shared.length === 0) return "no overlap";
  const bits = [`${shared.length} shared (${formatSetSummary(shared, 3)})`];
  if (onlyInQuery.length > 0) bits.push(`${onlyInQuery.length} only in query`);
  if (onlyInMatch.length > 0) bits.push(`${onlyInMatch.length} only in match`);
  return bits.join("; ");
}

interface SheetPlacement {
  readonly sheetNumber: string | null;
  readonly detailNumber: string | null;
  readonly refCode: string | null;
}

/** Build view -> sheet/detail number lookup once per call using live viewports and sheets. */
function viewSheetPlacements(elements: Elements): Map<ElementId, SheetPlacement> {
  const bySheet = new Map<ElementId, ElementId[]>();
  const sheetOfView = new Map<ElementId, ElementId>();
  for (const vp of elementsOfKind(elements, "viewport")) {
    if (vp.deleted) continue;
    const view = elements[vp.viewId];
    const sheet = elements[vp.sheetId];
    if (view?.kind !== "view" || view.deleted || sheet?.kind !== "sheet" || sheet.deleted) continue;
    if (!sheetOfView.has(view.id)) sheetOfView.set(view.id, sheet.id);
    let list = bySheet.get(sheet.id);
    if (!list) bySheet.set(sheet.id, (list = []));
    list.push(view.id);
  }
  const out = new Map<ElementId, SheetPlacement>();
  for (const [sheetId, viewIds] of bySheet) {
    const sheet = elements[sheetId];
    if (sheet?.kind !== "sheet" || sheet.deleted) continue;
    const unique = [...new Set(viewIds)].sort((a, b) => sheet.viewIds.indexOf(a) - sheet.viewIds.indexOf(b));
    unique.forEach((vid, i) => {
      const detailNumber = String(i + 1);
      out.set(vid, { sheetNumber: sheet.number, detailNumber, refCode: `${detailNumber}/${sheet.number}` });
    });
  }
  return out;
}

/** Resolve one referenced model element to its canonical type descriptor(s). */
function linkedTypeTokensOf(elements: Elements, elementId: string): readonly string[] {
  const el = elements[elementId];
  if (!el || ("deleted" in el && el.deleted)) return [];
  const tokens: string[] = [];
  if (el.kind === "part_type") {
    tokens.push(`part_type:${el.definition.familyName}: ${el.definition.typeName}`);
  } else if (el.kind === "part") {
    const pt = elements[el.typeId];
    if (pt?.kind === "part_type") tokens.push(`part_type:${pt.definition.familyName}: ${pt.definition.typeName}`);
    else tokens.push(`part_type:${el.typeId}`);
  } else if (el.kind === "element_type") {
    const label = "name" in el && typeof el.name === "string" && el.name.trim() ? el.name.trim() : el.id;
    tokens.push(`element_type:${label}`);
  } else {
    if ("typeId" in el && typeof el.typeId === "string" && el.typeId) {
      const typeEl = elements[el.typeId];
      if (typeEl?.kind === "part_type") {
        tokens.push(`part_type:${typeEl.definition.familyName}: ${typeEl.definition.typeName}`);
      } else if (typeEl && "name" in typeEl && typeof typeEl.name === "string" && typeEl.name.trim()) {
        tokens.push(`element_type:${typeEl.name.trim()}`);
      } else {
        tokens.push(`element_type:${el.typeId}`);
      }
    }
    const layerSet = elementTypeValue(elements, el, MATERIAL_LAYER_SET_KEY);
    if (typeof layerSet === "string" && layerSet.trim()) {
      tokens.push(`layer_set:${layerSet.trim()}`);
    }
    if (tokens.length === 0) {
      if (el.kind === "wall" && el.wallType.trim()) tokens.push(`wall_type:${el.wallType.trim()}`);
      else tokens.push(`kind:${el.kind}`);
    }
  }
  return tokens;
}

/** Collect open questions anchored to a detail view, its drawing items, or its linked elements. */
function questionsByOwner(elements: Elements, detailViews: ReadonlyMap<ElementId, ViewElement>): Map<ElementId, SimilarDetailQuestion[]> {
  const viewsByLinkedEl = new Map<string, ElementId[]>();
  for (const view of detailViews.values()) {
    for (const eid of view.props?.linkedElementIds ?? []) {
      let list = viewsByLinkedEl.get(eid);
      if (!list) viewsByLinkedEl.set(eid, (list = []));
      list.push(view.id);
    }
  }
  const byView = new Map<ElementId, SimilarDetailQuestion[]>();
  for (const q of questionsWithStatus(elements, "open")) {
    const views = new Set<ElementId>();
    for (const id of q.anchor.elementIds) {
      const el = elements[id];
      if (el?.kind === "view" && !el.deleted && el.viewType === "detail") views.add(el.id);
      else if (el?.kind === "drawing_item" && !el.deleted && detailViews.has(el.ownerId)) views.add(el.ownerId);
      for (const vid of viewsByLinkedEl.get(id) ?? []) views.add(vid);
    }
    for (const vid of views) {
      const list = byView.get(vid) ?? [];
      list.push({ id: q.id, number: q.number, text: q.text });
      byView.set(vid, list);
    }
  }
  for (const list of byView.values()) {
    list.sort((a, b) => COLLATOR.compare(a.number, b.number) || a.id.localeCompare(b.id));
  }
  return byView;
}

interface DetailProfile {
  readonly traits: DetailTraits;
  readonly components: ReadonlyMap<string, number>;
  readonly categories: ReadonlyMap<string, number>;
  readonly shapes: ReadonlyMap<string, number>;
  readonly keynotes: ReadonlySet<string>;
  readonly tags: ReadonlySet<string>;
  readonly linkedTypes: ReadonlySet<string>;
  readonly discipline: string | null;
  readonly scale: number | null;
}

/** Build the complete, deterministic property profile for one detail view or detail group. */
function buildProfile(
  elements: Elements,
  view: ViewElement,
  detailGroup: string | null,
  items: readonly DrawingItem[],
  placement: SheetPlacement,
  questions: readonly SimilarDetailQuestion[],
  calloutsIntoView: readonly DrawingItem[],
  tagsByTargetElement: ReadonlyMap<string, readonly DrawingItem[]>,
): DetailProfile {
  const resolved = resolveViewProps(elements, view).props;
  const discipline = typeof resolved.discipline === "string" && resolved.discipline.trim() ? resolved.discipline.trim() : null;
  // Scale 1 on a detail view means "not to scale" (SCALE: NONE).
  const rawScale = resolved.scale;
  const scale = typeof rawScale === "number" && Number.isFinite(rawScale) && rawScale > 0 && rawScale !== 1 ? rawScale : null;

  const components = new Map<string, number>();
  const categories = new Map<string, number>();
  const shapes = new Map<string, number>();
  const keynotes = new Set<string>();
  const tags = new Set<string>();
  const linkedTypes = new Set<string>();
  const referencedIds = new Set<string>();

  // View-level links apply to the whole detail view (not narrowed to one sub-group unless items cite them).
  if (detailGroup === null) {
    for (const id of resolved.linkedElementIds ?? []) referencedIds.add(id);
    for (const id of resolved.linkedSystemIds ?? []) referencedIds.add(id);
  }

  for (const item of items) {
    inc(shapes, item.shape);
    inc(categories, categoryOf(item));

    if ((item.shape === "component" || item.shape === "repeat") && item.component?.symbolId) {
      inc(components, item.component.symbolId);
    } else if (item.shape === "region" && item.fill && !item.fill.masking) {
      inc(components, `hatch:${item.fill.pattern}`);
    } else if (item.shape === "batt") {
      inc(components, "insulation_batt");
    }

    const ownKeynote = keynoteOf(item);
    if (ownKeynote) keynotes.add(ownKeynote);

    if (item.shape === "tag" && item.tag) {
      const targetId = item.tag.elementId;
      referencedIds.add(targetId);
      const target = elements[targetId];
      const targetKeynote = target ? keynoteOf(target) : null;
      if (targetKeynote) keynotes.add(targetKeynote);
      const styleOrTemplate = item.tag.styleId?.trim() || item.tag.template;
      const targetKind = target ? target.kind : "missing";
      tags.add(`${styleOrTemplate}:${targetKind}`);
    }

    if (item.shape === "text" && item.aboutElementIds) {
      for (const id of item.aboutElementIds) referencedIds.add(id);
    }

    if (item.shape === "callout" && item.callout?.viewId) {
      const targetView = elements[item.callout.viewId];
      if (targetView?.kind === "view" && !targetView.deleted) {
        const targetDisc = resolveViewProps(elements, targetView).props.discipline;
        linkedTypes.add(targetDisc ? `callout:${targetView.viewType}:${targetDisc}` : `callout:${targetView.viewType}`);
      }
    }

    if (item.shape === "field_block" && item.block?.table?.kind === "keynotes") {
      for (const row of item.block.table.table.keynotes) {
        if (row.key.trim()) keynotes.add(row.key.trim());
      }
    }
  }

  // Callouts on other views that reference this detail view also carry context when no direct element links exist.
  if (detailGroup === null) {
    for (const c of calloutsIntoView) {
      const owner = elements[c.ownerId];
      if (owner?.kind === "view" && !owner.deleted) {
        const ownerProps = resolveViewProps(elements, owner).props;
        if (ownerProps.discipline) linkedTypes.add(`referenced_from:${owner.viewType}:${ownerProps.discipline}`);
      }
    }
  }

  for (const id of referencedIds) {
    const el = elements[id];
    if (el) {
      const kn = keynoteOf(el);
      if (kn) keynotes.add(kn);
    }
    for (const token of linkedTypeTokensOf(elements, id)) linkedTypes.add(token);
    for (const tagItem of tagsByTargetElement.get(id) ?? []) {
      if (!tagItem.tag) continue;
      const styleOrTemplate = tagItem.tag.styleId?.trim() || tagItem.tag.template;
      const targetKind = el ? el.kind : "missing";
      tags.add(`${styleOrTemplate}:${targetKind}`);
    }
  }

  const componentList = [...components.keys()].sort(COLLATOR.compare);
  const keynoteList = [...keynotes].sort(COLLATOR.compare);
  const tagList = [...tags].sort(COLLATOR.compare);
  const linkedTypeList = [...linkedTypes].sort(COLLATOR.compare);

  const traits: Record<SimilarDetailProperty, DetailTrait> = {
    components: components.size > 0 ? hasTrait(formatCountSummary(components)) : missingTrait("no detail components, hatches, or batts"),
    categories: categories.size > 0 ? hasTrait(formatCountSummary(categories)) : missingTrait("no drawing items"),
    shapes: shapes.size > 0 ? hasTrait(formatCountSummary(shapes)) : missingTrait("no drawing items"),
    keynotes: keynoteList.length > 0 ? hasTrait(formatSetSummary(keynoteList)) : missingTrait("no keynotes"),
    tags: tagList.length > 0 ? hasTrait(formatSetSummary(tagList)) : missingTrait("no tags"),
    linkedTypes: linkedTypeList.length > 0 ? hasTrait(formatSetSummary(linkedTypeList)) : missingTrait("no linked element or part types"),
    discipline: discipline !== null ? hasTrait(discipline) : missingTrait("no discipline set"),
    scale: scale !== null ? hasTrait(scale) : missingTrait("not to scale (no drawing scale set)"),
  };

  const detailId = detailGroup === null ? view.id : detailGroupTargetId(view.id, detailGroup);
  const name = detailGroup === null ? view.name : `${detailGroup} (${view.name})`;

  return {
    traits: {
      detailId,
      kind: detailGroup === null ? "detail_view" : "detail_group",
      viewId: view.id,
      detailGroup,
      name,
      discipline,
      scale,
      sheetNumber: placement.sheetNumber,
      detailNumber: placement.detailNumber,
      refCode: placement.refCode,
      detailSourceId: resolved.detailSource?.itemId ?? null,
      itemCount: items.length,
      traits,
      components: componentList,
      linkedTypes: linkedTypeList,
      keynotes: keynoteList,
      openQuestions: questions,
    },
    components,
    categories,
    shapes,
    keynotes,
    tags,
    linkedTypes,
    discipline,
    scale,
  };
}

function compareTokenProperty(
  name: SimilarDetailProperty,
  weight: number,
  qTrait: DetailTrait,
  mTrait: DetailTrait,
  qTokens: ReadonlySet<string>,
  mTokens: ReadonlySet<string>,
  close: number,
): SimilarDetailComparison {
  const shared: string[] = [];
  const onlyInQuery: string[] = [];
  const onlyInMatch: string[] = [];
  for (const k of qTokens) {
    if (mTokens.has(k)) shared.push(k);
    else onlyInQuery.push(k);
  }
  for (const k of mTokens) {
    if (!qTokens.has(k)) onlyInMatch.push(k);
  }
  shared.sort(COLLATOR.compare);
  onlyInQuery.sort(COLLATOR.compare);
  onlyInMatch.sort(COLLATOR.compare);
  return {
    name,
    unit: SIMILAR_DETAIL_UNITS[name],
    weight,
    status: "compared",
    query: qTrait.value,
    match: mTrait.value,
    close,
    shared,
    onlyInQuery,
    onlyInMatch,
    explanation: describeTokenDiff(shared, onlyInQuery, onlyInMatch, close),
  };
}

/**
 * The drafting detail views or drafting detail groups most like `queryId`,
 * compared on the weighted properties. A refusal in words for an unknown or
 * wrong-kind target, a live diagram view, bad weights, bad scope or bad limit.
 */
export function similarDetails(
  elements: Elements,
  queryId: string,
  options: SimilarDetailsOptions,
): SimilarDetails | { readonly refused: string } {
  const problem = similarDetailWeightsProblem(options.weights);
  if (problem) return { refused: problem };
  const limit = options.limit ?? SIMILAR_DETAILS_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > SIMILAR_DETAILS_MAX_LIMIT) {
    return { refused: `The limit is a whole number from 1 to ${SIMILAR_DETAILS_MAX_LIMIT}; it is ${String(limit)}.` };
  }
  if (options.scope !== undefined && !(SIMILAR_DETAIL_SCOPES as readonly string[]).includes(options.scope)) {
    return { refused: `There is no scope "${String(options.scope)}". Use ${SIMILAR_DETAIL_SCOPES.join(", ")}.` };
  }

  // Index live drafting detail views, drawing items by owner/group, and callouts pointing into detail views once.
  const detailViews = new Map<ElementId, ViewElement>();
  for (const view of elementsOfKind(elements, "view")) {
    if (view.deleted || view.viewType !== "detail" || view.props?.diagram) continue;
    detailViews.set(view.id, view);
  }

  const itemsByView = new Map<ElementId, DrawingItem[]>();
  const itemsByGroup = new Map<string, { readonly view: ViewElement; readonly group: string; readonly items: DrawingItem[] }>();
  const calloutsByTargetView = new Map<ElementId, DrawingItem[]>();

  const tagsByTargetElement = new Map<string, DrawingItem[]>();

  for (const item of elementsOfKind(elements, "drawing_item")) {
    if (item.deleted) continue;
    if (item.shape === "callout" && item.callout?.viewId && detailViews.has(asElementId(item.callout.viewId))) {
      const targetId = asElementId(item.callout.viewId);
      let list = calloutsByTargetView.get(targetId);
      if (!list) calloutsByTargetView.set(targetId, (list = []));
      list.push(item);
    }
    if (item.shape === "tag" && item.tag?.elementId) {
      let list = tagsByTargetElement.get(item.tag.elementId);
      if (!list) tagsByTargetElement.set(item.tag.elementId, (list = []));
      list.push(item);
    }
    const ownerView = detailViews.get(item.ownerId);
    if (!ownerView) continue;
    let vList = itemsByView.get(ownerView.id);
    if (!vList) itemsByView.set(ownerView.id, (vList = []));
    vList.push(item);
    if (item.detailGroup) {
      const gid = detailGroupTargetId(ownerView.id, item.detailGroup);
      let entry = itemsByGroup.get(gid);
      if (!entry) {
        entry = { view: ownerView, group: item.detailGroup, items: [] };
        itemsByGroup.set(gid, entry);
      }
      entry.items.push(item);
    }
  }

  // Validate and resolve the query target.
  const parsedGroup = parseDetailGroupTargetId(queryId);
  let queryView: ViewElement | undefined;
  let queryGroup: string | null = null;
  let queryItems: readonly DrawingItem[] = [];

  if (parsedGroup) {
    const viewEl = elements[parsedGroup.viewId];
    if (!viewEl || ("deleted" in viewEl && viewEl.deleted)) {
      return { refused: `There is no detail view ${parsedGroup.viewId} for detail group "${parsedGroup.detailGroup}".` };
    }
    if (viewEl.kind !== "view") return { refused: `${parsedGroup.viewId} is a ${viewEl.kind.replace(/_/g, " ")}, not a detail view.` };
    if (viewEl.viewType !== "detail") return { refused: `${parsedGroup.viewId} is a ${viewEl.viewType.replace(/_/g, " ")} view, not a detail view.` };
    if (viewEl.props?.diagram) return { refused: `${parsedGroup.viewId} is a live diagram, not a drafting detail view.` };
    const found = itemsByGroup.get(queryId);
    if (!found) return { refused: `There is no detail group "${parsedGroup.detailGroup}" in detail view ${parsedGroup.viewId}.` };
    queryView = found.view;
    queryGroup = found.group;
    queryItems = found.items;
  } else {
    const el = elements[queryId];
    if (!el || ("deleted" in el && el.deleted)) return { refused: `There is no detail ${queryId}.` };
    if (el.kind !== "view") return { refused: `${queryId} is a ${el.kind.replace(/_/g, " ")}, not a detail view or detail group.` };
    if (el.viewType !== "detail") return { refused: `${queryId} is a ${el.viewType.replace(/_/g, " ")} view, not a detail view.` };
    if (el.props?.diagram) return { refused: `${queryId} is a live diagram, not a drafting detail view.` };
    queryView = el;
    queryItems = itemsByView.get(el.id) ?? [];
  }

  const effectiveScope: SimilarDetailScope = options.scope ?? (queryGroup === null ? "views" : "groups");
  const placements = viewSheetPlacements(elements);
  const questions = questionsByOwner(elements, detailViews);
  const emptyPlacement: SheetPlacement = { sheetNumber: null, detailNumber: null, refCode: null };

  const queryProfile = buildProfile(
    elements,
    queryView,
    queryGroup,
    queryItems,
    placements.get(queryView.id) ?? emptyPlacement,
    queryGroup === null ? (questions.get(queryView.id) ?? []) : [],
    queryGroup === null ? (calloutsByTargetView.get(queryView.id) ?? []) : [],
    tagsByTargetElement,
  );

  const weights: Partial<Record<SimilarDetailProperty, number>> = {};
  for (const name of SIMILAR_DETAIL_PROPERTIES) {
    const w = options.weights[name];
    if (typeof w === "number" && w > 0) weights[name] = w;
  }
  const comparedProps = SIMILAR_DETAIL_PROPERTIES.filter((n) => weights[n] !== undefined);
  const maxWeight = Math.max(...comparedProps.map((n) => weights[n] ?? 0));
  const totalWeight = comparedProps.reduce((s, n) => s + (weights[n] ?? 0) / maxWeight, 0);

  const candidates: DetailProfile[] = [];
  const excluded: SimilarDetails["excluded"][number][] = [];

  if (effectiveScope === "views" || effectiveScope === "all") {
    for (const view of detailViews.values()) {
      if (queryGroup === null && view.id === queryView.id) continue;
      if (queryGroup !== null && view.id === queryView.id) {
        excluded.push({ detailId: view.id, kind: "detail_view", name: view.name, reason: "the query group sits inside it" });
        continue;
      }
      candidates.push(
        buildProfile(
          elements,
          view,
          null,
          itemsByView.get(view.id) ?? [],
          placements.get(view.id) ?? emptyPlacement,
          questions.get(view.id) ?? [],
          calloutsByTargetView.get(view.id) ?? [],
          tagsByTargetElement,
        ),
      );
    }
  }

  if (effectiveScope === "groups" || effectiveScope === "all") {
    for (const [gid, entry] of itemsByGroup) {
      if (queryGroup !== null && gid === queryProfile.traits.detailId) continue;
      if (queryGroup === null && entry.view.id === queryView.id) {
        excluded.push({ detailId: gid, kind: "detail_group", name: `${entry.group} (${entry.view.name})`, reason: "it sits inside the query detail" });
        continue;
      }
      candidates.push(
        buildProfile(
          elements,
          entry.view,
          entry.group,
          entry.items,
          placements.get(entry.view.id) ?? emptyPlacement,
          [],
          [],
          tagsByTargetElement,
        ),
      );
    }
  }

  const qComponents = new Set(queryProfile.traits.components);
  const qLinkedTypes = new Set(queryProfile.traits.linkedTypes);
  const qKeynotes = new Set(queryProfile.traits.keynotes);

  const matches: SimilarDetailMatch[] = candidates.map((cand) => {
    let sum = 0;
    const missingNames: SimilarDetailProperty[] = [];

    const properties = comparedProps.map((name): SimilarDetailComparison => {
      const a = queryProfile.traits.traits[name];
      const b = cand.traits.traits[name];
      const weight = weights[name] ?? 0;

      if (a.value === null || b.value === null) {
        missingNames.push(name);
        const side = a.value === null && b.value === null ? "both" : a.value === null ? "query" : "match";
        const reason = side === "both" ? `query: ${a.missing}; match: ${b.missing}` : side === "query" ? (a.missing ?? "") : (b.missing ?? "");
        return {
          name,
          unit: SIMILAR_DETAIL_UNITS[name],
          weight,
          status: "not_compared",
          query: a.value,
          match: b.value,
          close: null,
          missing: { side, reason },
          explanation: `not compared (${side}: ${reason})`,
        };
      }

      if (name === "components") {
        const close = multisetCloseness(queryProfile.components, cand.components);
        sum += (weight / maxWeight) * close;
        return compareTokenProperty(name, weight, a, b, new Set(queryProfile.components.keys()), new Set(cand.components.keys()), close);
      }
      if (name === "categories") {
        const close = multisetCloseness(queryProfile.categories, cand.categories);
        sum += (weight / maxWeight) * close;
        return compareTokenProperty(name, weight, a, b, new Set(queryProfile.categories.keys()), new Set(cand.categories.keys()), close);
      }
      if (name === "shapes") {
        const close = multisetCloseness(queryProfile.shapes, cand.shapes);
        sum += (weight / maxWeight) * close;
        return compareTokenProperty(name, weight, a, b, new Set(queryProfile.shapes.keys()), new Set(cand.shapes.keys()), close);
      }
      if (name === "keynotes") {
        const close = setCloseness(queryProfile.keynotes, cand.keynotes);
        sum += (weight / maxWeight) * close;
        return compareTokenProperty(name, weight, a, b, queryProfile.keynotes, cand.keynotes, close);
      }
      if (name === "tags") {
        const close = setCloseness(queryProfile.tags, cand.tags);
        sum += (weight / maxWeight) * close;
        return compareTokenProperty(name, weight, a, b, queryProfile.tags, cand.tags, close);
      }
      if (name === "linkedTypes") {
        const close = setCloseness(queryProfile.linkedTypes, cand.linkedTypes);
        sum += (weight / maxWeight) * close;
        return compareTokenProperty(name, weight, a, b, queryProfile.linkedTypes, cand.linkedTypes, close);
      }
      if (name === "discipline") {
        const same = queryProfile.discipline?.toLowerCase() === cand.discipline?.toLowerCase();
        const close = same ? 1 : 0;
        sum += (weight / maxWeight) * close;
        return {
          name,
          unit: SIMILAR_DETAIL_UNITS[name],
          weight,
          status: "compared",
          query: a.value,
          match: b.value,
          close,
          explanation: same ? `both ${a.value}` : `${a.value} vs ${b.value}`,
        };
      }
      // scale
      const qa = Number(a.value);
      const mb = Number(b.value);
      const close = numericCloseness(qa, mb);
      sum += (weight / maxWeight) * close;
      return {
        name,
        unit: SIMILAR_DETAIL_UNITS[name],
        weight,
        status: "compared",
        query: qa,
        match: mb,
        close,
        explanation: qa === mb ? `both 1:${qa}` : `1:${qa} vs 1:${mb} (ratio ${close.toFixed(3)})`,
      };
    });

    return {
      detailId: cand.traits.detailId,
      kind: cand.traits.kind,
      viewId: cand.traits.viewId,
      detailGroup: cand.traits.detailGroup,
      name: cand.traits.name,
      discipline: cand.traits.discipline,
      scale: cand.traits.scale,
      sheetNumber: cand.traits.sheetNumber,
      detailNumber: cand.traits.detailNumber,
      refCode: cand.traits.refCode,
      itemCount: cand.traits.itemCount,
      weighted: round3(totalWeight > 0 ? sum / totalWeight : 0),
      properties,
      missing: missingNames,
      extra: {
        components: cand.traits.components.filter((c) => !qComponents.has(c)),
        linkedTypes: cand.traits.linkedTypes.filter((t) => !qLinkedTypes.has(t)),
        keynotes: cand.traits.keynotes.filter((k) => !qKeynotes.has(k)),
        openQuestions: cand.traits.openQuestions,
      },
    };
  });

  matches.sort((a, b) => b.weighted - a.weighted || COLLATOR.compare(a.name, b.name) || a.detailId.localeCompare(b.detailId));
  excluded.sort((a, b) => COLLATOR.compare(a.name, b.name) || a.detailId.localeCompare(b.detailId));

  return {
    query: queryProfile.traits,
    scope: effectiveScope,
    weights,
    results: matches.slice(0, limit),
    compared: matches.length,
    excluded,
  };
}
