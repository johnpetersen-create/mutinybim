/** @jest-environment node */
import { generateKeyPairSync, sign, verify } from "node:crypto";
import { withMlDsa } from "./ml-dsa-runtime";
import {
  asRevision, base64UrlEncode, buildDeliverableMatrix, buildHostedDeliverableMatrix, buildRecordSetDeliverableMatrix,
  contentDigestOfSync, createMlDsa87Provider, createP384InterimProvider, DEFAULT_SETTINGS, deliverableApprovalBytes,
  executeCommand, generateMlDsa87Key, generateP384Key, IdentityProviderRegistry, issuedSheetDeliverableReceipt, ML_DSA_87_ALG, payloadDigest,
  RECORD_SET_INTERIM_ALG, recordSetDigest, recordSetManifest, recordSetPayload, recordSetPlan, signRecordSet, signRecordSetInterim,
  signWithP384Interim, writeSignatureEnvelope,
  type AuthorRef, type Command, type DeliverableApprovalBinding, type DeliverableApprovalHost, type DeliverableReceipt, type DeliverableScope,
  type DeliverableTemplate, type HostedDeliverableApproval, type IdentityProviderDef, type ModelState, type SignatureEnvelope,
} from "../src";

const projectId = "campus-project";
const model: ModelState = { modelId: "library-model", revision: asRevision(14), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const scope: DeliverableScope = { phase: "permit", discipline: "mechanical", deliverable: "calculation" };
const waived = { ...scope, discipline: "architecture" };
const report = { ...scope, deliverable: "report" };
const editable = { ...scope, deliverable: "editable" };
const artifact = { sourceId: "loads.pdf", revision: "R-1", digest: `sha256:${"a".repeat(64)}` };
const template: DeliverableTemplate = {
  id: "submission", version: "V-1", rules: [
    { phases: ["permit", "construction"], disciplines: ["architecture", "mechanical"], requirements: [{ id: "calculation", label: "Calculation", kind: "calculation", requiredStanding: "signed" }] },
    { phases: ["permit"], disciplines: ["mechanical"], requirements: [
      { id: "report", label: "Scope report", kind: "report", requiredStanding: "reviewed" },
      { id: "editable", label: "Native file", kind: "editable", requiredStanding: "received" },
    ] },
  ], waivers: [{ ...waived, decisionRef: "not-needed", reason: "One reviewer covers the question." }],
};
const receipt = (at: DeliverableScope): DeliverableReceipt => ({ ...at, artifact, receiptRef: `${at.discipline}-${at.deliverable}-receipt` });
const evidence = { receipts: [receipt(scope), receipt(waived), receipt(report), receipt(editable)], reviews: [
  { ...scope, artifact, reviewRef: "engineering-review" }, { ...report, artifact, reviewRef: "scope-review" },
] };
const binding: DeliverableApprovalBinding = { modelId: model.modelId, templateDigest: buildDeliverableMatrix(model, template).template.digest, scope, artifact };
const approvalRef = "state-approved-123";
const reviewer: AuthorRef = { provider: "test.fixture", subject: "engineer-1", kind: "person" };
const keys = generateKeyPairSync("ed25519");
const provider: IdentityProviderDef = {
  id: reviewer.provider, label: "Test only", version: "1.0.0", algorithms: ["ed25519"], resolveAuthor: async () => ({ author: reviewer, licences: [] }),
  verify: async (env, bytes) => env.keyId === "engineer-key" && verify(null, bytes, keys.publicKey, Buffer.from(env.signature, "base64url"))
    ? { status: "valid", signer: reviewer } : { status: "invalid", reason: "Wrong key or signature" },
};
const identities = new IdentityProviderRegistry([provider]);

function envelope(project = projectId, ref = approvalRef, bound = binding): SignatureEnvelope {
  const bytes = deliverableApprovalBytes(project, ref, bound);
  return { v: 1, provider: reviewer.provider, keyId: "engineer-key", alg: "ed25519", signer: reviewer,
    payloadDigest: payloadDigest(bytes), signature: sign(null, bytes, keys.privateKey).toString("base64url") };
}
const active = (): Extract<HostedDeliverableApproval, { state: "active" }> => ({ state: "active", projectId, binding, approvalRef, envelope: envelope() });
const host = (approval: HostedDeliverableApproval | null = active()): DeliverableApprovalHost => ({
  projectId, identities, readCurrentApproval: async ({ binding }) => binding.scope.deliverable === scope.deliverable ? approval : null,
  currentStanding: async (signer, ctx) => signer.subject === reviewer.subject && ctx.projectId === projectId && ctx.binding.scope.discipline === "mechanical" ? "authorized" : "not_authorized",
});

it("keeps missing, waived, received, reviewed and currently signed distinct across phases and disciplines", async () => {
  const read = jest.fn(host().readCurrentApproval);
  const checkStanding = jest.fn(host().currentStanding);
  const result = await buildHostedDeliverableMatrix(model, template, evidence, { ...host(), readCurrentApproval: read, currentStanding: checkStanding });
  expect(result.matrix.counts).toEqual({ missing: 2, waived: 1, received: 1, reviewed: 1, signed: 1 });
  expect(result.matrix.rows.find((row) => row.status === "signed")).toMatchObject({ ...scope, approval: { approvalRef, signer: reviewer } });
  expect(result.matrix.outstanding).not.toContainEqual(waived);
  expect(result.matrix.outstanding).toContainEqual({ ...waived, phase: "construction" });
  expect(result.signatureChecks).toEqual(expect.arrayContaining([{ ...scope, standing: "verified" }, { ...report, standing: "not_found" }]));
  expect(read.mock.calls.map(([lookup]) => lookup.binding.scope)).not.toContainEqual(waived);
  expect(checkStanding).toHaveBeenCalledWith(reviewer, { projectId, binding, approvalRef, payloadDigest: envelope().payloadDigest });
});

it("demotes revoked, no-longer-authorized and cross-scope proof to reviewed without clearing the outstanding signature", async () => {
  const cases: readonly [DeliverableApprovalHost, string][] = [
    [host({ ...active(), state: "revoked" }), "revoked"],
    [{ ...host(), currentStanding: () => "revoked" as const }, "revoked"],
    [{ ...host(), currentStanding: () => "not_authorized" as const }, "not_authorized"],
    [host({ ...active(), projectId: "other-project" }), "wrong_record"],
    [host({ ...active(), approvalRef: "copied-envelope" }), "invalid"],
    [host({ ...active(), envelope: envelope("another-project") }), "invalid"],
    [host({ ...active(), envelope: { ...envelope(), v: 2 } }), "unverifiable"],
    [host({ ...active(), envelope: { ...envelope(), signature: "not-the-signature" } }), "invalid"],
  ];
  for (const [current, standing] of cases) {
    const result = await buildHostedDeliverableMatrix(model, template, evidence, current);
    expect(result.matrix.counts.signed).toBe(0);
    expect(result.matrix.rows.find((row) => row.discipline === scope.discipline && row.phase === scope.phase && row.deliverable === scope.deliverable))
      .toMatchObject({ status: "reviewed", requiredAction: "sign" });
    expect(result.signatureChecks).toContainEqual({ ...scope, standing });
  }
});

it("cannot replay a current approval against different received bytes or relabel its evidence locator", async () => {
  const revised = { ...receipt(scope), artifact: { ...artifact, digest: `sha256:${"b".repeat(64)}` } };
  const current = await buildHostedDeliverableMatrix(model, template, { receipts: [revised], reviews: evidence.reviews }, host());
  expect(current.signatureChecks).toEqual([{ ...scope, standing: "wrong_record" }]);
  expect(current.matrix.rows.find((row) => row.receipt)).toMatchObject({ status: "received", staleReviewRefs: ["engineering-review"] });
  const locator = { ...receipt(scope), evidence: { assetRef: "asset-key", digest: artifact.digest, reading: "direct" as const, locator: { kind: "pdf_page" as const, page: 1 } } };
  expect(buildDeliverableMatrix(model, template, { receipts: [locator] }).rows.find((row) => row.receipt)?.receipt?.evidence).toEqual(locator.evidence);
  const read = jest.fn(host().readCurrentApproval);
  await expect(buildHostedDeliverableMatrix(model, template, { receipts: [{ ...locator, artifact: revised.artifact }] }, { ...host(), readCurrentApproval: read }))
    .rejects.toThrow(/exact received file digest/);
  expect(read).not.toHaveBeenCalled();
});

describe("deliverable matrix reading a signed as-built record set (#2294)", () => {
  const buildRecordModel = (): ModelState => {
    let cur: ModelState = { modelId: "campus-as-built", revision: asRevision(9), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const cmds: Command[] = [
      { type: "create_sheet", sheetId: "sheet-a101", number: "A-101", name: "RECORD PLAN" },
      { type: "create_sheet", sheetId: "sheet-a102", number: "A-102", name: "RECORD DETAILS" },
    ];
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(res.error.message);
      cur = res.model;
    }
    return cur;
  };
  const recordModel = buildRecordModel();
  const sha512 = (text: string) => contentDigestOfSync(new TextEncoder().encode(text), "sha512");
  const recordTemplate: DeliverableTemplate = {
    id: "closeout-record",
    version: "1",
    rules: [
      {
        phases: ["closeout"],
        disciplines: ["architecture"],
        requirements: [
          { id: "plan", label: "As-built plan", kind: "sheet", sheetId: "sheet-a101", requiredStanding: "signed" },
          { id: "details", label: "As-built details", kind: "sheet", sheetId: "sheet-a102", requiredStanding: "signed" },
        ],
      },
    ],
  };

  it("produces an unsigned receipt from a record-set manifest and refuses mismatched digests", () => {
    const plan = recordSetPlan(recordModel, { from: "as_built", sheets: ["A-101", "A-102"] });
    const digests = { "sheet-a101": sha512("a101.pdf"), "sheet-a102": sha512("a102.pdf") };
    const manifest = recordSetManifest(plan, { name: "Closeout Record", modelId: recordModel.modelId, issuedAt: "2026-12-30T10:00:00Z", pdfDigests: digests });
    const rA = issuedSheetDeliverableReceipt({ phase: "closeout", discipline: "architecture", deliverable: "plan" }, manifest, {
      modelId: recordModel.modelId, sheetId: "sheet-a101", digest: digests["sheet-a101"],
    });
    expect(rA).toMatchObject({ receiptRef: recordSetDigest(manifest), sheetId: "sheet-a101", artifact: { digest: digests["sheet-a101"] } });
    const bare = buildDeliverableMatrix(recordModel, recordTemplate, { receipts: [rA] });
    expect(bare.rows.find((r) => r.deliverable === "plan")?.status).toBe("received");
    expect(() => issuedSheetDeliverableReceipt({ phase: "closeout", discipline: "architecture", deliverable: "plan" }, manifest, {
      modelId: recordModel.modelId, sheetId: "sheet-a101", digest: sha512("other.pdf"),
    })).toThrow(/doesn't match one exact issued sheet/);
  });

  withMlDsa("marks rows Signed for a verified ML-DSA-87 record set and demotes revoked, wrong-digest or standalone-es384 records", async () => {
    const key = await generateMlDsa87Key();
    const signer: AuthorRef = { provider: "record-key", subject: "pe-record", kind: "person", displayName: "A. Engineer" };
    const trusted = { subject: signer.subject, displayName: "A. Engineer", keyId: key.keyId, publicKey: base64UrlEncode(key.publicKey) };
    const plan = recordSetPlan(recordModel, { from: "as_built", sheets: ["A-101", "A-102"] });
    const digests = { "sheet-a101": sha512("a101.pdf"), "sheet-a102": sha512("a102.pdf") };
    const manifest = recordSetManifest(plan, { name: "Closeout Record", modelId: recordModel.modelId, issuedAt: "2026-12-30T10:00:00Z", pdfDigests: digests });
    const env = writeSignatureEnvelope(await signRecordSet(manifest, { signer, privateKey: key.privateKey, publicKey: key.publicKey, signedAt: "2026-12-30T10:01:00Z" }));

    const { matrix, signatureChecks } = await buildRecordSetDeliverableMatrix({
      projectId,
      model: recordModel,
      manifest,
      envelope: env,
      trustedKeys: [trusted],
      template: recordTemplate,
    });
    expect(matrix.counts).toEqual({ missing: 0, waived: 0, received: 0, reviewed: 0, signed: 2 });
    expect(matrix.outstanding).toEqual([]);
    const planRow = matrix.rows.find((r) => r.deliverable === "plan");
    expect(planRow).toMatchObject({
      status: "signed",
      approval: {
        signer: { subject: "pe-record", displayName: "A. Engineer" },
        alg: ML_DSA_87_ALG,
        manifestDigest: recordSetDigest(manifest),
      },
    });
    expect(signatureChecks).toEqual(expect.arrayContaining([
      expect.objectContaining({ deliverable: "plan", standing: "verified", alg: ML_DSA_87_ALG, manifestDigest: recordSetDigest(manifest) }),
    ]));

    // Revoked standing must never stay Signed.
    const revoked = await buildRecordSetDeliverableMatrix({
      projectId,
      model: recordModel,
      manifest,
      envelope: env,
      trustedKeys: [trusted],
      template: recordTemplate,
      currentStanding: () => "revoked",
    });
    expect(revoked.matrix.counts.signed).toBe(0);
    expect(revoked.signatureChecks.every((c) => c.standing === "revoked")).toBe(true);

    // Standalone es384 without ML-DSA-87 counter-signature must read invalid (never Signed).
    const p384 = await generateP384Key();
    const interimSigner: AuthorRef = { provider: "record-interim", subject: "pe-record", kind: "person", displayName: "A. Engineer" };
    const trustedInterim = { subject: interimSigner.subject, displayName: "A. Engineer", keyId: p384.keyId, publicKey: base64UrlEncode(p384.publicKey) };
    const standalone = writeSignatureEnvelope(await signWithP384Interim({
      payload: recordSetPayload(manifest),
      privateKey: p384.privateKey,
      publicKey: p384.publicKey,
      signer: interimSigner,
    }));
    const rA = issuedSheetDeliverableReceipt({ phase: "closeout", discipline: "architecture", deliverable: "plan" }, manifest, {
      modelId: recordModel.modelId, sheetId: "sheet-a101", digest: digests["sheet-a101"],
    });
    const hostIdentities = new IdentityProviderRegistry([
      createMlDsa87Provider([trusted], { id: "record-key" }),
      createP384InterimProvider([trustedInterim], { id: "record-interim" }),
    ]);
    const standaloneRes = await buildHostedDeliverableMatrix(recordModel, recordTemplate, { receipts: [rA] }, {
      projectId,
      identities: hostIdentities,
      readCurrentApproval: async ({ binding }) => ({
        state: "record_set", approvalRef: "rs-1", projectId, binding, manifest, envelope: standalone, sheetId: "sheet-a101",
      }),
      currentStanding: () => "authorized",
    });
    expect(standaloneRes.matrix.counts.signed).toBe(0);
    expect(standaloneRes.signatureChecks[0]?.standing).toBe("invalid");

    // Paired interim P-384 + ML-DSA-87 counter-signature marks rows Signed with es384+ml-dsa-87.
    const paired = writeSignatureEnvelope(await signRecordSetInterim(manifest, {
      signer: interimSigner,
      interimPrivateKey: p384.privateKey,
      interimPublicKey: p384.publicKey,
      counterSigner: signer,
      counterPrivateKey: key.privateKey,
      counterPublicKey: key.publicKey,
    }));
    const interimRes = await buildRecordSetDeliverableMatrix({
      projectId,
      model: recordModel,
      manifest,
      envelope: paired,
      trustedKeys: [trusted],
      trustedInterimKeys: [trustedInterim],
      template: recordTemplate,
    });
    expect(interimRes.matrix.counts.signed).toBe(2);
    expect(interimRes.matrix.rows[0]?.approval).toMatchObject({ alg: RECORD_SET_INTERIM_ALG, manifestDigest: recordSetDigest(manifest) });
  });
});
