// SPDX-License-Identifier: Apache-2.0
import { isPlannedDate, type ImportTaskSequence, type ImportWorkSchedule, type ImportWorkTask } from "@permitzip/bim-kernel";
import type { ReadEntity, StepFile, StepToken } from "../read";
import { refs, str } from "./step-values";

/**
 * Neutral STEP reader for IFC 4 / 4.3 work schedules (#2306, later step 3):
 * reads `IfcWorkSchedule`, `IfcRelAssignsToControl`, `IfcTask`, `IfcTaskTime`,
 * `IfcRelNests` (ordered nested child tasks), `IfcRelSequence` + `IfcLagTime`,
 * and `IfcRelAssignsToProcess` (assigned product GlobalIds).
 *
 * Pure format reader: never invents dates or completion, and never makes
 * kernel stage decisions.
 */

const MAX_NEST_DEPTH = 32;

const SEQUENCE_BY_IFC: Readonly<Record<string, "FS" | "SS" | "FF" | "SF">> = {
  FINISH_START: "FS",
  START_START: "SS",
  FINISH_FINISH: "FF",
  START_FINISH: "SF",
};

function enumVal(t: StepToken | undefined): string | null {
  return t?.kind === "enum" ? t.value.toUpperCase() : null;
}

function boolVal(t: StepToken | undefined): boolean {
  return t?.kind === "enum" && t.value.toUpperCase() === "T";
}

function numVal(t: StepToken | undefined): number | null {
  if (!t) return null;
  if (t.kind === "number" && Number.isFinite(t.value)) return t.value;
  if (t.kind === "typed") return numVal(t.value);
  return null;
}

function parseDate(t: StepToken | undefined): string | null {
  const s = str(t);
  if (!s || s.length < 10) return null;
  const day = s.slice(0, 10);
  return isPlannedDate(day) ? day : null;
}

/** Parse an ISO 8601 duration (`P3D`, `-P7D`, `P0D`, `P2W`, `PT24H`) to whole calendar days, or null when not whole days. */
export function parseIsoLagDays(raw: string): number | null {
  const m = /^(-?)P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(raw.trim());
  if (!m) return null;
  const [, sign, weeks, days, hours, mins, secs] = m;
  if (!weeks && !days && !hours && !mins && !secs) return null;
  const totalSeconds =
    (weeks ? Number(weeks) * 7 * 86_400 : 0) +
    (days ? Number(days) * 86_400 : 0) +
    (hours ? Number(hours) * 3_600 : 0) +
    (mins ? Number(mins) * 60 : 0) +
    (secs ? Number(secs) : 0);
  const wholeDays = totalSeconds / 86_400;
  if (!Number.isInteger(wholeDays)) return null;
  const signed = sign === "-" ? -wholeDays : wholeDays;
  return Object.is(signed, -0) ? 0 : signed;
}

function parseLagDays(file: StepFile, token: StepToken | undefined): number | null {
  if (!token || token.kind === "null") return 0;
  if (token.kind !== "ref") return null;
  const lag = file.entities.get(token.id);
  if (!lag || lag.type !== "IFCLAGTIME") return null;
  const lagValue = lag.args[3];
  // A working day depends on a calendar. Only elapsed durations can be
  // translated directly into the kernel's calendar-day dependency.
  if (enumVal(lag.args[4]) !== "ELAPSEDTIME") return null;
  const duration = str(lagValue);
  if (duration !== null) return parseIsoLagDays(duration);
  return null;
}

/** Read all `IfcWorkSchedule` hierarchies in the STEP file into neutral `ImportWorkSchedule` records. */
export function readWorkSchedules(
  file: StepFile,
  all: (type: string) => readonly ReadEntity[],
  gid: (id: number) => string | null,
): ImportWorkSchedule[] {
  const scheduleEntities = all("IFCWORKSCHEDULE");
  if (scheduleEntities.length === 0) return [];

  // Control -> top-level tasks (in file order, deduplicated).
  const controlledBy = new Map<number, Set<number>>();
  for (const rel of all("IFCRELASSIGNSTOCONTROL")) {
    const controlId = refs(rel.args[6])[0];
    if (controlId === undefined) continue;
    if (file.entities.get(controlId)?.type !== "IFCWORKSCHEDULE") continue;
    let seen = controlledBy.get(controlId);
    if (!seen) {
      seen = new Set();
      controlledBy.set(controlId, seen);
    }
    for (const objId of refs(rel.args[4])) {
      if (file.entities.get(objId)?.type !== "IFCTASK" || seen.has(objId)) continue;
      seen.add(objId);
    }
  }

  // Parent task -> ordered nested child tasks via IfcRelNests.
  const nestedChildren = new Map<number, number[]>();
  const nestedSeen = new Map<number, Set<number>>();
  for (const rel of all("IFCRELNESTS")) {
    const parentId = refs(rel.args[4])[0];
    if (parentId === undefined || file.entities.get(parentId)?.type !== "IFCTASK") continue;
    let list = nestedChildren.get(parentId);
    let seen = nestedSeen.get(parentId);
    if (!list || !seen) {
      list = [];
      seen = new Set();
      nestedChildren.set(parentId, list);
      nestedSeen.set(parentId, seen);
    }
    for (const childId of refs(rel.args[5])) {
      if (file.entities.get(childId)?.type !== "IFCTASK" || seen.has(childId)) continue;
      seen.add(childId);
      list.push(childId);
    }
  }

  // Successor task -> predecessor sequence links via IfcRelSequence.
  const predecessorsOf = new Map<number, ImportTaskSequence[]>();
  for (const rel of all("IFCRELSEQUENCE")) {
    const predId = refs(rel.args[4])[0];
    const succId = refs(rel.args[5])[0];
    if (predId === undefined || succId === undefined) continue;
    if (file.entities.get(predId)?.type !== "IFCTASK" || file.entities.get(succId)?.type !== "IFCTASK") continue;
    const predGuid = gid(predId);
    if (!predGuid) continue;
    const rawSeq = enumVal(rel.args[7]);
    const mapped = rawSeq ? (SEQUENCE_BY_IFC[rawSeq] ?? null) : null;
    const lagDays = parseLagDays(file, rel.args[6]);
    const entry: ImportTaskSequence = {
      predecessorId: predGuid,
      type: mapped,
      ...(mapped === null && rawSeq ? { rawType: rawSeq } : {}),
      lagDays,
    };
    const list = predecessorsOf.get(succId);
    if (list) list.push(entry);
    else predecessorsOf.set(succId, [entry]);
  }

  // Task -> assigned product GlobalIds via IfcRelAssignsToProcess.
  const assignedToTask = new Map<number, string[]>();
  const assignedSeen = new Map<number, Set<string>>();
  for (const rel of all("IFCRELASSIGNSTOPROCESS")) {
    const processId = refs(rel.args[6])[0];
    if (processId === undefined || file.entities.get(processId)?.type !== "IFCTASK") continue;
    let list = assignedToTask.get(processId);
    let seen = assignedSeen.get(processId);
    if (!list || !seen) {
      list = [];
      seen = new Set();
      assignedToTask.set(processId, list);
      assignedSeen.set(processId, seen);
    }
    for (const objId of refs(rel.args[4])) {
      const productGuid = gid(objId);
      if (!productGuid || seen.has(productGuid)) continue;
      seen.add(productGuid);
      list.push(productGuid);
    }
  }

  const readTask = (taskId: number, roots: ReadonlySet<number>, seen: Set<number>, depth: number): ImportWorkTask | null => {
    if (depth > MAX_NEST_DEPTH || seen.has(taskId)) return null;
    const entity = file.entities.get(taskId);
    if (!entity || entity.type !== "IFCTASK") return null;
    const sourceId = gid(taskId);
    if (!sourceId) return null;

    const name = str(entity.args[2]);
    // IFC4/4.3: Identification is args[5]; IsMilestone is args[9]; TaskTime is args[11]; PredefinedType is args[12].
    const identification = str(entity.args[5]);
    const isMilestone = boolVal(entity.args[9]);
    const predefinedType = enumVal(entity.args[12]);

    let start: string | null = null;
    let finish: string | null = null;
    let completion: number | null = null;
    let invalidCompletion: number | undefined;

    const timeRef = refs(entity.args[11])[0];
    const timeEntity = timeRef !== undefined ? file.entities.get(timeRef) : undefined;
    if (timeEntity?.type === "IFCTASKTIME") {
      // ScheduleStart (5) / ScheduleFinish (6), falling back to ActualStart (16) / ActualFinish (17) only when schedule dates are absent.
      start = parseDate(timeEntity.args[5]) ?? parseDate(timeEntity.args[16]);
      finish = parseDate(timeEntity.args[6]) ?? parseDate(timeEntity.args[17]);
      const rawCompletion = numVal(timeEntity.args[19]);
      if (rawCompletion !== null) {
        if (rawCompletion >= 0 && rawCompletion <= 1) completion = rawCompletion;
        else invalidCompletion = rawCompletion;
      }
    }

    seen.add(taskId);
    const children: ImportWorkTask[] = [];
    for (const childId of nestedChildren.get(taskId) ?? []) {
      if (roots.has(childId)) continue;
      const child = readTask(childId, roots, seen, depth + 1);
      if (child) children.push(child);
    }

    return {
      sourceId,
      identification,
      name,
      isMilestone,
      predefinedType,
      start,
      finish,
      completion,
      ...(invalidCompletion !== undefined ? { invalidCompletion } : {}),
      nestedTasks: children,
      predecessors: predecessorsOf.get(taskId) ?? [],
      assignedProductIds: assignedToTask.get(taskId) ?? [],
    };
  };

  const schedules: ImportWorkSchedule[] = [];
  for (const ws of scheduleEntities) {
    const sourceId = gid(ws.id);
    if (!sourceId) continue;
    const tasks: ImportWorkTask[] = [];
    // Each task occurs once per schedule, including files that also control nested tasks directly.
    const seen = new Set<number>();
    const roots = controlledBy.get(ws.id) ?? new Set<number>();
    for (const taskId of roots) {
      const task = readTask(taskId, roots, seen, 0);
      if (task) tasks.push(task);
    }
    schedules.push({
      sourceId,
      name: str(ws.args[2]),
      purpose: str(ws.args[8]),
      predefinedType: enumVal(ws.args[13]),
      tasks,
    });
  }
  return schedules;
}
