/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { generateKeyPairSync, sign, verify } from "node:crypto";
import { buildDeliverableMatrix, buildPhaseReadiness, canonicalBytes, type DeliverableApprovalBinding, type DeliverableEvidence, type DeliverableScope, type DeliverableTemplate,
  type PhaseReadinessEvidence, type PhaseReadinessPlan } from "../src";
import { threeOffices } from "./q7-fixtures";

const arch = { phase: "basis", discipline: "layout", deliverable: "plan" } as const;
const structure = { phase: "basis", discipline: "support", deliverable: "plan" } as const;
const field = { phase: "field", discipline: "field", deliverable: "notes" } as const;
const lead = { organizationId: "practice-a", role: "layout" } as const;
const checker = { organizationId: "practice-b", role: "support" } as const;
const specialist = { organizationId: "practice-c", role: "technology" } as const;
const consultant = { organizationId: "practice-d", role: "consultant" } as const;
const template: DeliverableTemplate = { id: "basis-template", version: "2", rules: [arch, structure, field].map((scope) => ({
  phases: [scope.phase], disciplines: [scope.discipline], requirements: [{ id: scope.deliverable, label: "Input file", kind: "report", requiredStanding: "reviewed" }],
})) };
const plan: PhaseReadinessPlan = { id: "basis-sequence", version: "3", phases: [
  { id: "basis", label: "Combined basis", deliverables: [arch, structure], freezeBy: [lead, checker] },
  { id: "technology", label: "Design equipment", deliverables: [], prerequisites: [{ phaseId: "basis", recipient: specialist }] },
  { id: "services", label: "Coordinate services", deliverables: [], prerequisites: [{ phaseId: "basis", recipient: consultant }] },
  { id: "field", label: "Check site independently", deliverables: [field] },
] };

function receipts(selected: readonly DeliverableScope[] = [arch, structure, field], revised = false): DeliverableEvidence {
  const rows = selected.map((scope) => ({ ...scope, receiptRef: `${scope.discipline}-intake`, artifact: {
    sourceId: scope.discipline, revision: revised && scope.discipline === "support" ? "2" : "1",
    digest: "sha256:" + (revised && scope.discipline === "support" ? "8" : "5").repeat(64),
  } }));
  return { receipts: rows, reviews: rows.map(({ artifact, ...scope }) => ({ ...scope, artifact, reviewRef: `${scope.discipline}-review` })) };
}
const model = threeOffices();
const matrix = (evidence = receipts(), source = template) => buildDeliverableMatrix(model, source, evidence);
const valid = (): PhaseReadinessEvidence => {
  const basisDigest = buildPhaseReadiness(matrix(), plan).rows[0]!.basisDigest!;
  return { freezes: [lead, checker].map((party) => ({ phaseId: "basis", party, basisDigest, receiptRef: `${party.role}-freeze` })),
    handoffs: [{ fromPhaseId: "basis", toPhaseId: "technology", recipient: specialist, basisDigest, receiptRef: "tech-received" }] };
};

it("keeps independent work ready while the joint basis and recipient paths are blocked", () => {
  const missing = buildPhaseReadiness(matrix(receipts([arch, field])), plan);
  expect(missing.readyPhaseIds).toEqual(["field"]);
  expect(missing.rows[0]).toMatchObject({ basisDigest: null, blockers: [{ kind: "missing-deliverable", scope: structure }] });
  expect(missing.rows[1]?.blockers).toEqual([{ kind: "blocked-prerequisite", phaseId: "basis" }]);
  const single = buildPhaseReadiness(matrix(), plan, { freezes: valid().freezes!.slice(0, 1) });
  expect(single.rows[0]).toMatchObject({ state: "blocked", blockers: [{ kind: "missing-freeze", party: checker }] });
  const reviewed = buildPhaseReadiness(matrix(), plan, valid());
  expect(reviewed.readyPhaseIds).toEqual(["basis", "technology", "field"]);
  expect(reviewed.rows[1]?.handoffReceiptRefs).toEqual(["tech-received"]);
  expect(reviewed.rows[2]?.blockers).toEqual([{ kind: "missing-handoff", phaseId: "basis", party: consultant }]);
});

it("requires a fresh joint decision and fresh handoff when the actual artifact changes", () => {
  const before = valid();
  const revised = matrix(receipts([arch, structure, field], true));
  const expected = buildPhaseReadiness(revised, plan, before);
  expect(expected.rows[0]?.basisDigest).not.toEqual(before.freezes![0]!.basisDigest);
  expect(expected.rows[0]?.blockers.map(({ kind }) => kind)).toEqual(["stale-freeze", "stale-freeze"]);
  const current = expected.rows[0]!.basisDigest!;
  const amended = buildPhaseReadiness(revised, plan, { ...before, freezes: before.freezes!.map((f) => ({ ...f, basisDigest: current })) });
  expect(amended.rows[1]?.blockers).toEqual([{ kind: "stale-handoff", phaseId: "basis", party: specialist }]);
});

it("distinguishes review still due and a declined waiver from ready", () => {
  const review = matrix({ ...receipts(), reviews: [] });
  expect(buildPhaseReadiness(review, plan).rows[0]?.blockers).toContainEqual({ kind: "review-deliverable", scope: structure });
  const source = { ...template, waivers: [{ ...structure, decisionRef: "waiver-1", reason: "Synthetic exception for missing sheet." }] };
  expect(buildPhaseReadiness(matrix(receipts(), source), plan).rows[0]?.blockers).toEqual([{ kind: "waiver-not-permitted", scope: structure }]);
  const permitted = { ...plan, phases: plan.phases.map((p) => p.id === "basis" ? { ...p, deliverables: [arch, { ...structure, allowWaiver: true }] } : p) };
  expect(buildPhaseReadiness(matrix(receipts(), source), permitted).rows[0]?.blockers.map(({ kind }) => kind)).toEqual(["missing-freeze", "missing-freeze"]);
});

it("rejects a cycle, a missing phase, and a receipt presented by the wrong recipient", () => {
  const cycle = { ...plan, phases: plan.phases.map((p) => p.id === "basis" ? { ...p, prerequisites: [{ phaseId: "technology" }] } : p) };
  expect(() => buildPhaseReadiness(matrix(), cycle)).toThrow(/cycle/);
  expect(() => buildPhaseReadiness(matrix(), { ...plan, phases: plan.phases.slice(1) })).toThrow(/not declared/);
  const evidence = valid();
  expect(() => buildPhaseReadiness(matrix(), plan, { ...evidence, handoffs: [{ ...evidence.handoffs![0]!, recipient: consultant }] })).toThrow(/declared recipient/);
});

it("reports the assigned owner and requires renewed review at expiry or when the waived artifact changes", () => {
  const expiry = "2026-12-15T00:00:00.000Z";
  const source = { ...template, waivers: [{ ...structure, decisionRef: "temporary", reason: "Synthetic substitution while review is pending." }] };
  const window = { decisionRef: "temporary", expiresAt: expiry, artifact: matrix().rows.find((r) => r.discipline === "support")!.receipt!.artifact };
  const temporary = { ...plan, phases: plan.phases.map((p) => p.id === "basis" ? { ...p,
    deliverables: [arch, { ...structure, owner: checker, allowWaiver: true, waiverWindow: window }] } : p) };
  const current = matrix(receipts(), source);
  expect(buildPhaseReadiness(current, temporary).rows[0]!.blockers).toEqual([{ kind: "waiver-clock-required", scope: structure, owner: checker }]);
  const before = "2026-12-14T23:59:59.999Z";
  const candidate = buildPhaseReadiness(current, temporary, { asOf: before }).rows[0]!.basisDigest!;
  const freezes = valid().freezes!.map((f) => ({ ...f, basisDigest: candidate }));
  expect(buildPhaseReadiness(current, temporary, { asOf: before, freezes }).readyPhaseIds).toEqual(["basis", "field"]);
  const expired = buildPhaseReadiness(current, temporary, { asOf: expiry, freezes });
  expect(expired.readyPhaseIds).toEqual(["field"]);
  expect(expired.rows[0]!.blockers).toEqual([{ kind: "waiver-expired", scope: structure, owner: checker }]);
  expect(buildPhaseReadiness(matrix(receipts([arch, structure, field], true), source), temporary, { asOf: before, freezes }).rows[0]!.blockers)
    .toEqual([{ kind: "waiver-stale", scope: structure, owner: checker }]);
});

it("cannot clear a required signature with a review and requires a new signature for replaced bytes", () => {
  const required: DeliverableTemplate = { ...template, rules: template.rules.map((rule) =>
    rule.disciplines.includes(structure.discipline) ? {
      ...rule, requirements: rule.requirements.map((requirement) => ({ ...requirement, requiredStanding: "signed" })),
    } : rule) };
  const intake = receipts();
  const plain = matrix(intake, required);
  const scope = structure;
  const artifact = intake.receipts!.find((r) => r.discipline === scope.discipline)!.artifact;
  const signed: DeliverableApprovalBinding = { modelId: model.modelId, templateDigest: plain.template.digest, scope, artifact };
  const keys = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
  const proof = sign("sha384", canonicalBytes(signed), keys.privateKey);
  const lookup = (binding: DeliverableApprovalBinding) => verify("sha384", canonicalBytes(binding), keys.publicKey, proof)
    ? { ...signed, approvalRef: "synthetic-basis-signature", signer: { provider: "test.fixture", subject: "reviewer", kind: "person" as const } } : null;
  expect(buildPhaseReadiness(plain, plan).rows[0]!.blockers).toEqual([{ kind: "sign-deliverable", scope }]);
  const checked = buildDeliverableMatrix(model, required, intake, lookup);
  expect(buildPhaseReadiness(checked, plan).rows[0]!.blockers.map((b) => b.kind)).toEqual(["missing-freeze", "missing-freeze"]);
  const replacement = buildDeliverableMatrix(model, required, receipts([arch, structure, field], true), lookup);
  expect(buildPhaseReadiness(replacement, plan).rows[0]!.blockers).toEqual([{ kind: "sign-deliverable", scope }]);
});

it.each(["sha384:" + "a".repeat(96), "sha512:" + "a".repeat(128)])("accepts complete waiver artifact pins and checks their bytes for %s", (digest) => {
  const source = { ...template, waivers: [{ ...structure, decisionRef: "temporary", reason: "Pending review." }] };
  const intake = receipts();
  const artifact = { ...intake.receipts!.find((row) => row.discipline === "support")!.artifact, digest };
  const current = matrix({
    receipts: intake.receipts!.map((r) => r.discipline === "support" ? { ...r, artifact } : r),
    reviews: intake.reviews!.map((r) => r.discipline === "support" ? { ...r, artifact } : r),
  }, source);
  const check = (pin: string) => {
    const waiverWindow = { decisionRef: "temporary", expiresAt: "2026-12-15T00:00:00.000Z", artifact: { ...artifact, digest: pin } };
    const temporary = { ...plan, phases: plan.phases.map((p) => p.id === "basis" ? { ...p,
      deliverables: [arch, { ...structure, owner: checker, allowWaiver: true, waiverWindow }] } : p) };
    return buildPhaseReadiness(current, temporary, { asOf: "2026-12-14T23:59:59.999Z" }).rows[0]!;
  };
  expect(check(digest).basisDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(check(digest.slice(0, -1) + "b").blockers).toEqual([{ kind: "waiver-stale", scope: structure, owner: checker }]);
  expect(() => check(digest.slice(0, -1))).toThrow(/complete digest/);
});
