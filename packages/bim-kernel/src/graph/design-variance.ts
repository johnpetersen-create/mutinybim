import { convert, unitCandidates } from "@permitzip/bim-units";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import type { IdentityProviderRegistry } from "../authorship/registry";
import type { AuthorRef, SignatureEnvelope } from "../authorship/types";
import { gateDigest, modelStateDigest } from "../lifecycle/freeze";
import { GATE_FROZEN_SIGNOFF_KIND, gateFreezeSignoffPayload } from "../lifecycle/gate-freeze";
import { isGateRecord, type GateElement } from "../lifecycle/records";
import { samePerson } from "../questions/thread";
import { verifySignoffChain, verifySignoffSignature, type SignoffRecord } from "../responsibility/signoff-chain";
import { elementsOfKind } from "../store";
import type { BimElement, ModelState } from "../types";
import { documentEvidenceOf, type DocumentEvidenceAnchor } from "./document-evidence";
import { isIssuedArtifactRecord } from "./record-bedrock";
import { isDeterminationRecord } from "./records";

export const FACT_REMOVAL_KEY = "coordination.design_fact_removed";

export interface DesignFactKey { readonly subjectKind: string; readonly subjectId: string | null; readonly key: string }
export interface DesignFactPin {
  readonly id: string;
  readonly version: number;
  readonly fact: DesignFactKey;
  readonly status: string;
  readonly value: string | number | boolean;
  readonly unit?: string;
  /** Document digests only. An opaque host asset key is never a download grant. */
  readonly evidence: readonly Pick<DocumentEvidenceAnchor, "digest" | "locator" | "reading">[];
}
export interface DesignArtifactPin {
  readonly id: string;
  readonly version: number;
  readonly kind: "drawing" | "schedule" | "issued" | "model";
  readonly contentDigest?: string;
}
export interface DesignVarianceSelection {
  readonly fact: DesignFactKey;
  readonly affectedIds: readonly string[];
  /** A recorded removal determination in the detailed model, with the exact source. Omission alone is not removal. */
  readonly removalId?: string;
}
export interface NativeDesignVarianceRow {
  readonly id: string;
  readonly fact: DesignFactKey;
  readonly feasibility: readonly DesignFactPin[];
  readonly detailed: readonly DesignFactPin[];
  readonly affected: readonly DesignArtifactPin[];
  readonly removal?: DesignFactPin;
  readonly state: "added" | "changed" | "deleted" | "unchanged" | "unresolved";
  readonly reason?: "missing_detail" | "draft_evidence" | "conflicting_values" | "incompatible_units" | "conflicting_removal";
}
export interface NativeDesignVarianceRegister {
  readonly schema: "native-design-variance/v1";
  readonly modelId: string;
  readonly discipline: string;
  readonly feasibility: { readonly revision: number; readonly gateId: string; readonly gateDigest: string; readonly stateDigest: string };
  readonly detailed: { readonly revision: number; readonly stateDigest: string };
  readonly rows: readonly NativeDesignVarianceRow[];
  readonly digest: string;
}

const hash = (value: unknown) => payloadDigest(canonicalBytes(value));
const named = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200 && value === value.trim() && !/\p{Cc}/u.test(value);
const cmp = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const factId = (fact: DesignFactKey): string => JSON.stringify([fact.subjectKind, fact.subjectId, fact.key]);

function factOf(el: Extract<BimElement, { kind: "determination" }>): DesignFactPin {
  const d = el.determination;
  const evidence = [...(d.inputs ?? []).map((input) => input.evidence), ...(d.evidence ?? [])]
    .map(documentEvidenceOf)
    .flatMap((anchor) => anchor ? [{ digest: anchor.digest, locator: anchor.locator, reading: anchor.reading }] : []);
  return { id: el.id, version: el.version, fact: { subjectKind: d.subject.kind, subjectId: d.subject.id ?? null, key: d.key },
    status: evidence.some((e) => e.reading === "ocr_pending") ? "draft" : d.status, value: d.value,
    ...(d.unit !== undefined ? { unit: d.unit } : {}), evidence };
}

function currentFacts(model: ModelState) {
  const records = elementsOfKind(model.elements, "determination").filter(isDeterminationRecord);
  const superseded = new Set(records.flatMap((record) => record.determination.supersedes ? [record.determination.supersedes] : []));
  const result = new Map<string, DesignFactPin[]>();
  for (const record of records) {
    if (superseded.has(record.id) || record.determination.status === "superseded" || record.determination.key === FACT_REMOVAL_KEY) continue;
    const pin = factOf(record);
    const key = factId(pin.fact);
    const values = result.get(key) ?? [];
    values.push(pin);
    result.set(key, values);
  }
  for (const values of result.values()) values.sort((a, b) => cmp(a.id, b.id));
  return { facts: result, superseded };
}

/** Facts a script can cite from its authorized saved Storybook input, with no approval standing. */
export function savedDesignFactEvidence(model: ModelState, fact: DesignFactKey): readonly DesignFactPin[] {
  return currentFacts(model).facts.get(factId(fact)) ?? [];
}

function artifactPin(el: BimElement | undefined): DesignArtifactPin {
  if (!el || ("deleted" in el && el.deleted)) throw new Error("An affected artifact is not present in the authorized detailed revision.");
  const pin = { id: el.id, version: el.version };
  if (isIssuedArtifactRecord(el)) return { ...pin, kind: "issued", contentDigest: el.artifact.contentDigest };
  if (el.kind === "sheet") return { ...pin, kind: "drawing" };
  if (el.kind === "view" && el.viewType === "schedule") return { ...pin, kind: "schedule" };
  return { ...pin, kind: "model" };
}

function compare(a: DesignFactPin, b: DesignFactPin): "same" | "different" | "incompatible" {
  if (typeof a.value !== typeof b.value) return "incompatible";
  if (a.unit === b.unit) return a.value === b.value ? "same" : "different";
  if (typeof a.value !== "number" || typeof b.value !== "number" || !a.unit || !b.unit) return "incompatible";
  const [from, otherFrom] = unitCandidates(a.unit), [to, otherTo] = unitCandidates(b.unit);
  if (!from || otherFrom || !to || otherTo) return "incompatible";
  try {
    const amount = convert(a.value, from, to);
    return Math.abs(amount - b.value) <= 8 * Number.EPSILON * Math.max(1, Math.abs(amount), Math.abs(b.value)) ? "same" : "different";
  } catch { return "incompatible"; }
}

function resolveRow(context: Omit<NativeDesignVarianceRow, "state" | "reason">): NativeDesignVarianceRow {
  const { feasibility: before, detailed: after, removal } = context;
  const unresolved = (reason: NativeDesignVarianceRow["reason"]): NativeDesignVarianceRow => ({ ...context, state: "unresolved", reason });
  if (removal && (!before.length || after.length)) return unresolved("conflicting_removal");
  if ([...before, ...after].some((fact) => fact.status !== "recorded")) return unresolved("draft_evidence");
  const [was, ...otherBefore] = before, [now, ...otherAfter] = after;
  // Each side's own facts must agree before the two sides are compared.
  const pairs = [...(was ? otherBefore.map((value) => [was, value] as const) : []), ...(now ? otherAfter.map((value) => [now, value] as const) : [])];
  for (const [first, value] of pairs) {
    const result = compare(first, value);
    if (result !== "same") return unresolved(result === "incompatible" ? "incompatible_units" : "conflicting_values");
  }
  if (removal) return { ...context, state: "deleted" };
  if (!now) return unresolved("missing_detail");
  if (!was) return { ...context, state: "added" };
  const result = compare(was, now);
  return result === "incompatible" ? unresolved("incompatible_units") : { ...context, state: result === "same" ? "unchanged" : "changed" };
}

/** Review two snapshots already admitted by the host. A matching freeze is not proof of a signature. */
export function reviewNativeDesignVariance(baseline: ModelState, detailed: ModelState, gate: GateElement, discipline: string, selected: readonly DesignVarianceSelection[]): NativeDesignVarianceRegister {
  if (!named(baseline.modelId) || baseline.modelId !== detailed.modelId || detailed.revision <= baseline.revision || !named(discipline)) {
    throw new Error("Choose two ordered, authorized revisions of the same model and name the reviewing discipline.");
  }
  const retained = detailed.elements[gate.id] as { readonly kind: string } | undefined;
  if (!isGateRecord(retained) || retained.digest !== gate.digest || retained.digest !== gateDigest(retained.gate) || gate.digest !== gateDigest(gate.gate) || gate.gate.revision !== baseline.revision || gate.gate.stateDigest !== modelStateDigest(baseline)) {
    throw new Error("The retained feasibility revision does not match the exact frozen gate.");
  }
  if (gate.gate.stageId !== "feasibility" || gate.gate.purpose !== "stage") throw new Error("Select a frozen feasibility stage, not a gate for another stage or purpose.");
  const { facts: before } = currentFacts(baseline);
  const { facts: after, superseded } = currentFacts(detailed);
  const keys = new Set<string>();
  if (!selected.length || selected.length > 200) throw new Error("Select one to 200 native facts for variance review.");
  const rows = selected.map(({ fact, affectedIds, removalId }) => {
    const key = factId(fact);
    if (keys.has(key) || affectedIds.length > 32 || new Set(affectedIds).size !== affectedIds.length || (!before.has(key) && !after.has(key))) {
      throw new Error("Select each native fact once, with up to 32 distinct affected artifacts.");
    }
    keys.add(key);
    const affected = [...affectedIds].sort(cmp).map((id) => artifactPin(detailed.elements[id]));
    let removal: DesignFactPin | undefined;
    if (removalId !== undefined) {
      const el = detailed.elements[removalId];
      if (!isDeterminationRecord(el) || el.determination.key !== FACT_REMOVAL_KEY || el.determination.value !== true || el.determination.subject.kind !== fact.subjectKind || (el.determination.subject.id ?? null) !== fact.subjectId || !el.determination.inputs.some((input) => input.key === "removed_fact_key" && input.value === fact.key && documentEvidenceOf(input.evidence)?.reading === "direct")) {
        throw new Error("A removal needs a saved determination for this exact fact with direct, pinned document evidence.");
      }
      removal = factOf(el);
      if (removal.status !== "recorded" || superseded.has(el.id)) {
        throw new Error("A draft or superseded removal is not a recorded deletion.");
      }
    }
    return resolveRow({ id: hash(["native-design-fact/v1", key]), fact: { subjectKind: fact.subjectKind, subjectId: fact.subjectId, key: fact.key }, feasibility: before.get(key) ?? [], detailed: after.get(key) ?? [], affected, ...(removal ? { removal } : {}) });
  }).sort((a, b) => cmp(a.id, b.id));
  const body = { schema: "native-design-variance/v1" as const, modelId: baseline.modelId, discipline,
    feasibility: { revision: baseline.revision, gateId: gate.id, gateDigest: gate.digest, stateDigest: gate.gate.stateDigest },
    detailed: { revision: detailed.revision, stateDigest: modelStateDigest(detailed) }, rows };
  return { ...body, digest: hash(body) };
}

/** Sign for the authorized project even when the model and frozen gate are identical in another project. */
export function designDeviationApprovalBytes(register: NativeDesignVarianceRegister, rowId: string, rationale: string, projectId: string): Uint8Array {
  if (!named(projectId)) throw new Error("A deviation approval requires an exact project ID.");
  const { digest, ...body } = register;
  const row = register.rows.find((candidate) => candidate.id === rowId);
  if (digest !== hash(body) || !row || row.state === "unchanged" || row.state === "unresolved" || !row.affected.length || !rationale.trim() || rationale.length > 1000) {
    throw new Error("Approve one exact resolved deviation with an affected artifact and a rationale.");
  }
  return canonicalBytes({ kind: "native-design-deviation-approval/v2", projectId, registerDigest: digest, rowId, rationale: rationale.trim() });
}

/** Host-only signature verification. Does not publish approval, write a gate, or grant access. */
export async function verifyNativeDesignDeviation(input: {
  readonly baseline: ModelState; readonly detailed: ModelState; readonly gate: GateElement; readonly projectId: string;
  readonly discipline: string; readonly selected: readonly DesignVarianceSelection[]; readonly signoffs: readonly SignoffRecord[];
  readonly rowId: string; readonly rationale: string; readonly signature: SignatureEnvelope;
}, host: { readonly identities: IdentityProviderRegistry; readonly canApprove: (signer: AuthorRef, discipline: string) => boolean }) {
  const { baseline, detailed, gate, projectId, discipline, selected, signoffs, rowId, rationale, signature } = input;
  const register = reviewNativeDesignVariance(baseline, detailed, gate, discipline, selected);
  const chain = verifySignoffChain(signoffs);
  const frozen = signoffs.filter((event) => event.recordKind === GATE_FROZEN_SIGNOFF_KIND && event.subjectId === gate.id);
  const event = frozen[0];
  const payload = gateFreezeSignoffPayload(gate);
  if (!chain.ok || !named(projectId) || signoffs.some((entry) => entry.projectId !== projectId || entry.baseModelId !== register.modelId) || frozen.length !== 1 || !event || hash(event.payload) !== hash(payload)) {
    throw new Error("The authorized sign-off chain does not contain this exact frozen feasibility gate.");
  }
  const gateSignature = await verifySignoffSignature(event, (envelope, bytes) => host.identities.verifyEnvelope(envelope, bytes));
  if (gateSignature.status !== "valid" || gate.gate.frozenBy.kind !== "person" || !samePerson(gateSignature.signer, gate.gate.frozenBy)) {
    throw new Error("Verify the signature of the frozen feasibility gate first.");
  }
  const bytes = designDeviationApprovalBytes(register, rowId, rationale, projectId);
  const reviewer = await host.identities.verifyEnvelope(signature, bytes);
  if (reviewer.status !== "valid" || !host.canApprove(reviewer.signer, discipline)) throw new Error("An authorized reviewer has not approved this exact deviation.");
  return { projectId, registerDigest: register.digest, gateDigest: gate.digest, rowId, discipline, baselineSigner: gateSignature.signer, approvedBy: reviewer.signer, approvalDigest: payloadDigest(bytes) };
}
