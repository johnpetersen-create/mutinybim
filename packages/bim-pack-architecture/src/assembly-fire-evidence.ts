// SPDX-License-Identifier: Apache-2.0
import {
  handoffSourceReceipt, handoffValue, isLiveElement, isReadonlyArray, kindNatureOf, kindRowOf,
  type HandoffSnapshot, type HandoffSourcePin, type HandoffSourceReceipt, type HandoffValue, type ModelState,
} from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import { fireResistanceOf } from "./ratings";

/**
 * A read-only handoff list for fire-rated assemblies. For each assembly it keeps
 * apart what the model says (ratings written on the members or their types),
 * what the project requires (with its source pin), what is declared for the
 * whole assembly and the evidence pins supplied for it. It never says an
 * assembly passes: a row is at most "ready_for_review", and every gap is listed.
 */

export type AssemblyRole = "wall" | "floor" | "roof" | "penetration" | "glazing" | "structural_protection" | "assembly_join";

export type FirePerformance =
  | { readonly kind: "resistance"; readonly duration: Measure; readonly criteria: string }
  | { readonly kind: "reaction_to_fire"; readonly classification: string; readonly system: string };

export type RecordedFirePerformance =
  | { readonly kind: "resistance"; readonly duration: HandoffValue<"time">; readonly criteria: string }
  | Extract<FirePerformance, { kind: "reaction_to_fire" }>;

export interface AssemblyFireEvidenceInput {
  readonly id: string;
  readonly role: AssemblyRole;
  /** Model members of this exact assembly (walls, slabs, roofs, openings, joins), not catalog products. */
  readonly participants: readonly string[];
  /** What the project asks for, and the saved source that says so. */
  readonly requirement?: { readonly fire: FirePerformance; readonly basis: HandoffSourcePin };
  /** What is declared for the whole assembly, such as a listed design number. */
  readonly declaration?: { readonly fire: FirePerformance; readonly assemblyReference: string };
  /** Saved sources offered as evidence. Product-only evidence never stands for the assembly. */
  readonly evidence?: readonly AssemblyFireEvidenceItem[];
}

export interface AssemblyFireEvidenceItem {
  readonly source: HandoffSourcePin;
  readonly coverage: "assembly" | "product_only";
  readonly assemblyReference: string;
  readonly performanceKind: FirePerformance["kind"];
}

export interface AssemblyFireParticipant {
  readonly id: string;
  /** Null when the element is not in the model. */
  readonly kind: string | null;
  /** A fire resistance rating written on the element or its type, in minutes. Null when none is written. */
  readonly modelValue: { readonly duration: HandoffValue<"time">; readonly source: "instance" | "type"; readonly typeId?: string } | null;
}

export interface AssemblyFireEvidenceRow {
  readonly id: string;
  readonly role: AssemblyRole;
  readonly participants: readonly AssemblyFireParticipant[];
  readonly requirement: { readonly fire: RecordedFirePerformance | null; readonly basis: HandoffSourceReceipt } | null;
  readonly declaration: { readonly fire: RecordedFirePerformance | null; readonly assemblyReference: string } | null;
  readonly evidence: readonly (Omit<AssemblyFireEvidenceItem, "source"> & { readonly source: HandoffSourceReceipt })[];
  /** "unverified" while anything is missing. Never a pass. */
  readonly state: "unverified" | "ready_for_review";
  /** What an engineer would still have to ask for, in words. */
  readonly missing: readonly string[];
}

export interface AssemblyFireEvidenceReport {
  readonly schema: "assembly-fire-evidence/1";
  readonly purpose: "evidence_review_only";
  readonly snapshot: HandoffSnapshot;
  readonly rows: readonly AssemblyFireEvidenceRow[];
}

export const ASSEMBLY_FIRE_ROLES: readonly AssemblyRole[] = ["wall", "floor", "roof", "penetration", "glazing", "structural_protection", "assembly_join"];
export const ASSEMBLY_FIRE_MAX_ROWS = 30;
export const ASSEMBLY_FIRE_MAX_PARTICIPANTS = 8;
export const ASSEMBLY_FIRE_MAX_EVIDENCE = 6;

/** The modeled member a row of this role must include. */
const MEMBER_KIND: Partial<Record<AssemblyRole, string>> = { wall: "wall", floor: "slab", roof: "architecture.roof", glazing: "opening" };

function performanceOf(value: FirePerformance): RecordedFirePerformance | null {
  if (value.kind === "resistance") {
    const duration = handoffValue(value.duration, "time", "min");
    const criteria = value.criteria.trim();
    return duration && duration.value > 0 && criteria ? { kind: "resistance", duration, criteria } : null;
  }
  if (value.kind === "reaction_to_fire" && value.classification.trim() && value.system.trim()) {
    return { kind: "reaction_to_fire", classification: value.classification.trim(), system: value.system.trim() };
  }
  return null;
}

function participantOf(model: ModelState, id: string): AssemblyFireParticipant {
  const el = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
  if (!isLiveElement(el)) return { id, kind: null, modelValue: null };
  const rating = fireResistanceOf(el, model.elements);
  const duration = rating && handoffValue(measure("time", rating.hours, "h"), "time", "min");
  if (!rating || !duration) return { id, kind: el.kind, modelValue: null };
  const typeId = "typeId" in el && typeof el.typeId === "string" ? el.typeId : undefined;
  return { id, kind: el.kind, modelValue: { duration, source: rating.from, ...(typeId && rating.from === "type" ? { typeId } : {}) } };
}

/** Check the shape of one row. Returns the problem in words, or null. */
export function assemblyFireInputProblem(row: AssemblyFireEvidenceInput): string | null {
  if (typeof row.id !== "string" || !row.id.trim() || !ASSEMBLY_FIRE_ROLES.includes(row.role)) return "Give each assembly an ID and one of the listed roles.";
  if (!isReadonlyArray(row.participants) || !row.participants.length || row.participants.length > ASSEMBLY_FIRE_MAX_PARTICIPANTS
    || row.participants.some((id) => typeof id !== "string" || !id.trim()) || new Set(row.participants).size !== row.participants.length) {
    return `Assembly "${row.id}" needs one to ${ASSEMBLY_FIRE_MAX_PARTICIPANTS} unique element IDs.`;
  }
  if (row.evidence !== undefined && (!isReadonlyArray(row.evidence) || row.evidence.length > ASSEMBLY_FIRE_MAX_EVIDENCE)) return `Assembly "${row.id}" takes at most ${ASSEMBLY_FIRE_MAX_EVIDENCE} evidence references.`;
  return null;
}

// Physical kind registration also covers layout references and spatial containers.
// They can locate an assembly but cannot be its constituent parts.
const NON_MEMBERS = new Set(["room", "grid", "level", "mounting_plane", "load_point", "space", "zone", "space_separator"]);

function assemblyMember(kind: string | null): boolean {
  if (!kind || NON_MEMBERS.has(kind)) return false;
  const item = kindRowOf(kind);
  return item !== undefined && kindNatureOf(item) === "physical";
}

function rowOf(model: ModelState, row: AssemblyFireEvidenceInput): AssemblyFireEvidenceRow {
  const participants = row.participants.map((id) => participantOf(model, id));
  const evidence = (row.evidence ?? []).map(({ source, ...ref }) => ({ ...ref, assemblyReference: ref.assemblyReference.trim(), source: handoffSourceReceipt(model, source) }));
  const requirement = row.requirement ? { fire: performanceOf(row.requirement.fire), basis: handoffSourceReceipt(model, row.requirement.basis) } : null;
  const declaration = row.declaration ? { fire: performanceOf(row.declaration.fire), assemblyReference: row.declaration.assemblyReference.trim() } : null;
  const problem = assemblyFireInputProblem(row);
  const missing: string[] = problem ? [problem] : [];
  const absent = participants.filter((p) => !p.kind).map((p) => p.id);
  if (absent.length) missing.push(`Not in the model: ${absent.join(", ")}.`);
  const ineligible: string[] = [];
  const members = participants.filter((p) => {
    if (assemblyMember(p.kind)) return true;
    if (p.kind) ineligible.push(p.id);
    return false;
  });
  if (ineligible.length) missing.push(`Not physical assembly members: ${ineligible.join(", ")}.`);
  if ((row.role === "assembly_join" || row.role === "penetration") && new Set(members.map((p) => p.id)).size < 2) missing.push(`A ${row.role === "assembly_join" ? "join" : "penetration"} needs both members it connects.`);
  const needs = MEMBER_KIND[row.role];
  if (needs && !members.some((p) => p.kind === needs)) missing.push(`The ${row.role} row does not include its modeled ${row.role}.`);
  if (!requirement) missing.push("No stated requirement.");
  else if (!requirement.fire) missing.push("The stated requirement has no usable performance (duration and test method, or classification and system).");
  if (requirement && requirement.basis.status !== "pinned") missing.push(`The requirement's source pin is ${requirement.basis.status}.`);
  if (!declaration?.fire || !declaration.assemblyReference) missing.push("No declared performance and reference for the whole assembly.");
  const req = requirement?.fire, dec = declaration?.fire;
  if (req && dec && req.kind !== dec.kind) missing.push("Resistance and reaction to fire are different measures. Evidence for the stated requirement is needed.");
  if (req?.kind === "resistance" && dec?.kind === "resistance") {
    if (req.criteria !== dec.criteria) missing.push("The stated and declared test methods differ. No equivalence is assumed.");
    else if (dec.duration.value < req.duration.value) missing.push("The declared time is shorter than the stated requirement.");
  }
  if (req?.kind === "reaction_to_fire" && dec?.kind === "reaction_to_fire" && (req.system !== dec.system || req.classification !== dec.classification)) {
    missing.push("The stated and declared classifications differ. No equivalence is assumed.");
  }
  const matching = evidence.filter((item) => item.coverage === "assembly" && item.assemblyReference === declaration?.assemblyReference && item.performanceKind === dec?.kind);
  if (!matching.some((item) => item.source.status === "pinned")) {
    const unpinned = matching[0]?.source.status;
    missing.push(unpinned ? `The evidence pin for the whole assembly is ${unpinned}.`
      : evidence.some((item) => item.coverage === "product_only") ? "Only product evidence is given. Product evidence does not show the whole assembly's performance."
      : "No pinned evidence for the whole assembly.");
  }
  return { id: row.id, role: row.role, participants, requirement, declaration, evidence, state: missing.length ? "unverified" : "ready_for_review", missing };
}

/** One row per assembly. Read-only: the model is never changed. */
export function assemblyFireEvidenceReport(model: ModelState, rows: readonly AssemblyFireEvidenceInput[]): AssemblyFireEvidenceReport {
  return {
    schema: "assembly-fire-evidence/1",
    purpose: "evidence_review_only",
    snapshot: { modelId: model.modelId, revision: model.revision },
    rows: rows.map((row) => rowOf(model, row)),
  };
}
