import {
  branchModelId, compareElementsToBase, compareToBaseSelectionProblem, elementKindTable, isBranchId, isClassifiedElement, isCoreElement,
  isLiveElement, kindRowOf, kindShapeAccepts, readClassifiedElement, readCoreElement,
  type CompareToBaseInterface, type CompareToBaseOption, type CompareToBaseOptionRefusal, type CompareToBasePin, type CompareToBaseReview,
} from "@permitzip/bim-kernel";
import { z } from "zod";
import { ROOT_LINEAGE_ID } from "@permitzip/bim-kernel/lineages";
import { modelPackSet, modelStatePackSet } from "@permitzip/bim-kernel/packs";
import type { BranchServerMessage } from "./protocol";
import type { SyncClient } from "../client";

const stateReply = z.object({
  type: z.literal("state_at_result"),
  revision: z.number().int().nonnegative(),
  elements: z.record(z.string(), z.object({
    id: z.string().min(1), kind: z.string().trim().min(1), version: z.number().int().nonnegative(),
    authoredRev: z.record(z.string(), z.number().int().nonnegative()), deleted: z.boolean().optional(),
  }).nullable()),
});

type Reader = Pick<SyncClient, "confirmedModel" | "request" | "lineageRequest">;

// Check the stored fields without substituting a parsed copy that drops fields a newer peer wrote.
function readableState(reader: Reader, reply: BranchServerMessage, ids: readonly string[]): boolean {
  const model = reader.confirmedModel();
  if (!model || reply.type !== "state_at_result" || !stateReply.safeParse(reply).success) return false;
  const kinds = elementKindTable(modelStatePackSet(model) ?? modelPackSet(model.modelId) ?? undefined);
  return ids.every((id) => {
    // An omitted id stays unread; the comparison reports it as unresolved.
    if (!Object.hasOwn(reply.elements, id)) return true;
    const record = reply.elements[id];
    if (record === undefined) return false;
    if (record === null) return true;
    if (record.id !== id) return false;
    if (!isLiveElement(record)) return true;
    if (isCoreElement(record)) return readCoreElement(record).ok;
    if (isClassifiedElement(record)) return readClassifiedElement(record).ok;
    const row = kindRowOf(record.kind, kinds);
    return !!row && kindShapeAccepts(row, record) && (!row.read || row.read(record).ok);
  });
}

export interface CompareToBaseSpec {
  /** The model family every reader must come from. The host supplies it, never the script. */
  readonly modelId: string;
  /** The saved base every option must have been branched straight from. */
  readonly base: CompareToBasePin;
  /** One to six options, each a saved revision on its own branch. */
  readonly options: readonly { readonly id: string; readonly saved: CompareToBasePin }[];
  readonly elementIds: readonly string[];
  readonly interfaces?: readonly CompareToBaseInterface[];
}

/** A host admits a reader for one line for just the duration of this read, as the caller. */
type WithReader = <T>(modelId: string, work: (reader: Reader) => Promise<T>) => Promise<T | null>;

export const COMPARE_TO_BASE_MAX_OPTIONS = 6;
const idShape = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const validId = (id: unknown): id is string => typeof id === "string" && idShape.test(id);
const validPin = (pin: CompareToBasePin | undefined): pin is CompareToBasePin => !!pin && typeof pin.lineageId === "string" && isBranchId(pin.lineageId) &&
  validId(pin.versionId) && Number.isSafeInteger(pin.revision) && pin.revision >= 0;
const project = ({ lineageId, versionId, revision }: CompareToBasePin): CompareToBasePin => ({ lineageId, versionId, revision });

/** The request's problem in words, or null. */
export function compareToBaseSpecProblem(spec: CompareToBaseSpec): string | null {
  if (!spec || !validId(spec.modelId)) return "The model could not be identified.";
  if (!validPin(spec.base)) return "Name the saved base: its line (\"main\" or a branch id), saved version id and revision.";
  if (!Array.isArray(spec.options as unknown) || spec.options.length < 1 || spec.options.length > COMPARE_TO_BASE_MAX_OPTIONS) {
    return `Name one to ${COMPARE_TO_BASE_MAX_OPTIONS} options.`;
  }
  const ids = new Set<string>();
  const lines = new Set([spec.base.lineageId, ROOT_LINEAGE_ID]);
  for (const option of spec.options) {
    if (!option || !validId(option.id)) return "Each option has an id: letters, digits, - and _, at most 64.";
    if (ids.has(option.id)) return `Option ${option.id} is named twice.`;
    if (!validPin(option.saved)) return `Option ${option.id} needs its branch id, saved version id and revision.`;
    if (lines.has(option.saved.lineageId)) return `Option ${option.id} must be a saved revision on its own branch, not on Main, the base's line or another option's.`;
    ids.add(option.id);
    lines.add(option.saved.lineageId);
  }
  return compareToBaseSelectionProblem(spec.elementIds, spec.interfaces ?? []);
}

/**
 * Compare each option's saved revision with the saved base it was branched
 * from, through readers admitted separately for each line as the caller. It
 * opens no model on its own, creates, merges and publishes nothing, and
 * returns element ids and the names of changed field groups only.
 *
 * An option is compared only when its branch's parent is the base line at the
 * base revision and its saved version is still that branch's latest revision:
 * the current branch record alone cannot prove which base an older revision
 * had before a rebase.
 */
export async function readCompareToBase(readers: ReadonlyMap<string, Reader> | WithReader, spec: CompareToBaseSpec): Promise<CompareToBaseReview> {
  const problem = compareToBaseSpecProblem(spec);
  if (problem) return { state: "not_reviewed", reason: "selection", problem };
  const base = project(spec.base);
  const ids = [...spec.elementIds];
  const interfaces = (spec.interfaces ?? []).map(({ id, label, elementIds }) => ({ id, label, elementIds: [...elementIds] }));
  const lineModel = (lineageId: string) => (lineageId === ROOT_LINEAGE_ID ? spec.modelId : branchModelId(spec.modelId, lineageId));
  const use = async <T>(modelId: string, work: (reader: Reader) => Promise<T>): Promise<T | null> => {
    const guarded = async (reader: Reader | undefined) => (reader?.confirmedModel()?.modelId === modelId ? work(reader) : null);
    try {
      return typeof readers === "function" ? await readers(modelId, guarded) : await guarded(readers.get(modelId));
    } catch {
      return null;
    }
  };
  const savedOn = async (reader: Reader, modelId: string, pin: CompareToBasePin, requiresHead: boolean) => {
    const versions = await reader.request({ type: "version_list" });
    if (versions.type !== "versions" || pin.revision > versions.head) return "missing" as const;
    const matches = versions.versions.filter(({ versionId }) => versionId === pin.versionId);
    if (matches.length !== 1 || matches[0]?.modelId !== modelId || matches[0]?.revision !== pin.revision) return "missing" as const;
    return requiresHead && versions.head !== pin.revision ? "not_head" as const : "ok" as const;
  };

  const baseModel = lineModel(base.lineageId);
  const reference = await use(baseModel, async (reader) => {
    if (await savedOn(reader, baseModel, base, false) !== "ok") return null;
    const at = await reader.request({ type: "state_at", revision: base.revision, ids });
    if (!readableState(reader, at, ids) || await savedOn(reader, baseModel, base, false) !== "ok") return null;
    return at.type === "state_at_result" && at.revision === base.revision && reader.confirmedModel()?.modelId === baseModel ? at.elements : null;
  });
  if (!reference) return { state: "not_reviewed", reason: "base" };

  const options = await Promise.all(spec.options.map(async ({ id, saved: pin }): Promise<CompareToBaseOption> => {
    const saved = project(pin);
    const modelId = lineModel(saved.lineageId);
    const refuse = (reason: CompareToBaseOptionRefusal): CompareToBaseOption => ({ id, state: "not_comparable", reason });
    const answer = await use(modelId, async (reader): Promise<CompareToBaseOption> => {
      const lineage = await reader.lineageRequest({ type: "lineage_list" });
      if (lineage.type !== "lineages") return refuse("unavailable");
      const rows = lineage.lineages.filter((row) => row.id === saved.lineageId);
      const parent = rows.length === 1 ? rows[0]?.parent : undefined;
      if (rows.length !== 1) return refuse("unavailable");
      if (!parent || parent.lineageId !== base.lineageId || parent.revision !== base.revision || saved.revision < parent.revision) return refuse("lineage");
      const found = await savedOn(reader, modelId, saved, true);
      if (found === "missing") return refuse("unavailable");
      if (found === "not_head") return refuse("saved_head");
      const at = await reader.request({ type: "state_at", revision: saved.revision, ids });
      if (!readableState(reader, at, ids) || at.type !== "state_at_result" || at.revision !== saved.revision) return refuse("unavailable");
      // A save landing during the read moves the head: the base proof above no longer holds.
      if (await savedOn(reader, modelId, saved, true) !== "ok" || reader.confirmedModel()?.modelId !== modelId) return refuse("saved_head");
      return { id, state: "compared", saved, ...compareElementsToBase(reference, at.elements, ids, interfaces) };
    });
    return answer ?? refuse("unavailable");
  }));
  return { state: "compared", purpose: "review_only", base, options };
}
