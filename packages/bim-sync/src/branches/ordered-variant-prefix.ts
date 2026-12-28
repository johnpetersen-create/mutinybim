import { branchModelId, isBranchId } from "@permitzip/bim-kernel";
import { ROOT_LINEAGE_ID } from "@permitzip/bim-kernel/lineages";
import type { SyncClient } from "../client";

type Reader = Pick<SyncClient, "confirmedModel" | "request" | "lineageRequest">;

/** A host admits a reader for just the duration of this review, never by proxy from a parent. */
type WithReader = (modelId: string, work: (reader: Reader) => Promise<OrderedVariantReview>) => Promise<OrderedVariantReview>;

export interface OrderedVariantPin {
  readonly lineageId: string;
  readonly versionId: string;
  readonly revision: number;
}

export interface OrderedVariantSpec {
  /** All readers must come from this same authorized model family and host. */
  readonly modelId: string;
  readonly base: OrderedVariantPin;
  /** Order declared by the tender or reviewer, never inferred from price or model edits. */
  readonly order: readonly { readonly id: string; readonly saved: OrderedVariantPin }[];
  readonly selected: readonly string[];
}

export type OrderedVariantReview =
  | { readonly state: "not_reviewed"; readonly reason: "selection" | "unavailable" | "saved_head" | "lineage" }
  | {
      readonly state: "verified_prefix";
      readonly modelId: string;
      readonly base: OrderedVariantPin;
      readonly selected: OrderedVariantSpec["order"];
      /** A receipt for an explicit choice, not a budget recommendation or permission to apply it. */
      readonly purpose: "review_only";
    };

const ORDER_LIMIT = 12;
const idShape = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const list = (value: unknown): boolean => Array.isArray(value);
const validId = (id: unknown): id is string => typeof id === "string" && idShape.test(id);
const validPin = (pin: OrderedVariantPin) => !!pin && typeof pin.lineageId === "string" && isBranchId(pin.lineageId) && validId(pin.versionId) &&
  Number.isSafeInteger(pin.revision) && pin.revision >= 0;
const project = ({ lineageId, versionId, revision }: OrderedVariantPin): OrderedVariantPin => ({ lineageId, versionId, revision });

/**
 * Check exactly the selected prefix using separately admitted, same-host connections.
 * It does not open a model, read record contents, create a variant, or merge anything.
 * A selected copy pin must still be its named head: the current lineage metadata
 * alone cannot prove which parent applied to a historical pre-rebase snapshot.
 */
export async function readOrderedVariantPrefix(readers: ReadonlyMap<string, Reader> | WithReader, spec: OrderedVariantSpec): Promise<OrderedVariantReview> {
  const invalid = { state: "not_reviewed", reason: "selection" } as const;
  if (!spec || !list(spec.order) || !list(spec.selected) || !validId(spec.modelId) || !validPin(spec.base) || spec.order.length < 1 || spec.order.length > ORDER_LIMIT ||
      spec.selected.length > spec.order.length) return invalid;
  // Array iteration methods skip holes. Never infer a choice for an omitted position.
  const ids = new Set<string>();
  const lineages = new Set([spec.base.lineageId, ROOT_LINEAGE_ID]);
  for (let i = 0; i < spec.order.length; i++) {
    const entry = spec.order[i];
    if (!entry || !validId(entry.id) || !validPin(entry.saved) || ids.has(entry.id) || lineages.has(entry.saved.lineageId) ||
        (i < spec.selected.length && spec.selected[i] !== entry.id)) return invalid;
    ids.add(entry.id);
    lineages.add(entry.saved.lineageId);
  }

  const selected = spec.order.slice(0, spec.selected.length).map(({ id, saved }) => ({ id, saved: project(saved) }));
  const base = project(spec.base);
  const rootModelId = spec.modelId;
  const pins = [base, ...selected.map(({ saved }) => saved)];
  const unavailable = { state: "not_reviewed", reason: "unavailable" } as const;
  const modelIds = pins.map(({ lineageId }) => lineageId === ROOT_LINEAGE_ID ? rootModelId : branchModelId(rootModelId, lineageId));
  // Hold all selected sessions open until the second head check. An unreadable
  // step stops admission before the next one, without disclosing the failed id.
  const connected: Reader[] = [];
  async function admit(index: number): Promise<OrderedVariantReview> {
    const id = modelIds[index];
    if (id === undefined) return checkHeads(connected, modelIds, pins, rootModelId, base, selected);
    const use = async (reader: Reader | undefined) => {
      if (reader?.confirmedModel()?.modelId !== id) return unavailable;
      connected.push(reader);
      return admit(index + 1);
    };
    return typeof readers === "function" ? readers(id, use) : use(readers.get(id));
  }
  try {
    return await admit(0);
  } catch {
    return unavailable;
  }
}

async function checkHeads(connected: Reader[], modelIds: string[], pins: OrderedVariantPin[], rootModelId: string,
  base: OrderedVariantPin, selected: OrderedVariantSpec["order"]): Promise<OrderedVariantReview> {
  const unavailable = { state: "not_reviewed", reason: "unavailable" } as const;
  const exactSavedHead = { state: "not_reviewed", reason: "saved_head" } as const;
  const badLineage = { state: "not_reviewed", reason: "lineage" } as const;
  const exactConnection = () => connected.every((reader, i) => reader?.confirmedModel()?.modelId === modelIds[i]);
  if (!exactConnection()) return unavailable;

  const verified = async (reader: Reader, pin: OrderedVariantPin, modelId: string, requiresHead: boolean) => {
    const versions = await reader.request({ type: "version_list" });
    if (versions.type !== "versions" || (requiresHead && versions.head !== pin.revision)) return false;
    const matches = versions.versions.filter(({ versionId }) => versionId === pin.versionId);
    return matches.length === 1 && matches[0]?.modelId === modelId && matches[0]?.revision === pin.revision && pin.revision <= versions.head;
  };

  const checks = await Promise.all(pins.map(async (pin, i) => {
    const reader = connected[i];
    const modelId = modelIds[i];
    if (!reader || modelId === undefined) return unavailable;
    if (!await verified(reader, pin, modelId, i > 0)) return exactSavedHead;
    const lineage = await reader.lineageRequest({ type: "lineage_list" });
    if (lineage.type !== "lineages") return unavailable;
    const rows = lineage.lineages.filter(({ id }) => id === pin.lineageId);
    const [row] = rows;
    if (rows.length !== 1 || !row) return unavailable;
    const parent = row.parent;
    if ((pin.lineageId === ROOT_LINEAGE_ID) !== (parent === null)) return badLineage;
    if (i > 0) {
      const previous = pins[i - 1];
      if (!previous || parent?.lineageId !== previous.lineageId || parent.revision !== previous.revision || pin.revision <= parent.revision) return badLineage;
    }
    return null;
  }));
  if (!exactConnection()) return unavailable;
  const refused = checks.find((check) => check !== null);
  if (refused) return refused;
  const stillExact = await Promise.all(pins.map((pin, i) => {
    const reader = connected[i];
    const modelId = modelIds[i];
    return reader && modelId !== undefined ? verified(reader, pin, modelId, i > 0) : false;
  }));
  if (!exactConnection()) return unavailable;
  if (!stillExact.every(Boolean)) return exactSavedHead;
  return { state: "verified_prefix", modelId: rootModelId, base, selected, purpose: "review_only" };
}
