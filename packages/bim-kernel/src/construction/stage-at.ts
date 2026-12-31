import { constructionStageIdOf } from "../qto/group";
import type { BimElement } from "../types";
import { isConstructionStage } from "./members";

/**
 * Which construction stage some elements are in, read from element records
 * (#2350). The same answer for a saved revision (records from the model
 * server's history read) and for the model as it stands (a live sheet block):
 * the stage id each element stores, and the stage's name, order and planned
 * dates when that stage's record at the same revision can be read.
 *
 * One screen of evidence, never a count of the whole stage or model: at most
 * `STAGE_AT_LIMIT` elements are assessed; the rest are named as not assessed.
 */

/** Most elements one stage read assesses (one screen). */
export const STAGE_AT_LIMIT = 40;

/** A stage as its record reads at the same revision. */
export interface StageAtStage {
  readonly id: string;
  readonly name: string;
  readonly order: number;
  /** `YYYY-MM-DD` (or a full ISO time) as stored. */
  readonly start?: string;
  readonly finish?: string;
}

/**
 * One element's stage:
 * - `assigned`: it stores a stage id. `stage` is the stage's record at the same revision, or null when that record
 *   is missing or unreadable (the id is still reported).
 * - `unassigned`: it exists and stores no stage.
 * - `absent`: it didn't exist at that revision (or was deleted).
 * - `unread`: the record wasn't returned or can't be read; nothing is assumed about it.
 */
export type StageAtRow =
  | { readonly id: string; readonly state: "absent" | "unread" }
  | { readonly id: string; readonly state: "unassigned"; readonly kind: string }
  | { readonly id: string; readonly state: "assigned"; readonly kind: string; readonly stageId: string; readonly stage: StageAtStage | null };

export interface StageAtRows {
  /** The assessed elements, in the order asked (duplicates and blank ids dropped). */
  readonly rows: readonly StageAtRow[];
  /** Ids past `STAGE_AT_LIMIT`, in the order asked: not read, not assumed. */
  readonly notAssessed: readonly string[];
}

/** Record lookup: `null` means "not there at that revision"; a missing key means "not returned". */
export type StageAtRecords = Readonly<Record<string, BimElement | null | undefined>>;

/** The ids to assess and the ids past the limit, trimmed and without repeats, in the order asked. */
export function stageAtIds(ids: readonly string[], limit = STAGE_AT_LIMIT): { readonly assessed: readonly string[]; readonly notAssessed: readonly string[] } {
  const unique = [...new Set(ids.map((id) => (typeof id === "string" ? id.trim() : "")).filter((id) => id !== ""))];
  return { assessed: unique.slice(0, limit), notAssessed: unique.slice(limit) };
}

const DATE = /^\d{4}-\d{2}-\d{2}(T[0-9:.+\-Z]{0,30})?$/;
const isDate = (value: unknown): value is string | undefined => value === undefined || (typeof value === "string" && DATE.test(value));

function element(records: StageAtRecords, id: string): StageAtRow | { readonly id: string; readonly state: "present"; readonly kind: string; readonly stageId: string | null } {
  if (!Object.hasOwn(records, id) || records[id] === undefined) return { id, state: "unread" };
  const row = records[id];
  if (row === null) return { id, state: "absent" };
  if (typeof row !== "object" || row.id !== id || typeof row.kind !== "string" || (row.kind as string) === "") return { id, state: "unread" };
  if ("deleted" in row && row.deleted === true) return { id, state: "absent" };
  // A stored stage id that isn't a plain, bounded string is unreadable, not "no stage".
  if (Object.hasOwn(row, "constructionStageId")) {
    const stored: unknown = (row as { readonly constructionStageId?: unknown }).constructionStageId;
    if (stored !== undefined && (typeof stored !== "string" || stored.trim() === "" || stored.length > 200)) return { id, state: "unread" };
  }
  return { id, state: "present", kind: row.kind, stageId: constructionStageIdOf(row) };
}

/** The stage record `id` at the same revision, or null when it is missing or doesn't read as a stage. */
export function stageAtDefinition(records: StageAtRecords, id: string): StageAtStage | null {
  const row = Object.hasOwn(records, id) ? records[id] ?? undefined : undefined;
  if (!isConstructionStage(row) || row.id !== id || ("deleted" in row && row.deleted === true)) return null;
  const stage = row.stage as Partial<typeof row.stage> | undefined;
  if (!stage || typeof stage.name !== "string" || stage.name.trim() === "" ||
      !Number.isSafeInteger(stage.order) || (stage.order as number) < 0 ||
      !isDate(stage.plannedStart) || !isDate(stage.plannedFinish)) return null;
  if (stage.plannedStart && stage.plannedFinish && stage.plannedFinish.slice(0, 10) < stage.plannedStart.slice(0, 10)) return null;
  return {
    id, name: stage.name, order: stage.order as number,
    ...(stage.plannedStart ? { start: stage.plannedStart } : {}),
    ...(stage.plannedFinish ? { finish: stage.plannedFinish } : {}),
  };
}

/** The stage ids the assessed elements store (to read their stage records at the same revision). */
export function stageAtStageIds(records: StageAtRecords, ids: readonly string[]): readonly string[] {
  const out = new Set<string>();
  for (const id of ids) {
    const m = element(records, id);
    if (m.state === "present" && m.stageId !== null) out.add(m.stageId);
  }
  return [...out];
}

/**
 * The stage rows for `ids`: element records from `records`, stage records from
 * `stages` (both at the same revision; pass the same map twice for a model).
 */
export function stageAtRows(records: StageAtRecords, stages: StageAtRecords, ids: readonly string[], limit = STAGE_AT_LIMIT): StageAtRows {
  const { assessed, notAssessed } = stageAtIds(ids, limit);
  const definitions = new Map<string, StageAtStage | null>();
  const rows = assessed.map((id): StageAtRow => {
    const m = element(records, id);
    if (m.state !== "present") return m;
    if (m.stageId === null) return { id, state: "unassigned", kind: m.kind };
    let stage = definitions.get(m.stageId);
    if (stage === undefined) {
      stage = stageAtDefinition(stages, m.stageId);
      definitions.set(m.stageId, stage);
    }
    return { id, state: "assigned", kind: m.kind, stageId: m.stageId, stage };
  });
  return { rows, notAssessed };
}

/**
 * The stage rows for `ids` in a model as it stands: an id the model doesn't
 * hold is `absent` (the caller must hold the whole model to say so).
 */
export function stageAtRowsInModel(elements: Readonly<Record<string, BimElement>>, ids: readonly string[], limit = STAGE_AT_LIMIT): StageAtRows {
  const { assessed } = stageAtIds(ids, limit);
  const records: Record<string, BimElement | null> = Object.create(null) as Record<string, BimElement | null>;
  for (const id of assessed) records[id] = Object.hasOwn(elements, id) ? elements[id] ?? null : null;
  return stageAtRows(records, elements, ids, limit);
}

/** Input snapshot for comparing two saved stage reads (`compareStageAt`). */
export interface StageAtSnapshot {
  readonly rows: readonly StageAtRow[];
  readonly notAssessed?: readonly string[];
}

/**
 * How one element's stored stage compares between two snapshots (`from` -> `to`):
 * - `changed`: both snapshots are readable and the stored stage differs (different stage id,
 *   assigned <-> unassigned, or absent <-> present).
 * - `unchanged`: both snapshots are readable and hold the same state and stage id.
 * - `unread`: either snapshot is unreadable (or missing from the snapshot's rows);
 *   never assumed unchanged.
 */
export type StageChangeStatus = "changed" | "unchanged" | "unread";

export interface StageChangeRow {
  readonly id: string;
  readonly status: StageChangeStatus;
  readonly from: StageAtRow;
  readonly to: StageAtRow;
}

export interface StageChangeCounts {
  readonly changed: number;
  readonly unchanged: number;
  readonly unread: number;
}

export interface StageChanges {
  /** Assessed elements in the order asked (or only `changed` rows when `onlyChanged` is true). */
  readonly rows: readonly StageChangeRow[];
  /** Counts across every assessed element before any `onlyChanged` filter. */
  readonly counts: StageChangeCounts;
  /** Ids past `STAGE_AT_LIMIT` or not assessed in either snapshot, in the order asked: not read, not assumed. */
  readonly notAssessed: readonly string[];
}

export interface CompareStageAtOptions {
  /** Element ids to compare. Default: the ids present in `from` followed by any additional ids in `to`. */
  readonly ids?: readonly string[];
  /** When true, `rows` includes only elements with `status === "changed"`. `counts` still covers all assessed elements. */
  readonly onlyChanged?: boolean;
  /** Maximum elements to assess (defaults to `STAGE_AT_LIMIT`). */
  readonly limit?: number;
}

/** Classify one element's stage transition between two snapshots; unread at either snapshot fails closed as `unread`. */
export function classifyStageChange(from: StageAtRow, to: StageAtRow): StageChangeStatus {
  if (from.state === "unread" || to.state === "unread") return "unread";
  if (from.state !== to.state) return "changed";
  if (from.state === "assigned" && to.state === "assigned") return from.stageId === to.stageId ? "unchanged" : "changed";
  return "unchanged";
}

/**
 * Compare two stage snapshots (`from` vs `to`) for the selected element ids, preserving `STAGE_AT_LIMIT`,
 * `notAssessed` honesty, full `from`/`to` stage records, and fail-closed `unread` classification.
 */
export function compareStageAt(from: StageAtSnapshot, to: StageAtSnapshot, options: CompareStageAtOptions = {}): StageChanges {
  const limit = options.limit ?? STAGE_AT_LIMIT;
  const fromById = new Map<string, StageAtRow>();
  for (const row of from.rows) if (!fromById.has(row.id)) fromById.set(row.id, row);
  const toById = new Map<string, StageAtRow>();
  for (const row of to.rows) if (!toById.has(row.id)) toById.set(row.id, row);
  const fromNotAssessed = new Set(from.notAssessed ?? []);
  const toNotAssessed = new Set(to.notAssessed ?? []);
  const explicitIds = options.ids !== undefined;
  const candidateIds = options.ids ?? [...from.rows.map((r) => r.id), ...to.rows.map((r) => r.id)];
  const { assessed, notAssessed: capOverflow } = stageAtIds(candidateIds, limit);
  const notAssessed: string[] = [];
  const notAssessedSet = new Set<string>();
  const addNotAssessed = (id: string) => {
    const trimmed = typeof id === "string" ? id.trim() : "";
    if (trimmed !== "" && !notAssessedSet.has(trimmed)) {
      notAssessedSet.add(trimmed);
      notAssessed.push(trimmed);
    }
  };
  const allRows: StageChangeRow[] = [];
  const assessedIds = new Set<string>();
  let changed = 0;
  let unchanged = 0;
  let unread = 0;
  for (const id of assessed) {
    if ((!fromById.has(id) && fromNotAssessed.has(id)) || (!toById.has(id) && toNotAssessed.has(id))) {
      addNotAssessed(id);
      continue;
    }
    assessedIds.add(id);
    const fromRow: StageAtRow = fromById.get(id) ?? { id, state: "unread" };
    const toRow: StageAtRow = toById.get(id) ?? { id, state: "unread" };
    const status = classifyStageChange(fromRow, toRow);
    if (status === "changed") changed += 1;
    else if (status === "unchanged") unchanged += 1;
    else unread += 1;
    allRows.push({ id, status, from: fromRow, to: toRow });
  }
  for (const id of capOverflow) addNotAssessed(id);
  if (!explicitIds) {
    for (const id of [...(from.notAssessed ?? []), ...(to.notAssessed ?? [])]) {
      if (!assessedIds.has(id)) addNotAssessed(id);
    }
  }
  return {
    rows: options.onlyChanged ? allRows.filter((row) => row.status === "changed") : allRows,
    counts: { changed, unchanged, unread },
    notAssessed,
  };
}
