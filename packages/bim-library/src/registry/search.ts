// SPDX-License-Identifier: Apache-2.0
import type { AuthorRef } from "@permitzip/bim-kernel";
import { splitPackageName } from "../package/manifest";
import {
  resolvePublisherIdentity,
  type PublisherIdentityRegistry,
  type PublisherVerificationResult,
} from "../package/publisher-identity";
import {
  RegistryClient,
  RegistryError,
  compareSemver,
  versionStatus,
  type RegistryCatalogEntry,
  type RegistryIndex,
  type RegistryTransport,
} from "./index";

/**
 * Pure metadata-only search over one or more static MutinyBIM registries
 * (Issue #2271, later step 1).
 *
 * Security & trust invariants:
 * - Reads metadata ONLY (`registry.json`, `catalog.json`, `index/<scope>/<name>.json`).
 *   NEVER calls `transport.getBytes`, NEVER downloads `.tgz` archives, NEVER executes
 *   pack code, and NEVER installs or modifies model trust state.
 * - Publisher verification status is evaluated fail-closed through the host's
 *   `PublisherIdentityRegistry` (`"verified" | "unverified" | "revoked" | "mismatch"`).
 */

export interface RegistrySource {
  /** Location identifier (directory path or URL) shown in search results. */
  readonly id: string;
  /** Optional friendly label overriding `registry.json`'s name in error messages. */
  readonly label?: string;
  readonly transport: RegistryTransport;
  /** Optional per-source publisher identity registry override (falls back to `options.publisherRegistry`). */
  readonly publisherRegistry?: PublisherIdentityRegistry;
}

export interface RegistrySearchOptions {
  /** Multi-word query string or pre-split words. Empty/omitted matches all non-removed packages. */
  readonly query?: string | readonly string[];
  /** Filter by tag(s) (case-insensitive exact match; all listed tags must be present). */
  readonly tags?: readonly string[];
  /** Filter by category (case-insensitive exact match). */
  readonly category?: string;
  /** Filter by author (case-insensitive substring over author subject, displayName, or verified publisher id/name). */
  readonly author?: string;
  /** Filter by SPDX license (case-insensitive substring/exact match). */
  readonly license?: string;
  /** Only return hits whose publisher resolved as `"verified"`. Fails closed (0 hits) when no identity registry is provided. */
  readonly verifiedOnly?: boolean;
  /** Include packages whose versions are all yanked (default false). Removed packages are never returned. */
  readonly includeYanked?: boolean;
  /** Host identity registry used to resolve verified publisher status on each hit. */
  readonly publisherRegistry?: PublisherIdentityRegistry;
  /** ISO 8601 timestamp for evaluating publisher key validity windows. */
  readonly now?: string;
  /** Maximum number of hits to return (default 50, max 500). */
  readonly limit?: number;
}

export interface RegistrySearchHit {
  readonly name: string;
  readonly scope: string;
  readonly shortName: string;
  readonly version: string | null;
  readonly digest: string | null;
  readonly publishedAt: string | null;
  readonly license: string | null;
  readonly summary: string | null;
  readonly description: string | null;
  readonly tags: readonly string[];
  readonly categories: readonly string[];
  readonly authors: readonly AuthorRef[];
  readonly contentTypes: readonly string[];
  readonly registry: { readonly id: string; readonly name: string };
  readonly publisher: PublisherVerificationResult;
  readonly score: number;
  readonly matchedFields: readonly string[];
  readonly yanked: boolean;
}

export interface RegistrySearchSourceStatus {
  readonly id: string;
  readonly name: string | null;
  readonly ok: boolean;
  readonly packageCount: number;
  readonly error?: string;
}

export interface RegistrySearchReport {
  readonly query: string;
  readonly terms: readonly string[];
  readonly total: number;
  readonly hits: readonly RegistrySearchHit[];
  readonly registries: readonly RegistrySearchSourceStatus[];
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;

function normalizeTerms(query: string | readonly string[] | undefined): { raw: string; terms: string[] } {
  if (!query) return { raw: "", terms: [] };
  const raw = typeof query === "string" ? query.trim() : query.join(" ").trim();
  if (!raw) return { raw: "", terms: [] };
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const part of raw.toLowerCase().split(/\s+/).filter(Boolean)) {
    if (!seen.has(part)) {
      seen.add(part);
      terms.push(part);
    }
  }
  return { raw, terms };
}

function entryFromIndex(index: RegistryIndex): RegistryCatalogEntry {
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
    ...(index.tags ? { tags: index.tags } : {}),
    ...(index.categories ? { categories: index.categories } : {}),
    ...(index.authors ? { authors: index.authors } : {}),
    ...(index.signers ? { signers: index.signers } : {}),
    ...(index.contentTypes ? { contentTypes: index.contentTypes } : {}),
    ...(allYanked ? { yanked: true } : {}),
    ...(allRemoved ? { removed: true } : {}),
  };
}

function evaluateEntryPublisher(
  entry: RegistryCatalogEntry,
  publisherRegistry: PublisherIdentityRegistry | undefined,
  now: string | undefined,
): PublisherVerificationResult {
  if (!publisherRegistry) {
    return { status: "unverified", reason: "No host identity registry was provided." };
  }
  const opts = now !== undefined ? { now } : {};
  const signers = entry.signers ?? [];
  if (signers.length > 0) {
    const evaluated = signers.map((s) =>
      resolvePublisherIdentity(
        publisherRegistry,
        { provider: s.provider, subject: s.subject, keyId: s.keyId, alg: s.alg, packageName: entry.name },
        opts,
      ),
    );
    const revoked = evaluated.find((r) => r.status === "revoked");
    if (revoked) return revoked;
    const mismatch = evaluated.find((r) => r.status === "mismatch");
    if (mismatch) return mismatch;
    const verified = evaluated.find((r) => r.status === "verified");
    if (verified) return verified;
    return (
      evaluated[0] ?? {
        status: "unverified",
        issuer: publisherRegistry.issuer,
        reason: "Registry metadata lists no signer key id to verify against the host identity registry.",
      }
    );
  }

  // Older index without signer key metadata: never verified, but still check author revocation or scope mismatch.
  const firstAuthor = entry.authors?.[0];
  if (firstAuthor) {
    return resolvePublisherIdentity(
      publisherRegistry,
      { provider: firstAuthor.provider, subject: firstAuthor.subject, packageName: entry.name },
      opts,
    );
  }
  return {
    status: "unverified",
    issuer: publisherRegistry.issuer,
    reason: "Registry metadata lists no signer key id to verify against the host identity registry.",
  };
}

async function loadRegistryEntries(source: RegistrySource): Promise<{ registryName: string; entries: RegistryCatalogEntry[] }> {
  const client = new RegistryClient(source.transport, source.label ?? source.id);
  const info = await client.info();
  const catalogPath = info.catalogPath ?? "catalog.json";
  const catalog = await client.catalog(catalogPath);
  if (catalog) {
    return { registryName: info.name, entries: [...catalog.packages] };
  }

  // Fallback 1: explicit package list in `registry.json`.
  if (info.packages && info.packages.length > 0) {
    const entries: RegistryCatalogEntry[] = [];
    for (const pkgName of info.packages) {
      const idx = await client.index(pkgName);
      entries.push(entryFromIndex(idx));
    }
    return { registryName: info.name, entries };
  }

  // Fallback 2: directory listing of `index/<scope>/<name>.json` (for pre-catalog local registries).
  if (source.transport.listPaths) {
    const paths = (await source.transport.listPaths("index"))
      .filter((p) => p.endsWith(".json"))
      .sort((a, b) => a.localeCompare(b, "en"));
    const entries: RegistryCatalogEntry[] = [];
    for (const rel of paths) {
      const match = /^index\/([a-z0-9][a-z0-9-]{0,63})\/([a-z0-9][a-z0-9._-]{0,99})\.json$/.exec(rel);
      if (!match?.[1] || !match[2]) continue;
      const idx = await client.index(`@${match[1]}/${match[2]}`);
      entries.push(entryFromIndex(idx));
    }
    return { registryName: info.name, entries };
  }

  throw new RegistryError(
    "not_found",
    `${info.name} (${source.id}) has no ${catalogPath} search index and doesn't list packages in registry.json.`,
  );
}

interface ScoredMatch {
  readonly matched: boolean;
  readonly score: number;
  readonly matchedFields: readonly string[];
}

function scoreEntry(
  entry: RegistryCatalogEntry,
  scope: string,
  shortName: string,
  publisher: PublisherVerificationResult,
  rawQuery: string,
  terms: readonly string[],
): ScoredMatch {
  const nameLower = entry.name.toLowerCase();
  const shortLower = shortName.toLowerCase();
  const scopeLower = scope.toLowerCase();
  const summaryLower = (entry.summary ?? "").toLowerCase();
  const descLower = (entry.description ?? "").toLowerCase();
  const tagsLower = (entry.tags ?? []).map((t) => t.toLowerCase());
  const catsLower = (entry.categories ?? []).map((c) => c.toLowerCase());
  const authorsLower = [
    ...(entry.authors ?? []).flatMap((a) => [a.subject.toLowerCase(), (a.displayName ?? "").toLowerCase()].filter(Boolean)),
    ...(publisher.publisherId ? [publisher.publisherId.toLowerCase()] : []),
    ...(publisher.publisherName ? [publisher.publisherName.toLowerCase()] : []),
    ...(publisher.organization ? [publisher.organization.toLowerCase()] : []),
  ];
  const licenseLower = (entry.license ?? "").toLowerCase();

  if (terms.length === 0) {
    return { matched: true, score: publisher.status === "verified" ? 5 : 0, matchedFields: [] };
  }

  let totalScore = 0;
  const fields = new Set<string>();
  const rawLower = rawQuery.toLowerCase();
  if (rawLower === nameLower || rawLower === shortLower) {
    totalScore += 100;
    fields.add("name");
  }

  for (const term of terms) {
    let termScore = 0;
    if (nameLower === term || shortLower === term) {
      termScore += 60;
      fields.add("name");
    } else if (shortLower.startsWith(term) || nameLower.startsWith(term)) {
      termScore += 40;
      fields.add("name");
    } else if (nameLower.includes(term) || scopeLower.includes(term)) {
      termScore += 25;
      fields.add("name");
    }

    if (tagsLower.some((t) => t === term)) {
      termScore += 35;
      fields.add("tags");
    } else if (tagsLower.some((t) => t.includes(term))) {
      termScore += 15;
      fields.add("tags");
    }

    if (catsLower.some((c) => c === term)) {
      termScore += 25;
      fields.add("categories");
    } else if (catsLower.some((c) => c.includes(term))) {
      termScore += 10;
      fields.add("categories");
    }

    if (summaryLower.includes(term)) {
      termScore += 20;
      fields.add("summary");
    }

    if (authorsLower.some((a) => a.includes(term))) {
      termScore += 18;
      fields.add("authors");
    }

    if (descLower.includes(term)) {
      termScore += 12;
      fields.add("description");
    }

    if (licenseLower.includes(term)) {
      termScore += 8;
      fields.add("license");
    }

    if (termScore === 0) {
      return { matched: false, score: 0, matchedFields: [] };
    }
    totalScore += termScore;
  }

  if (publisher.status === "verified") {
    totalScore += 5;
  }

  return { matched: true, score: totalScore, matchedFields: [...fields].sort() };
}

function matchesFilters(
  entry: RegistryCatalogEntry,
  publisher: PublisherVerificationResult,
  options: RegistrySearchOptions,
): boolean {
  if (entry.removed) return false;
  if (entry.yanked && !options.includeYanked) return false;
  if (options.verifiedOnly && publisher.status !== "verified") return false;

  if (options.tags && options.tags.length > 0) {
    const entryTags = new Set((entry.tags ?? []).map((t) => t.toLowerCase()));
    for (const wanted of options.tags) {
      if (!entryTags.has(wanted.trim().toLowerCase())) return false;
    }
  }

  if (options.category) {
    const wanted = options.category.trim().toLowerCase();
    const cats = (entry.categories ?? []).map((c) => c.toLowerCase());
    if (!cats.includes(wanted)) return false;
  }

  if (options.author) {
    const wanted = options.author.trim().toLowerCase();
    const candidates = [
      ...(entry.authors ?? []).flatMap((a) => [a.subject.toLowerCase(), (a.displayName ?? "").toLowerCase()]),
      (publisher.publisherId ?? "").toLowerCase(),
      (publisher.publisherName ?? "").toLowerCase(),
      (publisher.organization ?? "").toLowerCase(),
    ].filter(Boolean);
    if (!candidates.some((c) => c.includes(wanted))) return false;
  }

  if (options.license) {
    const wanted = options.license.trim().toLowerCase();
    if (!(entry.license ?? "").toLowerCase().includes(wanted)) return false;
  }

  return true;
}

/** Searches a single static registry (metadata only). */
export async function searchRegistry(
  source: RegistrySource,
  options: RegistrySearchOptions = {},
): Promise<RegistrySearchReport> {
  return searchRegistries([source], options);
}

/** Searches one or more static registries (metadata only) and returns deterministically ranked hits. */
export async function searchRegistries(
  sources: readonly RegistrySource[],
  options: RegistrySearchOptions = {},
): Promise<RegistrySearchReport> {
  const { raw, terms } = normalizeTerms(options.query);
  const limit = Math.max(1, Math.min(options.limit ?? DEFAULT_LIMIT, MAX_LIMIT));
  const statuses: RegistrySearchSourceStatus[] = [];
  const hits: RegistrySearchHit[] = [];

  for (const source of sources) {
    try {
      const { registryName, entries } = await loadRegistryEntries(source);
      statuses.push({ id: source.id, name: registryName, ok: true, packageCount: entries.length });
      const pubRegistry = source.publisherRegistry ?? options.publisherRegistry;
      for (const entry of entries) {
        const parts = splitPackageName(entry.name);
        if (!parts) continue;
        const publisher = evaluateEntryPublisher(entry, pubRegistry, options.now);
        if (!matchesFilters(entry, publisher, options)) continue;
        const scored = scoreEntry(entry, parts.scope, parts.name, publisher, raw, terms);
        if (!scored.matched) continue;
        hits.push({
          name: entry.name,
          scope: parts.scope,
          shortName: parts.name,
          version: entry.latestVersion ?? null,
          digest: entry.digest ?? null,
          publishedAt: entry.publishedAt ?? null,
          license: entry.license ?? null,
          summary: entry.summary ?? null,
          description: entry.description ?? null,
          tags: entry.tags ? [...entry.tags] : [],
          categories: entry.categories ? [...entry.categories] : [],
          authors: entry.authors ? [...entry.authors] : [],
          contentTypes: entry.contentTypes ? [...entry.contentTypes] : [],
          registry: { id: source.id, name: registryName },
          publisher,
          score: scored.score,
          matchedFields: scored.matchedFields,
          yanked: entry.yanked === true,
        });
      }
    } catch (err) {
      statuses.push({
        id: source.id,
        name: source.label ?? null,
        ok: false,
        packageCount: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const av = a.publisher.status === "verified" ? 1 : 0;
    const bv = b.publisher.status === "verified" ? 1 : 0;
    if (bv !== av) return bv - av;
    const byName = a.name.localeCompare(b.name, "en");
    if (byName !== 0) return byName;
    return a.registry.id.localeCompare(b.registry.id, "en");
  });

  return {
    query: raw,
    terms,
    total: hits.length,
    hits: hits.slice(0, limit),
    registries: statuses,
  };
}
