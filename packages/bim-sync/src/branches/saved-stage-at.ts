import { stageAtIds, stageAtRows, stageAtStageIds, STAGE_AT_LIMIT, type BimElement, type StageAtRow } from "@permitzip/bim-kernel";
import { z } from "zod";
import type { BranchRequest } from "../client";
import type { BranchServerMessage } from "./protocol";

/**
 * Which construction stage some elements were in at saved revisions of one
 * model (#2350): the revisions resolved through the same `version_list` read
 * the Versions panel uses (a saved version's id or exact name, or a revision
 * number), then two `state_at` reads per revision: the elements, then only the
 * stages they store, at that same revision. Never restores a version, never
 * reads the whole model, never changes anything.
 */

/** Most saved revisions one read covers. */
export const SAVED_STAGE_AT_MAX_REVISIONS = 10;
/** Most ids a script may name; past `STAGE_AT_LIMIT` they are reported as not assessed. */
export const SAVED_STAGE_AT_MAX_IDS = 1000;

/** What to read: the elements, and each revision as a saved version id or exact name, or a revision number. */
export interface SavedStageAtSpec {
  readonly ids: readonly string[];
  readonly at: readonly (string | number)[];
}

/** One revision's answer. */
export interface SavedStageAtRevision {
  /** As asked. */
  readonly at: string | number;
  readonly revision: number;
  /** The saved version it named, when asked by id or name (or when one saved version is at that revision). */
  readonly versionId?: string;
  readonly name?: string;
  readonly rows: readonly StageAtRow[];
}

export interface SavedStageAt {
  readonly modelId: string;
  /** The model's head when read. */
  readonly head: number;
  /** One answer per revision, in the order asked. */
  readonly revisions: readonly SavedStageAtRevision[];
  /** Ids past `STAGE_AT_LIMIT`: not read at any revision. */
  readonly notAssessed: readonly string[];
}

export type SavedStageAtRead = SavedStageAt | { readonly refused: string };

export interface SavedStageAtReader {
  request(msg: BranchRequest): Promise<BranchServerMessage>;
  /** The model this session is on. */
  model(): { readonly modelId: string };
}

export const SAVED_STAGE_AT_WORDS = {
  noIds: "Name the elements to read (ids).",
  noRevisions: "Name at least one saved revision: a saved version's id or exact name from the Versions panel, or a revision number.",
  tooManyRevisions: (n: number) => `A stage read covers at most ${SAVED_STAGE_AT_MAX_REVISIONS} saved revisions; this one names ${n}.`,
  tooManyIds: (n: number) => `A stage read names at most ${SAVED_STAGE_AT_MAX_IDS} elements (the first ${STAGE_AT_LIMIT} are read); this one names ${n}.`,
  badRevision: (n: unknown) => `${JSON.stringify(n)} isn't a revision number. Use a whole number from 0, or a saved version's id or exact name.`,
  unnamed: (ref: string) => `There is no saved version "${ref}" on this model. Use a version id or exact name from the Versions panel, or a revision number.`,
  ambiguous: (ref: string, n: number) => `${n} saved versions are named "${ref}". Use the version id instead.`,
  otherModel: (ref: string) => `Saved version "${ref}" belongs to another model. Read revisions of the model this script runs on.`,
  ahead: (revision: number, head: number) => `Revision ${revision} isn't saved on this model yet (it is at revision ${head}).`,
  badRecords: (revision: number) => `The model server's answer for revision ${revision} didn't hold the records asked for. Try again.`,
} as const;

const versionsReplySchema = z.looseObject({
  type: z.literal("versions"),
  head: z.number().int().min(0),
  versions: z.array(z.looseObject({
    modelId: z.string().min(1).max(200), versionId: z.string().min(1).max(200),
    revision: z.number().int().min(0), name: z.string().max(200),
  })),
});
type Listed = z.infer<typeof versionsReplySchema>["versions"][number];

const stateAtReplySchema = z.object({
  type: z.literal("state_at_result"),
  revision: z.number().int().min(0),
  elements: z.record(z.string(), z.unknown()),
});

const refusedWords = (answer: BranchServerMessage, what: string): string =>
  answer.type === "request_refused" ? answer.reason : `The model server didn't return ${what}.`;

/**
 * The records at `revision` for `ids`. A record the server left out stays
 * missing (the kernel reports it unread); a reply for another revision is refused.
 */
async function recordsAt(reader: SavedStageAtReader, revision: number, ids: readonly string[]): Promise<Record<string, BimElement | null> | string> {
  if (ids.length === 0) return {};
  const answer = await reader.request({ type: "state_at", revision, ids: [...ids] });
  if (answer.type !== "state_at_result") return refusedWords(answer, `the elements at revision ${revision}`);
  const parsed = stateAtReplySchema.safeParse(answer);
  if (!parsed.success || parsed.data.revision !== revision) return SAVED_STAGE_AT_WORDS.badRecords(revision);
  // No prototype: an id such as "__proto__" stays a plain key.
  const out = Object.create(null) as Record<string, BimElement | null>;
  for (const id of ids) {
    if (!Object.hasOwn(parsed.data.elements, id)) continue;
    const value = parsed.data.elements[id];
    // Shape is the kernel's to judge; anything not an object or null is unreadable there.
    out[id] = value === null ? null : (value as BimElement);
  }
  return out;
}

function resolve(at: string | number, versions: readonly Listed[], modelId: string, head: number): { revision: number; version?: Listed } | string {
  if (typeof at === "number") {
    if (!Number.isSafeInteger(at) || at < 0) return SAVED_STAGE_AT_WORDS.badRevision(at);
    if (at > head) return SAVED_STAGE_AT_WORDS.ahead(at, head);
    const here = versions.filter((v) => v.modelId === modelId && v.revision === at);
    return here.length === 1 ? { revision: at, version: here[0] } : { revision: at };
  }
  const byId = versions.filter((v) => v.versionId === at);
  const found = byId.length > 0 ? byId : versions.filter((v) => v.name === at);
  const [version, ...others] = found;
  if (!version) return SAVED_STAGE_AT_WORDS.unnamed(at);
  if (others.length > 0) return SAVED_STAGE_AT_WORDS.ambiguous(at, found.length);
  if (version.modelId !== modelId) return SAVED_STAGE_AT_WORDS.otherModel(at);
  if (version.revision > head) return SAVED_STAGE_AT_WORDS.ahead(version.revision, head);
  return { revision: version.revision, version };
}

/** The stage of each named element at each named saved revision, or the reason in words it can't be read. */
export async function readSavedStageAt(reader: SavedStageAtReader, spec: SavedStageAtSpec): Promise<SavedStageAtRead> {
  if (spec.ids.length > SAVED_STAGE_AT_MAX_IDS) return { refused: SAVED_STAGE_AT_WORDS.tooManyIds(spec.ids.length) };
  const { assessed, notAssessed } = stageAtIds(spec.ids);
  if (assessed.length === 0) return { refused: SAVED_STAGE_AT_WORDS.noIds };
  if (spec.at.length === 0) return { refused: SAVED_STAGE_AT_WORDS.noRevisions };
  if (spec.at.length > SAVED_STAGE_AT_MAX_REVISIONS) return { refused: SAVED_STAGE_AT_WORDS.tooManyRevisions(spec.at.length) };
  const { modelId } = reader.model();
  const reply = await reader.request({ type: "version_list" });
  const parsed = versionsReplySchema.safeParse(reply);
  if (!parsed.success) return { refused: refusedWords(reply, "a valid list of saved versions") };
  const { head, versions } = parsed.data;
  const resolved: { at: string | number; revision: number; version?: Listed }[] = [];
  for (const at of spec.at) {
    const r = resolve(at, versions, modelId, head);
    if (typeof r === "string") return { refused: r };
    resolved.push({ at, ...r });
  }
  const revisions: SavedStageAtRevision[] = [];
  for (const r of resolved) {
    const records = await recordsAt(reader, r.revision, assessed);
    if (typeof records === "string") return { refused: records };
    // Only the stages these elements store, at the same revision.
    const stageIds = stageAtStageIds(records, assessed);
    const stages = await recordsAt(reader, r.revision, stageIds);
    if (typeof stages === "string") return { refused: stages };
    revisions.push({
      at: r.at, revision: r.revision,
      ...(r.version ? { versionId: r.version.versionId, name: r.version.name } : {}),
      rows: stageAtRows(records, stages, assessed).rows,
    });
  }
  return { modelId, head, revisions, notAssessed };
}
