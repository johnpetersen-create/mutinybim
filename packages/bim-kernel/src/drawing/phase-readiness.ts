// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, CONTENT_DIGEST_RE, payloadDigest } from "../authorship/canonical";
import type { DeliverableArtifact, DeliverableMatrix, DeliverableScope } from "./deliverable-matrix";

export interface PhaseParty {
  readonly organizationId: string;
  readonly role: string;
}

export interface PhaseWaiverWindow {
  readonly decisionRef: string;
  /** UTC timestamp with milliseconds, required when this exception is used. */
  readonly expiresAt: string;
  /** Null pins the decision to the absence of a retained artifact. */
  readonly artifact: DeliverableArtifact | null;
}

export interface PhaseDeliverable extends DeliverableScope {
  readonly owner?: PhaseParty;
  readonly allowWaiver?: boolean;
  readonly waiverWindow?: PhaseWaiverWindow;
}

export interface ReadinessPhase {
  readonly id: string;
  readonly label: string;
  /** Existing deliverable-matrix rows determine the standing each item needs. */
  readonly deliverables: readonly PhaseDeliverable[];
  readonly prerequisites?: readonly { readonly phaseId: string; readonly recipient?: PhaseParty }[];
  readonly freezeBy?: readonly PhaseParty[];
}

export interface PhaseReadinessPlan {
  readonly id: string;
  readonly version: string;
  readonly phases: readonly ReadinessPhase[];
}

export interface PhaseFreezeReceipt {
  readonly phaseId: string;
  readonly party: PhaseParty;
  readonly basisDigest: string;
  readonly receiptRef: string;
}

export interface PhaseHandoffReceipt {
  readonly fromPhaseId: string;
  readonly toPhaseId: string;
  readonly recipient: PhaseParty;
  readonly basisDigest: string;
  readonly receiptRef: string;
}

export interface PhaseReadinessEvidence {
  /** These document reported decisions. They do not authenticate a signature or grant access. */
  readonly asOf?: string;
  readonly freezes?: readonly PhaseFreezeReceipt[];
  /** Receipt of exact prepared inputs, not evidence that a delivery took place merely because it was planned. */
  readonly handoffs?: readonly PhaseHandoffReceipt[];
}

export type PhaseBlocker =
  | { readonly kind: "missing-deliverable" | "review-deliverable" | "sign-deliverable" | "waiver-not-permitted" | "waiver-clock-required" | "waiver-expired" | "waiver-stale"; readonly scope: DeliverableScope; readonly owner?: PhaseParty }
  | { readonly kind: "blocked-prerequisite"; readonly phaseId: string }
  | { readonly kind: "missing-handoff" | "stale-handoff"; readonly phaseId: string; readonly party: PhaseParty }
  | { readonly kind: "missing-freeze" | "stale-freeze"; readonly party: PhaseParty };

export interface PhaseReadinessRow {
  readonly id: string;
  readonly label: string;
  readonly state: "blocked" | "ready";
  /** Exact current candidate even when one or more freeze parties are still outstanding. */
  readonly basisDigest: string | null;
  readonly blockers: readonly PhaseBlocker[];
  readonly freezeReceiptRefs: readonly string[];
  readonly handoffReceiptRefs: readonly string[];
}

export interface PhaseReadinessReport {
  readonly modelId: string;
  readonly modelRevision: number;
  readonly planId: string;
  readonly planVersion: string;
  readonly rows: readonly PhaseReadinessRow[];
  readonly readyPhaseIds: readonly string[];
}

const sha = /^sha256:[a-f0-9]{64}$/;
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const scopeOf = ({ phase, discipline, deliverable }: DeliverableScope): DeliverableScope => ({ phase, discipline, deliverable });
const scopeKey = ({ phase, discipline, deliverable }: DeliverableScope) => JSON.stringify([phase, discipline, deliverable]);
const partyKey = ({ organizationId, role }: PhaseParty) => JSON.stringify([organizationId, role]);
const freezeKey = (phase: string, party: PhaseParty) => JSON.stringify([phase, partyKey(party)]);
const handoffKey = (from: string, to: string, party: PhaseParty) => JSON.stringify([from, to, partyKey(party)]);

function name(value: string, what: string): void {
  if (typeof value !== "string" || !value || value.length > 240 || value !== value.trim() || /\p{Cc}/u.test(value)) {
    throw new Error(`Name ${what} before reviewing phase readiness.`);
  }
}

function party(value: PhaseParty): PhaseParty {
  name(value?.organizationId, "the responsible organization");
  name(value.role, "the responsible role");
  return { organizationId: value.organizationId, role: value.role };
}

function timestamp(value: string): number {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) {
    throw new Error("Use an exact UTC timestamp for phase waiver dates.");
  }
  return ms;
}

function sameArtifact(a: DeliverableArtifact | null, b: DeliverableArtifact | null): boolean {
  return a === null || b === null ? a === b : a.sourceId === b.sourceId && a.revision === b.revision && a.digest === b.digest;
}

function once<T>(rows: Map<string, T>, key: string, row: T, error: string): void {
  if (rows.has(key)) throw new Error(error);
  rows.set(key, row);
}

/** Review a bounded, declared dependency graph against the current deliverable matrix. Nothing is issued or changed. */
export function buildPhaseReadiness(matrix: DeliverableMatrix, plan: PhaseReadinessPlan, evidence: PhaseReadinessEvidence = {}): PhaseReadinessReport {
  const asOf = evidence.asOf === undefined ? undefined : timestamp(evidence.asOf);
  name(plan.id, "the readiness plan");
  name(plan.version, "the readiness plan version");
  if (plan.phases.length < 1 || plan.phases.length > 128) throw new Error("Review one to 128 project phases at a time.");
  const phases = new Map<string, ReadinessPhase>();
  const freezeSlots = new Set<string>(), handoffSlots = new Set<string>();
  let declared = 0;
  for (const phase of plan.phases) {
    name(phase.id, "the phase");
    name(phase.label, "the phase label");
    once(phases, phase.id, phase, "Declare each readiness phase once.");
    const scopes = new Set<string>(), preceding = new Set<string>();
    for (const scope of phase.deliverables) {
      name(scope.phase, "the deliverable's phase");
      name(scope.discipline, "the deliverable's discipline");
      name(scope.deliverable, "the required deliverable");
      if (scope.owner) party(scope.owner);
      if (scope.waiverWindow) {
        const { decisionRef, expiresAt, artifact } = scope.waiverWindow;
        name(decisionRef, "the waiver decision");
        timestamp(expiresAt);
        if (artifact) {
          name(artifact.sourceId, "the waived source");
          name(artifact.revision, "the waived source revision");
          if (!CONTENT_DIGEST_RE.test(artifact.digest)) throw new Error("Pin the complete digest of the waived artifact.");
        }
      }
      const key = scopeKey(scope);
      if (scopes.has(key)) throw new Error("List each required deliverable only once per phase.");
      scopes.add(key);
    }
    for (const dependency of phase.prerequisites ?? []) {
      name(dependency.phaseId, "a prerequisite phase");
      if (preceding.has(dependency.phaseId)) throw new Error("List each prerequisite only once per phase.");
      preceding.add(dependency.phaseId);
      if (dependency.recipient) handoffSlots.add(handoffKey(dependency.phaseId, phase.id, party(dependency.recipient)));
    }
    for (const owner of phase.freezeBy ?? []) {
      const key = freezeKey(phase.id, party(owner));
      if (freezeSlots.has(key)) throw new Error("List each freeze party only once per phase.");
      freezeSlots.add(key);
    }
    const duties = scopes.size + preceding.size + (phase.freezeBy?.length ?? 0);
    if (duties === 0) throw new Error(`Declare at least one deliverable, prerequisite or freeze party for ${phase.id}.`);
    declared += duties;
    if (declared > 1_500) throw new Error("This readiness plan contains over 1,500 requirements. Split it by work package.");
  }
  const freezes = new Map<string, PhaseFreezeReceipt>(), handoffs = new Map<string, PhaseHandoffReceipt>();
  for (const receipt of evidence.freezes ?? []) {
    const key = freezeKey(receipt.phaseId, party(receipt.party));
    name(receipt.receiptRef, "the freeze receipt");
    if (!freezeSlots.has(key) || !sha.test(receipt.basisDigest)) throw new Error("A freeze receipt must name a declared organization and role and pin the complete basis digest.");
    once(freezes, key, receipt, "Use one current freeze receipt per declared party.");
  }
  for (const receipt of evidence.handoffs ?? []) {
    const key = handoffKey(receipt.fromPhaseId, receipt.toPhaseId, party(receipt.recipient));
    name(receipt.receiptRef, "the handoff receipt");
    if (!handoffSlots.has(key) || !sha.test(receipt.basisDigest)) throw new Error("A handoff receipt must name a declared recipient and pin the complete basis digest.");
    once(handoffs, key, receipt, "Use one current handoff receipt per declared phase and recipient.");
  }
  const matrixRows = new Map(matrix.rows.map((row) => [scopeKey(row), row]));
  const results = new Map<string, PhaseReadinessRow>();
  const visiting = new Set<string>();

  const resolve = (phaseId: string): PhaseReadinessRow => {
    const prior = results.get(phaseId);
    if (prior) return prior;
    if (visiting.has(phaseId)) throw new Error(`Phase prerequisites form a cycle at ${phaseId}.`);
    const phase = phases.get(phaseId);
    if (!phase) throw new Error(`Phase ${phaseId} is a prerequisite but is not declared in this plan.`);
    visiting.add(phaseId);
    const blockers: PhaseBlocker[] = [], freezeReceiptRefs: string[] = [], handoffReceiptRefs: string[] = [];
    const inputs = [...phase.deliverables].sort((a, b) => order(scopeKey(a), scopeKey(b))).map((scope) => {
      const row = matrixRows.get(scopeKey(scope));
      const owner = scope.owner ? party(scope.owner) : undefined;
      const block = (kind: Extract<PhaseBlocker, { readonly scope: DeliverableScope }>["kind"]) => {
        blockers.push({ kind, scope: scopeOf(scope), ...(owner ? { owner } : {}) });
      };
      if (!row || row.status === "missing") block("missing-deliverable");
      else if (row.status === "waived") {
        const window = scope.waiverWindow;
        if (scope.allowWaiver !== true) block("waiver-not-permitted");
        else if (window) {
          if (window.decisionRef !== row.waiver?.decisionRef || !sameArtifact(window.artifact, row.receipt?.artifact ?? null)) block("waiver-stale");
          else if (asOf === undefined) block("waiver-clock-required");
          else if (asOf >= timestamp(window.expiresAt)) block("waiver-expired");
        }
      } else if (row.requiredAction === "review") block("review-deliverable");
      else if (row.requiredAction === "sign") block("sign-deliverable");
      return { scope: scopeOf(scope), allowWaiver: scope.allowWaiver === true, waiverWindow: scope.waiverWindow ?? null, owner: owner ?? null, evidence: row ? {
        standing: row.status, target: row.requiredStanding, sheet: row.sheet, receipt: row.receipt ?? null,
        reviewRef: row.reviewRef ?? null, waiver: row.waiver ?? null, approvalRef: row.approval?.approvalRef ?? null,
      } : null };
    });
    const dependencies = [...(phase.prerequisites ?? [])].sort((a, b) => order(a.phaseId, b.phaseId)).map((dep) => {
      const prerequisite = resolve(dep.phaseId);
      const recipient = dep.recipient ? party(dep.recipient) : null;
      if (prerequisite.state !== "ready") blockers.push({ kind: "blocked-prerequisite", phaseId: dep.phaseId });
      else if (recipient) {
        const receipt = handoffs.get(handoffKey(dep.phaseId, phase.id, recipient));
        if (!receipt || receipt.basisDigest !== prerequisite.basisDigest) {
          blockers.push({ kind: receipt ? "stale-handoff" : "missing-handoff", phaseId: dep.phaseId, party: recipient });
        } else handoffReceiptRefs.push(receipt.receiptRef);
      }
      return { phaseId: dep.phaseId, basisDigest: prerequisite.basisDigest, recipient };
    });
    const freezeBy = (phase.freezeBy ?? []).map(party).sort((a, b) => order(partyKey(a), partyKey(b)));
    const basisDigest = blockers.length ? null : payloadDigest(canonicalBytes({
      domain: "mutiny.phase-readiness.v2", modelId: matrix.modelId, revision: matrix.modelRevision, template: matrix.template,
      planId: plan.id, planVersion: plan.version, phaseId, inputs, dependencies, freezeBy,
    }));
    if (basisDigest !== null) for (const owner of freezeBy) {
      const receipt = freezes.get(freezeKey(phaseId, owner));
      if (!receipt || receipt.basisDigest !== basisDigest) {
        blockers.push({ kind: receipt ? "stale-freeze" : "missing-freeze", party: owner });
      } else freezeReceiptRefs.push(receipt.receiptRef);
    }
    const result: PhaseReadinessRow = { id: phaseId, label: phase.label, basisDigest,
      state: blockers.length ? "blocked" : "ready", blockers, freezeReceiptRefs, handoffReceiptRefs };
    results.set(phaseId, result);
    visiting.delete(phaseId);
    return result;
  };
  const rows = plan.phases.map(({ id }) => resolve(id));
  return { modelId: matrix.modelId, modelRevision: matrix.modelRevision, planId: plan.id, planVersion: plan.version,
    rows, readyPhaseIds: rows.filter(({ state }) => state === "ready").map(({ id }) => id) };
}
