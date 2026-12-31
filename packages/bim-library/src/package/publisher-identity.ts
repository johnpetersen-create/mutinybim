// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  ML_DSA_87_ALG,
  PACK_KEY_PROVIDER_ID,
  PROVIDER_ID,
  base64UrlDecode,
  createMlDsa87Provider,
  isForbiddenSignatureAlgorithm,
  mlDsa87KeyId,
  type AuthorClaims,
  type AuthorRef,
  type IdentityProviderDef,
  type MlDsa87PublicKey,
  type SignatureEnvelope,
  type VerifyOutcome,
} from "@permitzip/bim-kernel";
import { isoTime, text } from "../item-base";
import { splitPackageName } from "./manifest";

/**
 * Verified publisher identity through a host's identity registry (Issue #2271,
 * later step 2). A host publishes or loads a static JSON registry binding each
 * publisher identity (handle, display name, optional organization and scopes)
 * to one or more pinned ML-DSA-87 public keys with validity and revocation
 * metadata.
 *
 * Fail-closed rules:
 * - Strictly ML-DSA-87 (`ml-dsa-87`, NIST FIPS 204) with SHA-512 key ids
 *   (`docs/CRYPTOGRAPHY.md`). Forbidden algorithms (Ed25519, P-256 / ES256,
 *   RSA-2048, etc.) and any other non-ML-DSA-87 algorithm are refused.
 * - An unknown, expired, not-yet-valid, revoked, suspended, or mismatched key
 *   is NEVER reported as `"verified"`.
 */

export const PUBLISHER_IDENTITY_REGISTRY_FORMAT = "mutinybim-identity-registry";
export const PUBLISHER_IDENTITY_REGISTRY_VERSION = 1;

export type PublisherVerificationStatus = "verified" | "unverified" | "revoked" | "mismatch";

export const publisherKeyEntrySchema = z.object({
  alg: text(64),
  keyId: text(200),
  publicKey: z.string().trim().min(1).max(16_384),
  status: z.enum(["active", "revoked"]).optional(),
  validFrom: isoTime.optional(),
  validUntil: isoTime.optional(),
  revokedAt: isoTime.optional(),
  revokedReason: text(500).optional(),
});
export type PublisherKeyEntry = z.infer<typeof publisherKeyEntrySchema>;

const SCOPE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const publisherIdentityRecordSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "a publisher id (lowercase letters, digits, . _ -)"),
  name: text(160),
  organization: text(160).optional(),
  provider: z.string().regex(PROVIDER_ID, "a provider id").optional(),
  subject: text(128),
  scopes: z.array(z.string().regex(SCOPE_PATTERN, "a package scope without @")).max(50).optional(),
  verifiedAt: isoTime.optional(),
  status: z.enum(["active", "revoked", "suspended"]).optional(),
  revokedReason: text(500).optional(),
  keys: z.array(publisherKeyEntrySchema).min(1).max(50),
});
export type PublisherIdentityRecord = Omit<z.infer<typeof publisherIdentityRecordSchema>, "provider"> & {
  readonly provider: string;
};

export const publisherIdentityRegistrySchema = z.object({
  format: z.literal(PUBLISHER_IDENTITY_REGISTRY_FORMAT),
  formatVersion: z.number().int().min(1),
  issuer: text(160),
  updatedAt: isoTime.optional(),
  publishers: z.array(publisherIdentityRecordSchema).max(50_000),
});

export interface PublisherIdentityRegistry {
  readonly format: typeof PUBLISHER_IDENTITY_REGISTRY_FORMAT;
  readonly formatVersion: number;
  readonly issuer: string;
  readonly updatedAt?: string;
  readonly publishers: readonly PublisherIdentityRecord[];
}

export class PublisherIdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublisherIdentityError";
  }
}

export interface PublisherClaim {
  readonly provider: string;
  readonly subject: string;
  readonly keyId?: string;
  readonly alg?: string;
  /** Optional package name (`@scope/name`) to verify scope ownership when the publisher pins scopes. */
  readonly packageName?: string;
}

export interface PublisherVerificationResult {
  readonly status: PublisherVerificationStatus;
  readonly publisherId?: string;
  readonly publisherName?: string;
  readonly organization?: string;
  readonly provider?: string;
  readonly subject?: string;
  readonly keyId?: string;
  readonly issuer?: string;
  readonly reason: string;
  /** True when the key is pinned in the registry but outside its validFrom/validUntil window. */
  readonly outsideValidityWindow?: boolean;
}

/**
 * Parses and strictly validates a host publisher identity registry document.
 * Refuses forbidden or non-ML-DSA-87 algorithms, tampered key ids, invalid
 * validity windows, and conflicting key ownership.
 */
export function parsePublisherIdentityRegistry(value: unknown, sourceLabel = "identity registry"): PublisherIdentityRegistry {
  const parsed = publisherIdentityRegistrySchema.safeParse(value);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join(".") || "(top)"}: ${i.message}`).join("; ");
    throw new PublisherIdentityError(`${sourceLabel} isn't a valid ${PUBLISHER_IDENTITY_REGISTRY_FORMAT} document: ${details}.`);
  }
  const data = parsed.data;
  if (data.formatVersion > PUBLISHER_IDENTITY_REGISTRY_VERSION) {
    throw new PublisherIdentityError(
      `${sourceLabel} uses format version ${data.formatVersion}; this release supports version ${PUBLISHER_IDENTITY_REGISTRY_VERSION}.`,
    );
  }
  const seenKeyOwner = new Map<string, string>();
  const publishers: PublisherIdentityRecord[] = [];
  for (const pub of data.publishers) {
    const provider = pub.provider ?? PACK_KEY_PROVIDER_ID;
    const owner = `${provider}:${pub.subject}`;
    for (const key of pub.keys) {
      if (isForbiddenSignatureAlgorithm(key.alg)) {
        throw new PublisherIdentityError(
          `${sourceLabel}: publisher "${pub.id}" lists forbidden algorithm "${key.alg}". Neither CNSA 2.0 nor CNSA 1.0 approves it; publisher keys must use ${ML_DSA_87_ALG}.`,
        );
      }
      if (key.alg !== ML_DSA_87_ALG) {
        throw new PublisherIdentityError(
          `${sourceLabel}: publisher "${pub.id}" lists algorithm "${key.alg}"; host identity registries accept "${ML_DSA_87_ALG}" only.`,
        );
      }
      const spki = base64UrlDecode(key.publicKey);
      if (!spki || spki.length === 0) {
        throw new PublisherIdentityError(`${sourceLabel}: publisher "${pub.id}" has a public key that isn't valid base64url.`);
      }
      const computedId = mlDsa87KeyId(spki);
      if (computedId !== key.keyId) {
        throw new PublisherIdentityError(
          `${sourceLabel}: publisher "${pub.id}" key id "${key.keyId}" doesn't match the SHA-512 fingerprint of its publicKey.`,
        );
      }
      if (key.validFrom && key.validUntil && Date.parse(key.validFrom) > Date.parse(key.validUntil)) {
        throw new PublisherIdentityError(
          `${sourceLabel}: publisher "${pub.id}" key "${key.keyId.slice(0, 19)}…" has validFrom after validUntil.`,
        );
      }
      const priorOwner = seenKeyOwner.get(key.keyId);
      if (priorOwner && priorOwner !== owner) {
        throw new PublisherIdentityError(
          `${sourceLabel}: key "${key.keyId.slice(0, 19)}…" is listed under two different subjects (${priorOwner} and ${owner}).`,
        );
      }
      seenKeyOwner.set(key.keyId, owner);
    }
    publishers.push({ ...pub, provider });
  }
  return {
    format: data.format,
    formatVersion: data.formatVersion,
    issuer: data.issuer,
    ...(data.updatedAt ? { updatedAt: data.updatedAt } : {}),
    publishers,
  };
}

function keyPreview(keyId: string): string {
  return keyId.length > 22 ? `${keyId.slice(0, 19)}…` : keyId;
}

function publisherFields(pub: PublisherIdentityRecord, issuer: string, keyId?: string): Pick<
  PublisherVerificationResult,
  "publisherId" | "publisherName" | "organization" | "provider" | "subject" | "keyId" | "issuer"
> {
  return {
    publisherId: pub.id,
    publisherName: pub.name,
    ...(pub.organization ? { organization: pub.organization } : {}),
    provider: pub.provider,
    subject: pub.subject,
    ...(keyId ? { keyId } : {}),
    issuer,
  };
}

/**
 * Resolves a signer/publisher claim against a host publisher identity registry.
 * Pure, synchronous, fail-closed: unknown, expired, not-yet-valid, revoked,
 * suspended, or mismatched claims are NEVER returned as `"verified"`.
 */
export function resolvePublisherIdentity(
  registry: PublisherIdentityRegistry | null | undefined,
  claim: PublisherClaim,
  options: { readonly now?: string } = {},
): PublisherVerificationResult {
  if (!registry) {
    return {
      status: "unverified",
      provider: claim.provider,
      subject: claim.subject,
      ...(claim.keyId ? { keyId: claim.keyId } : {}),
      reason: "No host identity registry was provided.",
    };
  }

  if (claim.alg !== undefined) {
    if (isForbiddenSignatureAlgorithm(claim.alg)) {
      return {
        status: "mismatch",
        provider: claim.provider,
        subject: claim.subject,
        ...(claim.keyId ? { keyId: claim.keyId } : {}),
        issuer: registry.issuer,
        reason: `"${claim.alg}" is forbidden by policy; verified publishers must sign with ${ML_DSA_87_ALG}.`,
      };
    }
    if (claim.alg !== ML_DSA_87_ALG) {
      return {
        status: "mismatch",
        provider: claim.provider,
        subject: claim.subject,
        ...(claim.keyId ? { keyId: claim.keyId } : {}),
        issuer: registry.issuer,
        reason: `"${claim.alg}" isn't an accepted publisher algorithm; expected ${ML_DSA_87_ALG}.`,
      };
    }
  }

  const nowMs = Date.parse(options.now ?? new Date().toISOString());
  const scope = claim.packageName ? splitPackageName(claim.packageName)?.scope ?? null : null;

  if (claim.keyId) {
    for (const pub of registry.publishers) {
      const key = pub.keys.find((k) => k.keyId === claim.keyId);
      if (!key) continue;

      if (pub.provider !== claim.provider || pub.subject !== claim.subject) {
        return {
          status: "mismatch",
          ...publisherFields(pub, registry.issuer, claim.keyId),
          reason: `Key ${keyPreview(claim.keyId)} is pinned to ${pub.name} (${pub.provider}:${pub.subject}), not ${claim.provider}:${claim.subject}.`,
        };
      }

      if (pub.status === "revoked" || pub.status === "suspended") {
        return {
          status: "revoked",
          ...publisherFields(pub, registry.issuer, claim.keyId),
          reason: `Publisher ${pub.name} (${pub.id}) is ${pub.status} in ${registry.issuer}${pub.revokedReason ? `: ${pub.revokedReason}` : ""}.`,
        };
      }

      if (key.status === "revoked" || key.revokedAt !== undefined) {
        return {
          status: "revoked",
          ...publisherFields(pub, registry.issuer, claim.keyId),
          reason: `Key ${keyPreview(claim.keyId)} for ${pub.name} (${pub.id}) was revoked${key.revokedAt ? ` at ${key.revokedAt}` : ""}${key.revokedReason ? ` (${key.revokedReason})` : ""}.`,
        };
      }

      if (isForbiddenSignatureAlgorithm(key.alg) || key.alg !== ML_DSA_87_ALG) {
        return {
          status: "mismatch",
          ...publisherFields(pub, registry.issuer, claim.keyId),
          reason: `Pinned key ${keyPreview(claim.keyId)} uses unsupported algorithm "${key.alg}".`,
        };
      }

      if (key.validFrom && !Number.isNaN(nowMs) && nowMs < Date.parse(key.validFrom)) {
        return {
          status: "unverified",
          ...publisherFields(pub, registry.issuer, claim.keyId),
          outsideValidityWindow: true,
          reason: `Key ${keyPreview(claim.keyId)} for ${pub.name} (${pub.id}) is not valid until ${key.validFrom}.`,
        };
      }

      if (key.validUntil && !Number.isNaN(nowMs) && nowMs > Date.parse(key.validUntil)) {
        return {
          status: "unverified",
          ...publisherFields(pub, registry.issuer, claim.keyId),
          outsideValidityWindow: true,
          reason: `Key ${keyPreview(claim.keyId)} for ${pub.name} (${pub.id}) expired at ${key.validUntil}.`,
        };
      }

      if (scope && pub.scopes && pub.scopes.length > 0 && !pub.scopes.includes(scope)) {
        return {
          status: "mismatch",
          ...publisherFields(pub, registry.issuer, claim.keyId),
          reason: `Publisher ${pub.name} (${pub.id}) is verified for ${pub.scopes.map((s) => `@${s}`).join(", ")}, not @${scope}.`,
        };
      }

      return {
        status: "verified",
        ...publisherFields(pub, registry.issuer, claim.keyId),
        reason: `Verified publisher ${pub.name} (${pub.id})${pub.organization ? `, ${pub.organization}` : ""} via ${registry.issuer}.`,
      };
    }
  }

  // Key not matched by keyId: check whether the subject or package scope is pinned in the registry.
  const bySubject = registry.publishers.find((p) => p.provider === claim.provider && p.subject === claim.subject);
  if (bySubject) {
    if (bySubject.status === "revoked" || bySubject.status === "suspended") {
      return {
        status: "revoked",
        ...publisherFields(bySubject, registry.issuer, claim.keyId),
        reason: `Publisher ${bySubject.name} (${bySubject.id}) is ${bySubject.status} in ${registry.issuer}${bySubject.revokedReason ? `: ${bySubject.revokedReason}` : ""}.`,
      };
    }
    if (claim.keyId) {
      return {
        status: "mismatch",
        ...publisherFields(bySubject, registry.issuer, claim.keyId),
        reason: `Key ${keyPreview(claim.keyId)} is not among the pinned ML-DSA-87 keys for ${bySubject.name} (${bySubject.id}) in ${registry.issuer}.`,
      };
    }
    return {
      status: "unverified",
      ...publisherFields(bySubject, registry.issuer),
      reason: `No signing key id was recorded to verify ${bySubject.name} (${bySubject.id}) against ${registry.issuer}.`,
    };
  }

  if (scope) {
    const scopeOwner = registry.publishers.find((p) => p.scopes?.includes(scope));
    if (scopeOwner) {
      return {
        status: "mismatch",
        provider: claim.provider,
        subject: claim.subject,
        ...(claim.keyId ? { keyId: claim.keyId } : {}),
        issuer: registry.issuer,
        reason: `Scope @${scope} is pinned to ${scopeOwner.name} (${scopeOwner.id}) in ${registry.issuer}, not ${claim.subject}.`,
      };
    }
  }

  return {
    status: "unverified",
    provider: claim.provider,
    subject: claim.subject,
    ...(claim.keyId ? { keyId: claim.keyId } : {}),
    issuer: registry.issuer,
    reason: `${claim.subject} (${claim.provider}) is not registered in ${registry.issuer}.`,
  };
}

/**
 * Builds `IdentityProviderDef` instances backed by a parsed host publisher
 * identity registry. Each provider checks revocation, validity windows, and
 * subject-to-key binding BEFORE verifying the ML-DSA-87 cryptographic signature.
 */
export function createIdentityProvidersFromPublisherRegistry(
  registry: PublisherIdentityRegistry,
  options: { readonly now?: string; readonly subtle?: Pick<SubtleCrypto, "importKey" | "sign" | "verify" | "generateKey" | "exportKey"> | null } = {},
): IdentityProviderDef[] {
  const byProvider = new Map<string, PublisherIdentityRecord[]>();
  for (const pub of registry.publishers) {
    const list = byProvider.get(pub.provider) ?? [];
    list.push(pub);
    byProvider.set(pub.provider, list);
  }
  if (byProvider.size === 0) {
    byProvider.set(PACK_KEY_PROVIDER_ID, []);
  }

  const providers: IdentityProviderDef[] = [];
  for (const [providerId, records] of byProvider) {
    const keys: MlDsa87PublicKey[] = [];
    for (const pub of records) {
      for (const k of pub.keys) {
        keys.push({
          subject: pub.subject,
          displayName: pub.name,
          keyId: k.keyId,
          publicKey: k.publicKey,
        });
      }
    }
    const base = createMlDsa87Provider(keys, {
      id: providerId,
      label: registry.issuer,
      ...(options.subtle !== undefined ? { subtle: options.subtle } : {}),
    });

    providers.push({
      ...base,
      resolveAuthor: async (subject: string): Promise<AuthorClaims | null> => {
        const pub = records.find((r) => r.subject === subject);
        if (!pub) return null;
        const activeKey = pub.keys.find((k) => k.status !== "revoked" && k.revokedAt === undefined);
        const author: AuthorRef = {
          provider: providerId,
          subject: pub.subject,
          kind: "person",
          displayName: pub.name,
          ...(activeKey ? { keyId: activeKey.keyId } : {}),
        };
        return {
          author,
          ...(pub.organization ? { organization: { id: pub.id, name: pub.organization } } : {}),
          licences: [],
        };
      },
      verify: async (env: SignatureEnvelope, payload: Uint8Array): Promise<VerifyOutcome> => {
        const resolved = resolvePublisherIdentity(
          registry,
          { provider: env.provider, subject: env.signer.subject, keyId: env.keyId, alg: env.alg },
          options.now !== undefined ? { now: options.now } : {},
        );
        if (resolved.status !== "verified") {
          return { status: "invalid", reason: resolved.reason };
        }
        return base.verify(env, payload);
      },
    });
  }
  return providers;
}
