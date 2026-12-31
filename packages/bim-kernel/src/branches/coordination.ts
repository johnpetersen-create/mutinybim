// SPDX-License-Identifier: Apache-2.0
/**
 * Model-level cross-branch coordination primitives (#2793).
 *
 * Stored outside individual branch revisions so independent branches can share:
 * - scoped assignments / claims (who is working on what, including paused work),
 * - explicit and deterministically inferred dependencies & assumptions,
 * - structured change notices with previous/new values and durable catch-up cursors,
 * - source-cited question resolution proposals that require human confirmation.
 *
 * Pure and domain-neutral: no trade names, no I/O, no inference.
 */
import { z } from "zod";
import { parseAgentSubject } from "../authorship/author";
import { canonicalJson } from "../canonical";
import { filterPrivateNotesFor } from "../graph/record-bedrock";
import { hostedIds } from "../qto/hosted";
import { elementLevel } from "../surfaces/faces";
import {
  COORDINATION_PERMISSION_MODES,
  type BimElement,
  type Connection,
  type CoordinationPolicy,
  type ModelState,
} from "../types";

export const coordinationPolicySchema: z.ZodType<CoordinationPolicy> = z.object({
  assignments: z.enum(COORDINATION_PERMISSION_MODES),
  dependencies: z.enum(COORDINATION_PERMISSION_MODES),
  questionProposals: z.enum(COORDINATION_PERMISSION_MODES),
  allowInferredNotices: z.boolean(),
}).strict();

export const COORDINATION_POLICY_ON_MAIN_ONLY = "Coordination permissions belong to Main. Switch to Main to change them.";
export const COORDINATION_POLICY_MANAGER_ONLY = "Only a model manager can change coordination permissions.";

/** Stable ownership identity: keyed by accountId + agentLabel (never mutable displayName). */
export interface CoordinationOwner {
  readonly accountId: string;
  readonly agentLabel?: string;
  readonly displayName?: string;
}

export function ownerFromActorId(actorId: string, displayName?: string): CoordinationOwner {
  const parsed = parseAgentSubject(actorId);
  if (parsed) {
    return {
      accountId: parsed.personSubject,
      agentLabel: parsed.runId,
      ...(displayName && displayName.trim().length > 0 ? { displayName: displayName.trim() } : {}),
    };
  }
  if (actorId.startsWith("agent:")) {
    const rest = actorId.slice("agent:".length).trim() || "agent";
    return {
      accountId: actorId,
      agentLabel: rest,
      ...(displayName && displayName.trim().length > 0 ? { displayName: displayName.trim() } : {}),
    };
  }
  return {
    accountId: actorId,
    ...(displayName && displayName.trim().length > 0 ? { displayName: displayName.trim() } : {}),
  };
}

/** Stable key that survives display-name renames while keeping a human distinct from named agents. */
export function coordinationOwnerKey(owner: Pick<CoordinationOwner, "accountId" | "agentLabel">): string {
  return owner.agentLabel ? `${owner.accountId}::agent:${owner.agentLabel}` : owner.accountId;
}

export function isAgentOwner(owner: Pick<CoordinationOwner, "accountId" | "agentLabel">): boolean {
  return Boolean(owner.agentLabel) || owner.accountId.startsWith("agent:");
}

export function coordinationOwnerLabel(owner: CoordinationOwner): string {
  const base = owner.displayName || owner.accountId;
  return owner.agentLabel ? `${base} (${owner.agentLabel})` : base;
}

export interface CoordinationScope {
  readonly disciplines?: readonly string[];
  readonly levelIds?: readonly string[];
  readonly spaceIds?: readonly string[];
  readonly elementIds?: readonly string[];
  readonly zoneTags?: readonly string[];
}

export type CoordinationAssignmentStatus = "active" | "paused" | "completed" | "released";
export const COORDINATION_ASSIGNMENT_STATUSES = ["active", "paused", "completed", "released"] as const;

export type CoordinationAssignmentRole = "lead" | "contributor" | "alternative";
export const COORDINATION_ASSIGNMENT_ROLES = ["lead", "contributor", "alternative"] as const;

export interface CoordinationAssignment {
  readonly id: string;
  readonly seq: number;
  readonly branchId: string;
  readonly branchName: string;
  readonly owner: CoordinationOwner;
  readonly status: CoordinationAssignmentStatus;
  readonly role: CoordinationAssignmentRole;
  readonly summary: string;
  readonly scope: CoordinationScope;
  readonly claimedAt: string;
  readonly updatedAt: string;
}

export interface CoordinationOverlap {
  readonly existingAssignmentId: string;
  readonly existingBranchId: string;
  readonly existingBranchName: string;
  readonly existingOwner: CoordinationOwner;
  readonly existingRole: CoordinationAssignmentRole;
  readonly existingSummary: string;
  readonly overlapping: CoordinationScope;
  readonly reason: string;
}

export type CoordinationDependencySource = "declared" | "automatic";
export type CoordinationDependencyStatus = "active" | "stale" | "resolved";

export interface CoordinationDependencyTarget {
  readonly elementId: string;
  readonly fields?: readonly string[];
  readonly sourceBranchId?: string;
}

export interface CoordinationDifference {
  readonly sourceBranchId: string;
  readonly sourceBranchName: string;
  readonly changes: readonly CoordinationFieldChange[];
}

export interface CoordinationDependency {
  readonly id: string;
  readonly seq: number;
  readonly branchId: string;
  readonly branchName: string;
  readonly owner: CoordinationOwner;
  readonly assignmentId?: string;
  readonly source: CoordinationDependencySource;
  readonly target: CoordinationDependencyTarget;
  readonly dependentElementIds?: readonly string[];
  readonly assumption: string;
  readonly baseline?: Readonly<Record<string, unknown>>;
  readonly status: CoordinationDependencyStatus;
  /** Read-time evidence only. A missed notice does not imply that the assumption holds. */
  readonly differences?: readonly CoordinationDifference[];
  readonly unchecked?: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CoordinationFieldChange {
  readonly field: string;
  readonly previous: unknown;
  readonly current: unknown;
}

export type CoordinationNoticeKind =
  | "dependency_changed"
  | "inferred_impact"
  | "assignment_overlap"
  | "question_proposed"
  | "question_decided";

export interface CoordinationNotice {
  readonly id: string;
  readonly seq: number;
  readonly createdAt: string;
  readonly kind: CoordinationNoticeKind;
  readonly sourceBranchId: string;
  readonly sourceBranchName: string;
  readonly sourceRevision?: number;
  readonly targetBranchId?: string;
  readonly targetAssignmentId?: string;
  readonly targetDependencyId?: string;
  readonly elementId?: string;
  readonly elementMark?: string;
  readonly elementKind?: string;
  readonly changes?: readonly CoordinationFieldChange[];
  readonly summary: string;
  readonly assumption?: string;
  readonly inferred?: boolean;
  readonly reason?: string;
  readonly questionProposalId?: string;
}

export type CoordinationSourceKind = "document" | "correspondence" | "transcript" | "specification" | "other";
export const COORDINATION_SOURCE_KINDS = ["document", "correspondence", "transcript", "specification", "other"] as const;

export interface CoordinationSourceCitation {
  readonly kind: CoordinationSourceKind;
  readonly title: string;
  readonly reference: string;
  readonly excerpt?: string;
  /** True when the cited source comes from restricted/internal material that requires restricted-source read access. */
  readonly restricted?: boolean;
}

export type CoordinationQuestionProposalStatus = "pending_confirmation" | "confirmed" | "rejected";

export interface CoordinationQuestionProposal {
  readonly id: string;
  readonly seq: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly questionId: string;
  readonly questionNumber?: string;
  readonly questionBranchId?: string;
  readonly sourceBranchId: string;
  readonly sourceBranchName: string;
  readonly proposedBy: CoordinationOwner;
  readonly proposedAnswer: string;
  readonly sources: readonly CoordinationSourceCitation[];
  readonly status: CoordinationQuestionProposalStatus;
  readonly confirmedBy?: {
    readonly accountId: string;
    readonly displayName?: string;
    readonly at: string;
    readonly note?: string;
  };
}

export interface CoordinationCursor {
  readonly principalKey: string;
  readonly branchId: string;
  readonly lastSeenSeq: number;
  readonly updatedAt: string;
}

export interface ModelCoordinationRecord {
  readonly version: 1;
  readonly nextSeq: number;
  readonly assignments: readonly CoordinationAssignment[];
  readonly dependencies: readonly CoordinationDependency[];
  readonly notices: readonly CoordinationNotice[];
  readonly proposals: readonly CoordinationQuestionProposal[];
  readonly cursors: readonly CoordinationCursor[];
}

export function emptyCoordinationRecord(): ModelCoordinationRecord {
  return {
    version: 1,
    nextSeq: 1,
    assignments: [],
    dependencies: [],
    notices: [],
    proposals: [],
    cursors: [],
  };
}

export const MAX_COORDINATION_ASSIGNMENTS = 500;
export const MAX_COORDINATION_DEPENDENCIES = 2000;
export const MAX_COORDINATION_NOTICES = 2000;
export const MAX_COORDINATION_PROPOSALS = 500;
export const MAX_COORDINATION_SCOPE_ITEMS = 200;
export const MAX_COORDINATION_SOURCES = 10;

const shortToken = z.string().trim().min(1).max(120);

export const coordinationScopeSchema: z.ZodType<CoordinationScope> = z.object({
  disciplines: z.array(shortToken).max(32).optional(),
  levelIds: z.array(shortToken).max(64).optional(),
  spaceIds: z.array(shortToken).max(MAX_COORDINATION_SCOPE_ITEMS).optional(),
  elementIds: z.array(z.string().trim().min(1).max(200)).max(MAX_COORDINATION_SCOPE_ITEMS).optional(),
  zoneTags: z.array(shortToken).max(64).optional(),
}).strict();

export const coordinationSourceCitationSchema: z.ZodType<CoordinationSourceCitation> = z.object({
  kind: z.enum(COORDINATION_SOURCE_KINDS),
  title: z.string().trim().min(1).max(200),
  reference: z.string().trim().min(1).max(400),
  excerpt: z.string().trim().min(1).max(600).optional(),
  restricted: z.boolean().optional(),
}).strict();

function normalizeTokens(items: readonly string[] | undefined): string[] {
  if (!items || items.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const t = raw.trim();
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

export function normalizeCoordinationScope(scope: CoordinationScope): CoordinationScope {
  const disciplines = normalizeTokens(scope.disciplines);
  const levelIds = normalizeTokens(scope.levelIds);
  const spaceIds = normalizeTokens(scope.spaceIds);
  const elementIds = normalizeTokens(scope.elementIds);
  const zoneTags = normalizeTokens(scope.zoneTags);
  return {
    ...(disciplines.length > 0 ? { disciplines } : {}),
    ...(levelIds.length > 0 ? { levelIds } : {}),
    ...(spaceIds.length > 0 ? { spaceIds } : {}),
    ...(elementIds.length > 0 ? { elementIds } : {}),
    ...(zoneTags.length > 0 ? { zoneTags } : {}),
  };
}

export function isScopeEmpty(scope: CoordinationScope): boolean {
  return (
    (!scope.disciplines || scope.disciplines.length === 0) &&
    (!scope.levelIds || scope.levelIds.length === 0) &&
    (!scope.spaceIds || scope.spaceIds.length === 0) &&
    (!scope.elementIds || scope.elementIds.length === 0) &&
    (!scope.zoneTags || scope.zoneTags.length === 0)
  );
}

function intersectCI(a: readonly string[] | undefined, b: readonly string[] | undefined): string[] {
  if (!a?.length || !b?.length) return [];
  const bSet = new Set(b.map((s) => s.toLowerCase()));
  return a.filter((item) => bSet.has(item.toLowerCase()));
}

/**
 * Deterministic scope overlap check.
 *
 * - Shared element IDs always overlap.
 * - Distinct zone tags (e.g. "interior" vs "exterior") cleanly partition a shared discipline/level without overlap.
 * - Distinct disciplines on a shared level do NOT overlap unless they explicitly share element IDs.
 * - Distinct spaces on a shared level do NOT overlap unless they share element IDs.
 */
export function scopesOverlap(a: CoordinationScope, b: CoordinationScope): { readonly overlaps: boolean; readonly overlapping: CoordinationScope; readonly reason: string } {
  const sharedElements = intersectCI(a.elementIds, b.elementIds);
  const sharedDisciplines = intersectCI(a.disciplines, b.disciplines);
  const sharedLevels = intersectCI(a.levelIds, b.levelIds);
  const sharedSpaces = intersectCI(a.spaceIds, b.spaceIds);
  const sharedZones = intersectCI(a.zoneTags, b.zoneTags);

  const overlapping: CoordinationScope = {
    ...(sharedDisciplines.length > 0 ? { disciplines: sharedDisciplines } : {}),
    ...(sharedLevels.length > 0 ? { levelIds: sharedLevels } : {}),
    ...(sharedSpaces.length > 0 ? { spaceIds: sharedSpaces } : {}),
    ...(sharedElements.length > 0 ? { elementIds: sharedElements } : {}),
    ...(sharedZones.length > 0 ? { zoneTags: sharedZones } : {}),
  };

  if (sharedElements.length > 0) {
    return {
      overlaps: true,
      overlapping,
      reason: `Shared element scope (${sharedElements.slice(0, 5).join(", ")}${sharedElements.length > 5 ? ", ..." : ""}).`,
    };
  }

  const bothHaveZones = Boolean(a.zoneTags?.length && b.zoneTags?.length);
  if (bothHaveZones && sharedZones.length === 0) {
    return { overlaps: false, overlapping: {}, reason: "" };
  }

  const bothHaveDisciplines = Boolean(a.disciplines?.length && b.disciplines?.length);
  if (bothHaveDisciplines && sharedDisciplines.length === 0) {
    return { overlaps: false, overlapping: {}, reason: "" };
  }

  const bothHaveSpaces = Boolean(a.spaceIds?.length && b.spaceIds?.length);
  if (bothHaveSpaces && sharedSpaces.length === 0) {
    return { overlaps: false, overlapping: {}, reason: "" };
  }

  const bothHaveLevels = Boolean(a.levelIds?.length && b.levelIds?.length);
  if (bothHaveLevels && sharedLevels.length === 0) {
    return { overlaps: false, overlapping: {}, reason: "" };
  }

  if (sharedSpaces.length > 0) {
    return { overlaps: true, overlapping, reason: `Overlapping space scope (${sharedSpaces.slice(0, 4).join(", ")}).` };
  }

  if (sharedLevels.length > 0 && (sharedDisciplines.length > 0 || !bothHaveDisciplines)) {
    const detail = sharedDisciplines.length > 0 ? `${sharedDisciplines.join(", ")} on ${sharedLevels.join(", ")}` : sharedLevels.join(", ");
    return { overlaps: true, overlapping, reason: `Overlapping level/scope responsibility (${detail}).` };
  }

  if (sharedDisciplines.length > 0 && !bothHaveLevels && !bothHaveSpaces) {
    const detail = sharedZones.length > 0 ? `${sharedDisciplines.join(", ")} (${sharedZones.join(", ")})` : sharedDisciplines.join(", ");
    return { overlaps: true, overlapping, reason: `Overlapping discipline scope (${detail}).` };
  }

  if (sharedZones.length > 0 && !bothHaveDisciplines && !bothHaveLevels && !bothHaveSpaces) {
    return { overlaps: true, overlapping, reason: `Overlapping zone scope (${sharedZones.join(", ")}).` };
  }

  return { overlaps: false, overlapping: {}, reason: "" };
}

export function isAssignmentOpen(status: CoordinationAssignmentStatus): boolean {
  return status === "active" || status === "paused";
}

/**
 * Finds open assignments overlapping `candidateScope`, ordered earliest claim first (`seq` ascending).
 */
export function findOverlappingAssignments(
  candidateScope: CoordinationScope,
  assignments: readonly CoordinationAssignment[],
  options: { readonly excludeAssignmentId?: string; readonly excludeBranchId?: string } = {},
): readonly CoordinationOverlap[] {
  const out: CoordinationOverlap[] = [];
  const sorted = [...assignments].sort((a, b) => a.seq - b.seq);
  for (const existing of sorted) {
    if (!isAssignmentOpen(existing.status)) continue;
    if (options.excludeAssignmentId && existing.id === options.excludeAssignmentId) continue;
    if (options.excludeBranchId && existing.branchId === options.excludeBranchId) continue;
    const hit = scopesOverlap(candidateScope, existing.scope);
    if (!hit.overlaps) continue;
    out.push({
      existingAssignmentId: existing.id,
      existingBranchId: existing.branchId,
      existingBranchName: existing.branchName,
      existingOwner: existing.owner,
      existingRole: existing.role,
      existingSummary: existing.summary,
      overlapping: hit.overlapping,
      reason: hit.reason,
    });
  }
  return out;
}

const TRACKED_SCALAR_FIELDS = ["mark", "name", "typeName", "typeId", "levelId", "discipline", "offsetMm", "rotationDeg", "elevationMm", "heightMm", "thicknessMm"] as const;

function propOf(obj: unknown, key: string): unknown {
  return obj && typeof obj === "object" ? Reflect.get(obj, key) : undefined;
}

function asPlainObject(val: unknown): Readonly<Record<string, unknown>> | undefined {
  if (!val || typeof val !== "object" || Array.isArray(val)) return undefined;
  return val as Readonly<Record<string, unknown>>;
}

/** Reads a tracked field from an element (`values.<key>`, `parameters.<key>`, `position`, `host`, `size`, or scalar property). */
export function readTrackedElementField(el: BimElement | undefined, field: string): unknown {
  if (!el) return undefined;
  if (field.startsWith("values.")) {
    const key = field.slice("values.".length);
    return propOf(propOf(el, "values"), key);
  }
  if (field.startsWith("parameters.")) {
    const key = field.slice("parameters.".length);
    return propOf(propOf(el, "parameters"), key);
  }
  const direct = propOf(el, field);
  if (direct !== undefined) return direct;
  const values = asPlainObject(propOf(el, "values"));
  if (values && field in values) return values[field];
  return undefined;
}

/** Captures a baseline snapshot of requested fields (or standard tracked fields) from an element. */
export function captureElementBaseline(el: BimElement | undefined, fields?: readonly string[]): Readonly<Record<string, unknown>> {
  if (!el) return {};
  el = filterPrivateNotesFor(el);
  const out: Record<string, unknown> = {};
  if (fields && fields.length > 0) {
    for (const field of fields) {
      const v = readTrackedElementField(el, field);
      if (v !== undefined) out[field] = v;
    }
    return out;
  }
  for (const key of TRACKED_SCALAR_FIELDS) {
    const v = propOf(el, key);
    if (v !== undefined) out[key] = v;
  }
  for (const structured of ["position", "host", "size"] as const) {
    const v = propOf(el, structured);
    if (v !== undefined) out[structured] = v;
  }
  const values = asPlainObject(propOf(el, "values"));
  if (values) {
    for (const [k, v] of Object.entries(values)) {
      if (v !== undefined) out[`values.${k}`] = v;
    }
  }
  return out;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return canonicalJson(a) === canonicalJson(b);
}

/** Computes field-level diffs between `before` and `after` elements (or deletion/creation). */
export function diffElementFields(
  before: BimElement | undefined,
  after: BimElement | undefined,
  watchedFields?: readonly string[],
): readonly CoordinationFieldChange[] {
  if (!before && !after) return [];
  if (before && !after) {
    return [{ field: "existence", previous: "present", current: "removed" }];
  }
  if (!before && after) {
    return [{ field: "existence", previous: "absent", current: "created" }];
  }
  return compareCoordinationBaseline(captureElementBaseline(before, watchedFields), after, watchedFields);
}

/** Compare the accepted values with one source head, independently of the event history. */
export function compareCoordinationBaseline(
  beforeSnap: Readonly<Record<string, unknown>>,
  after: BimElement | undefined,
  watchedFields?: readonly string[],
): readonly CoordinationFieldChange[] {
  if (!after) return [{ field: "existence", previous: "present", current: "removed" }];
  const changes: CoordinationFieldChange[] = [];
  const afterSnap = captureElementBaseline(after, watchedFields);
  const allKeys = new Set(watchedFields?.length ? watchedFields : [...Object.keys(beforeSnap), ...Object.keys(afterSnap)]);
  for (const key of allKeys) {
    const prev = beforeSnap[key];
    const curr = afterSnap[key];
    if (!valuesEqual(prev, curr)) changes.push({ field: key, previous: prev ?? null, current: curr ?? null });
  }
  return changes;
}

function elementMarkOf(el: BimElement | undefined): string | undefined {
  if (!el) return undefined;
  const mark = propOf(el, "mark");
  if (typeof mark === "string" && mark.trim()) return mark.trim();
  const name = propOf(el, "name");
  if (typeof name === "string" && name.trim()) return name.trim();
  return undefined;
}

function elementDisciplineOf(el: BimElement | undefined): string | undefined {
  if (!el) return undefined;
  const disc = propOf(el, "discipline");
  if (typeof disc === "string" && disc.trim()) return disc.trim();
  if (el.partition?.discipline) return el.partition.discipline;
  return undefined;
}

function elementLevelIdOf(elements: Readonly<Record<string, BimElement>>, el: BimElement | undefined): string | undefined {
  if (!el) return undefined;
  const resolved = elementLevel(elements, el);
  if (resolved) return resolved.id;
  const levelId = propOf(el, "levelId");
  if (typeof levelId === "string" && levelId.trim()) return levelId.trim();
  if (el.partition?.level) return el.partition.level;
  return undefined;
}

function elementSpaceIdOf(el: BimElement | undefined): string | undefined {
  if (!el) return undefined;
  const spaceId = propOf(el, "spaceId");
  if (typeof spaceId === "string" && spaceId.trim()) return spaceId.trim();
  const spaceHint = propOf(propOf(el, "planned"), "spaceHint");
  if (typeof spaceHint === "string" && spaceHint.trim()) return spaceHint.trim();
  return undefined;
}

function hostElementIdOf(el: BimElement | undefined): string | undefined {
  if (!el) return undefined;
  const host = propOf(el, "host");
  if (host && typeof host === "object") {
    for (const k of ["elementId", "wallId", "slabId", "beamId"] as const) {
      const v = propOf(host, k);
      if (typeof v === "string" && v) return v;
    }
  }
  const hostId = propOf(el, "hostId");
  if (typeof hostId === "string" && hostId) return hostId;
  return undefined;
}

function formatChangeBrief(changes: readonly CoordinationFieldChange[]): string {
  return changes
    .slice(0, 3)
    .map((c) => {
      const name = c.field.startsWith("values.") ? c.field.slice("values.".length) : c.field;
      const fmt = (v: unknown) => (v === null || v === undefined ? "unset" : typeof v === "object" ? JSON.stringify(v) : String(v));
      return `${name}: ${fmt(c.previous)} -> ${fmt(c.current)}`;
    })
    .join("; ");
}

/** Deterministic connected and hosted neighbor lookup, bounded to the changed element IDs. */
function buildNeighborMap(
  changedIds: ReadonlySet<string>,
  beforeElements: Readonly<Record<string, BimElement | null | undefined>>,
  afterModel: ModelState,
  extraConnections: readonly Connection[],
): Map<string, Set<{ readonly neighborId: string; readonly relation: string }>> {
  const map = new Map<string, Set<{ readonly neighborId: string; readonly relation: string }>>();
  const add = (id: string, neighborId: string, relation: string) => {
    if (!neighborId || neighborId === id) return;
    let set = map.get(id);
    if (!set) {
      set = new Set();
      map.set(id, set);
    }
    set.add({ neighborId, relation });
  };
  const scanConnections = (conns: readonly Connection[]) => {
    for (const c of conns) {
      const a = c.a.elementId;
      const b = c.b.elementId;
      if (changedIds.has(a)) add(a, b, "connected element");
      if (changedIds.has(b)) add(b, a, "connected element");
    }
  };
  scanConnections(afterModel.connections);
  scanConnections(extraConnections);

  for (const id of changedIds) {
    const afterHost = hostElementIdOf(afterModel.elements[id]);
    if (afterHost) add(id, afterHost, "supporting host element");
    const beforeHost = hostElementIdOf(beforeElements[id] ?? undefined);
    if (beforeHost) add(id, beforeHost, "supporting host element");
    for (const childId of hostedIds(afterModel.elements, id)) {
      add(id, childId, "hosted element");
    }
  }
  return map;
}

export interface DetectCoordinationImpactsInput {
  readonly record: ModelCoordinationRecord;
  readonly sourceBranchId: string;
  readonly sourceBranchName: string;
  readonly sourceRevision?: number;
  /** Full before-model (e.g. during preview) OR per-element before map from a Changeset. */
  readonly beforeModel?: ModelState;
  readonly beforeElements?: Readonly<Record<string, BimElement | null>>;
  readonly removedConnections?: readonly Connection[];
  readonly afterModel: ModelState;
  readonly changedIds: readonly string[];
  readonly removedIds: readonly string[];
  readonly allowInferred: boolean;
  readonly now: string;
}

export interface DetectedImpactResult {
  readonly notices: readonly Omit<CoordinationNotice, "id" | "seq">[];
  readonly staleDependencyIds: readonly string[];
}

/**
 * Deterministically evaluates how a set of element edits/removals impacts:
 * 1. Explicit `CoordinationDependency` records on other branches, and
 * 2. Deterministically inferred relationships (connected/hosted elements and
 *    cross-discipline scope overlap on the same element/space/level) when
 *    `allowInferred` is enabled.
 *
 * Unrelated branches/assignments receive zero notices.
 */
export function detectCoordinationImpacts(input: DetectCoordinationImpactsInput): DetectedImpactResult {
  const touched = [...new Set([...input.changedIds, ...input.removedIds])];
  if (touched.length === 0) return { notices: [], staleDependencyIds: [] };

  const beforeOf = (id: string): BimElement | undefined => {
    if (input.beforeElements && id in input.beforeElements) return input.beforeElements[id] ?? undefined;
    return input.beforeModel?.elements[id];
  };

  const touchedSet = new Set(touched);
  const notices: Omit<CoordinationNotice, "id" | "seq">[] = [];
  const staleDependencyIds: string[] = [];

  // Index active dependencies by target elementId for O(1) lookup per touched element.
  const depsByTarget = new Map<string, CoordinationDependency[]>();
  for (const dep of input.record.dependencies) {
    if (dep.status === "resolved") continue;
    if (dep.branchId === input.sourceBranchId) continue;
    if (dep.target.sourceBranchId && dep.target.sourceBranchId !== input.sourceBranchId) continue;
    const list = depsByTarget.get(dep.target.elementId) ?? [];
    list.push(dep);
    depsByTarget.set(dep.target.elementId, list);
  }

  // Track (targetBranchId, elementId) pairs that already got an explicit notice so inferred notices never duplicate them.
  const explicitlyNotified = new Set<string>();

  for (const elId of touched) {
    const before = beforeOf(elId);
    const after = input.afterModel.elements[elId];
    const mark = elementMarkOf(after) ?? elementMarkOf(before);
    const kind = after?.kind ?? before?.kind;
    const label = mark ? `${mark} (${elId})` : elId;

    const deps = depsByTarget.get(elId);
    if (deps) {
      for (const dep of deps) {
        const changes = diffElementFields(before, after, dep.target.fields);
        if (changes.length === 0) continue;
        staleDependencyIds.push(dep.id);
        explicitlyNotified.add(`${dep.branchId}::${elId}`);
        notices.push({
          createdAt: input.now,
          kind: "dependency_changed",
          sourceBranchId: input.sourceBranchId,
          sourceBranchName: input.sourceBranchName,
          ...(input.sourceRevision !== undefined ? { sourceRevision: input.sourceRevision } : {}),
          targetBranchId: dep.branchId,
          ...(dep.assignmentId ? { targetAssignmentId: dep.assignmentId } : {}),
          targetDependencyId: dep.id,
          elementId: elId,
          ...(mark ? { elementMark: mark } : {}),
          ...(kind ? { elementKind: kind } : {}),
          changes,
          assumption: dep.assumption,
          inferred: false,
          reason: "Recorded dependency changed.",
          summary: `${label} changed (${formatChangeBrief(changes)}) on ${input.sourceBranchName}. Assumption: ${dep.assumption}`,
        });
      }
    }
  }

  if (!input.allowInferred) {
    return { notices, staleDependencyIds };
  }

  const openAssignments = input.record.assignments.filter((a) => isAssignmentOpen(a.status) && a.branchId !== input.sourceBranchId);
  if (openAssignments.length === 0) {
    return { notices, staleDependencyIds };
  }

  const beforeMap: Record<string, BimElement | null | undefined> = {};
  for (const id of touched) beforeMap[id] = beforeOf(id);
  const extraConnections = [...(input.beforeModel?.connections ?? []), ...(input.removedConnections ?? [])];
  const neighborMap = buildNeighborMap(touchedSet, beforeMap, input.afterModel, extraConnections);

  for (const elId of touched) {
    const before = beforeOf(elId);
    const after = input.afterModel.elements[elId];
    const changes = diffElementFields(before, after);
    if (changes.length === 0) continue;

    const mark = elementMarkOf(after) ?? elementMarkOf(before);
    const kind = after?.kind ?? before?.kind;
    const label = mark ? `${mark} (${elId})` : elId;
    const elLevel = elementLevelIdOf(input.afterModel.elements, after ?? before);
    const elSpace = elementSpaceIdOf(after) ?? elementSpaceIdOf(before);
    const elDiscipline = (elementDisciplineOf(after) ?? elementDisciplineOf(before))?.toLowerCase();
    const neighbors = neighborMap.get(elId);

    for (const assignment of openAssignments) {
      const dedupeKey = `${assignment.branchId}::${elId}`;
      if (explicitlyNotified.has(dedupeKey)) continue;

      let reason: string | null = null;
      const scopeElements = new Set((assignment.scope.elementIds ?? []).map((s) => s.toLowerCase()));
      const scopeLevels = new Set((assignment.scope.levelIds ?? []).map((s) => s.toLowerCase()));
      const scopeSpaces = new Set((assignment.scope.spaceIds ?? []).map((s) => s.toLowerCase()));
      const scopeDisciplines = new Set((assignment.scope.disciplines ?? []).map((s) => s.toLowerCase()));

      if (scopeElements.has(elId.toLowerCase())) {
        reason = "Modified element is inside this assignment's element scope.";
      } else if (neighbors && neighbors.size > 0) {
        for (const n of neighbors) {
          if (scopeElements.has(n.neighborId.toLowerCase())) {
            reason = `Connected/hosted relationship (${n.relation} ${n.neighborId}) is in this assignment's scope.`;
            break;
          }
          const neighborEl = input.afterModel.elements[n.neighborId] ?? beforeOf(n.neighborId);
          const nDisc = elementDisciplineOf(neighborEl)?.toLowerCase();
          if (nDisc && scopeDisciplines.has(nDisc)) {
            const nLevel = elementLevelIdOf(input.afterModel.elements, neighborEl);
            if (scopeLevels.size === 0 || (nLevel && scopeLevels.has(nLevel.toLowerCase()))) {
              reason = `Connected/hosted ${n.relation} (${n.neighborId}) belongs to discipline "${nDisc}" covered by this assignment.`;
              break;
            }
          }
        }
      }

      // Cross-discipline same-space or same-level impact on physical/value changes when a related assignment covers that space/level.
      if (!reason && (elSpace || elLevel)) {
        const hasSubstantiveChange = changes.some(
          (c) => c.field === "existence" || c.field === "position" || c.field === "host" || c.field === "size" || c.field.startsWith("values."),
        );
        if (hasSubstantiveChange) {
          const sameSpace = Boolean(elSpace && scopeSpaces.has(elSpace.toLowerCase()));
          const sameLevel = Boolean(elLevel && scopeLevels.has(elLevel.toLowerCase()));
          const crossDiscipline = Boolean(elDiscipline && scopeDisciplines.size > 0 && !scopeDisciplines.has(elDiscipline));
          if (sameSpace && crossDiscipline) {
            reason = `Cross-discipline change in shared space ${elSpace} may affect this assignment.`;
          } else if (sameLevel && crossDiscipline && scopeSpaces.size === 0 && scopeElements.size === 0) {
            reason = `Cross-discipline change on shared level ${elLevel} may affect this assignment.`;
          }
        }
      }

      if (!reason) continue;
      explicitlyNotified.add(dedupeKey);
      notices.push({
        createdAt: input.now,
        kind: "inferred_impact",
        sourceBranchId: input.sourceBranchId,
        sourceBranchName: input.sourceBranchName,
        ...(input.sourceRevision !== undefined ? { sourceRevision: input.sourceRevision } : {}),
        targetBranchId: assignment.branchId,
        targetAssignmentId: assignment.id,
        elementId: elId,
        ...(mark ? { elementMark: mark } : {}),
        ...(kind ? { elementKind: kind } : {}),
        changes,
        inferred: true,
        reason,
        summary: `${label} changed (${formatChangeBrief(changes)}) on ${input.sourceBranchName}. ${reason}`,
      });
    }
  }

  return { notices, staleDependencyIds };
}

export interface CoordinationViewerFilter {
  /** Branches this viewer is authorized to read (always includes `"main"` when the viewer can read the model). */
  readonly readableBranchIds: ReadonlySet<string>;
  /** Whether the viewer may see citations marked `restricted: true`. */
  readonly canReadRestrictedSources: boolean;
  /** Current branch of the viewer (used to select targeted notices and cursor). */
  readonly branchId?: string;
  /** Stable principal key for cursor lookup. */
  readonly principalKey?: string;
  readonly sinceSeq?: number;
  readonly unreadOnly?: boolean;
  readonly includeClosed?: boolean;
}

export interface FilteredCoordinationView {
  readonly cursorSeq: number;
  readonly latestSeq: number;
  readonly assignments: readonly CoordinationAssignment[];
  readonly dependencies: readonly CoordinationDependency[];
  readonly notices: readonly CoordinationNotice[];
  readonly proposals: readonly CoordinationQuestionProposal[];
  readonly decisions: readonly CoordinationQuestionProposal[];
}

/**
 * Shared privacy & access-control filter for all coordination reads.
 * Restricted branches and restricted source citations never leak to unauthorized viewers.
 */
export function filterCoordinationForViewer(
  record: ModelCoordinationRecord,
  viewer: CoordinationViewerFilter,
): FilteredCoordinationView {
  const canReadBranch = (branchId: string | undefined): boolean => !branchId || viewer.readableBranchIds.has(branchId);

  const cursor =
    viewer.principalKey && viewer.branchId
      ? record.cursors.find((c) => c.principalKey === viewer.principalKey && c.branchId === viewer.branchId)?.lastSeenSeq ?? 0
      : 0;
  const minSeq = viewer.sinceSeq !== undefined ? viewer.sinceSeq : viewer.unreadOnly ? cursor : 0;

  const assignments = record.assignments.filter((a) => {
    if (!canReadBranch(a.branchId)) return false;
    if (!viewer.includeClosed && !isAssignmentOpen(a.status)) return false;
    return true;
  });

  const dependencies = record.dependencies.filter((d) => {
    if (!canReadBranch(d.branchId)) return false;
    if (d.target.sourceBranchId && !canReadBranch(d.target.sourceBranchId)) return false;
    if (!viewer.includeClosed && d.status === "resolved") return false;
    return true;
  });

  const notices = record.notices.filter((n) => {
    if (n.seq <= minSeq) return false;
    if (!canReadBranch(n.sourceBranchId)) return false;
    if (n.targetBranchId && !canReadBranch(n.targetBranchId)) return false;
    // Scope targeted notices to the viewer's branch when a branchId filter is specified.
    if (viewer.branchId && n.targetBranchId && n.targetBranchId !== viewer.branchId) return false;
    return true;
  });

  const sanitizeProposal = (p: CoordinationQuestionProposal): CoordinationQuestionProposal | null => {
    if (!canReadBranch(p.sourceBranchId)) return null;
    if (p.questionBranchId && !canReadBranch(p.questionBranchId)) return null;
    const hasRestricted = p.sources.some((s) => s.restricted === true);
    if (hasRestricted && !viewer.canReadRestrictedSources) {
      // Never leak restricted source references or excerpts to unauthorized viewers.
      const publicSources = p.sources.filter((s) => s.restricted !== true);
      if (publicSources.length === 0) return null;
      return { ...p, sources: publicSources };
    }
    return p;
  };

  const visibleProposals: CoordinationQuestionProposal[] = [];
  for (const p of record.proposals) {
    const clean = sanitizeProposal(p);
    if (clean) visibleProposals.push(clean);
  }

  const proposals = visibleProposals.filter((p) => p.status === "pending_confirmation" || (viewer.includeClosed && p.status === "rejected"));
  const decisions = visibleProposals.filter((p) => p.status === "confirmed");

  const visibleSeqs = [
    ...assignments.map((a) => a.seq),
    ...dependencies.map((d) => d.seq),
    ...notices.map((n) => n.seq),
    ...visibleProposals.map((p) => p.seq),
  ];
  const latestSeq = visibleSeqs.length > 0 ? Math.max(...visibleSeqs) : 0;

  return {
    cursorSeq: cursor,
    latestSeq,
    assignments,
    dependencies,
    notices,
    proposals,
    decisions,
  };
}
