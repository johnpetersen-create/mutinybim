// SPDX-License-Identifier: Apache-2.0
import { installStatusOn, readInstallRecord } from "../construction/install-status";
import { constructionStages } from "../construction/members";
import { isPlannedDate } from "../construction/stage-dates";
import { fieldProviderRegistry } from "../fields/providers";
import type { Registry } from "../registry/types";
import { elementsOfKind } from "../store";
import type { BimElement } from "../types";
import { matchChecklistElements, type ChecklistProblem, type ChecklistTemplate } from "./match";

/**
 * Checklist inspection rollup per level and construction stage (#2286,
 * feeding #2291): expands a checklist template over the model once, then
 * groups the covered elements overall, by level, by construction stage and by
 * level × stage, counting installed and inspected status from each element's
 * stored `installStatus` record. Nothing is stored between reads.
 *
 * When `on` (YYYY-MM-DD) is supplied, steps dated after `on` do not count yet
 * and are listed in `recordedAfter`. An unreadable `installStatus` record
 * counts as `notStarted` and is named in `problems`, never dropped quietly.
 * Per-check pass/fail outcomes are not persisted in the model yet; the rollup
 * reports element installed/inspected status honestly without inventing a
 * failure count.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface ChecklistRollupOptions {
  /**
   * Optional day (YYYY-MM-DD) to read installed/inspected status as of.
   * Steps dated after `on` do not count yet; omitted counts every recorded step.
   */
  readonly on?: string;
}

export const CHECKLIST_ROLLUP_OPTION_KEYS = Object.freeze(["on"] as const satisfies readonly (keyof ChecklistRollupOptions)[]);

/** Element and check counts in one rollup bucket. */
export interface ChecklistRollupCounts {
  readonly elements: number;
  /** Total checklist rows in this bucket (`elements * items.length`). */
  readonly checks: number;
  /** Elements recorded installed or inspected (on or before `on`, when given). */
  readonly installed: number;
  /** Elements recorded installed and not yet recorded inspected. */
  readonly installedOnly: number;
  /** Elements recorded inspected (on or before `on`, when given). */
  readonly inspected: number;
  /** Elements with no counted install record (unrecorded, dated after `on`, or unreadable). */
  readonly notStarted: number;
  /** Elements not yet recorded inspected (`elements - inspected`). */
  readonly notInspected: number;
  /** Elements whose stored `installStatus` record could not be read (counted in `notStarted` and named in `problems`). */
  readonly unreadable: number;
  /** `installed / elements` as a percentage to 0.1%; null when `elements === 0`. */
  readonly percentInstalled: number | null;
  /** `inspected / elements` as a percentage to 0.1%; null when `elements === 0`. */
  readonly percentInspected: number | null;
}

export interface ChecklistLevelRollup extends ChecklistRollupCounts {
  readonly levelId: string | null;
  readonly level: string | null;
}

export interface ChecklistStageRollup extends ChecklistRollupCounts {
  readonly stageId: string | null;
  readonly stage: string | null;
}

export interface ChecklistLevelStageRollup extends ChecklistRollupCounts {
  readonly levelId: string | null;
  readonly level: string | null;
  readonly stageId: string | null;
  readonly stage: string | null;
}

export interface ChecklistRollup {
  readonly name: string;
  /** The day status was read as of (YYYY-MM-DD), or null when every recorded step counts. */
  readonly on: string | null;
  readonly items: readonly string[];
  readonly overall: ChecklistRollupCounts;
  /** Ordered by level elevation, then name; elements on no level last. */
  readonly byLevel: readonly ChecklistLevelRollup[];
  /** Ordered by construction stage order; elements in no stage last. */
  readonly byStage: readonly ChecklistStageRollup[];
  /** Ordered by level order, then construction stage order. */
  readonly byLevelAndStage: readonly ChecklistLevelStageRollup[];
  /** Covered elements with an installed or inspected step dated after `on`: not counted yet. */
  readonly recordedAfter: readonly string[];
  /** Placement problems from the checklist plus any unreadable `installStatus` records. */
  readonly problems: readonly ChecklistProblem[];
  /** Parts the filter takes that aren't placed yet: not counted in the rollup. */
  readonly notPlaced: readonly string[];
  /** Plain sentences summarizing counts and noting that per-check pass/fail records are not stored yet. */
  readonly summary: readonly string[];
}

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const pct = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

interface Accumulator {
  elements: number;
  installed: number;
  installedOnly: number;
  inspected: number;
  notStarted: number;
  unreadable: number;
}

const emptyAcc = (): Accumulator => ({ elements: 0, installed: 0, installedOnly: 0, inspected: 0, notStarted: 0, unreadable: 0 });

function finishCounts(acc: Accumulator, itemCount: number): ChecklistRollupCounts {
  return {
    elements: acc.elements,
    checks: acc.elements * itemCount,
    installed: acc.installed,
    installedOnly: acc.installedOnly,
    inspected: acc.inspected,
    notStarted: acc.notStarted,
    notInspected: acc.elements - acc.inspected,
    unreadable: acc.unreadable,
    percentInstalled: pct(acc.installed, acc.elements),
    percentInspected: pct(acc.inspected, acc.elements),
  };
}

/** Validate rollup options (`{ on? }`). Returns the reason they are refused, or null. */
export function checklistRollupOptionsProblem(options: unknown): string | null {
  if (options === undefined) return null;
  if (options === null || typeof options !== "object" || Array.isArray(options)) return "give rollup options as { on? }";
  const unknown = Object.keys(options).filter((k) => !(CHECKLIST_ROLLUP_OPTION_KEYS as readonly string[]).includes(k));
  if (unknown.length) return `${unknown.join(", ")} isn't a checklist rollup option; use ${CHECKLIST_ROLLUP_OPTION_KEYS.join(", ")}`;
  const on = (options as ChecklistRollupOptions).on;
  if (on !== undefined && (typeof on !== "string" || !isPlannedDate(on))) {
    return `"${String(on)}" is not a date. Write on as YYYY-MM-DD, for example 2026-12-20`;
  }
  return null;
}

/**
 * Roll up a checklist template's matching elements and checks overall, by level,
 * by construction stage, and by level × stage, counting each element's
 * recorded installed/inspected status (`installStatus`, optionally as of `on`).
 * Throws with the reason when the options or template are refused.
 */
export function checklistRollup(
  elements: Elements,
  template: ChecklistTemplate,
  options: ChecklistRollupOptions = {},
  registry: Registry = fieldProviderRegistry(),
): ChecklistRollup {
  const optProblem = checklistRollupOptionsProblem(options);
  if (optProblem) throw new Error(optProblem);
  const on = options.on;
  const list = matchChecklistElements(elements, template, registry);
  const itemCount = list.items.length;

  const overallAcc = emptyAcc();
  const levelMap = new Map<string, { levelId: string | null; level: string | null; acc: Accumulator }>();
  const stageMap = new Map<string, { stageId: string | null; stage: string | null; acc: Accumulator }>();
  const cellMap = new Map<string, { levelId: string | null; level: string | null; stageId: string | null; stage: string | null; acc: Accumulator }>();
  const recordedAfter: string[] = [];
  const problems: ChecklistProblem[] = [...list.problems];

  const record = (acc: Accumulator, status: "not_started" | "installed" | "inspected", unreadable: boolean) => {
    acc.elements++;
    if (unreadable) acc.unreadable++;
    if (status === "inspected") {
      acc.installed++;
      acc.inspected++;
    } else if (status === "installed") {
      acc.installed++;
      acc.installedOnly++;
    } else {
      acc.notStarted++;
    }
  };

  for (const entry of list.matched) {
    const el = entry.element;
    let status: "not_started" | "installed" | "inspected" = "not_started";
    let unreadable = false;
    if (el) {
      const read = readInstallRecord(el);
      if ("problem" in read) {
        unreadable = true;
        problems.push({ elementId: entry.elementId, message: `${entry.tag ?? entry.elementId}: ${read.problem}` });
      } else {
        status = installStatusOn(read.record, on);
        if (on !== undefined && read.record !== null) {
          const installedLater = read.record.installed !== undefined && read.record.installed.on > on;
          const inspectedLater = read.record.inspected !== undefined && read.record.inspected.on > on;
          if (installedLater || inspectedLater) recordedAfter.push(entry.elementId);
        }
      }
    }

    const levelId = entry.level?.id ?? null;
    const levelName = entry.level?.name ?? null;
    const stageId = entry.stage?.id ?? null;
    const stageName = entry.stage?.name ?? null;

    record(overallAcc, status, unreadable);

    const lk = levelId ?? "\0";
    let lb = levelMap.get(lk);
    if (!lb) {
      lb = { levelId, level: levelName, acc: emptyAcc() };
      levelMap.set(lk, lb);
    }
    record(lb.acc, status, unreadable);

    const sk = stageId ?? "\0";
    let sb = stageMap.get(sk);
    if (!sb) {
      sb = { stageId, stage: stageName, acc: emptyAcc() };
      stageMap.set(sk, sb);
    }
    record(sb.acc, status, unreadable);

    const ck = `${lk}\0${sk}`;
    let cb = cellMap.get(ck);
    if (!cb) {
      cb = { levelId, level: levelName, stageId, stage: stageName, acc: emptyAcc() };
      cellMap.set(ck, cb);
    }
    record(cb.acc, status, unreadable);
  }

  const levelElevation = new Map(elementsOfKind(elements, "level").map((l) => [String(l.id), l.elevationMm] as const));
  const stageRank = new Map(constructionStages(elements).map((st, idx) => [String(st.id), idx] as const));

  const compareLevel = (a: { levelId: string | null; level: string | null }, b: { levelId: string | null; level: string | null }): number => {
    if (a.levelId === null && b.levelId === null) return 0;
    if (a.levelId === null) return 1;
    if (b.levelId === null) return -1;
    const ea = levelElevation.get(a.levelId) ?? Number.MAX_SAFE_INTEGER;
    const eb = levelElevation.get(b.levelId) ?? Number.MAX_SAFE_INTEGER;
    if (ea !== eb) return ea - eb;
    return COLLATOR.compare(a.level ?? a.levelId, b.level ?? b.levelId);
  };

  const compareStage = (a: { stageId: string | null; stage: string | null }, b: { stageId: string | null; stage: string | null }): number => {
    if (a.stageId === null && b.stageId === null) return 0;
    if (a.stageId === null) return 1;
    if (b.stageId === null) return -1;
    const ra = stageRank.get(a.stageId) ?? Number.MAX_SAFE_INTEGER;
    const rb = stageRank.get(b.stageId) ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return COLLATOR.compare(a.stage ?? a.stageId, b.stage ?? b.stageId);
  };

  const overall = finishCounts(overallAcc, itemCount);
  const byLevel: ChecklistLevelRollup[] = [...levelMap.values()]
    .sort(compareLevel)
    .map((b) => ({ levelId: b.levelId, level: b.level, ...finishCounts(b.acc, itemCount) }));
  const byStage: ChecklistStageRollup[] = [...stageMap.values()]
    .sort(compareStage)
    .map((b) => ({ stageId: b.stageId, stage: b.stage, ...finishCounts(b.acc, itemCount) }));
  const byLevelAndStage: ChecklistLevelStageRollup[] = [...cellMap.values()]
    .sort((a, b) => compareLevel(a, b) || compareStage(a, b))
    .map((b) => ({ levelId: b.levelId, level: b.level, stageId: b.stageId, stage: b.stage, ...finishCounts(b.acc, itemCount) }));

  recordedAfter.sort();
  problems.sort((a, b) => a.elementId.localeCompare(b.elementId) || a.message.localeCompare(b.message));

  const summary: string[] = [];
  if (overall.elements === 0) {
    summary.push("No element matches the checklist's filter.");
  } else {
    const asOf = on !== undefined ? ` as of ${on}` : "";
    summary.push(
      `${overall.elements} element${overall.elements === 1 ? "" : "s"} × ${itemCount} check${itemCount === 1 ? "" : "s"} = ${overall.checks} check${overall.checks === 1 ? "" : "s"}${asOf}: `
      + `${overall.installed} installed (${overall.percentInstalled}%), ${overall.inspected} inspected (${overall.percentInspected}%), ${overall.notInspected} not yet inspected.`,
    );
    summary.push("Per-check pass/fail outcomes are not recorded in the model yet; counts reflect element installed/inspected status.");
  }
  if (overall.unreadable > 0) {
    summary.push(`${overall.unreadable} element${overall.unreadable === 1 ? " has" : "s have"} an unreadable installed status record (counted not started); see problems.`);
  }
  if (recordedAfter.length > 0 && on !== undefined) {
    summary.push(`${recordedAfter.length} element${recordedAfter.length === 1 ? " has" : "s have"} a status step dated after ${on} and not counted yet.`);
  }
  if (list.problems.length > 0) {
    summary.push(`${list.problems.length} element${list.problems.length === 1 ? " was" : "s were"} left out of the checklist; see problems.`);
  }
  if (list.notPlaced.length > 0) {
    summary.push(`${list.notPlaced.length} part${list.notPlaced.length === 1 ? " isn't" : "s aren't"} placed yet and not counted.`);
  }

  return {
    name: list.name,
    on: on ?? null,
    items: list.items,
    overall,
    byLevel,
    byStage,
    byLevelAndStage,
    recordedAfter,
    problems,
    notPlaced: list.notPlaced,
    summary,
  };
}
