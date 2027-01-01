import {
  branchModelId, changedCategories, compareElementsToBase, compareToBaseSelectionProblem, elementCount, elementEntries, elementKindTable, filterPrivateNotesFor, isBranchId, isClassifiedElement, isCoreElement,
  isLiveElement, kindRowOf, kindShapeAccepts, readClassifiedElement, readCoreElement,
  type BimElement, type CompareToBaseInterface, type CompareToBaseOption, type CompareToBaseOptionRefusal, type CompareToBasePin, type CompareToBaseReview, type ElementId, type ModelState, type Revision,
} from "@permitzip/bim-kernel";
import { z } from "zod";
import { ROOT_LINEAGE_ID } from "@permitzip/bim-kernel/lineages";
import { modelPackSet, modelStatePackSet } from "@permitzip/bim-kernel/packs";
import { STATE_AT_MAX_IDS } from "./limits";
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
/** Maximum live elements carried in a sanitized branch snapshot for metric comparison (#2353 / #2262). */
export const COMPARE_TO_BASE_MAX_SNAPSHOT_ELEMENTS = 10_000;
/** Maximum elements changed between base.revision and base head when reconstructing a historical base snapshot. */
export const COMPARE_TO_BASE_MAX_SNAPSHOT_CHANGED = 5_000;

export interface CompareToBaseOptionSnapshot {
  readonly id: string;
  readonly saved: CompareToBasePin;
  /** Lineage role of this branch/copy (e.g. `"proposal"`, `"option"`), read from `lineage_list`. */
  readonly lineageRole?: string;
  /** Sanitized head `ModelState` at `saved.revision` (private notes stripped, live elements only). */
  readonly model: ModelState;
  /** All element ids that differ between `base` and this option (added, removed, or field-changed). */
  readonly changedIds: readonly ElementId[];
}

export type CompareToBaseSnapshots =
  | {
      readonly available: true;
      readonly base: ModelState;
      readonly options: readonly CompareToBaseOptionSnapshot[];
    }
  | {
      readonly available: false;
      readonly reason: string;
    };

export interface CompareToBaseWithSnapshotsResult {
  readonly review: CompareToBaseReview;
  readonly snapshots?: CompareToBaseSnapshots;
}

const changedBetweenReplySchema = z.looseObject({
  type: z.literal("changed_between_result"),
  ids: z.array(z.string().min(1).max(200)),
  truncated: z.literal(false),
});

function stripPrivateNoteFields(record: BimElement): BimElement {
  const filtered = filterPrivateNotesFor(record, null);
  if (!Object.hasOwn(filtered, "privateNote") && !Object.hasOwn(filtered, "privateNotes") && !Object.hasOwn(filtered, "privateNoteOrigin")) {
    return filtered;
  }
  const copy = { ...filtered };
  Reflect.deleteProperty(copy, "privateNote");
  Reflect.deleteProperty(copy, "privateNotes");
  Reflect.deleteProperty(copy, "privateNoteOrigin");
  return copy;
}

export function sanitizeModelSnapshot(model: ModelState, revision: number): ModelState {
  const elements: Record<string, BimElement> = Object.create(null) as Record<string, BimElement>;
  for (const [id, record] of elementEntries(model.elements)) {
    if (!isLiveElement(record)) continue;
    elements[id] = stripPrivateNoteFields(record);
  }
  return {
    modelId: model.modelId,
    revision: revision as Revision,
    elements,
    connections: model.connections,
    settings: model.settings,
    ...(model.partialRead ? { partialRead: true as const } : {}),
  };
}

export function diffSnapshotIds(
  baseElements: Readonly<Record<string, BimElement>>,
  optionElements: Readonly<Record<string, BimElement>>,
): ElementId[] {
  const changed: ElementId[] = [];
  const allIds = new Set([...Object.keys(baseElements), ...Object.keys(optionElements)]);
  for (const id of allIds) {
    const a = Object.hasOwn(baseElements, id) ? baseElements[id] : undefined;
    const b = Object.hasOwn(optionElements, id) ? optionElements[id] : undefined;
    if (!a || !b) {
      changed.push(id as ElementId);
      continue;
    }
    if (a.kind !== b.kind || changedCategories(a, b).length > 0) {
      changed.push(id as ElementId);
    }
  }
  return changed.sort();
}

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
  return (await readCompareToBaseInternal(readers, spec, false)).review;
}

/**
 * Same authorized per-branch comparison as `readCompareToBase`, plus sanitized
 * full-model snapshots (private notes stripped, live elements only) for the
 * verified base and each `compared` option so `#2262` energy, quantity, cost
 * and embodied carbon evaluators can run on the exact same saved revisions.
 *
 * Options that fail lineage, `saved_head`, or access checks remain
 * `not_comparable` and NEVER receive a snapshot.
 */
export async function readCompareToBaseWithSnapshots(
  readers: ReadonlyMap<string, Reader> | WithReader,
  spec: CompareToBaseSpec,
): Promise<CompareToBaseWithSnapshotsResult> {
  return readCompareToBaseInternal(readers, spec, true);
}

async function reconstructBaseSnapshot(
  reader: Reader,
  baseModel: string,
  base: CompareToBasePin,
  savedOn: (reader: Reader, modelId: string, pin: CompareToBasePin, requiresHead: boolean) => Promise<"ok" | "missing" | "not_head">,
): Promise<{ readonly ok: true; readonly model: ModelState } | { readonly ok: false; readonly reason: string }> {
  const head = reader.confirmedModel();
  if (!head || head.modelId !== baseModel) return { ok: false, reason: "The base model snapshot could not be read." };
  if (elementCount(head.elements) > COMPARE_TO_BASE_MAX_SNAPSHOT_ELEMENTS) {
    return { ok: false, reason: `The base model exceeds the ${COMPARE_TO_BASE_MAX_SNAPSHOT_ELEMENTS.toLocaleString("en-US")}-element metric snapshot limit.` };
  }
  if (head.revision < base.revision) return { ok: false, reason: "The base revision is ahead of the reader's confirmed head." };
  if (head.revision === base.revision) {
    return { ok: true, model: sanitizeModelSnapshot(head, base.revision) };
  }
  const changedReply = await reader.request({ type: "changed_between", from: base.revision, to: "head" });
  const changedParsed = changedBetweenReplySchema.safeParse(changedReply);
  if (!changedParsed.success) {
    return { ok: false, reason: "Could not read which elements changed on the base line since the saved base revision." };
  }
  const changedIds = changedParsed.data.ids;
  if (changedIds.length > COMPARE_TO_BASE_MAX_SNAPSHOT_CHANGED) {
    return { ok: false, reason: `${changedIds.length.toLocaleString("en-US")} elements changed on the base line since the saved base revision, exceeding the snapshot limit (${COMPARE_TO_BASE_MAX_SNAPSHOT_CHANGED.toLocaleString("en-US")}).` };
  }
  const draft: Record<string, BimElement> = { ...head.elements };
  for (let i = 0; i < changedIds.length; i += STATE_AT_MAX_IDS) {
    const chunk = changedIds.slice(i, i + STATE_AT_MAX_IDS);
    const at = await reader.request({ type: "state_at", revision: base.revision, ids: chunk });
    if (!readableState(reader, at, chunk) || at.type !== "state_at_result" || at.revision !== base.revision) {
      return { ok: false, reason: "Could not reconstruct all base elements at the saved base revision." };
    }
    for (const id of chunk) {
      if (!Object.hasOwn(at.elements, id)) return { ok: false, reason: "Base revision snapshot omitted requested elements." };
      const rec = at.elements[id];
      if (rec === null || !isLiveElement(rec)) delete draft[id];
      else draft[id] = rec;
    }
  }
  if (Object.keys(draft).length > COMPARE_TO_BASE_MAX_SNAPSHOT_ELEMENTS) {
    return { ok: false, reason: `The reconstructed base snapshot exceeds the ${COMPARE_TO_BASE_MAX_SNAPSHOT_ELEMENTS.toLocaleString("en-US")}-element limit.` };
  }
  if (await savedOn(reader, baseModel, base, false) !== "ok" || reader.confirmedModel()?.modelId !== baseModel) {
    return { ok: false, reason: "The saved base changed while reconstructing its snapshot." };
  }
  return { ok: true, model: sanitizeModelSnapshot({ ...head, revision: base.revision as Revision, elements: draft }, base.revision) };
}

async function readCompareToBaseInternal(
  readers: ReadonlyMap<string, Reader> | WithReader,
  spec: CompareToBaseSpec,
  includeSnapshots: boolean,
): Promise<CompareToBaseWithSnapshotsResult> {
  const problem = compareToBaseSpecProblem(spec);
  if (problem) return { review: { state: "not_reviewed", reason: "selection", problem } };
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
  const baseRead = await use(baseModel, async (reader) => {
    if (await savedOn(reader, baseModel, base, false) !== "ok") return null;
    const at = await reader.request({ type: "state_at", revision: base.revision, ids });
    if (!readableState(reader, at, ids) || await savedOn(reader, baseModel, base, false) !== "ok") return null;
    if (at.type !== "state_at_result" || at.revision !== base.revision || reader.confirmedModel()?.modelId !== baseModel) return null;
    const snapshot = includeSnapshots ? await reconstructBaseSnapshot(reader, baseModel, base, savedOn) : undefined;
    return { elements: at.elements, snapshot };
  });
  if (!baseRead) return { review: { state: "not_reviewed", reason: "base" } };
  const reference = baseRead.elements;
  const baseSnapshot = baseRead.snapshot;

  const optionSnapshots: CompareToBaseOptionSnapshot[] = [];
  let snapshotFailure: string | undefined = baseSnapshot && !baseSnapshot.ok ? baseSnapshot.reason : undefined;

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
      const optHead = includeSnapshots ? reader.confirmedModel() : undefined;
      // A save landing during the read moves the head: the base proof above no longer holds.
      if (await savedOn(reader, modelId, saved, true) !== "ok" || reader.confirmedModel()?.modelId !== modelId) return refuse("saved_head");
      if (includeSnapshots && baseSnapshot?.ok && !snapshotFailure) {
        if (!optHead || optHead.modelId !== modelId || optHead.revision !== saved.revision) {
          snapshotFailure = `Option "${id}" head did not match saved revision ${saved.revision}.`;
        } else if (elementCount(optHead.elements) > COMPARE_TO_BASE_MAX_SNAPSHOT_ELEMENTS) {
          snapshotFailure = `Option "${id}" exceeds the ${COMPARE_TO_BASE_MAX_SNAPSHOT_ELEMENTS.toLocaleString("en-US")}-element metric snapshot limit.`;
        } else {
          const cleanOpt = sanitizeModelSnapshot(optHead, saved.revision);
          const lineageRole = rows[0]?.role;
          optionSnapshots.push({
            id,
            saved,
            ...(lineageRole ? { lineageRole } : {}),
            model: cleanOpt,
            changedIds: diffSnapshotIds(baseSnapshot.model.elements, cleanOpt.elements),
          });
        }
      }
      return { id, state: "compared", saved, ...compareElementsToBase(reference, at.elements, ids, interfaces) };
    });
    return answer ?? refuse("unavailable");
  }));

  const review: CompareToBaseReview = { state: "compared", purpose: "review_only", base, options };
  if (!includeSnapshots) return { review };
  if (snapshotFailure || !baseSnapshot?.ok) {
    return { review, snapshots: { available: false, reason: snapshotFailure ?? "Metric snapshots could not be constructed." } };
  }
  const byId = new Map(optionSnapshots.map((s) => [s.id, s]));
  const ordered = options.flatMap((o) => {
    if (o.state !== "compared") return [];
    const snap = byId.get(o.id);
    return snap ? [snap] : [];
  });
  return { review, snapshots: { available: true, base: baseSnapshot.model, options: ordered } };
}
