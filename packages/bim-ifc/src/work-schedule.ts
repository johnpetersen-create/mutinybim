// SPDX-License-Identifier: Apache-2.0
/**
 * The model's construction stages as IFC 4.3 work schedules (#2306):
 * - Primary `.PLANNED.` `IfcWorkSchedule`: one top-level `IfcTask` per stage (milestones too),
 *   planned dates + duration + recorded `Completion` ratio on `IfcTaskTime`, stage links as
 *   `IfcRelSequence`, elements built in each stage through `IfcRelAssignsToProcess`, and split
 *   work `segments` as nested child `IfcTask`s via `IfcRelNests`.
 * - Optional second `.BASELINE.` `IfcWorkSchedule` (`Purpose = 'baseline'`) when any stage
 *   carries valid baseline dates, with baseline `IfcTask` / `IfcTaskTime` records paired by
 *   `Identification`.
 *
 * It reads the stages as the 4D playback reads them: the same planned dates (a milestone sits on its start),
 * the same members (each element's stored stage), never a guess. Missing dates and unrecorded completion
 * are omitted rather than fabricated.
 */
import { constructionStages, isPlannedDate, isReadonlyArray, stageMembersOf, type BimElement, type ConstructionStageElement, type StageDependencyType } from "@permitzip/bim-kernel";
import { str255 } from "./labels";
import { $, bool, en, list, real, str, typed, type StepGraph, type StepRef, type StepValue } from "./step";

/** IfcSequenceEnum for each stage link type: the predecessor is the relating task, the stage the related one. */
export const IFC_SEQUENCE_TYPE: Readonly<Record<StageDependencyType, string>> = {
  FS: "FINISH_START",
  SS: "START_START",
  FF: "FINISH_FINISH",
  SF: "START_FINISH",
};

/** A stage written as a task with no planned dates, and why. */
export interface IfcUndatedTask {
  readonly stageId: string;
  readonly name: string;
  readonly why: string;
}

/** A stage link the file does not hold, and why. */
export interface IfcLinkLeftOut {
  readonly stageId: string;
  readonly predecessorId: string;
  readonly why: string;
}

/** What the work schedule(s) in the file hold, counted, so a reader can check them against the file. */
export interface IfcWorkScheduleReport {
  /** 0 when the model has no stages, 1 for planned only, 2 when a `.BASELINE.` schedule is also written. */
  readonly workSchedules: number;
  /** Every IfcTask written for the work schedule(s): primary stages, nested split segments, and baseline tasks. */
  readonly tasks: number;
  /** Primary stage tasks written (one per construction stage, milestones included). */
  readonly stages: number;
  /** Milestones in the primary work schedule. */
  readonly milestones: number;
  /** Nested child IfcTasks written for split stage segments via IfcRelNests. */
  readonly nestedTasks: number;
  /** Baseline IfcTasks written in the `.BASELINE.` work schedule. */
  readonly baselineTasks: number;
  /** IfcRelSequence: the stages' links. */
  readonly sequences: number;
  /** Products tied to a task through IfcRelAssignsToProcess (one per product). */
  readonly assignments: number;
  /** Elements stored in a stage that are not a product in this file (a record no row calls physical, or one left out). */
  readonly membersNotInFile: number;
  readonly undated: readonly IfcUndatedTask[];
  readonly linksLeftOut: readonly IfcLinkLeftOut[];
}

/** What the writer needs from the file it writes into. */
export interface WorkScheduleSink {
  readonly g: StepGraph;
  readonly project: { readonly ref: StepRef; readonly guid: string };
  /** The schedule's name, the project's. */
  readonly name: string;
  /** ISO 8601, the export's own time stamp: the schedule's creation date. */
  readonly timeStamp: string;
  readonly guids: {
    derived(name: string): string;
    rel(type: string, ends: readonly string[]): string;
    record(el: BimElement): string;
  };
  /** The product written for a model record, when there is one. */
  readonly productOf: (id: string) => { readonly ref: StepRef; readonly guid: string } | undefined;
  /** Runs one stage's writer all or nothing; false when it threw and the stage was left out (and named). */
  readonly guarded: (el: ConstructionStageElement, write: (el: ConstructionStageElement) => void) => boolean;
  readonly tally: (entity: string) => void;
  /** Optional notification for each written primary stage task (used to link safety zones following that stage). */
  readonly onTask?: (stageId: string, task: { readonly ref: StepRef; readonly guid: string }) => void;
}

const DAY_MS = 86_400_000;

/** Calendar days from `start` to `finish`, both YYYY-MM-DD. */
function daysBetween(start: string, finish: string): number {
  return Math.round((Date.parse(`${finish}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS);
}

/** An ISO 8601 duration in calendar days (IfcDuration), negative for a lead. */
export function isoDays(days: number): string {
  return days < 0 ? `-P${-days}D` : `P${days}D`;
}

/** The start of a calendar day as an IfcDateTime. */
function dayTime(date: string): string {
  return `${date}T00:00:00`;
}

/** A date-only safety window includes its final day. Express the finish as
 * the following midnight so that a single-day task lasts a full day. Keep
 * timestamp bounds at the exact instant used by the kernel's move check. */
export function ifcTaskWindow(window: { readonly from?: string; readonly to?: string; readonly startMs: number; readonly endMs: number }) {
  const { from, to, startMs, endMs } = window;
  const startsOnDay = from !== undefined && isPlannedDate(from);
  const endsOnDay = to !== undefined && isPlannedDate(to);
  const finishMs = endsOnDay ? endMs + 1 : endMs;
  const instant = (ms: number) => Number.isFinite(ms) ? new Date(ms).toISOString().replace(".000Z", "Z") : null;
  const start = instant(startMs);
  const finish = instant(finishMs);
  const duration = !start || !finish ? null : startsOnDay && endsOnDay
    ? isoDays((finishMs - startMs) / DAY_MS)
    : `PT${(finishMs - startMs) / 1000}S`;
  return { start, finish, duration };
}

/** The export's time stamp as an IfcDateTime (seconds, the zone kept when it says one). */
export function ifcDateTime(timeStamp: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})?)?/.exec(timeStamp);
  if (!m?.[1]) return "1970-01-01T00:00:00";
  return `${m[1]}T${m[2] ?? "00:00:00"}${m[3] ?? ""}`;
}

/** A stage's planned window as the 4D playback reads it, or why it has none. */
export function plannedWindow(stage: ConstructionStageElement): { readonly start: string; readonly finish: string } | { readonly why: string } {
  const body = stage.stage;
  const start = typeof body.plannedStart === "string" ? body.plannedStart.slice(0, 10) : "";
  const milestone = body.kind === "milestone";
  // A milestone sits on its start date.
  const finish = milestone ? start : typeof body.plannedFinish === "string" ? body.plannedFinish.slice(0, 10) : "";
  if (!start && !finish) return { why: "it has no planned dates" };
  if (!start) return { why: "it has no planned start" };
  if (!finish) return { why: "it has no planned finish" };
  if (!isPlannedDate(start) || !isPlannedDate(finish)) return { why: "its planned dates are not calendar dates (YYYY-MM-DD)" };
  if (start > finish) return { why: "its planned finish is before its planned start" };
  return { start, finish };
}

/** A stage's baseline window when valid, else null. Never fabricated from planned dates. */
export function baselineWindow(stage: ConstructionStageElement): { readonly start: string; readonly finish: string } | null {
  const body = stage.stage;
  const start = typeof body.baselineStart === "string" ? body.baselineStart.slice(0, 10) : "";
  const milestone = body.kind === "milestone";
  const finish = milestone ? start : typeof body.baselineFinish === "string" ? body.baselineFinish.slice(0, 10) : "";
  if (!start || !finish || !isPlannedDate(start) || !isPlannedDate(finish) || start > finish) return null;
  return { start, finish };
}

/** Recorded progress as an IFC completion ratio in `[0, 1]`, or null when unrecorded. */
export function completionRatio(stage: ConstructionStageElement): number | null {
  const raw = stage.stage.percentComplete;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const clamped = Math.max(0, Math.min(100, raw));
  return Math.round(clamped * 10) / 1000;
}

/** Valid split-work segments on a non-milestone stage, preserving their 1-based source indices. */
export interface ValidStageSegment {
  readonly index: number;
  readonly start: string;
  readonly finish: string;
  readonly label: string;
}

/** Return the valid split-work segments a non-milestone stage emits as nested child `IfcTask`s via `IfcRelNests`. */
export function validStageSegments(stage: ConstructionStageElement): readonly ValidStageSegment[] {
  const body = stage.stage;
  if (body.kind === "milestone" || !isReadonlyArray(body.segments) || body.segments.length === 0) return [];
  const name = typeof body.name === "string" ? body.name : stage.id;
  const out: ValidStageSegment[] = [];
  for (let i = 0; i < body.segments.length; i++) {
    const seg = body.segments[i];
    const start = typeof seg?.start === "string" ? seg.start.slice(0, 10) : "";
    const finish = typeof seg?.finish === "string" ? seg.finish.slice(0, 10) : "";
    if (!isPlannedDate(start) || !isPlannedDate(finish) || start > finish) continue;
    const label = typeof seg?.label === "string" && seg.label.trim() !== "" ? seg.label.trim() : `${name} — Segment ${i + 1}`;
    out.push({ index: i + 1, start, finish, label });
  }
  return out;
}

/** Write the model's construction stages as IFC work schedule(s). Writes nothing when the model has none. */
export function writeWorkSchedule(elements: Readonly<Record<string, BimElement>>, sink: WorkScheduleSink): IfcWorkScheduleReport {
  const stages = constructionStages(elements);
  const empty: IfcWorkScheduleReport = {
    workSchedules: 0, tasks: 0, stages: 0, milestones: 0, nestedTasks: 0, baselineTasks: 0,
    sequences: 0, assignments: 0, membersNotInFile: 0, undated: [], linksLeftOut: [],
  };
  if (stages.length === 0) return empty;
  const { g, guids } = sink;
  const members = stageMembersOf(elements);
  const tasks = new Map<string, { readonly ref: StepRef; readonly guid: string }>();
  const undated: IfcUndatedTask[] = [];
  const linksLeftOut: IfcLinkLeftOut[] = [];
  let milestones = 0;
  let nestedTasks = 0;
  let first: string | null = null;
  let last: string | null = null;

  const writeTask = (stage: ConstructionStageElement): void => {
    const body = stage.stage;
    const name = typeof body.name === "string" ? body.name : stage.id;
    const milestone = body.kind === "milestone";
    const window = plannedWindow(stage);
    const completion = completionRatio(stage);
    let time: StepValue = $;
    if ("start" in window) {
      const days = daysBetween(window.start, window.finish);
      // IfcTaskTime: Name, DataOrigin, UserDefinedDataOrigin, DurationType, ScheduleDuration, ScheduleStart, ScheduleFinish,
      // then 12 optional fields, then Completion (index 19).
      time = g.add("IFCTASKTIME", [
        $, $, $, en("ELAPSEDTIME"), str(isoDays(days)), str(dayTime(window.start)), str(dayTime(window.finish)),
        $, $, $, $, $, $, $, $, $, $, $, $, completion === null ? $ : real(completion),
      ]);
    } else if (completion !== null) {
      // Preserve explicitly recorded completion even on an undated stage, while still reporting it undated.
      time = g.add("IFCTASKTIME", [
        $, $, $, $, $, $, $,
        $, $, $, $, $, $, $, $, $, $, $, $, real(completion),
      ]);
    }
    const guid = guids.record(stage);
    // IfcTask: GlobalId … Description, ObjectType, Identification, LongDescription, Status, WorkMethod, IsMilestone, Priority, TaskTime, PredefinedType.
    const ref = g.add("IFCTASK", [str(guid), $, str255(name), $, $, str255(stage.id), $, $, $, bool(milestone), $, time, en("CONSTRUCTION")]);
    sink.tally("IfcTask");
    tasks.set(stage.id, { ref, guid });
    sink.onTask?.(stage.id, { ref, guid });
    if (milestone) milestones++;
    if ("start" in window) {
      if (first === null || window.start < first) first = window.start;
      if (last === null || window.finish > last) last = window.finish;
    } else undated.push({ stageId: stage.id, name, why: window.why });

    // Split stage segments as ordered nested child IfcTasks via IfcRelNests.
    const segments = validStageSegments(stage);
    if (segments.length > 0) {
      const childRefs: StepRef[] = [];
      for (const seg of segments) {
        const segDays = daysBetween(seg.start, seg.finish);
        const segTime = g.add("IFCTASKTIME", [
          $, $, $, en("ELAPSEDTIME"), str(isoDays(segDays)), str(dayTime(seg.start)), str(dayTime(seg.finish)),
          $, $, $, $, $, $, $, $, $, $, $, $, $,
        ]);
        const segGuid = guids.derived(`work-schedule:segment:${stage.id}:${seg.index}`);
        const segRef = g.add("IFCTASK", [
          str(segGuid), $, str255(seg.label), $, $, str255(`${stage.id}.${seg.index}`), $, $, $, bool(false), $, segTime, en("CONSTRUCTION"),
        ]);
        sink.tally("IfcTask");
        childRefs.push(segRef);
        nestedTasks++;
      }
      g.add("IFCRELNESTS", [str(guids.rel("IfcRelNests", [guid, "segments"])), $, $, $, ref, list(childRefs)]);
    }
  };
  for (const stage of stages) sink.guarded(stage, writeTask);
  if (tasks.size === 0) return { ...empty, undated, linksLeftOut };

  // IfcWorkSchedule: GlobalId … ObjectType, Identification, CreationDate, Creators, Purpose, Duration, TotalFloat, StartTime, FinishTime, PredefinedType.
  const created = ifcDateTime(sink.timeStamp);
  const scheduleGuid = guids.derived("work-schedule:construction-stages");
  const schedule = g.add("IFCWORKSCHEDULE", [
    str(scheduleGuid), $, str255(sink.name), str("Construction stages"), $, $, str(created), $, $, $, $,
    str(first === null ? created : dayTime(first)), last === null ? $ : str(dayTime(last)), en("PLANNED"),
  ]);
  sink.tally("IfcWorkSchedule");
  g.add("IFCRELDECLARES", [str(guids.rel("IfcRelDeclares", [sink.project.guid, scheduleGuid])), $, $, $, sink.project.ref, list([schedule])]);
  // Top-level tasks only; nested segment subtasks are reached through IfcRelNests.
  g.add("IFCRELASSIGNSTOCONTROL", [str(guids.rel("IfcRelAssignsToControl", [scheduleGuid])), $, $, $, list([...tasks.values()].map((t) => t.ref)), $, schedule]);

  // Second IfcWorkSchedule (.BASELINE., Purpose 'baseline') when any written stage has valid baseline dates.
  const baselineEntries: { readonly stage: ConstructionStageElement; readonly window: { readonly start: string; readonly finish: string } }[] = [];
  for (const stage of stages) {
    if (!tasks.has(stage.id)) continue;
    const bw = baselineWindow(stage);
    if (bw) baselineEntries.push({ stage, window: bw });
  }
  let workSchedules = 1;
  let baselineTasks = 0;
  if (baselineEntries.length > 0) {
    const baselineTaskRefs: StepRef[] = [];
    let baseFirst: string | null = null;
    let baseLast: string | null = null;
    for (const { stage, window: bw } of baselineEntries) {
      const body = stage.stage;
      const name = typeof body.name === "string" ? body.name : stage.id;
      const milestone = body.kind === "milestone";
      const days = daysBetween(bw.start, bw.finish);
      const time = g.add("IFCTASKTIME", [
        $, $, $, en("ELAPSEDTIME"), str(isoDays(days)), str(dayTime(bw.start)), str(dayTime(bw.finish)),
        $, $, $, $, $, $, $, $, $, $, $, $, $,
      ]);
      const baseGuid = guids.derived(`work-schedule:baseline-task:${stage.id}`);
      const ref = g.add("IFCTASK", [str(baseGuid), $, str255(name), $, $, str255(stage.id), $, $, $, bool(milestone), $, time, en("CONSTRUCTION")]);
      sink.tally("IfcTask");
      baselineTaskRefs.push(ref);
      baselineTasks++;
      if (baseFirst === null || bw.start < baseFirst) baseFirst = bw.start;
      if (baseLast === null || bw.finish > baseLast) baseLast = bw.finish;
    }
    const baselineScheduleGuid = guids.derived("work-schedule:construction-stages:baseline");
    const baselineSchedule = g.add("IFCWORKSCHEDULE", [
      str(baselineScheduleGuid), $, str255(`${sink.name} (Baseline)`), str("Construction stages baseline"), $, $,
      str(created), $, str("baseline"), $, $,
      str(baseFirst === null ? created : dayTime(baseFirst)), baseLast === null ? $ : str(dayTime(baseLast)), en("BASELINE"),
    ]);
    sink.tally("IfcWorkSchedule");
    g.add("IFCRELDECLARES", [str(guids.rel("IfcRelDeclares", [sink.project.guid, baselineScheduleGuid])), $, $, $, sink.project.ref, list([baselineSchedule])]);
    g.add("IFCRELASSIGNSTOCONTROL", [str(guids.rel("IfcRelAssignsToControl", [baselineScheduleGuid])), $, $, $, list(baselineTaskRefs), $, baselineSchedule]);
    workSchedules = 2;
  }

  let sequences = 0;
  for (const stage of stages) {
    const successor = tasks.get(stage.id);
    if (!successor) continue;
    const seen = new Set<string>();
    const dependencies = stage.stage.dependencies;
    if (dependencies !== undefined && !isReadonlyArray(dependencies)) {
      linksLeftOut.push({ stageId: stage.id, predecessorId: "", why: "its dependencies are not a list" });
      continue;
    }
    for (const dep of dependencies ?? []) {
      const predecessorId = typeof dep?.predecessorId === "string" ? dep.predecessorId : "";
      const sequence = typeof dep?.type === "string" && Object.hasOwn(IFC_SEQUENCE_TYPE, dep.type) ? IFC_SEQUENCE_TYPE[dep.type] : undefined;
      const predecessor = tasks.get(predecessorId);
      if (!sequence) {
        linksLeftOut.push({ stageId: stage.id, predecessorId, why: `its type "${String(dep?.type)}" is not FS, SS, FF or SF` });
        continue;
      }
      if (!predecessor || predecessorId === stage.id) {
        linksLeftOut.push({ stageId: stage.id, predecessorId, why: predecessorId === stage.id ? "it links the stage to itself" : "its predecessor is not a construction stage in the file" });
        continue;
      }
      const lagDays = dep.lagDays === undefined ? 0 : dep.lagDays;
      if (!Number.isInteger(lagDays) || Math.abs(lagDays) > 3650) {
        linksLeftOut.push({ stageId: stage.id, predecessorId, why: "its lag is not a whole number of days from -3650 to 3650" });
        continue;
      }
      // Relationship GUIDs normally sort their inputs. A sequence has direction.
      const key = JSON.stringify([predecessor.guid, successor.guid, dep.type, lagDays]);
      if (seen.has(key)) continue;
      seen.add(key);
      // IfcLagTime: Name, DataOrigin, UserDefinedDataOrigin, LagValue (an IfcDuration here), DurationType.
      const lag = g.add("IFCLAGTIME", [$, $, $, typed("IFCDURATION", str(isoDays(lagDays))), en("ELAPSEDTIME")]);
      g.add("IFCRELSEQUENCE", [str(guids.rel("IfcRelSequence", [key])), $, $, $, predecessor.ref, successor.ref, lag, en(sequence), $]);
      sink.tally("IfcRelSequence");
      sequences++;
    }
  }

  let assignments = 0;
  let membersNotInFile = 0;
  for (const stage of stages) {
    const task = tasks.get(stage.id);
    if (!task) continue;
    const products: StepRef[] = [];
    for (const id of [...(members.byStage.get(stage.id) ?? [])].sort()) {
      if (elements[id] === undefined) continue;
      const product = sink.productOf(id);
      if (product) products.push(product.ref);
      else membersNotInFile++;
    }
    if (products.length === 0) continue;
    g.add("IFCRELASSIGNSTOPROCESS", [str(guids.rel("IfcRelAssignsToProcess", [task.guid])), $, $, $, list(products), $, task.ref, $]);
    sink.tally("IfcRelAssignsToProcess");
    assignments += products.length;
  }

  return {
    workSchedules,
    tasks: tasks.size + nestedTasks + baselineTasks,
    stages: tasks.size,
    milestones,
    nestedTasks,
    baselineTasks,
    sequences,
    assignments,
    membersNotInFile,
    undated,
    linksLeftOut,
  };
}
