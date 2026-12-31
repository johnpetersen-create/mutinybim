/**
 * @jest-environment node
 *
 * Showcase C-116 shows the work schedules an IFC export of the Showcase wrote (#2306). Its rows are recorded from a
 * real export in `showcase-ifc-work-schedule.recorded.ts`, so the seed never runs the writer. This test exports the
 * Showcase again the way the local MCP host does (the outside-reader copy, through the IFC format point, in the local
 * project, with include4d), reads the file back and holds the recording to it: planned IfcWorkSchedule tasks with
 * dates and Completion, paired `.BASELINE.` IfcWorkSchedule tasks, nested split-segment IfcTasks via IfcRelNests,
 * the links that end on each task, the products assigned to it, and the counts the export reported.
 *
 * After a change to the writer or to the Showcase stages, record again:
 * RECORD_IFC_WORK_SCHEDULE=1 npx jest packages/bim-ifc/__tests__/ifc-work-schedule-showcase.test.ts
 *
 * The revision is where the recording was made. It is not compared: any Showcase edit moves it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { constructionStages, projectModelForAudience, stageMembersOf } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { readStep, type StepToken } from "../src";
import { IFC_WORK_SCHEDULE_SHOWCASE_SHEET, IFC_WORK_SCHEDULE_SHOWCASE_TABLE, showcaseIfcWorkScheduleRows } from "../../bim-first-party/src/seed/showcase-ifc-work-schedule";
import { RECORDED_IFC_WORK_SCHEDULE, type RecordedIfcWorkSchedule } from "../../bim-first-party/src/seed/showcase-ifc-work-schedule.recorded";

const RECORDING = join(__dirname, "../../bim-first-party/src/seed/showcase-ifc-work-schedule.recorded.ts");
const MODEL_ID = "showcase-demo";
const PROJECT = { id: "local", name: MODEL_ID };
const SEQUENCE: Readonly<Record<string, string>> = { FINISH_START: "FS", START_START: "SS", FINISH_FINISH: "FF", START_FINISH: "SF" };

const text = (t: StepToken | undefined): string | undefined => (t?.kind === "string" ? t.value : undefined);
const num = (t: StepToken | undefined): number | undefined => (t?.kind === "number" ? t.value : undefined);
const ref = (t: StepToken | undefined): number => (t?.kind === "ref" ? t.id : NaN);
const refs = (t: StepToken | undefined): number[] => (t?.kind === "list" ? t.items.map(ref) : []);
const day = (t: StepToken | undefined): string | undefined => text(t)?.slice(0, 10);

/** The work schedules in the file, read back with nothing but the STEP reader. */
function readBack(ifc: string): Pick<RecordedIfcWorkSchedule, "rows" | "undated"> & {
  schedules: number;
  totalTasks: number;
  nestedTasks: number;
  baselineTasks: number;
  sequences: number;
  assignments: number;
} {
  const entities = readStep(ifc).entities;
  const all = [...entities.values()];
  const of = (type: string) => all.filter((e) => e.type === type);
  const stageOf = (id: number) => text(entities.get(id)?.args[5]) ?? "?";
  const controlledBy = new Map<number, number[]>();
  for (const rel of of("IFCRELASSIGNSTOCONTROL")) {
    const ctrl = ref(rel.args[6]);
    controlledBy.set(ctrl, [...(controlledBy.get(ctrl) ?? []), ...refs(rel.args[4])]);
  }
  const nestedByParent = new Map<number, number[]>();
  for (const rel of of("IFCRELNESTS")) {
    const parent = ref(rel.args[4]);
    if (entities.get(parent)?.type !== "IFCTASK") continue;
    const kids = refs(rel.args[5]).filter((id) => entities.get(id)?.type === "IFCTASK");
    if (kids.length > 0) nestedByParent.set(parent, [...(nestedByParent.get(parent) ?? []), ...kids]);
  }
  const schedules = of("IFCWORKSCHEDULE");
  const plannedSchedule = schedules.find((s) => s.args[13]?.kind === "enum" && s.args[13].value === "PLANNED");
  const baselineSchedule = schedules.find((s) => s.args[13]?.kind === "enum" && s.args[13].value === "BASELINE");

  const baselineByStage = new Map<string, { start?: string; finish?: string }>();
  const baselineIds = baselineSchedule ? (controlledBy.get(baselineSchedule.id) ?? []) : [];
  for (const id of baselineIds) {
    const t = entities.get(id);
    if (!t || t.type !== "IFCTASK") continue;
    const time = entities.get(ref(t.args[11]));
    const stageId = text(t.args[5]) ?? "?";
    if (time) baselineByStage.set(stageId, { start: day(time.args[5]), finish: day(time.args[6]) });
  }

  const linksTo = new Map<number, string[]>();
  for (const s of of("IFCRELSEQUENCE")) {
    const lag = entities.get(ref(s.args[6]))?.args[3];
    const value = lag?.kind === "typed" ? text(lag.value) : undefined;
    const days = value ? Number(/^(-?)P(\d+)D$/.exec(value)?.slice(1).join("") ?? NaN) : 0;
    const type = s.args[7]?.kind === "enum" ? (SEQUENCE[s.args[7].value] ?? s.args[7].value) : "?";
    const words = `${stageOf(ref(s.args[4]))} ${type}${days === 0 ? "" : ` ${days > 0 ? "+" : ""}${days} d`}`;
    const to = ref(s.args[5]);
    linksTo.set(to, [...(linksTo.get(to) ?? []), words]);
  }
  const assigned = new Map<number, number>();
  for (const a of of("IFCRELASSIGNSTOPROCESS")) {
    const target = ref(a.args[6]);
    const task = entities.get(target);
    // Exclude standalone safety-zone tasks (not controlled by the work schedule).
    if (!task || task.type !== "IFCTASK" || (task.args[12]?.kind === "enum" && task.args[12].value === "SAFETY")) continue;
    assigned.set(target, (assigned.get(target) ?? 0) + refs(a.args[4]).length);
  }
  const plannedIds = plannedSchedule ? (controlledBy.get(plannedSchedule.id) ?? []) : [];
  const undated: string[] = [];
  let nestedTasks = 0;
  const rows = plannedIds.flatMap((id) => {
    const t = entities.get(id);
    if (!t || t.type !== "IFCTASK") return [];
    const time = entities.get(ref(t.args[11]));
    const stageId = text(t.args[5]) ?? "?";
    const start = time ? day(time.args[5]) : undefined;
    const finish = time ? day(time.args[6]) : undefined;
    const completion = time ? num(time.args[19]) : undefined;
    if (!start || !finish) undated.push(stageId);
    const base = baselineByStage.get(stageId);
    const kids = nestedByParent.get(t.id) ?? [];
    nestedTasks += kids.length;
    return [{
      stageId,
      name: text(t.args[2]) ?? "",
      milestone: t.args[9]?.kind === "enum" && t.args[9].value === "T",
      ...(start && finish ? { start, finish, duration: text(time?.args[4]) } : {}),
      ...(base?.start && base.finish ? { baselineStart: base.start, baselineFinish: base.finish } : {}),
      ...(completion !== undefined ? { completion } : {}),
      ...(kids.length > 0 ? { segments: kids.length } : {}),
      links: (linksTo.get(t.id) ?? []).sort(),
      products: assigned.get(t.id) ?? 0,
    }];
  });
  return {
    rows,
    undated,
    schedules: schedules.length,
    totalTasks: rows.length + nestedTasks + baselineIds.length,
    nestedTasks,
    baselineTasks: baselineIds.length,
    sequences: of("IFCRELSEQUENCE").length,
    assignments: [...assigned.values()].reduce((n, c) => n + c, 0),
  };
}

function record(recording: RecordedIfcWorkSchedule): void {
  const source = readFileSync(RECORDING, "utf8");
  const head = source.slice(0, source.indexOf("export const RECORDED_IFC_WORK_SCHEDULE"));
  writeFileSync(RECORDING, `${head}export const RECORDED_IFC_WORK_SCHEDULE: RecordedIfcWorkSchedule = ${JSON.stringify(recording, null, 2)};\n`);
}

test("C-116 shows the work schedule an IFC export of the Showcase writes", () => {
  const model = createShowcaseDemoModel(MODEL_ID);
  expect(model.elements[IFC_WORK_SCHEDULE_SHOWCASE_SHEET]?.kind).toBe("sheet");
  const out = exportTo("ifc", {
    model: projectModelForAudience(model), project: PROJECT, timeStamp: "2026-12-28T00:00:00Z", scope: { kind: "model" },
    options: { include4d: true },
  });
  const c = out.row.counts;
  const totals = {
    workSchedules: c.workSchedules ?? -1,
    tasks: c.tasks ?? -1,
    milestones: c.milestones ?? -1,
    nestedTasks: c.nestedTasks ?? 0,
    baselineTasks: c.baselineTasks ?? 0,
    sequences: c.taskSequences ?? -1,
    assignments: c.taskAssignments ?? -1,
  };
  const back = readBack(new TextDecoder().decode(out.bytes));

  // The counts the export reports (metadata.counts over MCP) are the file's.
  expect(back.schedules).toBe(totals.workSchedules);
  expect(back.totalTasks).toBe(totals.tasks);
  expect(back.nestedTasks).toBe(totals.nestedTasks);
  expect(back.baselineTasks).toBe(totals.baselineTasks);
  expect(back.rows.filter((r) => r.milestone)).toHaveLength(totals.milestones);
  expect(back.sequences).toBe(totals.sequences);
  expect(back.assignments).toBe(totals.assignments);
  expect(out.row.byEntity).toMatchObject({ IfcWorkSchedule: totals.workSchedules, IfcRelSequence: totals.sequences });
  expect(out.row.byEntity?.IfcTask ?? 0).toBeGreaterThanOrEqual(totals.tasks);
  // Showcase has baseline dates, recorded completions, and a split stage with nested segments.
  expect(totals.workSchedules).toBe(2);
  expect(totals.baselineTasks).toBeGreaterThan(0);
  expect(totals.nestedTasks).toBeGreaterThan(0);
  expect(back.rows.some((r) => r.completion !== undefined)).toBe(true);
  // Each task with no planned dates is named in the warnings.
  for (const id of back.undated) expect(out.row.warnings).toEqual(expect.arrayContaining([expect.stringMatching(new RegExp(`^${id}: construction stage .* written as a task with no task time`))]));

  // One top-level planned task per Showcase stage, and each stage's products are the members 4D playback shows.
  const stages = constructionStages(model.elements);
  expect(back.rows.map((r) => r.stageId).sort()).toEqual(stages.map((s) => s.id).sort());
  const members = stageMembersOf(model.elements);
  for (const row of back.rows) expect(row.products).toBeLessThanOrEqual(members.byStage.get(row.stageId)?.size ?? 0);

  const recording: RecordedIfcWorkSchedule = { project: PROJECT, modelId: MODEL_ID, revision: model.revision, totals, undated: back.undated, rows: back.rows };
  if (process.env.RECORD_IFC_WORK_SCHEDULE === "1") record(recording);

  // The recording is the file, row for row.
  expect(RECORDED_IFC_WORK_SCHEDULE.project).toEqual(PROJECT);
  expect(RECORDED_IFC_WORK_SCHEDULE.modelId).toBe(MODEL_ID);
  expect(RECORDED_IFC_WORK_SCHEDULE.revision).toBeGreaterThan(0);
  expect(RECORDED_IFC_WORK_SCHEDULE.totals).toEqual(totals);
  expect(RECORDED_IFC_WORK_SCHEDULE.undated).toEqual(back.undated);
  expect(RECORDED_IFC_WORK_SCHEDULE.rows).toEqual(back.rows);
  expect(totals.tasks).toBeGreaterThan(0);

  // The sheet's table is the recording.
  const view = model.elements[IFC_WORK_SCHEDULE_SHOWCASE_TABLE] as { props?: { scheduleV2?: { source?: { rows?: unknown } } } } | undefined;
  expect(view?.props?.scheduleV2?.source?.rows).toEqual(showcaseIfcWorkScheduleRows());
}, 400_000);
