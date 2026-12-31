import { z } from "zod";
import { IdentityProviderRegistry } from "@permitzip/bim-kernel";
import { fileHash, fileText, type PackageCodec, type PackageFiles, unpackPackageTgz } from "../package/files";
import type { PackageManifest } from "../package/manifest";
import { forbiddenSignatureProblems, readSignatures, type ReadSignature } from "../package/signing";
import { verifyPackage } from "../package/verify";
import {
  REGISTRY_CATALOG_FORMAT,
  REGISTRY_CATALOG_VERSION,
  REGISTRY_FORMAT,
  REGISTRY_PROTOCOL_VERSION,
  RegistryClient,
  RegistryError,
  compareSemver,
  registryCatalogSchema,
  registryIndexSchema,
  registryInfoSchema,
  registryPaths,
  versionStatus,
  type RegistryCatalog,
  type RegistryCatalogEntry,
  type RegistryIndex,
  type RegistryInfo,
  type RegistrySignerMeta,
  type RegistryTransport,
  type RegistryVersion,
} from "./index";

/**
 * The write side of a static registry (SCRIPTING-PROPOSAL §5.6): publish a
 * signed package, yank or unyank a version, as plain files a bucket, GitHub
 * Pages or a company file server serves. What it writes reads back through
 * `RegistryClient` unchanged.
 *
 * Publishing checks the package offline (manifest, file hashes, contents)
 * and that a person signed it. It can't check whose signature it is: that
 * needs the signer's key log, which the installer has (install verifies
 * signatures against the providers it trusts). A version never changes:
 * publishing it again with the same bytes does nothing; with other bytes it
 * is refused. Removing a version (a moderator's tombstone) is a hosted
 * registry's, not this writer's.
 */

/** Where the registry's files are written. `put` creates folders as needed. */
export interface RegistryStore extends RegistryTransport {
  put(path: string, bytes: Uint8Array): Promise<void>;
}

export interface RegistryPublishOptions {
  readonly now: () => string;
  /** The name `registry.json` gets when this is its first package ("Acme scripts"). */
  readonly registryName: string;
  readonly codec?: PackageCodec;
  readonly subtle?: SubtleCrypto | null;
}

export interface RegistryPublishResult {
  readonly name: string;
  readonly version: string;
  readonly digest: string;
  /** `already_published`: the same bytes were there; nothing was written. */
  readonly status: "published" | "already_published";
  readonly signatures: number;
}

const json = (v: unknown) => new TextEncoder().encode(`${JSON.stringify(v, null, 2)}\n`);

async function readInfo(store: RegistryStore, client: RegistryClient, registryName: string): Promise<RegistryInfo | null> {
  if ((await store.getText(registryPaths.info())) === null) return null;
  const info = await client.info();
  if (info.protocolVersion > REGISTRY_PROTOCOL_VERSION) throw new RegistryError("invalid", `${registryName} uses registry protocol ${info.protocolVersion}; this kit writes protocol ${REGISTRY_PROTOCOL_VERSION}. Update the kit to publish here.`);
  return info;
}

async function readIndex(client: RegistryClient, name: string): Promise<RegistryIndex> {
  try {
    return await client.index(name);
  } catch (err) {
    if (err instanceof RegistryError && err.code === "not_found") return { name, versions: [] };
    throw err;
  }
}

async function writeIndex(store: RegistryStore, index: RegistryIndex): Promise<void> {
  const sorted: RegistryIndex = { ...index, versions: [...index.versions].sort((a, b) => compareSemver(a.version, b.version)) };
  registryIndexSchema.parse(sorted);
  await store.put(registryPaths.index(index.name), json(sorted));
}

interface PackageSearchMetadata {
  readonly summary?: string;
  readonly description?: string;
  readonly license: string;
  readonly tags?: readonly string[];
  readonly categories?: readonly string[];
  readonly authors: PackageManifest["authors"];
  readonly signers: readonly RegistrySignerMeta[];
  readonly contentTypes: readonly string[];
}

const addonMetadataSchema = z.object({
  manifest: z.object({ description: z.string().optional() }).optional(),
  contributions: z
    .array(z.object({ items: z.array(z.object({ discipline: z.string().optional() })).optional() }))
    .optional(),
});

function extractPackageMetadata(manifest: PackageManifest, files: PackageFiles, signatures: readonly ReadSignature[]): PackageSearchMetadata {
  const categories = new Set<string>();
  const descriptions: string[] = [];
  const contentTypes = [...new Set(manifest.contents.map((c) => c.type))].sort();
  for (const c of manifest.contents) {
    if (c.type !== "addon") continue;
    const raw = fileText(files, c.path);
    if (!raw) continue;
    try {
      const parsed = addonMetadataSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) continue;
      const doc = parsed.data;
      if (doc.manifest?.description?.trim()) {
        descriptions.push(doc.manifest.description.trim());
      }
      for (const contrib of doc.contributions ?? []) {
        for (const item of contrib.items ?? []) {
          if (item.discipline?.trim()) {
            categories.add(item.discipline.trim().toLowerCase());
          }
        }
      }
    } catch {
      // Non-JSON add-on files are already surfaced by conformance; skip optional metadata extraction.
    }
  }
  const signers: RegistrySignerMeta[] = [];
  const seenSigner = new Set<string>();
  for (const sig of signatures) {
    if (!sig.ok) continue;
    const e = sig.envelope;
    const k = `${e.provider}\u0000${e.signer.subject}\u0000${e.keyId}\u0000${e.alg}`;
    if (seenSigner.has(k)) continue;
    seenSigner.add(k);
    signers.push({
      provider: e.provider,
      subject: e.signer.subject,
      keyId: e.keyId,
      alg: e.alg,
      ...(e.signer.displayName ? { displayName: e.signer.displayName } : {}),
    });
  }
  const description = descriptions.length > 0 ? descriptions.join(" ").slice(0, 2000) : undefined;
  return {
    ...(manifest.summary ? { summary: manifest.summary } : {}),
    ...(description ? { description } : {}),
    license: manifest.license,
    ...(manifest.tags && manifest.tags.length > 0 ? { tags: [...manifest.tags] } : {}),
    ...(categories.size > 0 ? { categories: [...categories].sort() } : {}),
    authors: manifest.authors,
    signers,
    contentTypes,
  };
}

function catalogEntryFromIndex(index: RegistryIndex): RegistryCatalogEntry {
  const sortedDesc = [...index.versions].sort((a, b) => compareSemver(b.version, a.version));
  const available = sortedDesc.filter((v) => versionStatus(v) === "available");
  const yanked = sortedDesc.filter((v) => versionStatus(v) === "yanked");
  const chosen = available[0] ?? yanked[0] ?? null;
  const allRemoved = sortedDesc.length > 0 && available.length === 0 && yanked.length === 0;
  const allYanked = sortedDesc.length > 0 && available.length === 0 && yanked.length > 0;
  return {
    name: index.name,
    ...(chosen ? { latestVersion: chosen.version, digest: chosen.digest, publishedAt: chosen.publishedAt } : {}),
    versionsCount: index.versions.length,
    ...(index.license ? { license: index.license } : {}),
    ...(index.summary ? { summary: index.summary } : {}),
    ...(index.description ? { description: index.description } : {}),
    ...(index.tags && index.tags.length > 0 ? { tags: index.tags } : {}),
    ...(index.categories && index.categories.length > 0 ? { categories: index.categories } : {}),
    ...(index.authors && index.authors.length > 0 ? { authors: index.authors } : {}),
    ...(index.signers && index.signers.length > 0 ? { signers: index.signers } : {}),
    ...(index.contentTypes && index.contentTypes.length > 0 ? { contentTypes: index.contentTypes } : {}),
    ...(allYanked ? { yanked: true } : {}),
    ...(allRemoved ? { removed: true } : {}),
  };
}

async function upsertCatalog(
  store: RegistryStore,
  client: RegistryClient,
  registryName: string,
  index: RegistryIndex,
  now: string,
): Promise<void> {
  const existing = await client.catalog();
  const nextEntry = catalogEntryFromIndex(index);
  const others = (existing?.packages ?? []).filter((p) => p.name !== index.name);
  const packages = [...others, nextEntry].sort((a, b) => a.name.localeCompare(b.name, "en"));
  const catalog: RegistryCatalog = {
    format: REGISTRY_CATALOG_FORMAT,
    formatVersion: REGISTRY_CATALOG_VERSION,
    registryName: existing?.registryName ?? registryName,
    updatedAt: now,
    packages,
  };
  registryCatalogSchema.parse(catalog);
  await store.put(registryPaths.catalog(), json(catalog));
}

/** Publishes one signed package (`.tgz` bytes) to the registry. Refusals are `RegistryError`s in words. */
export async function publishToRegistry(store: RegistryStore, tgz: Uint8Array, opts: RegistryPublishOptions): Promise<RegistryPublishResult> {
  const files = await unpackPackageTgz(tgz, opts.codec);
  // Signatures are counted here and checked by whoever installs (they hold the key logs).
  const verification = await verifyPackage(files, { identity: new IdentityProviderRegistry(), ...(opts.subtle !== undefined ? { subtle: opts.subtle } : {}) });
  const { manifest, digest } = verification;
  const c = verification.checks;
  const problems = [c.manifest, c.hashes, c.conformance].flatMap((check) => (check.status === "fail" ? check.problems : []));
  if (!manifest || !digest || problems.length > 0) throw new RegistryError("invalid", `Not published: ${problems.join(" ") || "the package can't be read."}`);
  const signatures = readSignatures(files);
  if (signatures.length === 0) throw new RegistryError("invalid", "Not published: nobody signed this package. A person among its authors signs it to publish it.");
  const unreadable = signatures.find((s) => !s.ok);
  if (unreadable && !unreadable.ok) throw new RegistryError("invalid", `Not published: ${unreadable.path} isn't a signature this kit can read (${unreadable.reason}).`);
  const forbidden = forbiddenSignatureProblems(files);
  if (forbidden.length > 0) throw new RegistryError("invalid", `Not published: ${forbidden.join(" ")}`);

  const client = new RegistryClient(store, opts.registryName);
  const info = await readInfo(store, client, opts.registryName);
  const index = await readIndex(client, manifest.name);
  const archive = { hash: fileHash(tgz), size: tgz.length };
  const existing = index.versions.find((v) => v.version === manifest.version);
  if (existing) {
    if (existing.digest === digest && existing.archive.hash === archive.hash) return { name: manifest.name, version: manifest.version, digest, status: "already_published", signatures: signatures.length };
    throw new RegistryError("mismatch", `${manifest.name} ${manifest.version} is already in ${info?.name ?? opts.registryName} with other contents. A published version never changes: bump the version and publish again.`);
  }
  if (!info) await store.put(registryPaths.info(), json(registryInfoSchema.parse({ format: REGISTRY_FORMAT, protocolVersion: REGISTRY_PROTOCOL_VERSION, name: opts.registryName, identityProviders: [] })));
  // The archive first: an index never lists a file that isn't there.
  await store.put(registryPaths.archive(manifest.name, manifest.version), tgz);
  const publishedAt = opts.now();
  const entry: RegistryVersion = { version: manifest.version, digest, archive, publishedAt, signatures: signatures.length };
  const nextVersions = [...index.versions, entry];
  const highestAvailable = nextVersions.filter((v) => versionStatus(v) === "available").sort((a, b) => compareSemver(b.version, a.version))[0];
  const meta = !highestAvailable || highestAvailable.version === entry.version
    ? extractPackageMetadata(manifest, files, signatures)
    : null;
  const nextIndex: RegistryIndex = {
    ...index,
    ...(meta
      ? {
          ...(meta.summary ? { summary: meta.summary } : {}),
          ...(meta.description ? { description: meta.description } : {}),
          license: meta.license,
          ...(meta.tags ? { tags: [...meta.tags] } : {}),
          ...(meta.categories ? { categories: [...meta.categories] } : {}),
          authors: meta.authors,
          ...(meta.signers.length > 0 ? { signers: [...meta.signers] } : {}),
          ...(meta.contentTypes.length > 0 ? { contentTypes: [...meta.contentTypes] } : {}),
        }
      : {}),
    versions: nextVersions,
  };
  await writeIndex(store, nextIndex);
  await upsertCatalog(store, client, info?.name ?? opts.registryName, nextIndex, publishedAt);
  return { name: manifest.name, version: manifest.version, digest, status: "published", signatures: signatures.length };
}

/**
 * Yank (the publisher pulls a version: still usable where pinned, with a
 * warning) or unyank one. A version a moderator removed stays removed.
 */
export async function markRegistryVersion(store: RegistryStore, name: string, version: string, mark: "yank" | "unyank", opts: { readonly now: () => string; readonly reason?: string; readonly registryName: string }): Promise<RegistryVersion> {
  const client = new RegistryClient(store, opts.registryName);
  const index = await client.index(name);
  const entry = index.versions.find((v) => v.version === version);
  if (!entry) throw new RegistryError("not_found", `${opts.registryName} has no ${name} ${version}.`);
  if (entry.removed) throw new RegistryError("removed", `${name} ${version} was removed from ${opts.registryName} (${entry.removed.reason}); only its moderator can change that.`);
  const reason = opts.reason?.trim();
  const stampedAt = opts.now();
  const { yanked: _was, ...rest } = entry;
  const next: RegistryVersion = mark === "yank" ? { ...rest, yanked: { at: stampedAt, ...(reason ? { reason } : {}) } } : rest;
  const nextIndex: RegistryIndex = { ...index, versions: index.versions.map((v) => (v.version === version ? next : v)) };
  await writeIndex(store, nextIndex);
  await upsertCatalog(store, client, opts.registryName, nextIndex, stampedAt);
  return next;
}
