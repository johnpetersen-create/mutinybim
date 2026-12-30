// SPDX-License-Identifier: Apache-2.0
/**
 * The model's construction stages as an IFC 4.3 work schedule (#2306, first slice): one IfcWorkSchedule, one IfcTask
 * per stage, the stage's links as IfcRelSequence and the elements built in it through IfcRelAssignsToProcess.
 *
 * It reads the stages as the 4D playback reads them: the same planned dates (a milestone sits on its start), the
 * same members (each element's stored stage), never a guess. A stage with no usable dates is still a task, with no
 * task time, and the report names it. Baseline dates, progress and split segments wait for later steps.
 */
import { constructionStages, isPlannedDate, isReadonlyArray, stageMembersOf, type BimElement, type ConstructionStageElement, type StageDependencyType } from "@permitzip/bim-kernel";
import { str255 } from "./labels";
import { $, bool, en, list, str, typed, type StepGraph, type StepRef, type StepValue } from "./step";

/** IfcSequenceEnum for each stage link type: the predecessor is the relating task, the stage the related one. */
export const IFC_SEQUENCE_TYPE: Readonly<Record<StageDependencyType, string>> = {
  FS: "FINISH_START",
  SS: "START_START",
  FF: "FINISH_FINISH",
  SF: "START_FINISH",
};

/** A stage written as a task with no task time, and why. */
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

/** What the work schedule in the file holds, counted, so a reader can check it against the file. */
export interface IfcWorkScheduleReport {
  /** 1 when the model has construction stages, else 0 (and nothing else is written). */
  readonly workSchedules: number;
  /** Every IfcTask, milestones included. */
  readonly tasks: number;
  readonly milestones: number;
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
  /** Optional notification for each written stage task (used to link safety zones following that stage). */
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

/** Write the model's construction stages as one work schedule. Writes nothing when the model has none. */
export function writeWorkSchedule(elements: Readonly<Record<string, BimElement>>, sink: WorkScheduleSink): IfcWorkScheduleReport {
  const stages = constructionStages(elements);
  const empty: IfcWorkScheduleReport = { workSchedules: 0, tasks: 0, milestones: 0, sequences: 0, assignments: 0, membersNotInFile: 0, undated: [], linksLeftOut: [] };
  if (stages.length === 0) return empty;
  const { g, guids } = sink;
  const members = stageMembersOf(elements);
  const tasks = new Map<string, { readonly ref: StepRef; readonly guid: string }>();
  const undated: IfcUndatedTask[] = [];
  const linksLeftOut: IfcLinkLeftOut[] = [];
  let milestones = 0;
  let first: string | null = null;
  let last: string | null = null;

  const writeTask = (stage: ConstructionStageElement): void => {
    const body = stage.stage;
    const name = typeof body.name === "string" ? body.name : stage.id;
    const milestone = body.kind === "milestone";
    const window = plannedWindow(stage);
    let time: StepValue = $;
    if ("start" in window) {
      const days = daysBetween(window.start, window.finish);
      // IfcTaskTime: Name, DataOrigin, UserDefinedDataOrigin, DurationType, ScheduleDuration, ScheduleStart, ScheduleFinish, then 13 optional.
      time = g.add("IFCTASKTIME", [$, $, $, en("ELAPSEDTIME"), str(isoDays(days)), str(dayTime(window.start)), str(dayTime(window.finish)), $, $, $, $, $, $, $, $, $, $, $, $, $]);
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
  g.add("IFCRELASSIGNSTOCONTROL", [str(guids.rel("IfcRelAssignsToControl", [scheduleGuid])), $, $, $, list([...tasks.values()].map((t) => t.ref)), $, schedule]);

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

  return { workSchedules: 1, tasks: tasks.size, milestones, sequences, assignments, membersNotInFile, undated, linksLeftOut };
}
