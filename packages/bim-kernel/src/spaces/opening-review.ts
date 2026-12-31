// SPDX-License-Identifier: Apache-2.0
import type { Command } from "../commands";
import type { InputRef } from "../graph/types";
import { elementsOfKind } from "../store";
import { elementLevel } from "../surfaces/faces";
import type { BimElement, ModelState } from "../types";
import { validityOf } from "../validity";
import { resolveUnderlayVectors } from "./underlay-vectors";

export const OPENING_REVIEW_KEY = "coordination.opening_review";
const OWNER = "coordination.opening_owner";
const WALL = "coordination.opening_host";
const LEVEL = "coordination.opening_level";
const DRAWING = "coordination.opening_drawing";
const RELATED = "coordination.opening_input";
const SLEEVE_OWNER = "coordination.opening_sleeve_owner";
const FIRESTOP_OWNER = "coordination.opening_firestop_owner";
const IFACE_EQUIPMENT = "coordination.opening_interface_equipment";
const IFACE_RUN = "coordination.opening_interface_run";
const IFACE_PASSING = "coordination.opening_interface_passing";
const IFACE_CENTER_X = "coordination.opening_interface_center_x";
const IFACE_CENTER_Y = "coordination.opening_interface_center_y";
const IFACE_CENTER_Z = "coordination.opening_interface_center_z";
const IFACE_WIDTH = "coordination.opening_interface_width";
const IFACE_HEIGHT = "coordination.opening_interface_height";
const IFACE_DIAMETER = "coordination.opening_interface_diameter";
const IFACE_TOLERANCE = "coordination.opening_interface_tolerance";
const IFACE_KEY_PREFIX = "coordination.opening_interface_";
const MAX_PARTY_CHARS = 400;

const KNOWN_IFACE_KEYS = new Set([
  IFACE_EQUIPMENT,
  IFACE_RUN,
  IFACE_PASSING,
  IFACE_CENTER_X,
  IFACE_CENTER_Y,
  IFACE_CENTER_Z,
  IFACE_WIDTH,
  IFACE_HEIGHT,
  IFACE_DIAMETER,
  IFACE_TOLERANCE,
]);

/** Non-physical documentation, graph, organization and type records that cannot pass through an opening. */
const NON_PASSING_KINDS = new Set([
  "determination",
  "rule",
  "requirement_state",
  "observation",
  "issued_artifact",
  "sheet",
  "sheet_set",
  "view",
  "view_template",
  "viewport",
  "tag",
  "dimension",
  "drawing_item",
  "drawing_underlay",
  "level",
  "part_type",
  "element_type",
  "group",
  "phase",
  "phase_filter",
  "active_group",
  "active_phase",
  "construction_stage",
  "reference_plane",
  "question",
  "question_answer",
  "question_reply",
  "submittal",
  "divergence",
  "finding_disposition",
  "gate",
  "stage_plan",
  "ifc_set",
  "mesh_file",
  "underlay_vectors",
]);

const removed = (el: BimElement) => "deleted" in el && el.deleted === true;

export interface OpeningInterfaceCenterMm {
  readonly x: number;
  readonly y: number;
  readonly z?: number;
}

export interface OpeningInterfaceRequestMm {
  readonly equipmentId?: string;
  readonly runId?: string;
  readonly passingElementIds?: readonly string[];
  readonly centerMm?: OpeningInterfaceCenterMm;
  readonly widthMm?: number;
  readonly heightMm?: number;
  readonly diameterMm?: number;
  readonly toleranceMm: number;
}

export interface OpeningReviewPlanSpec {
  readonly openingId: string;
  readonly owner: string;
  readonly decidedBy: string;
  readonly reason: string;
  readonly disposition: "proposed" | "accepted";
  readonly drawingId?: string;
  readonly relatedElementIds?: readonly string[];
  readonly interfaceRequest?: OpeningInterfaceRequestMm;
  readonly sleeveOwner?: string;
  readonly firestopOwner?: string;
  /** Records a new decision in place of this exact earlier review, without discarding history. */
  readonly replaces?: string;
}

export interface ReviewedOpeningInterfaceRequest {
  readonly equipmentId: string | null;
  readonly runId: string | null;
  readonly passingElementIds: readonly string[];
  readonly centerMm: OpeningInterfaceCenterMm | null;
  readonly widthMm: number | null;
  readonly heightMm: number | null;
  readonly diameterMm: number | null;
  readonly toleranceMm: number;
}

export interface ReviewedOpeningRow {
  readonly reviewId: string;
  readonly openingId: string;
  readonly hostId: string;
  readonly levelId: string;
  readonly mark: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly centerMm: { readonly x: number; readonly y: number };
  readonly owner: string;
  readonly sleeveOwner: string | null;
  readonly firestopOwner: string | null;
  readonly interfaceRequest: ReviewedOpeningInterfaceRequest | null;
  readonly decidedBy: string;
  readonly inputIds: readonly string[];
  readonly reviewedRevision: number;
}

export interface OpeningReviewSchedule {
  readonly modelRevision: number;
  readonly accepted: readonly ReviewedOpeningRow[];
  readonly withheld: readonly {
    readonly reviewId: string;
    readonly openingId: string | null;
    readonly reason: "pending" | "superseded" | "stale" | "unchecked" | "conflicting";
  }[];
}

function checkParty(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Name the ${label} as a non-empty string.`);
  const trimmed = value.trim();
  if (trimmed.length > MAX_PARTY_CHARS) throw new Error(`The ${label} must be ${MAX_PARTY_CHARS} characters or fewer.`);
  return trimmed;
}

function checkFinitePositive(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || !(value > 0)) {
    throw new Error(`Give a finite positive ${label} for interfaceRequest.`);
  }
  return value;
}

/** Reuse the normal Storybook decision and supersession commands. No opening or permission changes. */
export function planOpeningReview(model: ModelState, id: string, spec: OpeningReviewPlanSpec): Command {
  const opening = model.elements[spec.openingId];
  if (opening?.kind !== "opening" || removed(opening)) throw new Error("Choose an existing opening to review.");
  const wall = model.elements[opening.hostId];
  const level = wall?.kind === "wall" ? elementLevel(model.elements, wall) : undefined;
  if (wall?.kind !== "wall" || removed(wall) || !level) throw new Error("Read the opening’s wall and level before recording a review.");
  if (typeof spec.owner !== "string" || !spec.owner.trim() || typeof spec.decidedBy !== "string" || !spec.decidedBy.trim() || typeof spec.reason !== "string" || !spec.reason.trim()) {
    throw new Error("Name the opening owner, reviewer and reason.");
  }

  const inputs: InputRef[] = [
    { key: OWNER, value: spec.owner.trim() },
    { key: WALL, elementId: wall.id },
    { key: LEVEL, elementId: level.id },
  ];
  if (spec.drawingId) {
    const drawing = model.elements[spec.drawingId];
    if (drawing?.kind !== "drawing_underlay" || drawing.levelId !== level.id) {
      throw new Error("Choose a vector drawing linked on the opening’s level.");
    }
    const resolved = resolveUnderlayVectors(model.elements, drawing);
    if (resolved.status === "missing") throw new Error(resolved.reason);
    if (resolved.status === "none") throw new Error("Choose a vector drawing linked on the opening’s level.");
    inputs.push({ key: DRAWING, elementId: drawing.id });
  }
  if (spec.sleeveOwner !== undefined) {
    inputs.push({ key: SLEEVE_OWNER, value: checkParty(spec.sleeveOwner, "sleeveOwner") });
  }
  if (spec.firestopOwner !== undefined) {
    inputs.push({ key: FIRESTOP_OWNER, value: checkParty(spec.firestopOwner, "firestopOwner") });
  }

  const pinned = new Set([opening.id, ...inputs.flatMap(({ elementId }) => elementId ? [elementId] : [])]);
  function pinRelated(dep: string) {
    if (pinned.has(dep)) return;
    pinned.add(dep);
    inputs.push({ key: RELATED, elementId: dep });
  }

  if (spec.interfaceRequest !== undefined) {
    const req = spec.interfaceRequest;
    const resolvePassing = (rawId: unknown, role: string): BimElement => {
      if (typeof rawId !== "string" || !rawId.trim()) {
        throw new Error(`Name a valid element id for interfaceRequest.${role}.`);
      }
      const key = rawId.trim();
      const element = model.elements[key];
      if (!element || removed(element)) {
        throw new Error(`The interface request element "${key}" is not available. Read it before recording a review.`);
      }
      if (element.id === opening.id || element.id === wall.id) {
        throw new Error(`The interface request element "${element.id}" cannot be the opening or its host wall.`);
      }
      if (NON_PASSING_KINDS.has(element.kind)) {
        throw new Error(`Element "${element.id}" (${element.kind}) cannot be a passing element in interfaceRequest.`);
      }
      if (element.kind === "part" && model.elements[element.typeId]?.kind !== "part_type") {
        throw new Error(`Read the type for the interface request part "${element.id}" before recording a review.`);
      }
      return element;
    };

    const equipmentEl = req.equipmentId !== undefined ? resolvePassing(req.equipmentId, "equipmentId") : null;
    const runEl = req.runId !== undefined ? resolvePassing(req.runId, "runId") : null;
    if (req.passingElementIds !== undefined && !Array.isArray(req.passingElementIds)) {
      throw new Error("interfaceRequest.passingElementIds must be a list of element ids.");
    }
    const extraPassing = (req.passingElementIds ?? []).map((pid, idx) => resolvePassing(pid, `passingElementIds[${idx}]`));
    if (!equipmentEl && !runEl && extraPassing.length === 0) {
      throw new Error("Name at least one passing element (equipmentId, runId, or passingElementIds) in interfaceRequest.");
    }

    const toleranceMm = checkFinitePositive(req.toleranceMm, "tolerance");
    const hasDiameter = req.diameterMm !== undefined;
    const hasWidth = req.widthMm !== undefined;
    const hasHeight = req.heightMm !== undefined;
    if (hasDiameter && (hasWidth || hasHeight)) {
      throw new Error("Specify either width and height or diameter for interfaceRequest, not both.");
    }
    if (!hasDiameter && (!hasWidth || !hasHeight)) {
      throw new Error("Specify requested size as width and height, or diameter, for interfaceRequest.");
    }
    const diameterMm = hasDiameter ? checkFinitePositive(req.diameterMm, "diameter") : null;
    const widthMm = hasWidth ? checkFinitePositive(req.widthMm, "width") : null;
    const heightMm = hasHeight ? checkFinitePositive(req.heightMm, "height") : null;

    let centerMm: OpeningInterfaceCenterMm | null = null;
    if (req.centerMm !== undefined) {
      const { x, y, z } = req.centerMm;
      if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)
        || (z !== undefined && (typeof z !== "number" || !Number.isFinite(z)))) {
        throw new Error("Give finite coordinates for interfaceRequest.center.");
      }
      centerMm = z !== undefined ? { x, y, z } : { x, y };
    }

    const passingToPinTypes: BimElement[] = [];
    const seenPassing = new Set<string>();
    if (equipmentEl) {
      inputs.push({ key: IFACE_EQUIPMENT, elementId: equipmentEl.id });
      pinned.add(equipmentEl.id);
      seenPassing.add(equipmentEl.id);
      passingToPinTypes.push(equipmentEl);
    }
    if (runEl) {
      inputs.push({ key: IFACE_RUN, elementId: runEl.id });
      pinned.add(runEl.id);
      seenPassing.add(runEl.id);
      passingToPinTypes.push(runEl);
    }
    for (const extraEl of extraPassing) {
      if (seenPassing.has(extraEl.id)) continue;
      seenPassing.add(extraEl.id);
      inputs.push({ key: IFACE_PASSING, elementId: extraEl.id });
      pinned.add(extraEl.id);
      passingToPinTypes.push(extraEl);
    }
    for (const el of passingToPinTypes) {
      if (el.kind === "part") pinRelated(el.typeId);
    }
    if (centerMm) {
      inputs.push({ key: IFACE_CENTER_X, value: centerMm.x, unit: "mm" });
      inputs.push({ key: IFACE_CENTER_Y, value: centerMm.y, unit: "mm" });
      if (centerMm.z !== undefined) inputs.push({ key: IFACE_CENTER_Z, value: centerMm.z, unit: "mm" });
    }
    if (diameterMm !== null) {
      inputs.push({ key: IFACE_DIAMETER, value: diameterMm, unit: "mm" });
    } else if (widthMm !== null && heightMm !== null) {
      inputs.push({ key: IFACE_WIDTH, value: widthMm, unit: "mm" });
      inputs.push({ key: IFACE_HEIGHT, value: heightMm, unit: "mm" });
    }
    inputs.push({ key: IFACE_TOLERANCE, value: toleranceMm, unit: "mm" });
  }

  for (const dep of spec.relatedElementIds ?? []) {
    const element = model.elements[dep];
    if (!element || removed(element)) throw new Error(`The related record "${dep}" is not available. Read it before recording a review.`);
    pinRelated(element.id);
    if (element.kind === "part") {
      if (model.elements[element.typeId]?.kind !== "part_type") throw new Error(`Read the type for the related part "${dep}" before recording a review.`);
      pinRelated(element.typeId);
    }
  }
  if (inputs.length > 50) throw new Error("Choose no more than 50 inputs for this opening review.");
  const fields = {
    title: `Opening review: ${opening.mark || opening.id}`,
    value: "accepted",
    reasoning: spec.reason.trim(),
    inputs,
    decidedBy: spec.decidedBy.trim(),
    confidence: "high" as const,
  };
  if (spec.replaces) {
    const old = model.elements[spec.replaces];
    if (old?.kind !== "determination" || old.determination.subject.id !== opening.id || old.determination.key !== OPENING_REVIEW_KEY || spec.disposition !== "accepted") {
      throw new Error("To replace a review, choose an earlier review of this opening and record the new acceptance.");
    }
    return { type: "supersede_determination", determinationId: spec.replaces, newDeterminationId: id, ...fields };
  }
  return {
    type: "record_determination", determinationId: id, subject: { kind: "element", id: opening.id },
    key: OPENING_REVIEW_KEY, ...fields, status: spec.disposition === "accepted" ? "recorded" : "draft",
  };
}

function readOptionalParty(inputs: readonly InputRef[], key: string): { readonly ok: true; readonly value: string | null } | { readonly ok: false } {
  const hits = inputs.filter((i) => i.key === key);
  if (hits.length === 0) return { ok: true, value: null };
  if (hits.length > 1) return { ok: false };
  const raw = hits[0]?.value;
  if (typeof raw !== "string" || !raw.trim()) return { ok: false };
  return { ok: true, value: raw.trim() };
}

function singleFiniteNumber(inputs: readonly InputRef[], key: string, positive: boolean): { readonly ok: true; readonly value: number | null } | { readonly ok: false } {
  const hits = inputs.filter((i) => i.key === key);
  if (hits.length === 0) return { ok: true, value: null };
  if (hits.length > 1) return { ok: false };
  const raw = hits[0]?.value;
  if (typeof raw !== "number" || !Number.isFinite(raw) || (positive && !(raw > 0))) return { ok: false };
  return { ok: true, value: raw };
}

function readInterfaceRequest(inputs: readonly InputRef[]): { readonly ok: true; readonly value: ReviewedOpeningInterfaceRequest | null } | { readonly ok: false } {
  const ifaceInputs = inputs.filter((i) => i.key.startsWith(IFACE_KEY_PREFIX));
  if (ifaceInputs.length === 0) return { ok: true, value: null };
  if (ifaceInputs.some((i) => !KNOWN_IFACE_KEYS.has(i.key))) return { ok: false };

  const eqHits = ifaceInputs.filter((i) => i.key === IFACE_EQUIPMENT);
  const runHits = ifaceInputs.filter((i) => i.key === IFACE_RUN);
  const passingHits = ifaceInputs.filter((i) => i.key === IFACE_PASSING);
  if (eqHits.length > 1 || runHits.length > 1) return { ok: false };
  const equipmentId = eqHits[0]?.elementId ?? null;
  const runId = runHits[0]?.elementId ?? null;
  if ((eqHits.length === 1 && !equipmentId) || (runHits.length === 1 && !runId)) return { ok: false };
  if (passingHits.some((i) => !i.elementId)) return { ok: false };
  const passingElementIds: string[] = [];
  const seen = new Set<string>();
  for (const pid of [
    ...(equipmentId ? [equipmentId] : []),
    ...(runId ? [runId] : []),
    ...passingHits.flatMap((i) => (i.elementId ? [i.elementId] : [])),
  ]) {
    if (!seen.has(pid)) {
      seen.add(pid);
      passingElementIds.push(pid);
    }
  }
  if (passingElementIds.length === 0) return { ok: false };

  const tol = singleFiniteNumber(ifaceInputs, IFACE_TOLERANCE, true);
  const width = singleFiniteNumber(ifaceInputs, IFACE_WIDTH, true);
  const height = singleFiniteNumber(ifaceInputs, IFACE_HEIGHT, true);
  const diameter = singleFiniteNumber(ifaceInputs, IFACE_DIAMETER, true);
  const cx = singleFiniteNumber(ifaceInputs, IFACE_CENTER_X, false);
  const cy = singleFiniteNumber(ifaceInputs, IFACE_CENTER_Y, false);
  const cz = singleFiniteNumber(ifaceInputs, IFACE_CENTER_Z, false);
  if (!tol.ok || tol.value === null || !width.ok || !height.ok || !diameter.ok || !cx.ok || !cy.ok || !cz.ok) {
    return { ok: false };
  }
  const hasDiameter = diameter.value !== null;
  const hasRect = width.value !== null || height.value !== null;
  if (hasDiameter && hasRect) return { ok: false };
  if (!hasDiameter && (width.value === null || height.value === null)) return { ok: false };

  let centerMm: OpeningInterfaceCenterMm | null = null;
  if (cx.value !== null || cy.value !== null || cz.value !== null) {
    if (cx.value === null || cy.value === null) return { ok: false };
    centerMm = cz.value !== null ? { x: cx.value, y: cy.value, z: cz.value } : { x: cx.value, y: cy.value };
  }

  return {
    ok: true,
    value: {
      equipmentId,
      runId,
      passingElementIds,
      centerMm,
      widthMm: width.value,
      heightMm: height.value,
      diameterMm: diameter.value,
      toleranceMm: tol.value,
    },
  };
}

/** Read the saved decision basis, not an unsaved preview or a guessed association to a replacement drawing. */
export function openingReviewSchedule(model: ModelState, activeDrawingIds?: readonly string[]): OpeningReviewSchedule {
  const reviews = elementsOfKind(model.elements, "determination").filter((record) => record.determination.key === OPENING_REVIEW_KEY);
  const recordedCounts = new Map<string, number>();
  const active = activeDrawingIds ? new Set(activeDrawingIds) : undefined;
  for (const { determination: d } of reviews) {
    const id = d.subject.id;
    if (id && d.status === "recorded") recordedCounts.set(id, (recordedCounts.get(id) ?? 0) + 1);
  }
  const accepted: ReviewedOpeningRow[] = [];
  const withheld: OpeningReviewSchedule["withheld"][number][] = [];
  for (const { id, determination: d } of reviews) {
    const openingId = d.subject.id ?? null;
    const hold = (reason: OpeningReviewSchedule["withheld"][number]["reason"]) => withheld.push({ reviewId: id, openingId, reason });
    if (d.status === "draft") { hold("pending"); continue; }
    if (d.status === "superseded") { hold("superseded"); continue; }
    if (openingId && (recordedCounts.get(openingId) ?? 0) > 1) { hold("conflicting"); continue; }
    if (!openingId || d.status !== "recorded" || d.value !== "accepted" || !d.reliance || d.reliance.truncated) { hold("unchecked"); continue; }
    const owner = d.inputs.find((i) => i.key === OWNER)?.value;
    const hostId = d.inputs.find((i) => i.key === WALL)?.elementId;
    const levelId = d.inputs.find((i) => i.key === LEVEL)?.elementId;
    const drawingId = d.inputs.find((i) => i.key === DRAWING)?.elementId;
    const sleeveOwner = readOptionalParty(d.inputs, SLEEVE_OWNER);
    const firestopOwner = readOptionalParty(d.inputs, FIRESTOP_OWNER);
    const iface = readInterfaceRequest(d.inputs);
    const ids = [...new Set([openingId, ...d.inputs.flatMap((i) => i.elementId ? [i.elementId] : [])])].sort();
    const pinned = new Set(d.reliance.facts.map(({ id: factId }) => String(factId)));
    if (typeof owner !== "string" || !owner.trim() || !hostId || !levelId
      || !sleeveOwner.ok || !firestopOwner.ok || !iface.ok
      || ids.some((key) => !pinned.has(key) || !model.elements[key])
      || (drawingId && !active)) { hold("unchecked"); continue; }
    const opening = model.elements[openingId];
    const host = model.elements[hostId];
    const level = model.elements[levelId];
    const passingRemoved = iface.value?.passingElementIds.some((pid) => {
      const el = model.elements[pid];
      return !el || removed(el);
    }) ?? false;
    if (opening?.kind !== "opening" || removed(opening) || opening.hostId !== hostId || host?.kind !== "wall" || removed(host)
      || elementLevel(model.elements, host)?.id !== levelId || level?.kind !== "level" || (drawingId && !active?.has(drawingId))
      || passingRemoved
      || validityOf(model.elements, d.reliance).state !== "holds") { hold("stale"); continue; }
    accepted.push({
      reviewId: id,
      openingId,
      hostId,
      levelId,
      mark: opening.mark,
      widthMm: opening.width,
      heightMm: opening.height,
      centerMm: opening.position,
      owner,
      sleeveOwner: sleeveOwner.value,
      firestopOwner: firestopOwner.value,
      interfaceRequest: iface.value,
      decidedBy: d.decidedBy,
      inputIds: ids,
      reviewedRevision: d.reliance.revision,
    });
  }
  const byReview = (a: { reviewId: string }, b: { reviewId: string }) => a.reviewId < b.reviewId ? -1 : a.reviewId > b.reviewId ? 1 : 0;
  return { modelRevision: model.revision, accepted: accepted.sort(byReview), withheld: withheld.sort(byReview) };
}
