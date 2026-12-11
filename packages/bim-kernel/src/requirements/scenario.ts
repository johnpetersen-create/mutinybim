import { draftElements, elementValues } from "../store";
import type { BimElement, ElementId, ModelState } from "../types";

/**
 * Scenarios: a named read-only overlay over a model — a load combination
 * (1.2D + 1.6L), a design alternative (one assembly/system against another),
 * or a what-if study.
 *
 * Stored records remain lossless (readers preserve unknown fields in `kept`).
 * `applyScenarioOverlay()` produces a shallow-copied forked `ModelState`
 * (`draftElements`) with exact `changedIds` so callers can feed `dependsOn`,
 * `quantityDeltasBetween`, private `COST_SOURCE_POINT` pricing, and external
 * simulation runners without mutating the base model or scanning untouched
 * elements.
 */

export const KNOWN_SCENARIO_KINDS = ["combination", "alternative", "what_if"] as const;
export type ScenarioKind = (typeof KNOWN_SCENARIO_KINDS)[number] | (string & {});

export interface ScenarioRef {
  readonly id: string;
  readonly label: string;
  readonly kind: ScenarioKind;
}

/** One term of a scenario: a factor on what a source contributes (a load case, a need group, an alternative's element set). */
export interface ScenarioTerm {
  /** What the factor applies to: a load case id, a need group id, a class id. Open: the owning pack reads it. */
  readonly ref: string;
  readonly factor: number;
}

/** An override a scenario lays over one element's values, assigned type, or material layer set. */
export interface ScenarioValueOverride {
  readonly elementId: string;
  readonly values?: Readonly<Record<string, number | string | boolean>>;
  /** Optional replacement `element_type` or `part_type` id for this element in the scenario. */
  readonly typeId?: string;
  /** Optional replacement `materialLayerSetId` for this element in the scenario. */
  readonly materialLayerSetId?: string;
}

/** Concise selector predicate matching elements by kind, type, class, or space use. */
export interface ScenarioSelectorPredicate {
  readonly kind?: string;
  readonly typeId?: string;
  readonly classId?: string;
  readonly spaceUse?: string;
}

/** Rule applying value, type, or material-layer-set overrides to every matching element. */
export interface ScenarioSelectorOverride {
  readonly where: ScenarioSelectorPredicate;
  readonly values?: Readonly<Record<string, number | string | boolean>>;
  readonly typeId?: string;
  readonly materialLayerSetId?: string;
}

/** The overlay record a scenario stores. Every field but the ref is optional; unknown fields are kept. */
export interface ScenarioOverlay {
  readonly scenario: ScenarioRef;
  readonly terms?: readonly ScenarioTerm[];
  readonly overrides?: readonly ScenarioValueOverride[];
  /** Optional concise selector rules expanded deterministically by `applyScenarioOverlay`. */
  readonly selectors?: readonly ScenarioSelectorOverride[];
  /** Top-level fields a newer peer wrote, kept as stored (not a stored field itself: written back flat). */
  readonly kept?: Readonly<Record<string, unknown>>;
}

export interface AppliedScenario {
  readonly scenario: ScenarioRef;
  readonly after: ModelState;
  readonly afterElements: Readonly<Record<string, BimElement>>;
  readonly changedIds: readonly ElementId[];
  readonly skippedIds: readonly string[];
}

export type ScenarioReadResult = { readonly ok: true; readonly overlay: ScenarioOverlay; readonly knownKind: boolean } | { readonly ok: false; readonly reason: string };

function isRecord(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function readRef(raw: unknown): ScenarioRef | string {
  if (!isRecord(raw)) return "a scenario needs an id, a label and a kind";
  const { id, label, kind } = raw;
  if (typeof id !== "string" || id.length === 0) return "a scenario's id must be a non-empty string";
  if (typeof label !== "string") return `scenario ${id}'s label must be a string`;
  if (typeof kind !== "string" || kind.length === 0) return `scenario ${id}'s kind must be a non-empty string`;
  return { ...raw, id, label, kind };
}

function readTerms(raw: unknown, id: string): ScenarioTerm[] | string {
  if (!Array.isArray(raw)) return `scenario ${id}'s terms must be a list`;
  const out: ScenarioTerm[] = [];
  for (const t of raw) {
    if (!isRecord(t) || typeof t.ref !== "string" || typeof t.factor !== "number" || !Number.isFinite(t.factor)) return `scenario ${id} has a term that isn't { ref, factor }`;
    out.push({ ...t, ref: t.ref, factor: t.factor });
  }
  return out;
}

const scalar = (v: unknown): v is number | string | boolean => typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));

function readScalarValues(raw: unknown, context: string): Record<string, number | string | boolean> | string {
  if (!isRecord(raw)) return `${context} values must be an object`;
  const values: Record<string, number | string | boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!scalar(v)) return `${context} has a value for ${k} that isn't a number, text or yes/no`;
    values[k] = v;
  }
  return values;
}

function readOverrides(raw: unknown, id: string): ScenarioValueOverride[] | string {
  if (!Array.isArray(raw)) return `scenario ${id}'s overrides must be a list`;
  const out: ScenarioValueOverride[] = [];
  for (const o of raw) {
    if (!isRecord(o) || typeof o.elementId !== "string") return `scenario ${id} has an override that isn't { elementId, values }`;
    const hasValues = o.values !== undefined;
    const hasType = typeof o.typeId === "string" && o.typeId.length > 0;
    const hasLayerSet = typeof o.materialLayerSetId === "string" && o.materialLayerSetId.length > 0;
    if (!hasValues && !hasType && !hasLayerSet) {
      return `scenario ${id} has an override that isn't { elementId, values }`;
    }
    let values: Record<string, number | string | boolean> | undefined;
    if (hasValues) {
      const parsed = readScalarValues(o.values, `scenario ${id}'s override of ${o.elementId}`);
      if (typeof parsed === "string") return parsed;
      values = parsed;
    }
    out.push({
      ...o,
      elementId: o.elementId,
      ...(values ? { values } : {}),
      ...(hasType ? { typeId: o.typeId as string } : {}),
      ...(hasLayerSet ? { materialLayerSetId: o.materialLayerSetId as string } : {}),
    });
  }
  return out;
}

function readSelectors(raw: unknown, id: string): ScenarioSelectorOverride[] | string {
  if (!Array.isArray(raw)) return `scenario ${id}'s selectors must be a list`;
  const out: ScenarioSelectorOverride[] = [];
  for (const s of raw) {
    if (!isRecord(s) || !isRecord(s.where)) return `scenario ${id} has a selector without a "where" predicate`;
    const where: ScenarioSelectorPredicate = {
      ...(typeof s.where.kind === "string" ? { kind: s.where.kind } : {}),
      ...(typeof s.where.typeId === "string" ? { typeId: s.where.typeId } : {}),
      ...(typeof s.where.classId === "string" ? { classId: s.where.classId } : {}),
      ...(typeof s.where.spaceUse === "string" ? { spaceUse: s.where.spaceUse } : {}),
    };
    let values: Record<string, number | string | boolean> | undefined;
    if (s.values !== undefined) {
      const parsed = readScalarValues(s.values, `scenario ${id}'s selector`);
      if (typeof parsed === "string") return parsed;
      values = parsed;
    }
    out.push({
      where,
      ...(values ? { values } : {}),
      ...(typeof s.typeId === "string" && s.typeId.length > 0 ? { typeId: s.typeId } : {}),
      ...(typeof s.materialLayerSetId === "string" && s.materialLayerSetId.length > 0 ? { materialLayerSetId: s.materialLayerSetId } : {}),
    });
  }
  return out;
}

const OWN_FIELDS = new Set(["scenario", "terms", "overrides", "selectors"]);

/**
 * A stored overlay as this release reads it: the ref, terms, overrides and
 * selectors checked, a kind this release doesn't know kept (`knownKind: false`),
 * and every field it doesn't read kept (top-level ones in `kept`, nested ones
 * on their own objects) so writing it back loses nothing. Refuses, with the
 * reason, a record that isn't a scenario at all.
 */
export function readScenarioOverlay(raw: unknown): ScenarioReadResult {
  if (!isRecord(raw)) return { ok: false, reason: "a scenario overlay must be an object" };
  const ref = readRef(raw.scenario);
  if (typeof ref === "string") return { ok: false, reason: ref };
  const terms = raw.terms === undefined ? undefined : readTerms(raw.terms, ref.id);
  if (typeof terms === "string") return { ok: false, reason: terms };
  const overrides = raw.overrides === undefined ? undefined : readOverrides(raw.overrides, ref.id);
  if (typeof overrides === "string") return { ok: false, reason: overrides };
  const selectors = raw.selectors === undefined ? undefined : readSelectors(raw.selectors, ref.id);
  if (typeof selectors === "string") return { ok: false, reason: selectors };
  const kept: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) if (!OWN_FIELDS.has(k)) kept[k] = v;
  const overlay: ScenarioOverlay = {
    scenario: ref,
    ...(terms ? { terms } : {}),
    ...(overrides ? { overrides } : {}),
    ...(selectors ? { selectors } : {}),
    ...(Object.keys(kept).length > 0 ? { kept } : {}),
  };
  return { ok: true, overlay, knownKind: (KNOWN_SCENARIO_KINDS as readonly string[]).includes(ref.kind) };
}

/** The stored form of a read overlay: kept fields back at the top level, so read → write is lossless. */
export function scenarioOverlayRecord(overlay: ScenarioOverlay): Record<string, unknown> {
  return {
    ...(overlay.kept ?? {}),
    scenario: overlay.scenario,
    ...(overlay.terms ? { terms: overlay.terms } : {}),
    ...(overlay.overrides ? { overrides: overlay.overrides } : {}),
    ...(overlay.selectors ? { selectors: overlay.selectors } : {}),
  };
}

function matchesSelector(el: BimElement, where: ScenarioSelectorPredicate): boolean {
  if (where.kind !== undefined && el.kind !== where.kind) return false;
  if (where.typeId !== undefined) {
    const tid = "typeId" in el && typeof el.typeId === "string" ? el.typeId : undefined;
    if (tid !== where.typeId) return false;
  }
  if (where.classId !== undefined) {
    const cid = "classId" in el && typeof el.classId === "string" ? el.classId : undefined;
    if (cid !== where.classId) return false;
  }
  if (where.spaceUse !== undefined) {
    if (el.kind !== "space") return false;
    const useId = el.use?.useId;
    if (useId !== where.spaceUse) return false;
  }
  return true;
}

function patchElementWithOverride(
  el: BimElement,
  patch: {
    readonly values?: Readonly<Record<string, number | string | boolean>>;
    readonly typeId?: string;
    readonly materialLayerSetId?: string;
  },
): BimElement {
  const nextPatch: Record<string, unknown> = {};
  if (patch.values && Object.keys(patch.values).length > 0) {
    const prior =
      "values" in el && typeof el.values === "object" && el.values !== null
        ? (el.values as Readonly<Record<string, number | string | boolean>>)
        : {};
    nextPatch.values = { ...prior, ...patch.values };
  }
  if (patch.typeId !== undefined) {
    nextPatch.typeId = patch.typeId as ElementId;
  }
  if (patch.materialLayerSetId !== undefined) {
    const prior =
      (nextPatch.values as Record<string, number | string | boolean> | undefined) ??
      ("values" in el && typeof el.values === "object" && el.values !== null
        ? { ...(el.values as Readonly<Record<string, number | string | boolean>>) }
        : {});
    prior.materialLayerSetId = patch.materialLayerSetId;
    nextPatch.values = prior;
    if ("materialLayerSetId" in el) {
      nextPatch.materialLayerSetId = patch.materialLayerSetId;
    }
  }
  return Object.assign({}, el, nextPatch) as BimElement;
}

/**
 * Purely applies a `ScenarioOverlay` onto `model.elements` using a shallow
 * `draftElements` copy. Expands optional `selectors` first, then explicit
 * `overrides` (so explicit element overrides win over broad selectors).
 * Never mutates `model`.
 */
export function applyScenarioOverlayToElements(
  elements: Readonly<Record<string, BimElement>>,
  overlay: ScenarioOverlay,
): {
  readonly afterElements: Readonly<Record<string, BimElement>>;
  readonly changedIds: readonly ElementId[];
  readonly skippedIds: readonly string[];
} {
  const draft = draftElements(elements);
  const changed = new Set<ElementId>();
  const skippedIds: string[] = [];

  if (overlay.selectors && overlay.selectors.length > 0) {
    for (const el of elementValues(elements)) {
      for (const sel of overlay.selectors) {
        if (!matchesSelector(el, sel.where)) continue;
        draft[el.id] = patchElementWithOverride(draft[el.id] ?? el, sel);
        changed.add(el.id);
      }
    }
  }

  for (const o of overlay.overrides ?? []) {
    const el = draft[o.elementId];
    if (!el) {
      skippedIds.push(o.elementId);
      continue;
    }
    draft[o.elementId] = patchElementWithOverride(el, o);
    changed.add(el.id);
  }

  return { afterElements: draft, changedIds: [...changed], skippedIds };
}

/** Purely applies a `ScenarioOverlay` onto a full `ModelState`, returning a shallow-copied forked model + `changedIds`. */
export function applyScenarioOverlay(model: ModelState, overlay: ScenarioOverlay): AppliedScenario {
  const { afterElements, changedIds, skippedIds } = applyScenarioOverlayToElements(model.elements, overlay);
  const after: ModelState = changedIds.length > 0 ? { ...model, elements: afterElements } : model;
  return {
    scenario: overlay.scenario,
    after,
    afterElements,
    changedIds,
    skippedIds,
  };
}
