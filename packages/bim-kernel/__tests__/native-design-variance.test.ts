/** @jest-environment node */
import {
  createTestIdentityProvider, designDeviationApprovalBytes, FACT_REMOVAL_KEY, IdentityProviderRegistry, planCommit,
  reviewNativeDesignVariance, savedDesignFactEvidence, SIGNOFF_GENESIS, signoffFields, signoffRecordHash,
  signoffSignedBytes, verifyNativeDesignDeviation, withUpgradePolicy, writeSignatureEnvelope,
  type Actor, type Command, type DesignVarianceSelection, type DocumentEvidenceAnchor, type ModelState, type SignoffRecord,
} from "../src";
import { modelStateDigest } from "../src/lifecycle/freeze";
import { GATE_FROZEN_SIGNOFF_KIND, gateFreezeSignoffPayload } from "../src/lifecycle/gate-freeze";
import { isGateRecord, type GateElement } from "../src/lifecycle/records";
import { floor } from "./g7-fixtures";

const AT = "2026-11-02T15:00:00Z";
const FREEZER = "user-feasibility";
const REVIEWER = "user-engineering";
const MODEL = "design-variance-specimen";
const PROJECT = "synthetic-coordination";
const actor: Actor = { id: FREEZER, name: "Feasibility reviewer", kind: "human" };
const tester = createTestIdentityProvider([
  { subject: FREEZER, displayName: "Feasibility reviewer", keyId: "feasibility", secret: "freeze" },
  { subject: REVIEWER, displayName: "Detailed design reviewer", keyId: "engineering", secret: "approve" },
]);
const identities = new IdentityProviderRegistry([tester.provider]);
const evidence: DocumentEvidenceAnchor = { assetRef: "restricted-doc-key", digest: `sha256:${"a".repeat(64)}`, reading: "direct", locator: { kind: "pdf_page", page: 2 } };
const fact = (key: string) => ({ subjectKind: "model", subjectId: null, key });

function edit(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => planCommit(model, [], { idempotencyKey: `variance-${model.revision}`, baseRevision: model.revision, actor, command }, () => AT));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function specimen() {
  const decision = { reasoning: "Synthetic design basis", decidedBy: "Engineering", confidence: "high" as const };
  const record = (key: string, value: number, unit = "mm"): Command => ({ type: "record_determination", ...decision,
    determinationId: `basis-${key}`, subject: { kind: "model" }, key, value, unit, privateNote: "Do not include this private note." });
  let baseline = floor(MODEL);
  for (const [key, value] of [["clearance", 900], ["width", 1000], ["remove", 150], ["missing", 200]] as const) baseline = edit(baseline, record(key, value));
  let detailed = edit(baseline, { type: "freeze_stage", gateId: "frozen-feasibility", stageId: "feasibility", frozenBy: { kind: "person", provider: "test.identity", subject: FREEZER }, frozenAt: AT });
  const gate = detailed.elements["frozen-feasibility"] as { readonly kind: string } | undefined;
  if (!isGateRecord(gate)) throw new Error("Native freeze was not recorded");
  detailed = edit(detailed, { type: "supersede_determination", determinationId: "basis-clearance", newDeterminationId: "detailed-clearance", ...decision, value: 1100, unit: "mm", evidence: [evidence] });
  detailed = edit(detailed, { type: "supersede_determination", determinationId: "basis-width", newDeterminationId: "detailed-width", ...decision, value: 1, unit: "m" });
  detailed = edit(detailed, record("added", 450));
  detailed = edit(detailed, { type: "record_determination", ...decision, determinationId: "removal-record", subject: { kind: "model" }, key: FACT_REMOVAL_KEY, value: true,
    inputs: [{ key: "removed_fact_key", value: "remove", evidence }] });
  detailed = edit(detailed, { type: "delete_elements", ids: ["basis-remove", "basis-missing"], policy: "disconnect" });
  detailed = edit(detailed, { type: "create_sheet", sheetId: "detailed-plan", number: "M-101", name: "Detailed plan" });
  detailed = edit(detailed, { type: "record_issued_artifact", artifactId: "detailed-specification", artifact: { artifactType: "engineering_report", title: "Specification", issueNumber: "Rev A", lineageId: "main", revision: detailed.revision,
    contentDigest: `sha256:${"b".repeat(64)}`, sealedBy: "Synthetic issuer", sealedAt: AT } });
  const selected: DesignVarianceSelection[] = [
    { fact: fact("clearance"), affectedIds: ["detailed-specification", "detailed-plan"] }, { fact: fact("width"), affectedIds: [] },
    { fact: fact("remove"), affectedIds: ["detailed-plan"], removalId: "removal-record" }, { fact: fact("missing"), affectedIds: [] }, { fact: fact("added"), affectedIds: [] },
  ];
  return { baseline, detailed, gate, selected, ...freezeChain(gate, PROJECT) };
}

function freezeChain(gate: GateElement, projectId: string) {
  const body = { seq: 1, projectId, baseModelId: MODEL, recordKind: GATE_FROZEN_SIGNOFF_KIND, subjectId: gate.id, actorUserId: FREEZER, payload: gateFreezeSignoffPayload(gate) };
  const unsigned: SignoffRecord = { ...body, prevHash: SIGNOFF_GENESIS, recordHash: signoffRecordHash(SIGNOFF_GENESIS, signoffFields(body)) };
  const signoffs = [{ ...unsigned, signatureEnvelope: writeSignatureEnvelope(tester.sign(FREEZER, signoffSignedBytes(unsigned))) }];
  return { signoffs, unsigned };
}

it("compares actual frozen and detailed revisions without changing either and distinguishes absence from sourced removal", () => {
  const { baseline, detailed, gate, selected } = specimen();
  const report = reviewNativeDesignVariance(baseline, detailed, gate, "mechanical", selected);
  expect(Object.fromEntries(report.rows.map((r) => [r.fact.key, r.state]))).toEqual({ clearance: "changed", width: "unchanged", remove: "deleted", missing: "unresolved", added: "added" });
  const clearance = report.rows.find((row) => row.fact.key === "clearance")!;
  expect(clearance).toMatchObject({ feasibility: [{ value: 900 }], detailed: [{ value: 1100, evidence: [{ digest: evidence.digest, locator: { page: 2 } }] }],
    affected: [{ id: "detailed-plan", kind: "drawing" }, { id: "detailed-specification", kind: "issued", contentDigest: `sha256:${"b".repeat(64)}` }] });
  expect(savedDesignFactEvidence(baseline, fact("clearance"))[0]?.value).toBe(900);
  expect(JSON.stringify(report)).not.toMatch(/restricted-doc-key|Do not include/);
  expect(reviewNativeDesignVariance(baseline, detailed, gate, "mechanical", [...selected].reverse()).digest).toBe(report.digest);
  expect(reviewNativeDesignVariance(baseline, detailed, gate, "mechanical", selected.map((row) => row.removalId ? { fact: row.fact, affectedIds: row.affectedIds } : row)).rows.find((row) => row.fact.key === "remove")).toMatchObject({ state: "unresolved", reason: "missing_detail" });
  expect(() => reviewNativeDesignVariance(baseline, detailed, gate, "mechanical", selected.map((row) => row.fact.key === "missing" ? { ...row, removalId: "removal-record" } : row))).toThrow(/this exact fact/);
  const forged = { ...baseline, elements: detailed.elements };
  expect(() => reviewNativeDesignVariance(forged, detailed, gate, "mechanical", selected)).toThrow(/exact frozen gate/);
});

it("verifies both native signatures, refuses stale/regrafted selections, and leaves the signed feasibility gate untouched", async () => {
  const state = specimen();
  const { baseline, detailed, gate, selected, unsigned } = state;
  const report = reviewNativeDesignVariance(baseline, detailed, gate, "mechanical", selected);
  const rowId = report.rows.find((row) => row.fact.key === "clearance")!.id;
  const rationale = "Keep the revised access clearance in the detailed plan and specification.";
  const signature = tester.sign(REVIEWER, designDeviationApprovalBytes(report, rowId, rationale, PROJECT));
  const input = { ...state, projectId: PROJECT, discipline: "mechanical", rowId, rationale, signature };
  const host = { identities, canApprove: (signer: { subject: string }, discipline: string) => signer.subject === REVIEWER && discipline === "mechanical" };
  const frozenBytes = JSON.stringify(gate);
  const baselineDigest = modelStateDigest(baseline);
  await expect(verifyNativeDesignDeviation(input, host)).resolves.toMatchObject({ projectId: PROJECT, gateDigest: gate.digest, approvedBy: { subject: REVIEWER }, baselineSigner: { subject: FREEZER } });
  await expect(verifyNativeDesignDeviation({ ...input, signoffs: [unsigned] }, host)).rejects.toThrow(/signature of the frozen/);
  await expect(verifyNativeDesignDeviation({ ...input, projectId: "foreign-project" }, host)).rejects.toThrow(/sign-off chain/);
  await expect(verifyNativeDesignDeviation(input, { ...host, canApprove: () => false })).rejects.toThrow(/authorized reviewer/);
  const advanced = edit(detailed, { type: "set_sheet_properties", sheetId: "detailed-plan", name: "Detailed plan after review" });
  expect(reviewNativeDesignVariance(baseline, advanced, gate, "mechanical", selected).rows.find((row) => row.id === rowId)?.affected[0]?.version)
    .not.toBe(report.rows.find((row) => row.id === rowId)?.affected[0]?.version);
  await expect(verifyNativeDesignDeviation({ ...input, detailed: advanced }, host)).rejects.toThrow(/approved this exact deviation/);
  expect(JSON.stringify(gate)).toBe(frozenBytes);
  expect(modelStateDigest(baseline)).toBe(baselineDigest);
  expect(savedDesignFactEvidence(baseline, fact("clearance"))[0]?.value).toBe(900);
});

it("requires a fresh project-specific review even when a clone has its own valid feasibility signature", async () => {
  const { baseline, detailed, gate, selected } = specimen();
  const discipline = "mechanical";
  const report = reviewNativeDesignVariance(baseline, detailed, gate, discipline, selected);
  const rowId = report.rows.find((row) => row.fact.key === "clearance")!.id;
  const rationale = "Retain the increased clearance on the plan.";
  const approval = (projectId: string) => tester.sign(REVIEWER, designDeviationApprovalBytes(report, rowId, rationale, projectId));
  const host = { identities, canApprove: (signer: { subject: string }) => signer.subject === REVIEWER };
  const projectId = "synthetic-clone";
  const { signoffs } = freezeChain(gate, projectId);
  const input = { baseline, detailed, gate, selected, discipline, rowId, rationale, projectId, signoffs };
  expect(() => approval("")).toThrow(/project ID/);
  expect(() => approval(" synthetic-clone ")).toThrow(/project ID/);
  await expect(verifyNativeDesignDeviation({ ...input, signature: approval(PROJECT) }, host)).rejects.toThrow(/approved this exact deviation/);
  await expect(verifyNativeDesignDeviation({ ...input, signature: approval(projectId) }, host)).resolves.toMatchObject({
    projectId, registerDigest: report.digest, gateDigest: gate.digest,
  });
});
