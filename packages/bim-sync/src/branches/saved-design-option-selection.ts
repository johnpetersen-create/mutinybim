import { CONTENT_DIGEST_RE, canonicalJson, payloadDigest, utf8Bytes } from "@permitzip/bim-kernel";
import { z } from "zod";
import { optionActorId, optionBaseId, optionBranchId, optionVersion, savedOptionVersion } from "./saved-design-option-identity";
import type { CatalogOptionPairComparison, CatalogOptionPairPin, CatalogOptionPairSpec, SavedDesignOptionCatalog } from "./saved-design-option-catalog";

const text = (max: number) => z.string().trim().min(1).max(max);
const digest = z.string().regex(CONTENT_DIGEST_RE);
const pin = optionVersion.extend({ branchId: optionBranchId });
const selection = z.strictObject({ batchId: digest, left: pin, right: pin });
const request = z.strictObject({ selection, winner: pin, rationale: text(1200), unresolvedQuestions: z.array(text(240)).max(8) });
const decisionBody = request.extend({
  format: z.literal("mutiny.native-option-selection.v1"),
  standing: z.literal("recorded_selection_only"),
  id: digest,
  baseModelId: optionBaseId,
  frozenBase: savedOptionVersion,
  briefDigest: digest,
  comparisonDigest: digest,
  recordedBy: optionActorId,
  recordedAt: z.iso.datetime(),
});
const decision = decisionBody.extend({ digest });
export type SavedOptionSelectionRequest = z.input<typeof request>;
export type SavedOptionSelection = z.infer<typeof decision>;
type Unavailable = { readonly state: "not_available" };
const stop = (): Unavailable => ({ state: "not_available" });
const hash = (value: unknown) => payloadDigest(utf8Bytes(canonicalJson(value)));
const key = (baseModelId: string, pair: CatalogOptionPairSpec) => hash({ baseModelId, pair });
const exact = (a: CatalogOptionPairPin, b: CatalogOptionPairPin) => a.branchId === b.branchId && a.versionId === b.versionId && a.revision === b.revision;
const ordered = (pair: CatalogOptionPairSpec): CatalogOptionPairSpec =>
  pair.left.branchId <= pair.right.branchId ? pair : { batchId: pair.batchId, left: pair.right, right: pair.left };

export interface StoredOptionSelection {
  readonly baseModelId: string;
  readonly id: string;
  readonly serialized: string;
}
export interface SavedOptionSelectionStore {
  find(baseModelId: string, id: string): Promise<StoredOptionSelection | null>;
  /** Append atomically by comparison identity. The first accepted selection is retained. */
  append(row: StoredOptionSelection): Promise<StoredOptionSelection>;
}

/** A trusted single-process reference store. Never share raw storage snapshots with readers. */
export class InMemorySavedOptionSelectionStore implements SavedOptionSelectionStore {
  private readonly rows = new Map<string, StoredOptionSelection>();
  constructor(restored: readonly StoredOptionSelection[] = []) {
    for (const row of restored) this.insert(row);
  }
  private insert(row: StoredOptionSelection): StoredOptionSelection {
    const id = canonicalJson([row.baseModelId, row.id]);
    const prior = this.rows.get(id);
    if (prior) return prior;
    const saved = Object.freeze({ ...row });
    this.rows.set(id, saved);
    return saved;
  }
  async append(row: StoredOptionSelection): Promise<StoredOptionSelection> {
    return this.insert(row);
  }
  async find(baseModelId: string, id: string): Promise<StoredOptionSelection | null> {
    return this.rows.get(canonicalJson([baseModelId, id])) ?? null;
  }
  snapshot(): readonly StoredOptionSelection[] {
    return [...this.rows.values()];
  }
}

const MAX_SELECTION_CHARS = 16_384;

function verifiedRecord(row: StoredOptionSelection, modelId: string, id: string): SavedOptionSelection | null {
  if (row.baseModelId !== modelId || row.id !== id || row.serialized.length > MAX_SELECTION_CHARS) return null;
  const parsed = decision.safeParse(JSON.parse(row.serialized));
  if (!parsed.success) return null;
  const { digest: actual, ...body } = parsed.data;
  if (hash(body) !== actual || body.baseModelId !== modelId || body.id !== id ||
    body.id !== key(modelId, ordered(body.selection))) return null;
  return parsed.data;
}

const eligible = (winner: CatalogOptionPairPin, result: CatalogOptionPairComparison): boolean =>
  [result.selection.left, result.selection.right].some((option, i) => exact(winner, option) && result.evidence.pair.frames[i]?.decision === "compared");

/** Persist why an option was selected after existing native review. This is not a model approval or merge. */
export class SavedDesignOptionSelections<Principal> {
  constructor(
    private readonly catalog: SavedDesignOptionCatalog<Principal>,
    private readonly store: SavedOptionSelectionStore,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async record(principal: Principal, baseModelId: string, input: SavedOptionSelectionRequest): Promise<
    { readonly state: "recorded"; readonly record: SavedOptionSelection } |
    { readonly state: "selection_conflict" } | Unavailable> {
    try {
      const parsed = request.safeParse(input);
      if (!parsed.success) return stop();
      const wanted = parsed.data;
      const verified = await this.catalog.comparePairForEditor(principal, baseModelId, ordered(wanted.selection));
      if (!verified || !eligible(wanted.winner, verified.comparison)) return stop();
      const { selection: actual, briefDigest, frozenBase, evidence } = verified.comparison;
      const id = key(baseModelId, actual);
      const body = decisionBody.parse({ ...wanted, selection: actual, id, baseModelId, comparisonDigest: hash(evidence),
        briefDigest, frozenBase, format: "mutiny.native-option-selection.v1", standing: "recorded_selection_only",
        recordedBy: verified.actorId, recordedAt: this.now() });
      const serialized = canonicalJson({ ...body, digest: hash(body) }) + "\n";
      // A pair is append-only. Reject an unreadable record before reserving its key.
      if (serialized.length > MAX_SELECTION_CHARS) return stop();
      const row = await this.store.append({ baseModelId, id, serialized });
      const recorded = verifiedRecord(row, baseModelId, id);
      if (!recorded || recorded.comparisonDigest !== body.comparisonDigest || recorded.briefDigest !== body.briefDigest ||
        canonicalJson(recorded.frozenBase) !== canonicalJson(body.frozenBase)) return stop();
      if (!exact(recorded.winner, body.winner) || recorded.rationale !== body.rationale ||
        canonicalJson(recorded.unresolvedQuestions) !== canonicalJson(body.unresolvedQuestions)) return { state: "selection_conflict" };
      return { state: "recorded", record: recorded };
    } catch { return stop(); }
  }

  async reopen(principal: Principal, baseModelId: string, id: string): Promise<
    { readonly state: "reopened"; readonly record: SavedOptionSelection; readonly comparison: CatalogOptionPairComparison } | Unavailable> {
    try {
      if (!digest.safeParse(id).success) return stop();
      const row = await this.store.find(baseModelId, id);
      const record = row ? verifiedRecord(row, baseModelId, id) : null;
      if (!record) return stop();
      const comparison = await this.catalog.comparePair(principal, baseModelId, record.selection);
      if (comparison.state !== "compared" || comparison.briefDigest !== record.briefDigest ||
        canonicalJson(comparison.frozenBase) !== canonicalJson(record.frozenBase) ||
        hash(comparison.evidence) !== record.comparisonDigest || !eligible(record.winner, comparison)) return stop();
      return { state: "reopened", record, comparison };
    } catch { return stop(); }
  }
}
