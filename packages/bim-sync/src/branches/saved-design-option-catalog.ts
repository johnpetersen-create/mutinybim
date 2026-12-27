import { CONTENT_DIGEST_RE, branchModelId, canonicalJson, compareNativeDesignOptionPair, type DesignOptionPairDelta } from "@permitzip/bim-kernel";
import { optionActorId } from "./saved-design-option-identity";
import type { SyncClient } from "../client";
import { decodeSavedDesignOptionBatch, reopenSavedDesignOptionBatch, type SavedDesignOptionBatchReceipt } from "./saved-design-option-batch";

type Reader = Pick<SyncClient, "confirmedModel" | "request">;
type Reopened = Extract<Awaited<ReturnType<typeof reopenSavedDesignOptionBatch>>, { state: "reopened" }>;
type Unavailable = { readonly state: "not_available" };

export interface OptionBatchCatalogGrant {
  readonly actorId: string;
  /** Existing ability to edit the base model. The adapter does not supply or change that permission. */
  readonly canPublish: boolean;
  readonly reader: Reader;
}

/** Host-resolved scope for one authenticated principal. Never accept these grants from a client payload. */
export type OptionBatchCatalogAccess<Principal> =
  (principal: Principal, exactModelId: string) => Promise<OptionBatchCatalogGrant | null>;

export interface StoredOptionBatch {
  readonly baseModelId: string;
  readonly id: string;
  readonly serialized: string;
  readonly publishedBy: string;
  readonly publishedAt: string;
}

/** Only trusted host code holds this raw store. The catalog is the authorized access surface. */
export interface SavedOptionBatchCatalogStore {
  find(baseModelId: string, id: string): Promise<StoredOptionBatch | null>;
  /** Visit that base model's rows newest first. */
  entries(baseModelId: string): AsyncIterable<StoredOptionBatch>;
  /** Append atomically by (base model, content digest), returning the original row on duplicate. */
  append(row: StoredOptionBatch): Promise<StoredOptionBatch>;
}

export class InMemorySavedOptionBatchCatalogStore implements SavedOptionBatchCatalogStore {
  private readonly models = new Map<string, Map<string, StoredOptionBatch>>();

  private readonly ordered = new Map<string, StoredOptionBatch[]>();

  constructor(restored: readonly StoredOptionBatch[] = []) {
    for (const row of restored) this.insert(row);
  }

  private insert(row: StoredOptionBatch): StoredOptionBatch {
    const model = this.models.get(row.baseModelId) ?? new Map<string, StoredOptionBatch>();
    const prior = model.get(row.id);
    if (prior) return prior;
    const saved = Object.freeze({ ...row });
    model.set(row.id, saved);
    this.models.set(row.baseModelId, model);
    const rows = this.ordered.get(row.baseModelId) ?? [];
    rows.push(saved);
    this.ordered.set(row.baseModelId, rows);
    return saved;
  }

  async append(row: StoredOptionBatch): Promise<StoredOptionBatch> {
    return this.insert(row);
  }

  async find(baseModelId: string, id: string): Promise<StoredOptionBatch | null> {
    return this.models.get(baseModelId)?.get(id) ?? null;
  }

  async *entries(baseModelId: string): AsyncIterable<StoredOptionBatch> {
    const rows = this.ordered.get(baseModelId) ?? [];
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      if (row) yield row;
    }
  }

  /** For the host's storage only, never a public model snapshot or API response. */
  snapshot(): readonly StoredOptionBatch[] {
    return [...this.models.values()].flatMap((model) => [...model.values()]);
  }
}

export interface SavedOptionBatchCatalogEntry {
  readonly id: string;
  readonly round: string;
  readonly baseModelId: string;
  readonly publishedBy: string;
  readonly publishedAt: string;
}

export interface CatalogOptionPairPin {
  readonly branchId: string;
  readonly versionId: string;
  readonly revision: number;
}
export interface CatalogOptionPairSpec {
  readonly batchId: string;
  readonly left: CatalogOptionPairPin;
  readonly right: CatalogOptionPairPin;
}
type Compared = Extract<DesignOptionPairDelta, { status: "compared" }>;
type Opened = { readonly state: "opened"; readonly entry: SavedOptionBatchCatalogEntry; readonly evidence: Reopened };
export interface CatalogOptionPairComparison {
  readonly state: "compared";
  readonly entry: SavedOptionBatchCatalogEntry;
  readonly selection: CatalogOptionPairSpec;
  readonly briefDigest: string;
  readonly frozenBase: SavedDesignOptionBatchReceipt["frozenBase"];
  readonly evidence: Compared;
}
type CompareResult = CatalogOptionPairComparison | { readonly state: "not_comparable"; readonly reason: string } | Unavailable;

// Copy both pins before the first async grant, even for an editor using a live picker.
const copyPair = (pair: CatalogOptionPairSpec): CatalogOptionPairSpec => ({
  batchId: pair.batchId, left: { ...pair.left }, right: { ...pair.right },
});

const no = (): Unavailable => ({ state: "not_available" });
const summary = (row: StoredOptionBatch, receipt: SavedDesignOptionBatchReceipt): SavedOptionBatchCatalogEntry =>
  ({ id: row.id, round: receipt.round, baseModelId: row.baseModelId, publishedBy: row.publishedBy, publishedAt: row.publishedAt });

/** Shared host-side directory. It grants no read rights, pins, model writes, or access to the underlying artifact store. */
export class SavedDesignOptionCatalog<Principal> {
  constructor(
    private readonly store: SavedOptionBatchCatalogStore,
    private readonly access: OptionBatchCatalogAccess<Principal>,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  private async grant(principal: Principal, exactId: string): Promise<OptionBatchCatalogGrant | null> {
    const grant = await this.access(principal, exactId);
    if (!grant || !optionActorId.safeParse(grant.actorId).success) return null;
    return grant.reader.confirmedModel()?.modelId === exactId ? grant : null;
  }

  private async verify(principal: Principal, base: OptionBatchCatalogGrant, baseModelId: string, serialized: string,
    expectedId?: string): Promise<Reopened | null> {
    const receipt = decodeSavedDesignOptionBatch(serialized);
    if (!receipt || receipt.baseModelId !== baseModelId || (expectedId !== undefined && expectedId !== receipt.digest)) return null;
    const readers = new Map<string, Reader>();
    for (const option of receipt.options) {
      const modelId = branchModelId(baseModelId, option.branchId);
      const optionGrant = await this.grant(principal, modelId);
      if (!optionGrant || optionGrant.actorId !== base.actorId) return null;
      readers.set(modelId, optionGrant.reader);
    }
    const reopened = await reopenSavedDesignOptionBatch(base.reader, readers, serialized);
    return reopened.state === "reopened" ? reopened : null;
  }

  /** Explicit write to the host catalog, never to the native model or any of its branches. */
  async publish(principal: Principal, baseModelId: string, serialized: string): Promise<
    { readonly state: "published"; readonly entry: SavedOptionBatchCatalogEntry } | Unavailable> {
    try {
      const base = await this.grant(principal, baseModelId);
      if (!base?.canPublish) return no();
      const verified = await this.verify(principal, base, baseModelId, serialized);
      if (!verified) return no();
      const current = await this.grant(principal, baseModelId);
      if (!current?.canPublish || current.actorId !== base.actorId) return no();
      const row = await this.store.append({ baseModelId, id: verified.receipt.digest, serialized: canonicalJson(verified.receipt) + "\n",
        publishedBy: current.actorId, publishedAt: this.now() });
      return { state: "published", entry: summary(row, verified.receipt) };
    } catch { return no(); }
  }

  private async openGranted(principal: Principal, baseModelId: string, id: string, base: OptionBatchCatalogGrant): Promise<Opened | Unavailable> {
    if (!CONTENT_DIGEST_RE.test(id)) return no();
    const row = await this.store.find(baseModelId, id);
    if (!row || row.baseModelId !== baseModelId || row.id !== id) return no();
    const verified = await this.verify(principal, base, baseModelId, row.serialized, id);
    return verified ? { state: "opened", entry: summary(row, verified.receipt), evidence: verified } : no();
  }

  /** Re-open through exact native history. Absent and inaccessible batch IDs are indistinguishable. */
  async open(principal: Principal, baseModelId: string, id: string): Promise<Opened | Unavailable> {
    try {
      const base = await this.grant(principal, baseModelId);
      return base ? await this.openGranted(principal, baseModelId, id, base) : no();
    } catch { return no(); }
  }

  /** Compare exact receipt pins, never current heads, latest versions, or client-supplied geometry. */
  async comparePair(principal: Principal, baseModelId: string, selected: CatalogOptionPairSpec): Promise<CompareResult> {
    try {
      const pins = copyPair(selected);
      const base = await this.grant(principal, baseModelId);
      return base ? await this.compareGranted(principal, baseModelId, pins, base) : no();
    } catch { return no(); }
  }

  private async compareGranted(principal: Principal, baseModelId: string, selected: CatalogOptionPairSpec, base: OptionBatchCatalogGrant): Promise<CompareResult> {
    if (selected.left.branchId === selected.right.branchId) return no();
    const opened = await this.openGranted(principal, baseModelId, selected.batchId, base);
    if (opened.state !== "opened") return no();
    const { entry, evidence: { receipt, review } } = opened;
    const find = (pin: CatalogOptionPairPin) => receipt.options.some((option) => option.branchId === pin.branchId &&
      option.saved.versionId === pin.versionId && option.saved.revision === pin.revision) ?
      review.options.find((option) => option.branchId === pin.branchId && option.state === "reviewed" &&
        option.saved.versionId === pin.versionId && option.saved.revision === pin.revision) : undefined;
    const left = find(selected.left), right = find(selected.right);
    if (left?.state !== "reviewed" || right?.state !== "reviewed") return no();
    const evidence = compareNativeDesignOptionPair(receipt.brief, review.outlineEvidence, left.outlineEvidence, right.outlineEvidence);
    if (evidence.status !== "compared") return { state: "not_comparable", reason: evidence.reason };
    return { state: "compared", entry, selection: { batchId: entry.id,
      left: { branchId: left.branchId, versionId: left.saved.versionId, revision: left.saved.revision },
      right: { branchId: right.branchId, versionId: right.saved.versionId, revision: right.saved.revision } },
    briefDigest: receipt.briefDigest, frozenBase: receipt.frozenBase, evidence };
  }

  /** Host-authenticated selection evidence for an editor, not model approval. */
  async comparePairForEditor(principal: Principal, baseModelId: string, selected: CatalogOptionPairSpec): Promise<
    { readonly actorId: string; readonly comparison: CatalogOptionPairComparison } | null> {
    try {
      const pins = copyPair(selected);
      const before = await this.grant(principal, baseModelId);
      if (!before?.canPublish) return null;
      const comparison = await this.compareGranted(principal, baseModelId, pins, before);
      const current = await this.grant(principal, baseModelId);
      return comparison.state === "compared" && current?.canPublish && current.actorId === before.actorId
        ? { actorId: current.actorId, comparison } : null;
    } catch { return null; }
  }

  /** Return the accessible records in the newest 20 entries. Never expose hidden titles, counts or branches.
   * Older receipts remain accessible by their exact ID through open, with the same read checks. */
  async list(principal: Principal, baseModelId: string): Promise<readonly SavedOptionBatchCatalogEntry[]> {
    try {
      const base = await this.grant(principal, baseModelId);
      if (!base) return [];
      const visible: SavedOptionBatchCatalogEntry[] = [];
      let remaining = 20;
      for await (const row of this.store.entries(baseModelId)) {
        // Count inaccessible and malformed entries too, before reopening any version history.
        remaining--;
        if (row.baseModelId !== baseModelId) {
          if (!remaining) break;
          continue;
        }
        const verified = await this.verify(principal, base, baseModelId, row.serialized, row.id).catch(() => null);
        if (verified) visible.push(summary(row, verified.receipt));
        if (!remaining) break;
      }
      return visible;
    } catch { return []; }
  }
}
