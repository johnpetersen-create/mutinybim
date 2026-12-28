/**
 * Which saved table applies, for the rating table and the exit table alike.
 *
 * The kernel's own rule (`lookupTable`, bim-kernel policy/lookup-tables.ts): a table applies at the model's
 * current stage when it names no stages or names that one, and the project's applicable tables beat the firm's.
 * The current stage is the kernel's (`currentStageIdOf`): the stage plan's, else its stage list's first stage.
 * Two rules are the add-on's own, so a check never quietly runs on a more permissive table:
 * - a saved record that doesn't read, of the scope that would win, stops the check (it is never skipped in favour
 *   of another table);
 * - two applicable tables of the same scope stop it too.
 * Batch 13 (P5 F2): a current stage that can't be read stops it when any saved table names stages, since which of
 * them applies can't be known. It used to read as "every table applies". With no staged table the stage can't matter.
 * Batch 14: a stage plan that is stored but damaged is a stage that can't be read, not the default stage.
 */
import type { BimElement, CatalogEntryType } from "@permitzip/bim-kernel";
import { indexedRecords } from "./catalog-index";
import { currentStageIdOf, readStagePlan, STAGE_PLAN_ID, STAGE_PLAN_KIND } from "@permitzip/bim-kernel/lifecycle";

type Elements = Readonly<Record<string, BimElement>>;
export type TableScope = "project" | "firm";

export interface SavedTable {
  readonly id: string;
  readonly name: string;
  readonly scope: TableScope;
  readonly stages?: readonly string[] | undefined;
}

interface Issue {
  readonly code?: string;
  readonly message: string;
  readonly path: readonly PropertyKey[];
}

/** What a table schema's `safeParse` gives; only these parts are read. */
export interface TableSchema<T> {
  safeParse(value: unknown): { readonly success: true; readonly data: T } | { readonly success: false; readonly error: { readonly issues: readonly Issue[] } };
}

export type TablePick<T> =
  | { readonly s: "none" }
  /** Batch 10: tables are saved, but none applies at the current stage. */
  | { readonly s: "off_stage"; readonly stage: string; readonly saved: number }
  /** Batch 13: the current stage can't be read, and a saved table names stages. */
  | { readonly s: "stage_unreadable" }
  | { readonly s: "duplicates"; readonly scope: TableScope; readonly ids: readonly string[] }
  | { readonly s: "unreadable"; readonly scope: TableScope; readonly name: string; readonly problem: string }
  /** Batch 13: `recordId` is the saved record's element id, for a finding to name the table it was checked against. */
  | { readonly s: "ok"; readonly table: T; readonly recordId: string };

interface Candidate<T> {
  readonly scope: TableScope;
  readonly stages: readonly string[] | null;
  readonly table: T | null;
  readonly name: string;
  readonly problem: string;
  readonly recordId: string;
}

function text(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function problemOf(issues: readonly Issue[], name: string): string {
  const issue = issues[0];
  if (!issue) return "it can't be read";
  const prefix = `${name}: `;
  const message = issue.message.startsWith(prefix) ? issue.message.slice(prefix.length) : issue.message;
  const where = issue.code === "custom" || issue.path.length === 0 ? "" : `${issue.path.map(String).join(".")}: `;
  return `it can't be read (${where}${message})`;
}

type StageRead = { readonly s: "ok"; readonly id: string | null } | { readonly s: "unreadable" };

/** The current stage id (null when the model has no stages, so every table applies), or that it can't be read. */
function stageOf(elements: Elements): StageRead {
  // Batch 14 (Dot's batch 13 check, F2): a stage plan that is stored but doesn't read can't be read. The kernel's reader
  // takes a damaged plan for no plan, so the default list's first stage, and a table scoped to that stage applied.
  const stored: unknown = elements[STAGE_PLAN_ID];
  if (stored !== undefined) {
    const plan = typeof stored === "object" && stored !== null ? (stored as { kind?: unknown; plan?: unknown }) : null;
    if (plan === null || plan.kind !== STAGE_PLAN_KIND || readStagePlan(plan.plan) === null) return { s: "unreadable" };
  }
  try {
    return { s: "ok", id: currentStageIdOf(elements) };
  } catch {
    return { s: "unreadable" };
  }
}

function applies(stages: readonly string[] | null, stage: string | null): boolean {
  return stage === null || stages === null || stages.length === 0 || stages.includes(stage);
}

/**
 * The one table that applies, per model state. `cache` is the caller's own, keyed by the elements record, so
 * every rule in one lint pass shares one parse.
 */
export function pickTable<T extends SavedTable>(elements: Elements, type: CatalogEntryType, schema: TableSchema<T>, cache: WeakMap<Elements, TablePick<T>>): TablePick<T> {
  const known = cache.get(elements);
  if (known) return known;
  const read = stageOf(elements);
  const stage = read.s === "ok" ? read.id : null;
  const candidates: Candidate<T>[] = [];
  for (const rec of indexedRecords(elements, type)) {
    const raw: unknown = rec.entry;
    const get = (key: string): unknown => (raw !== null && typeof raw === "object" ? Reflect.get(raw, key) : undefined);
    const parsed = schema.safeParse(raw);
    if (parsed.success) {
      const t = parsed.data;
      candidates.push({ scope: t.scope, stages: t.stages ?? null, table: t, name: t.name, problem: "", recordId: rec.id });
      continue;
    }
    // A record that doesn't read: take its scope and stages as written where they read, and assume the worst
    // where they don't (project scope, every stage), so it can't be passed over for a looser table.
    const name = text(get("name")) ?? text(get("id")) ?? rec.id;
    const rawStages = get("stages");
    // Batch 10: a blank stage id names no stage, so a list with one reads as unknown too.
    const stages = Array.isArray(rawStages) && rawStages.every((s) => typeof s === "string" && s.trim() !== "") ? (rawStages as string[]) : null;
    candidates.push({ scope: get("scope") === "firm" ? "firm" : "project", stages, table: null, name, problem: problemOf(parsed.error.issues, name), recordId: rec.id });
  }
  // Batch 13: a record whose stages don't read is taken to name every stage (above), so only stages that read count.
  if (read.s === "unreadable" && candidates.some((c) => c.stages !== null && c.stages.length > 0)) {
    const out: TablePick<T> = { s: "stage_unreadable" };
    cache.set(elements, out);
    return out;
  }
  const live = candidates.filter((c) => applies(c.stages, stage));
  const project = live.filter((c) => c.scope === "project");
  const pool = project.length > 0 ? project : live.filter((c) => c.scope === "firm");
  const scope: TableScope = project.length > 0 ? "project" : "firm";
  let out: TablePick<T>;
  const broken = pool.find((c) => c.table === null);
  const readable = pool.flatMap(({ table, recordId }) => (table === null ? [] : [{ table, recordId }]));
  const [first] = readable;
  if (broken) out = { s: "unreadable", scope, name: broken.name, problem: broken.problem };
  else if (!first) out = candidates.length > 0 && stage !== null ? { s: "off_stage", stage, saved: candidates.length } : { s: "none" };
  else if (readable.length > 1) out = { s: "duplicates", scope, ids: readable.map(({ table }) => table.id) };
  else out = { s: "ok", table: first.table, recordId: first.recordId };
  cache.set(elements, out);
  return out;
}
