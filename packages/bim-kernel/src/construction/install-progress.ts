// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { activePackSet } from "../packs/scope";
import { measureElement } from "../qto/measure";
import { constructionStageIdOf } from "../qto/group";
import { elementValues } from "../store";
import type { BimElement } from "../types";
import { readInstallRecord, installStatusOn } from "./install-status";
import { constructionStages, stageMembersOf } from "./members";
import { datesOf, isPlannedDate, stateAt, type PlannedStageState } from "./stage-dates";

/**
 * Progress against the 4D plan on a day (#2291): per construction stage, what
 * the plan says should be done by then against what site recorded as
 * installed, by count and by the stage's measured quantity (the measure rules
 * `cost.takeoff` uses), the stage's hand-entered percent beside it, and the
 * elements that are late. Worked out from the model each time; nothing is
 * kept between reads, so an edit or its undo changes the answer at once.
 *
 * A step recorded after the day doesn't count yet. An element whose quantity
 * can't be measured, or whose record can't be read, is named, never dropped.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** Recorded and computed percents further apart than this, in percentage points, disagree. */
export const DEFAULT_DISAGREE_OVER = 10;

export const installProgressStageIds: z.ZodType<readonly string[]> = z.array(z.string().refine(id => id.trim().length > 0));

export interface InstallProgressOptions {
  /** Stage ids to read. Omitted: every stage; empty: none. */
  readonly stageIds?: readonly string[];
  /** Percentage points: the recorded and counted percents disagree when further apart than this. Default 10. */
  readonly disagreeOver?: number;
}

export interface InstallQuantity {
  /** The measure (`qto.length`) and its words and unit, as the takeoff has them. */
  readonly key: string;
  readonly label: string;
  readonly unit: string;
  /** Every measured element of the stage, in `unit` (SI). */
  readonly planned: number;
  /** Those installed or inspected by the day. */
  readonly installed: number;
  readonly elementCount: number;
}

export interface StageInstallProgress {
  readonly stageId: string;
  readonly name: string;
  readonly kind: "task" | "milestone";
  readonly plannedStart: string | null;
  readonly plannedFinish: string | null;
  /** What the plan says for the stage on the day; `undated` without both planned dates. */
  readonly plannedState: PlannedStageState | "undated";
  /** Share of the stage's planned span passed by the day (0 before it starts, 100 from its finish); null when undated. */
  readonly plannedPercent: number | null;
  readonly elementCount: number;
  /** Installed or inspected by the day. */
  readonly installed: number;
  readonly inspected: number;
  /** installed / elementCount; null for a stage with no elements. */
  readonly percentByCount: number | null;
  /** By the stage's measured quantity when every measured element shares one measure; else null (see `quantities`). */
  readonly percentByQuantity: number | null;
  /** One row per measure the stage's elements are measured by. */
  readonly quantities: readonly InstallQuantity[];
  /** Elements no measure rule could measure: counted, not weighed. */
  readonly unmeasured: readonly string[];
  /** The stage's hand-entered percent complete; null when never entered. */
  readonly recordedPercent: number | null;
  /** Set when the recorded and counted percents are further apart than `disagreeOver`. */
  readonly disagreement: { readonly recorded: number; readonly counted: number; readonly difference: number } | null;
  /** Elements the plan has done by the day (the stage's finish is on or before it) not recorded installed by then. */
  readonly late: readonly string[];
  /** Elements recorded installed only after the day: not counted. */
  readonly recordedAfter: readonly string[];
}

export interface InstallProgressProblem {
  readonly elementId: string;
  readonly message: string;
}

export interface InstallProgress {
  readonly on: string;
  readonly disagreeOver: number;
  readonly stages: readonly StageInstallProgress[];
  /** Over the stages read. */
  readonly totals: { readonly elements: number; readonly installed: number; readonly inspected: number; readonly late: number; readonly percentByCount: number | null };
  /** With every stage read: elements recorded installed that are in no stage (or in a stage the model no longer has). Empty when `stageIds` narrows the read. */
  readonly unstaged: readonly string[];
  /** Records that can't be read: the element is counted not installed and named here. */
  readonly problems: readonly InstallProgressProblem[];
}

const pct = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / 86_400_000;
}

function plannedPercentOf(start: string, finish: string, on: string): number {
  if (on < start) return 0;
  if (on >= finish) return 100;
  const span = dayNumber(finish) - dayNumber(start);
  return Math.round(((dayNumber(on) - dayNumber(start)) / span) * 1000) / 10;
}

/** A problem with the options in words, or null. */
export function installProgressOptionsProblem(elements: Elements, on: unknown, options: InstallProgressOptions = {}): string | null {
  if (typeof on !== "string" || !isPlannedDate(on)) return `"${String(on)}" is not a date. Write it as YYYY-MM-DD, for example 2026-12-20`;
  const unknown = Object.keys(options).filter((k) => k !== "stageIds" && k !== "disagreeOver");
  if (unknown.length > 0) return `${unknown.join(", ")} isn't an option; use stageIds or disagreeOver`;
  if (options.disagreeOver !== undefined && (typeof options.disagreeOver !== "number" || !Number.isFinite(options.disagreeOver) || options.disagreeOver < 0 || options.disagreeOver > 100)) {
    return "disagreeOver is percentage points from 0 to 100";
  }
  if (options.stageIds !== undefined) {
    const ids = installProgressStageIds.safeParse(options.stageIds);
    if (!ids.success) return "stageIds is a list of stage ids";
    const known = new Set(constructionStages(elements).map((s) => String(s.id)));
    const missing = ids.data.filter((s) => !known.has(s));
    if (missing.length > 0) return `There is no construction stage ${missing.join(", ")}. Read schedule.stages for the model's stages`;
  }
  return null;
}

/** Progress on `on` (YYYY-MM-DD) per construction stage. Throws on bad options (`installProgressOptionsProblem`). */
export function installProgress(elements: Elements, on: string, options: InstallProgressOptions = {}): InstallProgress {
  const problem = installProgressOptionsProblem(elements, on, options);
  if (problem) throw new Error(problem);
  const disagreeOver = options.disagreeOver ?? DEFAULT_DISAGREE_OVER;
  const wanted = options.stageIds === undefined ? null : new Set(options.stageIds);
  const members = stageMembersOf(elements);
  const set = activePackSet();
  const problems: InstallProgressProblem[] = [];
  const statusOf = (el: BimElement) => {
    const read = readInstallRecord(el);
    if ("problem" in read) {
      problems.push({ elementId: String(el.id), message: read.problem });
      return { now: "not_started" as const, later: false };
    }
    const now = installStatusOn(read.record, on);
    return { now, later: now === "not_started" && read.record?.installed !== undefined };
  };

  const stages: StageInstallProgress[] = [];
  for (const stage of constructionStages(elements)) {
    if (wanted && !wanted.has(String(stage.id))) continue;
    const kind = stage.stage.kind ?? "task";
    const dates = datesOf(stage);
    const plannedState = dates ? stateAt(dates.start, dates.finish, on) : "undated";
    const present = [...(members.byStage.get(stage.id) ?? [])].sort().flatMap((id) => { const el = elements[id]; return el ? [{ id, el }] : []; });
    const ids = present.map((p) => p.id);
    let installed = 0;
    let inspected = 0;
    const late: string[] = [];
    const recordedAfter: string[] = [];
    const unmeasured: string[] = [];
    const quantities = new Map<string, { key: string; label: string; unit: string; planned: number; installed: number; elementCount: number }>();
    for (const { id, el } of present) {
      const { now, later } = statusOf(el);
      const done = now !== "not_started";
      if (done) installed++;
      if (now === "inspected") inspected++;
      if (later) recordedAfter.push(id);
      if (!done && plannedState === "complete") late.push(id);
      const m = measureElement(elements, el, set);
      const def = m ? (m.rule.measures.find((d) => d.primary) ?? m.rule.measures[0]) : undefined;
      const value = def ? m?.values[def.key] : undefined;
      if (!def || value === undefined) {
        unmeasured.push(id);
        continue;
      }
      const row = quantities.get(def.key) ?? { key: def.key, label: def.label ?? def.from, unit: def.unit, planned: 0, installed: 0, elementCount: 0 };
      row.planned += value;
      if (done) row.installed += value;
      row.elementCount++;
      quantities.set(def.key, row);
    }
    const rows = [...quantities.values()].sort((a, b) => b.elementCount - a.elementCount || a.key.localeCompare(b.key));
    const only = rows.length === 1 ? (rows[0] ?? null) : null;
    const percentByCount = pct(installed, ids.length);
    const recordedPercent = stage.stage.percentComplete ?? null;
    const disagreement = recordedPercent === null || percentByCount === null ? null : (() => {
      const difference = Math.round(Math.abs(recordedPercent - percentByCount) * 10) / 10;
      return difference > disagreeOver ? { recorded: recordedPercent, counted: percentByCount, difference } : null;
    })();
    stages.push({
      stageId: String(stage.id),
      name: stage.stage.name,
      kind,
      plannedStart: dates?.start ?? null,
      plannedFinish: dates?.finish ?? null,
      plannedState,
      plannedPercent: dates ? plannedPercentOf(dates.start, dates.finish, on) : null,
      elementCount: ids.length,
      installed,
      inspected,
      percentByCount,
      percentByQuantity: only ? pct(only.installed, only.planned) : null,
      quantities: rows,
      unmeasured,
      recordedPercent,
      disagreement,
      late,
      recordedAfter,
    });
  }

  const unstaged: string[] = [];
  if (!wanted) {
    const stageIds = new Set(constructionStages(elements).map((s) => String(s.id)));
    for (const el of elementValues(elements)) {
      if (!("installStatus" in el) || el.installStatus === undefined) continue;
      const stageId = constructionStageIdOf(el);
      if (stageId !== null && stageIds.has(stageId)) continue;
      const { now } = statusOf(el);
      if (now !== "not_started") unstaged.push(String(el.id));
    }
    unstaged.sort();
  }
  const elementsCount = stages.reduce((n, s) => n + s.elementCount, 0);
  const installedCount = stages.reduce((n, s) => n + s.installed, 0);
  const seen = new Set<string>();
  return {
    on,
    disagreeOver,
    stages,
    totals: {
      elements: elementsCount,
      installed: installedCount,
      inspected: stages.reduce((n, s) => n + s.inspected, 0),
      late: stages.reduce((n, s) => n + s.late.length, 0),
      percentByCount: pct(installedCount, elementsCount),
    },
    unstaged,
    problems: problems.filter((p) => (seen.has(p.elementId) ? false : (seen.add(p.elementId), true))).sort((a, b) => a.elementId.localeCompare(b.elementId)),
  };
}
