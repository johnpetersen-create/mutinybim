import {
  compareModelSnapshots, deltaDigest, modelDiffCountsByKind, modelDiffElementCounts, quantityDeltaFromReads, readForQuantityDelta,
  VERSION_DELTA_MAX_KINDS, VERSION_DELTA_MAX_KIND_LENGTH,
  type BimElement, type ModelDiffElementCounts, type QuantityDeltaEvidence, type SavedVersion,
} from "@permitzip/bim-kernel";
import { withModelStatePacks, type ModelPackState } from "@permitzip/bim-kernel/packs";
import { z } from "zod";
import type { BranchRequest } from "../client";
import type { BranchServerMessage } from "../branches/protocol";
import { STATE_AT_MAX_IDS } from "../branches/limits";
import { QUANTITY_DELTA_MAX_CHANGED } from "./messages";

/**
 * The quantity change between two saved versions of one model (#2274): the
 * versions resolved through the same `version_list` read the Versions panel
 * uses, then lane B's sparse history reads (`changed_between`, `state_at`)
 * measured by the kernel. Never a full diff and never a price: the lines go
 * to the reader's own book (`cost.priceDelta`) when they want money.
 */

/** A saved version by its id, or by its exact name when that name is unique on the model. */
export interface SavedVersionDeltaSpec {
  readonly from: string;
  readonly to: string;
  /** Every measure, not only each class's primary one. */
  readonly all?: boolean;
  /** Group by this classification system's codes. */
  readonly system?: string;
}

export interface SavedVersionEnd {
  readonly versionId: string;
  readonly name: string;
  readonly revision: number;
}

export interface SavedVersionDelta {
  readonly modelId: string;
  readonly from: SavedVersionEnd;
  readonly to: SavedVersionEnd;
  /** Elements that changed between the two revisions. */
  readonly changedCount: number;
  /** Those elements counted per kind as added, modified or removed. */
  readonly elements: SavedVersionElementCounts;
  /** One line per measure and group, with the elements that account for it. */
  readonly lines: readonly QuantityDeltaEvidence[];
  /** `sha256:<hex>` of the lines without their contributors (kernel `deltaDigest`), as a change order signs it. */
  readonly digest: string;
}

/**
 * Elements added, modified and removed between the two versions, from the
 * kernel's model diff of the same records the quantity lines read. An element
 * edited and then put back as it was is in `changedCount` but in no count here.
 */
export type SavedVersionElementCounts = ModelDiffElementCounts;

export type SavedVersionDeltaRead = SavedVersionDelta | { readonly refused: string };

/** What the read needs of a session: its branch and history requests, its model and the head it holds. */
export interface SavedVersionDeltaReader {
  request(msg: BranchRequest): Promise<BranchServerMessage>;
  /**
   * The model this session is on and the head it holds now: what a host holds
   * in the head, and the add-ons the model uses (its settings and setup records).
   */
  model(): ModelPackState;
  /** False when the session holds only part of the model (a level or zone): a host's held elements can't all be seen. Absent: the whole model. */
  wholeModel?(): boolean;
}

export interface SavedVersionDeltaOptions {
  /** Most quantity lines to return; more is refused in words. Default `SAVED_VERSION_DELTA_MAX_LINES`. */
  readonly maxLines?: number;
}

/** Most quantity lines one comparison returns: what a script's model slice carries (`MAX_SLICE_VERSION_DELTA_LINES`). */
export const SAVED_VERSION_DELTA_MAX_LINES = 5000;

export const SAVED_VERSION_DELTA_WORDS = {
  backwards: (from: string, to: string) => `"${from}" was saved after "${to}". Put the earlier version first: from "${to}" to "${from}".`,
  tooMany: (n: number) =>
    `${n.toLocaleString("en-US")} elements changed between those versions, more than one comparison reads (${QUANTITY_DELTA_MAX_CHANGED.toLocaleString("en-US")}). Pick two versions closer together.`,
  unnamed: (ref: string) => `There is no saved version "${ref}" on this model. Use a version id or exact name from the Versions panel.`,
  ambiguous: (ref: string, n: number) => `${n} saved versions are named "${ref}". Use the version id instead.`,
  otherModel: (ref: string) => `Saved version "${ref}" belongs to another model. Compare two versions of the model this script runs on.`,
  unsaved: (ref: string, head: number) => `Saved version "${ref}" names a revision this model doesn't have (it is at version ${head}).`,
  partModel: "This run loaded only part of the model (a level or zone), so walls and other hosts can't be measured with everything they hold. Compare saved versions without a level or zone.",
  tooManyLines: (n: number, max: number) =>
    `The change between those versions has ${n.toLocaleString("en-US")} quantity lines, more than a script can be handed (${max.toLocaleString("en-US")}). Pick two versions closer together, or leave out "all".`,
  badRecords: (revision: number) => `The model server's answer for the model at version ${revision} didn't hold the records asked for, so the change can't be measured. Try again.`,
} as const;

/**
 * A `state_at_result` as it crosses from the server: every id asked for is a
 * key, each value is null (not there at that version) or a record with that id
 * and a kind. The records' own fields stay the kernel's to read.
 */
const stateAtReplySchema = z.object({
  type: z.literal("state_at_result"),
  revision: z.number().int().min(0),
  elements: z.record(z.string(), z.union([z.null(), z.looseObject({ id: z.string().min(1), kind: z.string().min(1).max(VERSION_DELTA_MAX_KIND_LENGTH) })])),
});

export function stateAtRecords(answer: BranchServerMessage, revision: number, ids: readonly string[]): Readonly<Record<string, BimElement | null>> {
  if (answer.type !== "state_at_result") throw new Error(refusedWords(answer, `the model at version ${revision}`));
  const parsed = stateAtReplySchema.safeParse(answer);
  if (!parsed.success || parsed.data.revision !== revision) throw new Error(SAVED_VERSION_DELTA_WORDS.badRecords(revision));
  const { elements } = parsed.data;
  const out: Record<string, BimElement | null> = {};
  for (const id of ids) {
    if (!Object.hasOwn(elements, id)) throw new Error(SAVED_VERSION_DELTA_WORDS.badRecords(revision));
    const record = elements[id] ?? null;
    if (record !== null && record.id !== id) throw new Error(SAVED_VERSION_DELTA_WORDS.badRecords(revision));
    out[id] = record as BimElement | null;
  }
  return out;
}

type ListedVersion = Pick<SavedVersion, "modelId" | "versionId" | "revision" | "name">;
const versionsReplySchema = z.looseObject({
  type: z.literal("versions"),
  head: z.number().int().min(0),
  versions: z.array(z.looseObject({
    modelId: z.string().min(1).max(200), versionId: z.string().min(1).max(200),
    revision: z.number().int().min(0), name: z.string().max(200),
  })),
});
const changedReplySchema = z.looseObject({
  type: z.literal("changed_between_result"),
  ids: z.array(z.string().min(1).max(200)),
  truncated: z.literal(false),
});

function pick(versions: readonly ListedVersion[], ref: string, modelId: string, head: number): ListedVersion | string {
  const byId = versions.filter((v) => v.versionId === ref);
  const found = byId.length > 0 ? byId : versions.filter((v) => v.name === ref);
  const [version, ...others] = found;
  if (!version) return SAVED_VERSION_DELTA_WORDS.unnamed(ref);
  if (others.length > 0) return SAVED_VERSION_DELTA_WORDS.ambiguous(ref, found.length);
  if (version.modelId !== modelId) return SAVED_VERSION_DELTA_WORDS.otherModel(ref);
  if (!Number.isSafeInteger(version.revision) || version.revision < 0 || version.revision > head) return SAVED_VERSION_DELTA_WORDS.unsaved(ref, head);
  return version;
}

const refusedWords = (answer: BranchServerMessage, what: string): string =>
  answer.type === "request_refused" ? answer.reason : `The model server didn't return ${what}.`;

/** The quantity change between two saved versions, or the reason in words it can't be read. */
export async function readSavedVersionDelta(reader: SavedVersionDeltaReader, spec: SavedVersionDeltaSpec, options: SavedVersionDeltaOptions = {}): Promise<SavedVersionDeltaRead> {
  // A level or zone session misses unchanged openings on hosts outside it; a host would be measured without them.
  if (reader.wholeModel && !reader.wholeModel()) return { refused: SAVED_VERSION_DELTA_WORDS.partModel };
  const maxLines = options.maxLines ?? SAVED_VERSION_DELTA_MAX_LINES;
  const model = reader.model();
  const { modelId, elements } = model;
  const reply = await reader.request({ type: "version_list" });
  const parsed = versionsReplySchema.safeParse(reply);
  if (!parsed.success) return { refused: refusedWords(reply, "a valid list of saved versions") };
  const listed = parsed.data;
  const a = pick(listed.versions, spec.from, modelId, listed.head);
  if (typeof a === "string") return { refused: a };
  const b = pick(listed.versions, spec.to, modelId, listed.head);
  if (typeof b === "string") return { refused: b };
  if (a.revision > b.revision) return { refused: SAVED_VERSION_DELTA_WORDS.backwards(spec.from, spec.to) };
  const end = (v: ListedVersion): SavedVersionEnd => ({ versionId: v.versionId, name: v.name, revision: v.revision });
  if (a.revision === b.revision) return { modelId, from: end(a), to: end(b), changedCount: 0, elements: modelDiffElementCounts([]), lines: [], digest: deltaDigest([]) };

  const changedIn = async (from: number, to: number | "head"): Promise<readonly string[] | string> => {
    const answer = await reader.request({ type: "changed_between", from, to });
    const result = changedReplySchema.safeParse(answer);
    if (!result.success || new Set(result.data.ids).size !== result.data.ids.length) return refusedWords(answer, "a complete list of changed elements");
    return result.data.ids;
  };
  const changed = await changedIn(a.revision, b.revision);
  if (typeof changed === "string") return { refused: changed };
  if (changed.length > QUANTITY_DELTA_MAX_CHANGED) return { refused: SAVED_VERSION_DELTA_WORDS.tooMany(changed.length) };
  // Keep unchanged readers (like a type's instances) from the captured model.
  // Restore anything edited after the later version at both ends.
  const later = b.revision < listed.head ? await changedIn(b.revision, "head") : [];
  if (typeof later === "string") return { refused: later };

  const stateAt = async (revision: number, ids: readonly string[]): Promise<Readonly<Record<string, BimElement | null>>> => {
    const out: Record<string, BimElement | null> = {};
    for (let i = 0; i < ids.length; i += STATE_AT_MAX_IDS) {
      const part = ids.slice(i, i + STATE_AT_MAX_IDS);
      Object.assign(out, stateAtRecords(await reader.request({ type: "state_at", revision, ids: part }), revision, part));
    }
    return out;
  };
  try {
    const reads = await readForQuantityDelta(changed, (side, ids) => stateAt(side === "from" ? a.revision : b.revision, ids), {
      headNow: elements,
      laterChanged: later,
    });
    const measure = { ...(spec.all ? { all: true } : {}), ...(spec.system ? { system: spec.system } : {}) };
    // Measured with the model's add-ons in force (their measure rules and classifications); the scope is gone after each await.
    const lines = withModelStatePacks(model, () => quantityDeltaFromReads(reads, changed, { ...measure, explain: true }));
    if (lines.length > maxLines) return { refused: SAVED_VERSION_DELTA_WORDS.tooManyLines(lines.length, maxLines) };
    const counts = modelDiffElementCounts(modelDiffCountsByKind(compareModelSnapshots(reads.from, reads.to, { ids: changed, maxFieldsPerElement: 1 })));
    if (counts.byKind.length > VERSION_DELTA_MAX_KINDS) {
      return { refused: `More than ${VERSION_DELTA_MAX_KINDS} element kinds changed. Pick two versions closer together.` };
    }
    return { modelId, from: end(a), to: end(b), changedCount: changed.length, elements: counts, lines, digest: deltaDigest(lines) };
  } catch (err) {
    return { refused: err instanceof Error ? err.message : String(err) };
  }
}
