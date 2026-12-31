// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalJson } from "../canonical";
import { finish, guard, refuse, refuseMissing, type ExecuteResult } from "../command-core";
import { derivedId } from "../derived-id";
import { peerReads } from "../elements/feature";
import { ELEMENT_ID_MAX_LENGTH } from "../ids";
import { TrackedReader } from "../model";
import { GLOBAL_PARTITION } from "../partition";
import { draftElements, elementsOfKind } from "../store";
import { isRecord, type ReadResult } from "../stored-record";
import { asElementId, type BimElement, type ElementId, type ModelElementBase, type ModelState } from "../types";
import {
  validateReviewArrival,
  validateReviewAssignment,
  validateReviewResponse,
  type ReviewArrival,
  type ReviewAssignment,
  type ReviewAssignmentEvidence,
  type ReviewResponse,
} from "./review-assignment";

/**
 * Optional model-stored deliverable review assignments (`kind: "review_assignment"`,
 * `nature: "record"`, never drawn).
 *
 * Storing assignments in the model lets the editor and scripts share one named reviewer list
 * per deliverable with full undo/redo. Host delegation approvals are NEVER stored in the model:
 * a response carrying `delegationRef` still reads `"delegate-not-checked"` unless a trusted host
 * supplies its own approval verification at read time.
 */

/** Peers that read and store `review_assignment` records in the model. */
export const REVIEW_ASSIGNMENTS_FEATURE = "documents:review_assignments";
export const REVIEW_ASSIGNMENT_KIND = "review_assignment";
export const REVIEW_ASSIGNMENT_SCHEMA_VERSION = 1;

export interface ReviewAssignmentElement extends ModelElementBase {
  readonly kind: typeof REVIEW_ASSIGNMENT_KIND;
  readonly assignment: ReviewAssignment;
  /** Optional deliveries of file revisions for this assignment. */
  readonly arrivals?: readonly ReviewArrival[];
  /** Optional dated answers against arrivals of this assignment. Never carries host approval authority. */
  readonly responses?: readonly ReviewResponse[];
  /** Soft-delete flag so undo restores cleanly without reusing record ids. */
  readonly deleted?: boolean;
  readonly schemaVersion?: number;
}

/** Deterministic element id for a stored review assignment from its assignment id. */
export function reviewAssignmentRecordId(assignmentId: string): ElementId {
  return asElementId(derivedId(`ra:${assignmentId}`, ELEMENT_ID_MAX_LENGTH));
}

export interface StoredReviewAssignmentRecord {
  readonly recordId: ElementId;
  readonly assignment: ReviewAssignment;
  readonly arrivals: readonly ReviewArrival[];
  readonly responses: readonly ReviewResponse[];
}

/** Tolerant validator for a stored `review_assignment` record body. */
export function readReviewAssignmentElement(raw: unknown): ReadResult<{
  readonly assignment: ReviewAssignment;
  readonly arrivals: readonly ReviewArrival[];
  readonly responses: readonly ReviewResponse[];
}> {
  if (!isRecord(raw) || raw.kind !== REVIEW_ASSIGNMENT_KIND) {
    return { ok: false, reason: "a review assignment record must have kind review_assignment" };
  }
  const assignment = raw.assignment as ReviewAssignment | undefined;
  const arrivals = raw.arrivals === undefined ? [] : (Array.isArray(raw.arrivals) ? (raw.arrivals as readonly ReviewArrival[]) : null);
  const responses = raw.responses === undefined ? [] : (Array.isArray(raw.responses) ? (raw.responses as readonly ReviewResponse[]) : null);
  if (!assignment || !isRecord(assignment) || arrivals === null || responses === null) {
    return { ok: false, reason: "a review assignment record must carry an assignment and optional arrival/response lists" };
  }
  try {
    validateReviewAssignment(assignment);
    const arrivalIds = new Set<string>();
    for (const arrival of arrivals) {
      validateReviewArrival(arrival);
      if (arrival.assignmentId !== assignment.id) {
        return { ok: false, reason: `arrival ${arrival.id} belongs to a different assignment than ${assignment.id}` };
      }
      if (arrivalIds.has(arrival.id)) {
        return { ok: false, reason: `arrival id ${arrival.id} appears more than once on assignment ${assignment.id}` };
      }
      arrivalIds.add(arrival.id);
    }
    const responseIds = new Set<string>();
    for (const response of responses) {
      validateReviewResponse(response);
      if (response.assignmentId !== assignment.id || !arrivalIds.has(response.arrivalId)) {
        return { ok: false, reason: `answer ${response.id} must reference an arrival on assignment ${assignment.id}` };
      }
      if (responseIds.has(response.id)) {
        return { ok: false, reason: `answer id ${response.id} appears more than once on assignment ${assignment.id}` };
      }
      responseIds.add(response.id);
    }
    return { ok: true, value: { assignment, arrivals, responses } };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

export function isReviewAssignmentRecord(el: { readonly kind: string } | undefined): el is ReviewAssignmentElement {
  return el !== undefined && el.kind === REVIEW_ASSIGNMENT_KIND && readReviewAssignmentElement(el).ok;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** All live, readable review assignment records stored in `elements`, sorted deterministically by assignment id. */
export function storedReviewAssignmentsOf(
  elements: Readonly<Record<string, BimElement>>,
): readonly StoredReviewAssignmentRecord[] {
  const out: StoredReviewAssignmentRecord[] = [];
  for (const el of elementsOfKind(elements, REVIEW_ASSIGNMENT_KIND)) {
    if (el.deleted) continue;
    const read = readReviewAssignmentElement(el);
    if (!read.ok) continue;
    out.push({
      recordId: el.id,
      assignment: read.value.assignment,
      arrivals: read.value.arrivals,
      responses: read.value.responses,
    });
  }
  out.sort((a, b) => byText(a.assignment.id, b.assignment.id) || byText(a.recordId, b.recordId));
  return out;
}

/** Flatten all live stored review assignments into inputs ready for `buildReviewAssignments`. */
export function storedReviewAssignmentBundle(elements: Readonly<Record<string, BimElement>>): {
  readonly assignments: readonly ReviewAssignment[];
  readonly evidence: ReviewAssignmentEvidence;
} {
  const records = storedReviewAssignmentsOf(elements);
  const assignments: ReviewAssignment[] = [];
  const arrivals: ReviewArrival[] = [];
  const responses: ReviewResponse[] = [];
  for (const rec of records) {
    assignments.push(rec.assignment);
    arrivals.push(...rec.arrivals);
    responses.push(...rec.responses);
  }
  return { assignments, evidence: { arrivals, responses } };
}

// ── strict command schemas (never accept host approval claims) ──────────────

const text240 = z.string().min(1).max(240);

const scopeSchema = z.object({
  phase: text240,
  discipline: text240,
  deliverable: text240,
}).strict();

const personRefSchema = z.object({
  kind: z.string().min(1).max(60),
  provider: text240,
  subject: text240,
  displayName: text240.optional(),
}).strict().refine((v) => v.kind === "person", "Name a person. An agent or a group cannot stand in for one.");

const artifactSchema = z.object({
  sourceId: text240,
  revision: text240,
  digest: z.string().min(1).max(200),
}).strict();

const reviewAssignmentSchema = z.object({
  id: text240,
  scope: scopeSchema,
  reviewerOrganizationId: text240,
  reviewerRole: text240,
  reviewer: personRefSchema,
  assignedOn: z.string().min(1).max(32),
}).strict();

const reviewArrivalSchema = z.object({
  id: text240,
  assignmentId: text240,
  artifact: artifactSchema,
  arrivedOn: z.string().min(1).max(32),
}).strict();

const reviewResponseSchema = z.object({
  id: text240,
  assignmentId: text240,
  arrivalId: text240,
  responder: personRefSchema,
  decidedOn: z.string().min(1).max(32),
  choice: z.enum(["accepted", "changes-requested", "declined"]),
  delegationRef: text240.optional(),
}).strict();

export const reviewAssignmentCommandSchemas = [
  z.object({
    type: z.literal("set_review_assignment"),
    /** Optional explicit record id; defaults to deterministic `reviewAssignmentRecordId(assignment.id)`. */
    recordId: z.string().min(1).max(ELEMENT_ID_MAX_LENGTH).optional(),
    assignment: reviewAssignmentSchema,
    arrivals: z.array(reviewArrivalSchema).max(500).optional(),
    responses: z.array(reviewResponseSchema).max(1000).optional(),
  }).strict(),
  z.object({
    type: z.literal("remove_review_assignment"),
    /** Remove by `assignment.id` or by stored `recordId`. */
    assignmentId: text240.optional(),
    recordId: z.string().min(1).max(ELEMENT_ID_MAX_LENGTH).optional(),
  }).strict(),
] as const;

export type ReviewAssignmentCommand = z.infer<(typeof reviewAssignmentCommandSchemas)[number]>;

const TYPES: ReadonlySet<string> = new Set(reviewAssignmentCommandSchemas.map((s) => s.shape.type.value));

export function isReviewAssignmentCommand(command: { readonly type: string }): command is ReviewAssignmentCommand {
  return TYPES.has(command.type);
}

function olderPeerRefusal(): never {
  refuse(
    "invalid_value",
    "Review assignments can't be saved yet: the model server this model is open on is an older version that doesn't store review assignments. Try again once the server is updated. Nothing changed.",
  );
}

function validateBundle(assignment: ReviewAssignment, arrivals: readonly ReviewArrival[], responses: readonly ReviewResponse[]): void {
  try {
    validateReviewAssignment(assignment);
    const arrivalIds = new Set<string>();
    for (const arrival of arrivals) {
      validateReviewArrival(arrival);
      if (arrival.assignmentId !== assignment.id) {
        throw new Error(`Arrival ${arrival.id} must belong to assignment ${assignment.id}.`);
      }
      if (arrivalIds.has(arrival.id)) {
        throw new Error(`Use arrival id ${arrival.id} once.`);
      }
      arrivalIds.add(arrival.id);
    }
    const responseIds = new Set<string>();
    for (const response of responses) {
      validateReviewResponse(response);
      if (response.assignmentId !== assignment.id || !arrivalIds.has(response.arrivalId)) {
        throw new Error(`Answer ${response.id} must answer an arrival of assignment ${assignment.id}.`);
      }
      if (responseIds.has(response.id)) {
        throw new Error(`Use answer id ${response.id} once.`);
      }
      responseIds.add(response.id);
    }
  } catch (err) {
    refuse("invalid_value", err instanceof Error ? err.message : String(err));
  }
}

function findLiveByAssignmentId(elements: Readonly<Record<string, BimElement>>, assignmentId: string): ReviewAssignmentElement | undefined {
  for (const el of elementsOfKind(elements, REVIEW_ASSIGNMENT_KIND)) {
    if (!el.deleted && el.assignment.id === assignmentId) return el;
  }
  return undefined;
}

/** Execute `set_review_assignment` or `remove_review_assignment` through the shared kernel pipeline. */
export function executeReviewAssignmentCommand(model: ModelState, command: ReviewAssignmentCommand): ExecuteResult {
  return guard(() => {
    if (!peerReads(REVIEW_ASSIGNMENTS_FEATURE)) olderPeerRefusal();
    const reader = new TrackedReader(model);
    const working = draftElements(model.elements);
    if (command.type === "set_review_assignment") {
      const arrivals = command.arrivals ?? [];
      const responses = command.responses ?? [];
      validateBundle(command.assignment, arrivals, responses);
      const existingByAssignment = findLiveByAssignmentId(model.elements, command.assignment.id);
      const targetId = command.recordId
        ? asElementId(command.recordId)
        : (existingByAssignment?.id ?? reviewAssignmentRecordId(command.assignment.id));
      const prior = reader.find(targetId);
      if (prior && prior.kind !== REVIEW_ASSIGNMENT_KIND) {
        refuse("already_exists", `${targetId} is already used by a ${prior.kind.replace(/_/g, " ")}.`, [targetId]);
      }
      if (existingByAssignment && existingByAssignment.id !== targetId) {
        refuse("already_exists", `Assignment id ${command.assignment.id} is already stored on ${existingByAssignment.id}.`, [existingByAssignment.id]);
      }
      const next: ReviewAssignmentElement = {
        id: targetId,
        kind: REVIEW_ASSIGNMENT_KIND,
        version: prior?.version ?? 0,
        authoredRev: prior?.authoredRev ?? {},
        partition: prior?.partition ?? GLOBAL_PARTITION,
        assignment: command.assignment,
        ...(arrivals.length > 0 ? { arrivals } : {}),
        ...(responses.length > 0 ? { responses } : {}),
        schemaVersion: REVIEW_ASSIGNMENT_SCHEMA_VERSION,
      };
      working[targetId] = next;
      const authored = [
        { elementId: targetId, field: "assignment", value: canonicalJson(command.assignment) },
        { elementId: targetId, field: "arrivals", value: canonicalJson(arrivals) },
        { elementId: targetId, field: "responses", value: canonicalJson(responses) },
        ...(prior && "deleted" in prior && prior.deleted ? [{ elementId: targetId, field: "deleted", value: "false" }] : []),
      ];
      const action = prior && !("deleted" in prior && prior.deleted) ? "Updated" : "Stored";
      return finish(reader, working, [targetId], authored, () => [], {
        summary: [`${action} review assignment ${command.assignment.id} (${command.assignment.scope.deliverable})`],
      });
    }

    if (!command.assignmentId && !command.recordId) {
      refuse("invalid_value", "Give assignmentId or recordId to remove a stored review assignment.");
    }
    let target: ReviewAssignmentElement | undefined;
    if (command.recordId) {
      const el = reader.find(asElementId(command.recordId));
      if (!el || ("deleted" in el && el.deleted)) {
        refuseMissing(`Review assignment ${command.recordId} does not exist.`, [{ id: asElementId(command.recordId), kind: REVIEW_ASSIGNMENT_KIND }]);
      }
      if (el.kind !== REVIEW_ASSIGNMENT_KIND) {
        refuse("wrong_kind", `${command.recordId} is a ${el.kind.replace(/_/g, " ")}, not a review assignment.`, [el.id]);
      }
      target = el;
    } else if (command.assignmentId) {
      target = findLiveByAssignmentId(model.elements, command.assignmentId);
      if (!target) {
        const expectedId = reviewAssignmentRecordId(command.assignmentId);
        refuseMissing(`Review assignment ${command.assignmentId} does not exist.`, [{ id: expectedId, kind: REVIEW_ASSIGNMENT_KIND }]);
      }
    }
    if (!target) refuse("element_not_found", "Review assignment not found.");
    working[target.id] = { ...target, deleted: true };
    return finish(reader, working, [target.id], [{ elementId: target.id, field: "deleted", value: "true" }], () => [], {
      summary: [`Removed review assignment ${target.assignment.id}`],
    });
  });
}
