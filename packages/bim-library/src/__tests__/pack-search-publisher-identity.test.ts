/**
 * @jest-environment node
 *
 * Issue #2271 (Later Steps 1 & 2):
 * - Metadata-only static registry search (`searchRegistry` / `searchRegistries`)
 * - Verified publisher identity through the host's identity registry
 *   (`parsePublisherIdentityRegistry`, `resolvePublisherIdentity`,
 *    `createIdentityProvidersFromPublisherRegistry`, `verifyPackage`).
 */
import { generateKeyPairSync } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  IdentityProviderRegistry,
  ML_DSA_87_ALG,
  PACK_KEY_PROVIDER_ID,
  base64UrlEncode,
  createMlDsa87Provider,
  generateMlDsa87Key,
  mlDsa87KeyId,
  payloadDigest,
  signWithMlDsa87,
  type AuthorRef,
  type SignatureEnvelope,
} from "@permitzip/bim-kernel";
import {
  PublisherIdentityError,
  RegistriesConfigError,
  assemblePackage,
  createIdentityProvidersFromPublisherRegistry,
  markRegistryVersion,
  packPackageTgz,
  packageSigningPayload,
  parsePublisherIdentityRegistry,
  parseRegistriesConfig,
  publishToRegistry,
  readManifestJson,
  searchRegistries,
  searchRegistry,
  verifyPackage,
  withPackageSignature,
  type PackageCodec,
  type PackageFiles,
  type PublisherIdentityRegistry,
  type RegistrySource,
  type RegistryStore,
} from "../index";

const HAS_ML_DSA_87 = (() => {
  try {
    generateKeyPairSync("ml-dsa-87" as Parameters<typeof generateKeyPairSync>[0]);
    return true;
  } catch {
    return false;
  }
})();
const withMlDsa = HAS_ML_DSA_87 ? it : it.skip;

const enc = (s: string) => new TextEncoder().encode(s);
const CODEC: PackageCodec = {
  gzip: async (b) => new Uint8Array(gzipSync(b)),
  gunzip: async (b) => new Uint8Array(gunzipSync(b)),
};

function makeFakeSpki(seed: number): { publicKey: string; keyId: string } {
  const bytes = new Uint8Array(32);
  bytes.fill(seed);
  return { publicKey: base64UrlEncode(bytes), keyId: mlDsa87KeyId(bytes) };
}

function memoryStore(): RegistryStore & { files: Map<string, Uint8Array>; getBytesCalls: string[] } {
  const files = new Map<string, Uint8Array>();
  const getBytesCalls: string[] = [];
  return {
    files,
    getBytesCalls,
    getText: async (p) => (files.has(p) ? new TextDecoder().decode(files.get(p)) : null),
    getBytes: async (p) => {
      getBytesCalls.push(p);
      return files.get(p) ?? null;
    },
    listPaths: async (prefix) => {
      const clean = prefix.replace(/\/+$/, "");
      return [...files.keys()].filter((k) => k.startsWith(`${clean}/`)).sort();
    },
    put: async (p, b) => void files.set(p, b),
  };
}

interface DraftSpec {
  readonly packageName: string;
  readonly addonId: string;
  readonly version: string;
  readonly summary: string;
  readonly description?: string;
  readonly discipline?: string;
  readonly license?: string;
  readonly tags?: readonly string[];
  readonly author: AuthorRef;
}

function buildDraft(spec: DraftSpec): Map<string, Uint8Array> {
  const addonDoc = {
    format: "mutinybim-addon",
    formatVersion: 1,
    tier: "data",
    manifest: {
      id: spec.addonId,
      name: spec.addonId,
      version: spec.version,
      kernel: "^1.9.0",
      ...(spec.description ? { description: spec.description } : {}),
    },
    contributions: spec.discipline
      ? [
          {
            point: "kernel.class",
            version: 1,
            items: [
              {
                id: `${spec.addonId}.item`,
                label: spec.addonId,
                parent: "gen.generic_model",
                discipline: spec.discipline,
              },
            ],
          },
        ]
      : [],
  };
  const files = new Map<string, Uint8Array>([
    [`addons/${spec.addonId}.json`, enc(`${JSON.stringify(addonDoc)}\n`)],
    ["LICENSE", enc("Apache License 2.0 (test fixture)\n")],
  ]);
  return assemblePackage(
    {
      format: "mutinybim-package",
      formatVersion: 1,
      name: spec.packageName,
      version: spec.version,
      license: spec.license ?? "Apache-2.0",
      summary: spec.summary,
      authors: [spec.author],
      requires: { kernelContract: "^1.9.0" },
      contents: [{ type: "addon", id: spec.addonId, path: `addons/${spec.addonId}.json` }],
      rightsDeclaration: {
        basis: "own_work",
        statement: "Owned by publisher.",
        declaredBy: spec.author,
        declaredAt: "2026-12-30T00:00:00Z",
      },
      ...(spec.tags ? { tags: [...spec.tags] } : {}),
    },
    files,
    { hash: "sha512" },
  );
}

function payloadOf(files: PackageFiles): Uint8Array {
  const m = readManifestJson(files);
  if (!m.ok) throw new Error(m.reason);
  return packageSigningPayload(m.json);
}

describe("publisher identity registry validation", () => {
  it("accepts a valid ML-DSA-87 publisher identity registry", () => {
    const key = makeFakeSpki(11);
    const parsed = parsePublisherIdentityRegistry({
      format: "mutinybim-identity-registry",
      formatVersion: 1,
      issuer: "Acme Host Authority",
      updatedAt: "2026-12-30T00:00:00Z",
      publishers: [
        {
          id: "acme",
          name: "Acme Engineering Co.",
          organization: "Acme Engineering",
          subject: "acme-jane",
          scopes: ["acme"],
          keys: [{ alg: ML_DSA_87_ALG, ...key, status: "active", validFrom: "2026-01-01T00:00:00Z", validUntil: "2028-01-01T00:00:00Z" }],
        },
      ],
    });
    expect(parsed.issuer).toBe("Acme Host Authority");
    expect(parsed.publishers[0]?.provider).toBe(PACK_KEY_PROVIDER_ID);
  });

  it.each(["ed25519", "p-256", "es256", "webauthn-es256", "rsa-2048"])(
    "refuses forbidden legacy algorithm %s in publisher identity registry",
    (alg) => {
      const key = makeFakeSpki(12);
      expect(() =>
        parsePublisherIdentityRegistry({
          format: "mutinybim-identity-registry",
          formatVersion: 1,
          issuer: "Host",
          publishers: [{ id: "bad", name: "Bad", subject: "bad", keys: [{ alg, ...key }] }],
        }),
      ).toThrow(PublisherIdentityError);
      expect(() =>
        parsePublisherIdentityRegistry({
          format: "mutinybim-identity-registry",
          formatVersion: 1,
          issuer: "Host",
          publishers: [{ id: "bad", name: "Bad", subject: "bad", keys: [{ alg, ...key }] }],
        }),
      ).toThrow(/ml-dsa-87/i);
    },
  );

  it("refuses a tampered keyId, inverted validity window, or duplicate key across subjects", () => {
    const k1 = makeFakeSpki(21);
    const k2 = makeFakeSpki(22);
    expect(() =>
      parsePublisherIdentityRegistry({
        format: "mutinybim-identity-registry",
        formatVersion: 1,
        issuer: "Host",
        publishers: [{ id: "a", name: "A", subject: "a", keys: [{ alg: ML_DSA_87_ALG, publicKey: k1.publicKey, keyId: k2.keyId }] }],
      }),
    ).toThrow(/SHA-512 fingerprint/);

    expect(() =>
      parsePublisherIdentityRegistry({
        format: "mutinybim-identity-registry",
        formatVersion: 1,
        issuer: "Host",
        publishers: [
          {
            id: "a",
            name: "A",
            subject: "a",
            keys: [{ alg: ML_DSA_87_ALG, ...k1, validFrom: "2027-01-01T00:00:00Z", validUntil: "2026-01-01T00:00:00Z" }],
          },
        ],
      }),
    ).toThrow(/validFrom after validUntil/);

    expect(() =>
      parsePublisherIdentityRegistry({
        format: "mutinybim-identity-registry",
        formatVersion: 1,
        issuer: "Host",
        publishers: [
          { id: "a", name: "A", subject: "a", keys: [{ alg: ML_DSA_87_ALG, ...k1 }] },
          { id: "b", name: "B", subject: "b", keys: [{ alg: ML_DSA_87_ALG, ...k1 }] },
        ],
      }),
    ).toThrow(/two different subjects/);
  });

  it("validates registries config format strictly", () => {
    const cfg = parseRegistriesConfig({
      format: "mutinybim-registries",
      formatVersion: 1,
      identityRegistry: "./identities.json",
      registries: [{ label: "Local", location: "./reg" }],
    });
    expect(cfg.registries).toHaveLength(1);
    expect(() => parseRegistriesConfig({ format: "wrong", formatVersion: 1, registries: [] })).toThrow(RegistriesConfigError);
  });
});

describe("verified publisher identity in verifyPackage", () => {
  withMlDsa("verifies active pinned publisher, and fails closed on revoked, expired, tampered, mismatched, and unknown keys", async () => {
    const acmeKey = await generateMlDsa87Key();
    const otherKey = await generateMlDsa87Key();
    const unknownKey = await generateMlDsa87Key();
    const ACME_AUTHOR: AuthorRef = { provider: PACK_KEY_PROVIDER_ID, subject: "acme-jane", kind: "person", displayName: "J. Doe" };
    const UNKNOWN_AUTHOR: AuthorRef = { provider: PACK_KEY_PROVIDER_ID, subject: "indie-bob", kind: "person", displayName: "B. Indie" };

    const makeRegistry = (overrides: Record<string, unknown> = {}): PublisherIdentityRegistry =>
      parsePublisherIdentityRegistry({
        format: "mutinybim-identity-registry",
        formatVersion: 1,
        issuer: "Host Identity Registry",
        publishers: [
          {
            id: "acme",
            name: "Acme Engineering Co.",
            organization: "Acme Corp",
            provider: PACK_KEY_PROVIDER_ID,
            subject: "acme-jane",
            scopes: ["acme"],
            status: "active",
            keys: [
              {
                alg: ML_DSA_87_ALG,
                keyId: acmeKey.keyId,
                publicKey: base64UrlEncode(acmeKey.publicKey),
                status: "active",
                validFrom: "2026-01-01T00:00:00Z",
                validUntil: "2027-12-31T23:59:59Z",
                ...overrides,
              },
            ],
          },
        ],
      });

    const draft = buildDraft({
      packageName: "@acme/retention",
      addonId: "acme_retention",
      version: "1.0.0",
      summary: "Stormwater retention basins",
      author: ACME_AUTHOR,
    });
    const env = await signWithMlDsa87({
      payload: payloadOf(draft),
      privateKey: acmeKey.privateKey,
      publicKey: acmeKey.publicKey,
      signer: ACME_AUTHOR,
    });
    const signed = withPackageSignature(draft, env);

    // 1. Active verified publisher passes.
    const activeReg = makeRegistry();
    const activeId = new IdentityProviderRegistry(createIdentityProvidersFromPublisherRegistry(activeReg, { now: "2026-12-30T12:00:00Z" }));
    const ok = await verifyPackage(signed, { identity: activeId, publisherRegistry: activeReg, now: "2026-12-30T12:00:00Z" });
    expect(ok.ok).toBe(true);
    expect(ok.publisher).toMatchObject({
      status: "verified",
      publisherId: "acme",
      publisherName: "Acme Engineering Co.",
      organization: "Acme Corp",
      issuer: "Host Identity Registry",
    });

    // 2. Revoked key fails closed even if locally trusted!
    const revokedReg = makeRegistry({ status: "revoked", revokedAt: "2026-12-29T00:00:00Z", revokedReason: "Key compromised" });
    const localTrust = new IdentityProviderRegistry([
      createMlDsa87Provider([{ subject: ACME_AUTHOR.subject, keyId: acmeKey.keyId, publicKey: base64UrlEncode(acmeKey.publicKey) }]),
    ]);
    const revoked = await verifyPackage(signed, { identity: localTrust, publisherRegistry: revokedReg, now: "2026-12-30T12:00:00Z" });
    expect(revoked.ok).toBe(false);
    expect(revoked.publisher.status).toBe("revoked");
    expect(revoked.checks.signature.problems.join(" ")).toMatch(/Key compromised/);

    // 3. Expired key fails closed and is NEVER reported as verified!
    const expiredReg = makeRegistry({ validUntil: "2026-06-01T00:00:00Z" });
    const expiredId = new IdentityProviderRegistry(createIdentityProvidersFromPublisherRegistry(expiredReg, { now: "2026-12-30T12:00:00Z" }));
    const expired = await verifyPackage(signed, { identity: expiredId, publisherRegistry: expiredReg, now: "2026-12-30T12:00:00Z" });
    expect(expired.ok).toBe(false);
    expect(expired.publisher.status).toBe("unverified");
    expect(expired.publisher.reason).toMatch(/expired/);

    // 4. Tampered signature fails closed with status "mismatch" (NEVER "verified").
    const tamperedEnv: SignatureEnvelope = { ...env, signature: `A${env.signature.slice(1)}` };
    const tampered = new Map(signed).set("signatures/1.json", enc(JSON.stringify(tamperedEnv)));
    const tamperedRes = await verifyPackage(tampered, { identity: activeId, publisherRegistry: activeReg, now: "2026-12-30T12:00:00Z" });
    expect(tamperedRes.ok).toBe(false);
    expect(tamperedRes.publisher.status).toBe("mismatch");

    // 5. Unpinned key used by registered subject fails closed with "mismatch".
    const unpinnedEnv = await signWithMlDsa87({
      payload: payloadOf(draft),
      privateKey: otherKey.privateKey,
      publicKey: otherKey.publicKey,
      signer: ACME_AUTHOR,
    });
    const unpinnedPkg = withPackageSignature(draft, unpinnedEnv);
    const localOther = new IdentityProviderRegistry([
      createMlDsa87Provider([{ subject: ACME_AUTHOR.subject, keyId: otherKey.keyId, publicKey: base64UrlEncode(otherKey.publicKey) }]),
    ]);
    const unpinnedRes = await verifyPackage(unpinnedPkg, { identity: localOther, publisherRegistry: activeReg, now: "2026-12-30T12:00:00Z" });
    expect(unpinnedRes.ok).toBe(false);
    expect(unpinnedRes.publisher.status).toBe("mismatch");

    // 6. Scope mismatch: verified @acme publisher signs @other/pack -> fails closed with "mismatch".
    const wrongScopeDraft = buildDraft({
      packageName: "@other/pack",
      addonId: "other_pack",
      version: "1.0.0",
      summary: "Wrong scope",
      author: ACME_AUTHOR,
    });
    const wrongScopeEnv = await signWithMlDsa87({
      payload: payloadOf(wrongScopeDraft),
      privateKey: acmeKey.privateKey,
      publicKey: acmeKey.publicKey,
      signer: ACME_AUTHOR,
    });
    const wrongScopeRes = await verifyPackage(withPackageSignature(wrongScopeDraft, wrongScopeEnv), {
      identity: activeId,
      publisherRegistry: activeReg,
      now: "2026-12-30T12:00:00Z",
    });
    expect(wrongScopeRes.ok).toBe(false);
    expect(wrongScopeRes.publisher.status).toBe("mismatch");
    expect(wrongScopeRes.publisher.reason).toMatch(/@acme/);

    // 7. Unknown key on unregistered scope reports "unverified" (passes only when locally trusted).
    const indieDraft = buildDraft({
      packageName: "@indie/shed",
      addonId: "indie_shed",
      version: "1.0.0",
      summary: "Indie garden shed",
      author: UNKNOWN_AUTHOR,
    });
    const indieEnv = await signWithMlDsa87({
      payload: payloadOf(indieDraft),
      privateKey: unknownKey.privateKey,
      publicKey: unknownKey.publicKey,
      signer: UNKNOWN_AUTHOR,
    });
    const indieSigned = withPackageSignature(indieDraft, indieEnv);
    const indieWithHostOnly = await verifyPackage(indieSigned, { identity: activeId, publisherRegistry: activeReg, now: "2026-12-30T12:00:00Z" });
    expect(indieWithHostOnly.ok).toBe(false);
    expect(indieWithHostOnly.publisher.status).toBe("unverified");

    const indieLocalTrust = new IdentityProviderRegistry([
      createMlDsa87Provider([{ subject: UNKNOWN_AUTHOR.subject, keyId: unknownKey.keyId, publicKey: base64UrlEncode(unknownKey.publicKey) }]),
    ]);
    const indieTrusted = await verifyPackage(indieSigned, { identity: indieLocalTrust, publisherRegistry: activeReg, now: "2026-12-30T12:00:00Z" });
    expect(indieTrusted.ok).toBe(true);
    expect(indieTrusted.publisher.status).toBe("unverified");

    // 8. Forbidden algorithm signature is refused fail closed.
    const edEnv: SignatureEnvelope = {
      v: 1,
      alg: "ed25519",
      provider: PACK_KEY_PROVIDER_ID,
      keyId: acmeKey.keyId,
      signer: ACME_AUTHOR,
      payloadDigest: payloadDigest(payloadOf(draft)),
      signature: "AAAA",
    };
    const edPkg = new Map(draft).set("signatures/1.json", enc(JSON.stringify(edEnv)));
    const edRes = await verifyPackage(edPkg, { identity: activeId, publisherRegistry: activeReg, now: "2026-12-30T12:00:00Z" });
    expect(edRes.ok).toBe(false);
    expect(edRes.publisher.status).toBe("mismatch");
  });
});

describe("static registry search (metadata only)", () => {
  withMlDsa("publishes searchable catalog metadata, ranks multi-word queries deterministically, filters, and never downloads .tgz bytes", async () => {
    const acmeKey = await generateMlDsa87Key();
    const indieKey = await generateMlDsa87Key();
    const revokedKey = await generateMlDsa87Key();
    const ACME: AuthorRef = { provider: PACK_KEY_PROVIDER_ID, subject: "acme-jane", kind: "person", displayName: "J. Doe" };
    const INDIE: AuthorRef = { provider: PACK_KEY_PROVIDER_ID, subject: "indie-bob", kind: "person", displayName: "B. Indie" };
    const REVOKED: AuthorRef = { provider: PACK_KEY_PROVIDER_ID, subject: "bad-actor", kind: "person", displayName: "Revoked Pub" };

    const regA = memoryStore();
    const regB = memoryStore();

    const publishSigned = async (
      store: RegistryStore,
      registryName: string,
      spec: DraftSpec,
      key: Awaited<ReturnType<typeof generateMlDsa87Key>>,
    ) => {
      const files = buildDraft(spec);
      const env = await signWithMlDsa87({
        payload: payloadOf(files),
        privateKey: key.privateKey,
        publicKey: key.publicKey,
        signer: spec.author,
      });
      const tgz = await packPackageTgz(withPackageSignature(files, env), CODEC);
      await publishToRegistry(store, tgz, { now: () => "2026-12-30T10:00:00Z", registryName, codec: CODEC });
    };

    await publishSigned(
      regA,
      "Acme Registry",
      {
        packageName: "@acme/retention",
        addonId: "acme_retention",
        version: "1.0.0",
        summary: "Stormwater retention basin classes",
        description: "Civil stormwater detention and retention pond elements",
        discipline: "civil",
        tags: ["stormwater", "civil", "detention"],
        author: ACME,
      },
      acmeKey,
    );

    await publishSigned(
      regA,
      "Acme Registry",
      {
        packageName: "@acme/planter",
        addonId: "acme_planter",
        version: "0.2.0",
        summary: "Site planter boxes with drainage volume",
        description: "Landscape planter with optional stormwater retention soil",
        discipline: "architecture",
        tags: ["landscape", "planter"],
        author: ACME,
      },
      acmeKey,
    );

    await publishSigned(
      regB,
      "Community Registry",
      {
        packageName: "@indie/retention-guide",
        addonId: "indie_retention",
        version: "0.5.0",
        summary: "Community retention wall notes",
        discipline: "structural",
        license: "MIT",
        tags: ["stormwater", "community"],
        author: INDIE,
      },
      indieKey,
    );

    await publishSigned(
      regB,
      "Community Registry",
      {
        packageName: "@bad/retention-old",
        addonId: "bad_retention",
        version: "0.1.0",
        summary: "Old stormwater retention pack",
        tags: ["stormwater"],
        author: REVOKED,
      },
      revokedKey,
    );

    const publisherRegistry = parsePublisherIdentityRegistry({
      format: "mutinybim-identity-registry",
      formatVersion: 1,
      issuer: "Host Authority",
      publishers: [
        {
          id: "acme",
          name: "Acme Engineering",
          provider: PACK_KEY_PROVIDER_ID,
          subject: "acme-jane",
          scopes: ["acme"],
          keys: [{ alg: ML_DSA_87_ALG, keyId: acmeKey.keyId, publicKey: base64UrlEncode(acmeKey.publicKey) }],
        },
        {
          id: "bad",
          name: "Revoked Corp",
          provider: PACK_KEY_PROVIDER_ID,
          subject: "bad-actor",
          scopes: ["bad"],
          keys: [
            {
              alg: ML_DSA_87_ALG,
              keyId: revokedKey.keyId,
              publicKey: base64UrlEncode(revokedKey.publicKey),
              status: "revoked",
              revokedReason: "Compromised signing key",
            },
          ],
        },
      ],
    });

    // Clear counters before searching to prove search NEVER calls getBytes!
    regA.getBytesCalls.length = 0;
    regB.getBytesCalls.length = 0;

    const sources: RegistrySource[] = [
      { id: "local://acme", transport: regA },
      { id: "local://community", transport: regB },
    ];

    // Multi-word search across multiple registries with deterministic ranking.
    const report = await searchRegistries(sources, {
      query: "retention stormwater",
      publisherRegistry,
      now: "2026-12-30T12:00:00Z",
    });
    expect(regA.getBytesCalls).toEqual([]);
    expect(regB.getBytesCalls).toEqual([]);
    expect(report.registries.every((r) => r.ok)).toBe(true);
    // Exact name match @acme/retention ranks first!
    expect(report.hits[0]?.name).toBe("@acme/retention");
    expect(report.hits[0]?.publisher.status).toBe("verified");
    expect(report.hits.find((h) => h.name === "@indie/retention-guide")?.publisher.status).toBe("unverified");
    expect(report.hits.find((h) => h.name === "@bad/retention-old")?.publisher.status).toBe("revoked");

    // --verified-only returns ONLY verified publishers.
    const verifiedOnly = await searchRegistries(sources, {
      query: "retention",
      verifiedOnly: true,
      publisherRegistry,
      now: "2026-12-30T12:00:00Z",
    });
    expect(verifiedOnly.hits.map((h) => h.name)).toEqual(["@acme/retention", "@acme/planter"]);

    // --verified-only without identity registry fails closed (0 hits).
    const noRegistryVerifiedOnly = await searchRegistries(sources, { query: "retention", verifiedOnly: true });
    expect(noRegistryVerifiedOnly.hits).toEqual([]);

    // Filters: tag, category, author, license.
    const byLicense = await searchRegistries(sources, { license: "MIT", publisherRegistry });
    expect(byLicense.hits.map((h) => h.name)).toEqual(["@indie/retention-guide"]);

    const byCat = await searchRegistries(sources, { category: "civil", tags: ["stormwater"], author: "acme" });
    expect(byCat.hits.map((h) => h.name)).toEqual(["@acme/retention"]);

    // Yanking hides package by default unless includeYanked: true.
    await markRegistryVersion(regA, "@acme/planter", "0.2.0", "yank", {
      now: () => "2026-12-30T13:00:00Z",
      reason: "Superseded",
      registryName: "Acme Registry",
    });
    const afterYank = await searchRegistry({ id: "local://acme", transport: regA }, { query: "planter" });
    expect(afterYank.hits).toEqual([]);
    const withYanked = await searchRegistry({ id: "local://acme", transport: regA }, { query: "planter", includeYanked: true });
    expect(withYanked.hits.map((h) => h.name)).toEqual(["@acme/planter"]);
    expect(withYanked.hits[0]?.yanked).toBe(true);

    // Fallback: pre-catalog registry (catalog.json deleted) still works via listPaths("index").
    regA.files.delete("catalog.json");
    const fallback = await searchRegistry({ id: "local://acme", transport: regA }, { query: "retention", publisherRegistry });
    expect(fallback.hits.map((h) => h.name)).toEqual(["@acme/retention"]);
    expect(fallback.hits[0]?.publisher.status).toBe("verified");
    expect(regA.getBytesCalls).toEqual([]);
  });
});
