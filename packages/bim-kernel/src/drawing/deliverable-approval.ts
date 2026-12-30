// SPDX-License-Identifier: Apache-2.0
import {
  INTERIM_ES384_ALG,
  ML_DSA_87_ALG,
  PROVIDER_ID,
  canonicalBytes,
  createMlDsa87Provider,
  createP384InterimProvider,
  isForbiddenSignatureAlgorithm,
  payloadDigest,
  readSignatureEnvelope,
  SIGNATURE_ENVELOPE_VERSION,
  IdentityProviderRegistry,
  type AuthorRef,
  type MlDsa87PublicKey,
  type P384PublicKey,
  type SignatureEnvelope,
} from "../authorship";
import type { ModelState } from "../types";
import {
  buildDeliverableMatrix,
  issuedSheetDeliverableReceipt,
  type DeliverableApprovalBinding,
  type DeliverableEvidence,
  type DeliverableMatrix,
  type DeliverableReceipt,
  type DeliverableScope,
  type DeliverableTemplate,
  type VerifiedDeliverableApproval,
} from "./deliverable-matrix";
import {
  RECORD_SET_INTERIM_ALG,
  readRecordSetManifest,
  recordSetCounterSignaturePayload,
  recordSetDigest,
  recordSetPayload,
  type RecordSetManifest,
} from "./record-set";

export type HostedDeliverableApproval =
  | { readonly state: "active"; readonly approvalRef: string; readonly projectId: string; readonly binding: DeliverableApprovalBinding; readonly envelope: unknown }
  | {
      readonly state: "record_set";
      readonly approvalRef: string;
      readonly projectId: string;
      readonly binding: DeliverableApprovalBinding;
      readonly manifest: RecordSetManifest;
      readonly envelope: unknown;
      /** The exact sheet id in `manifest.sheets` covered by this deliverable row. */
      readonly sheetId: string;
    }
  | { readonly state: "revoked"; readonly approvalRef: string; readonly projectId: string; readonly binding: DeliverableApprovalBinding };

export interface DeliverableApprovalHost {
  /** The project already authorized for this read by the host. This adapter does not authorize snapshot access. */
  readonly projectId: string;
  readonly identities: IdentityProviderRegistry;
  /** Resolve the exact binding from current host records, including revocation, never from script JSON. */
  readonly readCurrentApproval: (lookup: { readonly projectId: string; readonly binding: DeliverableApprovalBinding }) => Promise<HostedDeliverableApproval | null>;
  /** Recheck this approval and the person's current authority for its exact model, phase and discipline. */
  readonly currentStanding: (signer: AuthorRef, lookup: {
    readonly projectId: string; readonly binding: DeliverableApprovalBinding; readonly approvalRef: string; readonly payloadDigest: string;
  }) => Promise<"authorized" | "revoked" | "not_authorized"> | "authorized" | "revoked" | "not_authorized";
}

export interface DeliverableSignatureCheck extends DeliverableScope {
  readonly standing: "verified" | "not_found" | "revoked" | "wrong_record" | "invalid" | "unverifiable" | "not_authorized";
  /** Verified signature algorithm (e.g. `ml-dsa-87` or `es384+ml-dsa-87`), when verified from a record set. */
  readonly alg?: string;
  /** `sha512:` digest of the record set manifest, when verified from a record set. */
  readonly manifestDigest?: string;
}

const named = (value: string): boolean => typeof value === "string" && value.length > 0 && value.length <= 240 && value === value.trim() && !/\p{Cc}/u.test(value);
const scopeOf = ({ phase, discipline, deliverable }: DeliverableScope): DeliverableScope => ({ phase, discipline, deliverable });
const bindingOf = ({ modelId, templateDigest, scope, artifact }: DeliverableApprovalBinding): DeliverableApprovalBinding => ({
  modelId, templateDigest, scope: scopeOf(scope), artifact: { sourceId: artifact.sourceId, revision: artifact.revision, digest: artifact.digest },
});
const bindingDigest = (binding: DeliverableApprovalBinding): string => payloadDigest(canonicalBytes(bindingOf(binding)));
function matchesRecord(record: HostedDeliverableApproval, projectId: string, digest: string): boolean {
  if (record.projectId !== projectId || !named(record.approvalRef) || (record.state !== "active" && record.state !== "record_set" && record.state !== "revoked")) return false;
  try { return bindingDigest(record.binding) === digest; } catch { return false; }
}

function stripCounterSignature(env: SignatureEnvelope): SignatureEnvelope {
  if (!env.extensions || !Object.hasOwn(env.extensions, "counterSignature")) return env;
  const { counterSignature: _drop, ...rest } = env.extensions;
  return {
    v: env.v,
    alg: env.alg,
    provider: env.provider,
    keyId: env.keyId,
    signer: env.signer,
    payloadDigest: env.payloadDigest,
    signature: env.signature,
    ...(env.certChain ? { certChain: env.certChain } : {}),
    ...(env.signedAt !== undefined ? { signedAt: env.signedAt } : {}),
    ...(Object.keys(rest).length > 0 ? { extensions: rest } : {}),
  };
}

/** Approval identity and project are part of what is signed, so a signature cannot move to another approval record. */
export function deliverableApprovalBytes(projectId: string, approvalRef: string, binding: DeliverableApprovalBinding): Uint8Array {
  if (!named(projectId) || !named(approvalRef)) throw new Error("Name the project and approval record before signing a deliverable.");
  return canonicalBytes({ kind: "mutiny.deliverable-approval/v1", projectId, approvalRef, binding: bindingOf(binding) });
}

async function verifyRecordSetApprovalEnvelope(
  identities: IdentityProviderRegistry,
  manifest: RecordSetManifest,
  envelope: SignatureEnvelope,
): Promise<
  | { readonly ok: true; readonly signer: AuthorRef; readonly alg: string; readonly manifestDigest: string }
  | { readonly ok: false; readonly standing: "invalid" | "unverifiable" }
> {
  const algLower = envelope.alg.trim().toLowerCase();
  if (isForbiddenSignatureAlgorithm(algLower)) return { ok: false, standing: "invalid" };
  const payload = recordSetPayload(manifest);
  const manifestDigest = recordSetDigest(manifest);

  if (algLower === ML_DSA_87_ALG) {
    const result = await identities.verifyEnvelope(envelope, payload);
    if (result.status !== "valid") return { ok: false, standing: result.status };
    return { ok: true, signer: result.signer, alg: ML_DSA_87_ALG, manifestDigest };
  }

  if (algLower === INTERIM_ES384_ALG) {
    const rawCounter = envelope.extensions?.counterSignature;
    if (rawCounter === undefined || rawCounter === null) return { ok: false, standing: "invalid" };
    const counterRead = readSignatureEnvelope(rawCounter);
    if (!counterRead.ok) return { ok: false, standing: "invalid" };
    const counterEnv = counterRead.value;
    if (counterEnv.v !== SIGNATURE_ENVELOPE_VERSION) return { ok: false, standing: "unverifiable" };
    if (counterEnv.alg.trim().toLowerCase() !== ML_DSA_87_ALG || counterEnv.signer.kind !== "person") {
      return { ok: false, standing: "invalid" };
    }
    const primary = stripCounterSignature(envelope);
    const primaryResult = await identities.verifyEnvelope(primary, payload);
    if (primaryResult.status === "invalid") return { ok: false, standing: "invalid" };
    const counterResult = await identities.verifyEnvelope(counterEnv, recordSetCounterSignaturePayload(manifest, primary));
    if (counterResult.status === "invalid") return { ok: false, standing: "invalid" };
    if (primaryResult.status === "unverifiable" || counterResult.status === "unverifiable") {
      return { ok: false, standing: "unverifiable" };
    }
    return { ok: true, signer: primaryResult.signer, alg: RECORD_SET_INTERIM_ALG, manifestDigest };
  }

  return { ok: false, standing: "invalid" };
}

/** Verify current host standing, then feed only exact, authorized signatures into the existing matrix. */
export async function buildHostedDeliverableMatrix(
  model: Pick<ModelState, "modelId" | "revision" | "elements">,
  template: DeliverableTemplate,
  evidence: DeliverableEvidence,
  host: DeliverableApprovalHost,
): Promise<{ readonly matrix: DeliverableMatrix; readonly signatureChecks: readonly DeliverableSignatureCheck[] }> {
  const { projectId } = host;
  if (!named(projectId)) throw new Error("An authorized project is required to verify deliverable approvals.");
  const preliminary = buildDeliverableMatrix(model, template, evidence);
  const verified = new Map<string, VerifiedDeliverableApproval>();
  const signatureChecks: DeliverableSignatureCheck[] = [];
  for (const row of preliminary.rows) {
    if (!row.receipt || row.status === "waived") continue;
    const scope = scopeOf(row);
    const binding = bindingOf({ modelId: preliminary.modelId, templateDigest: preliminary.template.digest, scope, artifact: row.receipt.artifact });
    const digest = bindingDigest(binding);
    const lookup = { projectId, binding };
    const approval = await host.readCurrentApproval(lookup);
    if (approval === null) { signatureChecks.push({ ...scope, standing: "not_found" }); continue; }
    if (!matchesRecord(approval, projectId, digest)) {
      signatureChecks.push({ ...scope, standing: "wrong_record" }); continue;
    }
    if (approval.state === "revoked") { signatureChecks.push({ ...scope, standing: "revoked" }); continue; }
    const envelope = readSignatureEnvelope(approval.envelope);
    if (!envelope.ok) { signatureChecks.push({ ...scope, standing: "invalid" }); continue; }
    if (envelope.value.v !== SIGNATURE_ENVELOPE_VERSION) { signatureChecks.push({ ...scope, standing: "unverifiable" }); continue; }
    if (approval.state === "record_set") {
      const manifestRead = readRecordSetManifest(approval.manifest);
      if (!manifestRead.ok || manifestRead.value.modelId !== binding.modelId) {
        signatureChecks.push({ ...scope, standing: "wrong_record" }); continue;
      }
      const matchedSheet = manifestRead.value.sheets.find((sheet) => sheet.sheetId === approval.sheetId);
      if (!matchedSheet || matchedSheet.pdfDigest !== binding.artifact.digest) {
        signatureChecks.push({ ...scope, standing: "wrong_record" }); continue;
      }
      const checked = await verifyRecordSetApprovalEnvelope(host.identities, manifestRead.value, envelope.value);
      if (!checked.ok) { signatureChecks.push({ ...scope, standing: checked.standing }); continue; }
      const standing = await host.currentStanding(checked.signer, { ...lookup, approvalRef: approval.approvalRef, payloadDigest: envelope.value.payloadDigest });
      if (standing !== "authorized") {
        signatureChecks.push({ ...scope, standing: standing === "revoked" ? "revoked" : "not_authorized", alg: checked.alg, manifestDigest: checked.manifestDigest });
        continue;
      }
      verified.set(digest, { ...binding, approvalRef: approval.approvalRef, signer: checked.signer, alg: checked.alg, manifestDigest: checked.manifestDigest });
      signatureChecks.push({ ...scope, standing: "verified", alg: checked.alg, manifestDigest: checked.manifestDigest });
      continue;
    }
    const result = await host.identities.verifyEnvelope(envelope.value, deliverableApprovalBytes(projectId, approval.approvalRef, binding));
    if (result.status !== "valid") { signatureChecks.push({ ...scope, standing: result.status }); continue; }
    const standing = await host.currentStanding(result.signer, { ...lookup, approvalRef: approval.approvalRef, payloadDigest: envelope.value.payloadDigest });
    if (standing !== "authorized") { signatureChecks.push({ ...scope, standing: standing === "revoked" ? "revoked" : "not_authorized" }); continue; }
    verified.set(digest, { ...binding, approvalRef: approval.approvalRef, signer: result.signer });
    signatureChecks.push({ ...scope, standing: "verified" });
  }
  // Rebuild using the same requirement/receipt interpreter, never a parallel status implementation.
  return { matrix: buildDeliverableMatrix(model, template, evidence, (binding) => verified.get(bindingDigest(binding)) ?? null), signatureChecks };
}

export interface RecordSetDeliverableMatrixInput {
  readonly projectId: string;
  readonly model: Pick<ModelState, "modelId" | "revision" | "elements">;
  readonly manifest: RecordSetManifest;
  readonly envelope: unknown;
  readonly trustedKeys: readonly MlDsa87PublicKey[];
  readonly trustedInterimKeys?: readonly P384PublicKey[];
  /** Optional custom template; omitted builds a closeout record-set template covering every sheet in `manifest`. */
  readonly template?: DeliverableTemplate;
  /** Optional approval reference label; defaults to the manifest's `sha512:` digest. */
  readonly approvalRef?: string;
  readonly currentStanding?: DeliverableApprovalHost["currentStanding"];
}

/**
 * Verify a signed record set through `buildHostedDeliverableMatrix` so every
 * verified sheet appears as a `Signed` row carrying its signer, algorithm,
 * and `sha512:` manifest digest.
 */
export async function buildRecordSetDeliverableMatrix(
  input: RecordSetDeliverableMatrixInput,
): Promise<{ readonly matrix: DeliverableMatrix; readonly signatureChecks: readonly DeliverableSignatureCheck[] }> {
  const manifestRead = readRecordSetManifest(input.manifest);
  if (!manifestRead.ok) throw new Error(manifestRead.reason);
  const manifest = manifestRead.value;
  const phase = "closeout";
  const discipline = "record_set";
  const template: DeliverableTemplate = input.template ?? {
    id: `record-set:${manifest.name}`,
    version: `rev-${manifest.modelRevision}`,
    rules: [
      {
        phases: [phase],
        disciplines: [discipline],
        requirements: manifest.sheets.map((sheet) => ({
          id: sheet.sheetId,
          label: `${sheet.number} ${sheet.title}`.trim(),
          kind: "sheet" as const,
          sheetId: sheet.sheetId,
          requiredStanding: "signed" as const,
        })),
      },
    ],
  };

  const envRead = readSignatureEnvelope(input.envelope);
  const providers = [];
  if (input.trustedKeys.length > 0) {
    const mlProviderId = envRead.ok && envRead.value.alg.trim().toLowerCase() === ML_DSA_87_ALG && PROVIDER_ID.test(envRead.value.provider)
      ? envRead.value.provider
      : envRead.ok && envRead.value.extensions?.counterSignature
        ? (() => {
            const c = readSignatureEnvelope(envRead.value.extensions?.counterSignature);
            return c.ok && PROVIDER_ID.test(c.value.provider) ? c.value.provider : "record-key";
          })()
        : "record-key";
    providers.push(createMlDsa87Provider(input.trustedKeys, { id: mlProviderId }));
  }
  if (input.trustedInterimKeys && input.trustedInterimKeys.length > 0) {
    const p384ProviderId = envRead.ok && envRead.value.alg.trim().toLowerCase() === INTERIM_ES384_ALG && PROVIDER_ID.test(envRead.value.provider)
      ? envRead.value.provider
      : "record-interim";
    providers.push(createP384InterimProvider(input.trustedInterimKeys, { id: p384ProviderId }));
  }
  const identities = new IdentityProviderRegistry(providers);
  const approvalRef = input.approvalRef ?? recordSetDigest(manifest);

  const receipts: DeliverableReceipt[] = [];
  const bySheetId = new Map(manifest.sheets.map((sheet) => [sheet.sheetId, sheet]));
  for (const rule of template.rules) {
    for (const p of rule.phases) {
      for (const d of rule.disciplines) {
        for (const req of rule.requirements) {
          const sheetId = req.sheetId ?? req.id;
          const sheet = bySheetId.get(sheetId);
          if (!sheet) continue;
          receipts.push(
            issuedSheetDeliverableReceipt(
              { phase: p, discipline: d, deliverable: req.id },
              manifest,
              { modelId: manifest.modelId, sheetId: sheet.sheetId, digest: sheet.pdfDigest },
            ),
          );
        }
      }
    }
  }

  return buildHostedDeliverableMatrix(input.model, template, { receipts }, {
    projectId: input.projectId,
    identities,
    readCurrentApproval: async ({ projectId, binding }) => {
      const sheet = bySheetId.get(binding.scope.deliverable) ?? manifest.sheets.find((s) => s.pdfDigest === binding.artifact.digest);
      if (!sheet) return null;
      return {
        state: "record_set",
        approvalRef,
        projectId,
        binding,
        manifest,
        envelope: input.envelope,
        sheetId: sheet.sheetId,
      };
    },
    currentStanding: input.currentStanding ?? (() => "authorized"),
  });
}
