/**
 * @jest-environment node
 *
 * #2306, first slice: with `include4d` the IFC 4.3 export writes the construction stages as one IfcWorkSchedule, an
 * IfcTask per stage (milestones too) with its planned dates, the stage links as IfcRelSequence with their lag, and
 * the elements built in each stage through IfcRelAssignsToProcess. The file is read back to check each of those.
 */
import { asElementId, asRevision, constructionStages, landImport, listDisciplines, planIfcImport, plannedProgressAt, stageMembersOf, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { danglingReferences, exportIfc, exportIfc4Architecture, exportIfcSelection, Ifc4ArchitectureRefusal, importIfc, readIfcSource, readStep, reportIfc, reportIfc4Architecture, type StepToken } from "../src";
import { ifcDateTime, isoDays } from "../src/work-schedule";
import { parseIsoLagDays } from "../src/import/work-schedule";
import { exportReportOf, exportTo } from "@permitzip/bim-kernel/formats";
import "../src/formats";
import { PROJECT_ID, TIME_STAMP, syntheticModel } from "./c5i-model";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { IfcText, hostModel } from "./i9-fixtures";

const project = { id: PROJECT_ID, name: "Synthetic kitchen" };
const meta = { version: 0, authoredRev: {} };
const stage = (id: string, body: Record<string, unknown>): BimElement => ({ ...meta, id: asElementId(id), kind: "construction_stage", stage: body }) as unknown as BimElement;

const STAGES: readonly BimElement[] = [
  stage("st-walls", { name: "Walls", order: 1, plannedStart: "2027-01-04", plannedFinish: "2027-01-29" }),
  stage("st-mep", { name: "Ducts and equipment", order: 2, plannedStart: "2027-01-18", plannedFinish: "2027-02-26", dependencies: [{ predecessorId: "st-walls", type: "SS", lagDays: 14 }] }),
  stage("ms-dry", { name: "Dry-in", order: 3, kind: "milestone", plannedStart: "2027-02-01", dependencies: [{ predecessorId: "st-walls", type: "FS", lagDays: 3 }] }),
  stage("st-power", { name: "Power", order: 4, plannedStart: "2027-02-10", plannedFinish: "2027-03-05", dependencies: [{ predecessorId: "st-mep", type: "FF", lagDays: -7 }, { predecessorId: "ms-dry", type: "SF" }, { predecessorId: "st-gone", type: "FS" }] }),
  stage("st-later", { name: "Fit-out (unscheduled)", order: 5 }),
];

/** Which stage each element is built in: four products, a room and a view (no product in the file). */
const MEMBERS: Readonly<Record<string, string>> = { "room-101": "st-walls", "wall-1": "st-walls", "duct-1": "st-mep", "fryer-1": "st-power", "panel-p1": "st-power", "view-1": "st-later" };

function model(): ModelState {
  const m = syntheticModel(STAGES);
  const elements: Record<string, BimElement> = { ...m.elements };
  for (const [id, stageId] of Object.entries(MEMBERS)) {
    const el = elements[id];
    if (!el) throw new Error(`no ${id} in the synthetic model`);
    elements[id] = { ...el, constructionStageId: stageId } as BimElement;
  }
  return { ...m, elements };
}

/** An entity read back, its attributes as plain values: text, numbers, `{ enum }`, `{ ref }`, `{ typed, value }`, lists. */
interface Entity { readonly id: number; readonly type: string; readonly attrs: readonly unknown[] }
function plain(t: StepToken): unknown {
  switch (t.kind) {
    case "ref": return { ref: t.id };
    case "string": case "binary": case "number": return t.value;
    case "enum": return t.value === "T" || t.value === "F" ? { bool: t.value === "T" } : { enum: t.value };
    case "typed": return { typed: t.type, value: plain(t.value) };
    case "list": return t.items.map(plain);
    default: return null;
  }
}
function entitiesOf(text: string): ReadonlyMap<number, Entity> {
  const out = new Map<number, Entity>();
  for (const e of readStep(text).entities.values()) out.set(e.id, { id: e.id, type: e.type, attrs: e.args.map(plain) });
  return out;
}

describe("construction stages as an IFC work schedule", () => {
  const m = model();
  const plain = exportIfc({ model: m, project, timeStamp: TIME_STAMP });
  const out = exportIfc({ model: m, project, timeStamp: TIME_STAMP, include4d: true });
  const file = entitiesOf(out.text);
  const all = [...file.values()];
  const byType = (type: string) => all.filter((e) => e.type === type);
  const entity = (ref: unknown): Entity => {
    const n = typeof ref === "object" && ref !== null && "ref" in ref ? Number(Reflect.get(ref, "ref")) : NaN;
    const e = file.get(n);
    if (!e) throw new Error(`no #${n}`);
    return e;
  };
  const tasks = byType("IFCTASK");
  const taskOf = (stageId: string) => {
    const t = tasks.find((e) => e.attrs[5] === stageId);
    if (!t) throw new Error(`no task for ${stageId}`);
    return t;
  };

  it("leaves 4D out unless asked", () => {
    expect(plain.text).not.toMatch(/IFCTASK|IFCWORKSCHEDULE|IFCRELSEQUENCE/);
    expect(plain.report.workSchedule).toBeUndefined();
    expect(plain.report.skipped.construction_stage).toBe(STAGES.length);
    expect(out.report.skipped.construction_stage).toBeUndefined();
  });

  it("writes one work schedule over every stage, declared in the project", () => {
    const [schedule, ...more] = byType("IFCWORKSCHEDULE");
    expect(more).toHaveLength(0);
    expect(schedule?.attrs.slice(2, 4)).toEqual(["Synthetic kitchen", "Construction stages"]);
    // CreationDate, StartTime (earliest planned start), FinishTime (latest planned finish), PredefinedType.
    expect(schedule?.attrs[6]).toBe(ifcDateTime(TIME_STAMP));
    expect(schedule?.attrs.slice(11, 14)).toEqual(["2027-01-04T00:00:00", "2027-03-05T00:00:00", { enum: "PLANNED" }]);
    const control = byType("IFCRELASSIGNSTOCONTROL");
    expect(control).toHaveLength(1);
    expect(entity(control[0]?.attrs[6])).toBe(schedule);
    expect((control[0]?.attrs[4] as unknown[]).map((r) => entity(r).attrs[5]).sort()).toEqual(STAGES.map((s) => s.id).sort());
    const declares = byType("IFCRELDECLARES");
    expect(declares.map((d) => entity(d.attrs[4]).type)).toEqual(["IFCPROJECT"]);
  });

  it("writes a task per stage, with its planned dates and duration in calendar days", () => {
    expect(tasks).toHaveLength(STAGES.length);
    const walls = taskOf("st-walls");
    expect(walls.attrs[2]).toBe("Walls");
    expect(walls.attrs[9]).toEqual({ bool: false });
    expect(walls.attrs[12]).toEqual({ enum: "CONSTRUCTION" });
    const time = entity(walls.attrs[11]);
    expect(time.type).toBe("IFCTASKTIME");
    expect(time.attrs.slice(3, 7)).toEqual([{ enum: "ELAPSEDTIME" }, "P25D", "2027-01-04T00:00:00", "2027-01-29T00:00:00"]);
  });

  it("writes a milestone as a zero-length task on its start date", () => {
    const dry = taskOf("ms-dry");
    expect(dry.attrs[9]).toEqual({ bool: true });
    expect(entity(dry.attrs[11]).attrs.slice(4, 7)).toEqual(["P0D", "2027-02-01T00:00:00", "2027-02-01T00:00:00"]);
    expect(out.report.workSchedule?.milestones).toBe(1);
  });

  it("writes a stage with no dates as a task with no task time, and says so", () => {
    expect(taskOf("st-later").attrs[11]).toBeNull();
    expect(out.report.workSchedule?.undated).toEqual([{ stageId: "st-later", name: "Fit-out (unscheduled)", why: "it has no planned dates" }]);
  });

  it("writes each link with its sequence type and lag, predecessor first", () => {
    const seqs = byType("IFCRELSEQUENCE").map((s) => [entity(s.attrs[4]).attrs[5], entity(s.attrs[5]).attrs[5], s.attrs[7], entity(s.attrs[6]).attrs[3]]);
    expect(seqs.sort()).toEqual([
      ["ms-dry", "st-power", { enum: "START_FINISH" }, { typed: "IFCDURATION", value: "P0D" }],
      ["st-mep", "st-power", { enum: "FINISH_FINISH" }, { typed: "IFCDURATION", value: "-P7D" }],
      ["st-walls", "ms-dry", { enum: "FINISH_START" }, { typed: "IFCDURATION", value: "P3D" }],
      ["st-walls", "st-mep", { enum: "START_START" }, { typed: "IFCDURATION", value: "P14D" }],
    ]);
    expect(out.report.workSchedule?.linksLeftOut).toEqual([{ stageId: "st-power", predecessorId: "st-gone", why: "its predecessor is not a construction stage in the file" }]);
  });

  it("retains direction and distinct lags and isolates a damaged link list", () => {
    const link = { predecessorId: "b", type: "SS" };
    const input = syntheticModel([
      stage("a", { name: "A", order: 1, dependencies: [link, { ...link, lagDays: 0 }, { ...link, lagDays: 2 }] }),
      stage("b", { name: "B", order: 2, dependencies: [{ predecessorId: "a", type: "SS" }] }),
      stage("c", { name: "C", order: 3, dependencies: {} }),
    ]);
    const result = exportIfc({ model: input, project, timeStamp: TIME_STAMP, include4d: true });
    const rows = [...entitiesOf(result.text).values()].filter((e) => e.type === "IFCRELSEQUENCE");
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((e) => e.attrs[0])).size).toBe(3);
    expect(result.report.workSchedule).toMatchObject({ tasks: 3, sequences: 3, linksLeftOut: [{ stageId: "c", why: "its dependencies are not a list" }] });
  });

  it("assigns the products built in each stage, the members 4D playback shows", () => {
    const assigned = new Map<string, string[]>();
    for (const rel of byType("IFCRELASSIGNSTOPROCESS")) {
      const stageId = String(entity(rel.attrs[6]).attrs[5]);
      assigned.set(stageId, (rel.attrs[4] as unknown[]).map((r) => String(entity(r).attrs[0])).sort());
    }
    const guid = (id: string) => out.report.globalIds[id];
    const playback = plannedProgressAt(m.elements, "2027-12-31").stages;
    for (const s of playback) {
      const products = s.elementIds.filter((id) => id !== "view-1").map(guid).sort();
      if (products.length === 0) expect(assigned.has(s.id)).toBe(false);
      else expect(assigned.get(s.id)).toEqual(products);
    }
    // The view in "st-later" is no product, so no task names it.
    expect(out.report.workSchedule).toMatchObject({ assignments: 5, membersNotInFile: 1 });
  });

  it("counts what it wrote, and the counts match the file", () => {
    expect(out.report.workSchedule).toMatchObject({ workSchedules: 1, tasks: 5, milestones: 1, sequences: 4, assignments: 5 });
    expect(out.report.byEntity).toMatchObject({ IfcWorkSchedule: 1, IfcTask: 5, IfcRelSequence: 4, IfcRelAssignsToProcess: 3 });
    expect(out.report.globalIds["st-walls"]).toBe(taskOf("st-walls").attrs[0]);
    // Nothing outside the schedule changes.
    expect(out.report.counts).toEqual(plain.report.counts);
  });

  it("writes nothing when the model has no stages", () => {
    const none = exportIfc({ model: syntheticModel(), project, timeStamp: TIME_STAMP, include4d: true });
    expect(none.text).not.toMatch(/IFCTASK|IFCWORKSCHEDULE/);
    expect(none.report.workSchedule).toMatchObject({ workSchedules: 0, tasks: 0 });
  });

  it("is the same file each time", () => {
    expect(exportIfc({ model: m, project, timeStamp: TIME_STAMP, include4d: true }).text).toBe(out.text);
  });
});

describe("through the IFC format point", () => {
  const m = model();
  it("adds the counts, a sentence and the stages to look at", () => {
    const input = { model: m, project, timeStamp: TIME_STAMP, scope: { kind: "model" }, options: { include4d: true } } as const;
    const res = exportTo("ifc", input);
    const preview = exportReportOf("ifc", input);
    expect(preview.counts).toEqual(res.row.counts);
    expect(preview.summary).toBe(res.row.summary);
    expect(preview.warnings).toEqual(res.row.warnings);
    expect(res.row.counts).toMatchObject({ workSchedules: 1, tasks: 5, milestones: 1, taskSequences: 4, taskAssignments: 5 });
    expect(res.row.summary).toContain("a work schedule of 5 tasks (1 milestone), 4 links and 5 assigned products");
    expect(res.row.warnings).toEqual(expect.arrayContaining([
      expect.stringMatching(/^st-later: construction stage "Fit-out \(unscheduled\)" is written as a task with no task time because it has no planned dates/),
      expect.stringMatching(/^st-power: its link to "st-gone" is left out/),
    ]));
    expect(res.row.skipped?.some((s) => s.kind === "construction_stage")).toBe(false);
  });

  it("writes 4D in a chosen-element export, scoping assignments to exported products and reporting unexported members", () => {
    const res = exportTo("ifc", { model: m, project, timeStamp: TIME_STAMP, scope: { kind: "elements", ids: [asElementId("duct-1")] }, options: { include4d: true } });
    const preview = exportReportOf("ifc", { model: m, project, timeStamp: TIME_STAMP, scope: { kind: "elements", ids: [asElementId("duct-1")] }, options: { include4d: true } });
    expect(preview.counts).toEqual(res.row.counts);
    expect(preview.warnings).toEqual(res.row.warnings);
    expect(res.row.counts).toMatchObject({ workSchedules: 1, tasks: 5, milestones: 1, taskSequences: 4, taskAssignments: 1 });
    // 6 members across stages in model: only duct-1 is exported, so 5 are reported as not in the file.
    expect(res.row.warnings).toEqual(expect.arrayContaining([
      expect.stringMatching(/^5 elements assigned to a construction stage are not a product in this file/),
    ]));
    const stepText = new TextDecoder().decode(res.bytes);
    expect(danglingReferences(readStep(stepText))).toEqual([]);
    // Refuses non-compliant IFC4 model with a clear IFC4 refusal (still refuses invalid IFC4 view/elements scopes).
    expect(() => exportTo("ifc", { model: m, project, timeStamp: TIME_STAMP, scope: { kind: "elements", ids: [asElementId("duct-1")] }, options: { include4d: true, schema: "IFC4" } })).toThrow(/IFC4 requires the whole model or one level/);
  });
});

test("durations and date times", () => {
  expect([isoDays(0), isoDays(12), isoDays(-10)]).toEqual(["P0D", "P12D", "-P10D"]);
  expect(ifcDateTime("2026-12-28T09:15:30.123Z")).toBe("2026-12-28T09:15:30Z");
  expect(ifcDateTime("2026-12-28")).toBe("2026-12-28T00:00:00");
  expect([parseIsoLagDays("P0D"), parseIsoLagDays("P5D"), parseIsoLagDays("-P14D"), parseIsoLagDays("P2W"), parseIsoLagDays("PT24H"), parseIsoLagDays("PT12H"), parseIsoLagDays("P1M")]).toEqual([0, 5, -14, 14, 1, null, null]);
});

describe("later steps 1 & 2: Completion, baseline IfcWorkSchedule, and nested split segments (#2306)", () => {
  const richStages: readonly BimElement[] = [
    stage("st-shell", {
      name: "Shell & Framing",
      order: 1,
      plannedStart: "2027-01-05",
      plannedFinish: "2027-02-04",
      baselineStart: "2027-01-01",
      baselineFinish: "2027-01-31",
      percentComplete: 100,
    }),
    stage("st-mep", {
      name: "MEP Rough-In & Trim",
      order: 2,
      plannedStart: "2027-02-01",
      plannedFinish: "2027-03-20",
      baselineStart: "2027-01-25",
      baselineFinish: "2027-03-10",
      percentComplete: 35.5,
      dependencies: [{ predecessorId: "st-shell", type: "FS", lagDays: -3 }],
      segments: [
        { start: "2027-02-01", finish: "2027-02-20", label: "Rough-In Phase" },
        { start: "2027-03-01", finish: "2027-03-20", label: "Final Trim & Tie-In" },
      ],
    }),
    stage("ms-handover", {
      name: "Substantial Completion",
      order: 3,
      kind: "milestone",
      plannedStart: "2027-03-20",
      baselineStart: "2027-03-10",
      dependencies: [{ predecessorId: "st-mep", type: "FS" }],
    }),
    stage("st-zero", {
      name: "Commissioning",
      order: 4,
      plannedStart: "2027-03-21",
      plannedFinish: "2027-04-05",
      percentComplete: 0,
      dependencies: [{ predecessorId: "ms-handover", type: "SS", lagDays: 1 }],
    }),
    stage("st-unmeasured", {
      name: "Future Build-Out",
      order: 5,
    }),
  ];

  const m = (() => {
    const base = syntheticModel(richStages);
    const elements: Record<string, BimElement> = { ...base.elements };
    for (const [id, sid] of Object.entries({ "wall-1": "st-shell", "duct-1": "st-mep", "panel-p1": "st-zero" })) {
      elements[id] = { ...elements[id]!, constructionStageId: sid } as BimElement;
    }
    return { ...base, elements };
  })();

  const out = exportIfc({ model: m, project, timeStamp: TIME_STAMP, include4d: true });
  const file = entitiesOf(out.text);
  const all = [...file.values()];
  const byType = (type: string) => all.filter((e) => e.type === type);
  const entity = (ref: unknown): Entity => {
    const n = typeof ref === "object" && ref !== null && "ref" in ref ? Number(Reflect.get(ref, "ref")) : NaN;
    const e = file.get(n);
    if (!e) throw new Error(`no #${n}`);
    return e;
  };

  it("writes Completion ratio [0, 1] when percentComplete is recorded and omits it when absent", () => {
    const plannedSchedule = byType("IFCWORKSCHEDULE").find((s) => (s.attrs[13] as { enum?: string })?.enum === "PLANNED");
    const control = byType("IFCRELASSIGNSTOCONTROL").find((c) => entity(c.attrs[6]) === plannedSchedule);
    const topTasks = (control?.attrs[4] as unknown[]).map(entity);
    const byStage = (id: string) => topTasks.find((t) => t.attrs[5] === id)!;

    expect(entity(byStage("st-shell").attrs[11]).attrs[19]).toBe(1);
    expect(entity(byStage("st-mep").attrs[11]).attrs[19]).toBe(0.355);
    expect(entity(byStage("st-zero").attrs[11]).attrs[19]).toBe(0);
    // Milestone and unmeasured stage have no percentComplete -> Completion omitted (never silently 0).
    expect(entity(byStage("ms-handover").attrs[11]).attrs[19]).toBeNull();
    expect(byStage("st-unmeasured").attrs[11]).toBeNull();
  });

  it("emits a second .BASELINE. IfcWorkSchedule declared under IfcProject for stages with baseline dates", () => {
    const schedules = byType("IFCWORKSCHEDULE");
    expect(schedules).toHaveLength(2);
    const baseline = schedules.find((s) => (s.attrs[13] as { enum?: string })?.enum === "BASELINE");
    expect(baseline).toBeDefined();
    expect(baseline?.attrs[2]).toBe("Synthetic kitchen (Baseline)");
    expect(baseline?.attrs[8]).toBe("baseline");
    expect(baseline?.attrs.slice(11, 14)).toEqual(["2027-01-01T00:00:00", "2027-03-10T00:00:00", { enum: "BASELINE" }]);

    // Declared under IfcProject via IfcRelDeclares.
    const declaredIds = byType("IFCRELDECLARES").flatMap((d) => (d.attrs[5] as unknown[]).map((r) => entity(r).id));
    expect(declaredIds).toContain(baseline!.id);

    // Controls only the 3 stages that have baseline dates, paired by Identification.
    const baseControl = byType("IFCRELASSIGNSTOCONTROL").find((c) => entity(c.attrs[6]) === baseline);
    const baseTasks = (baseControl?.attrs[4] as unknown[]).map(entity);
    expect(baseTasks.map((t) => t.attrs[5])).toEqual(["st-shell", "st-mep", "ms-handover"]);
    const baseMepTime = entity(baseTasks.find((t) => t.attrs[5] === "st-mep")!.attrs[11]);
    expect(baseMepTime.attrs.slice(4, 7)).toEqual(["P44D", "2027-01-25T00:00:00", "2027-03-10T00:00:00"]);
    expect(baseMepTime.attrs[19]).toBeNull();
    const baseMsTime = entity(baseTasks.find((t) => t.attrs[5] === "ms-handover")!.attrs[11]);
    expect(baseMsTime.attrs.slice(4, 7)).toEqual(["P0D", "2027-03-10T00:00:00", "2027-03-10T00:00:00"]);
  });

  it("emits split stage segments as ordered nested child IfcTasks via IfcRelNests, keeping only top-level tasks in IfcRelAssignsToControl", () => {
    const plannedSchedule = byType("IFCWORKSCHEDULE").find((s) => (s.attrs[13] as { enum?: string })?.enum === "PLANNED");
    const control = byType("IFCRELASSIGNSTOCONTROL").find((c) => entity(c.attrs[6]) === plannedSchedule);
    const topTasks = (control?.attrs[4] as unknown[]).map(entity);
    // Only the 5 top-level stages are controlled directly by the planned schedule.
    expect(topTasks).toHaveLength(5);
    const mepTask = topTasks.find((t) => t.attrs[5] === "st-mep")!;

    const taskNests = byType("IFCRELNESTS").filter((n) => entity(n.attrs[4]).type === "IFCTASK");
    expect(taskNests).toHaveLength(1);
    expect(entity(taskNests[0]!.attrs[4]).id).toBe(mepTask.id);
    const children = (taskNests[0]!.attrs[5] as unknown[]).map(entity);
    expect(children.map((c) => [c.attrs[5], c.attrs[2], entity(c.attrs[11]).attrs[5], entity(c.attrs[11]).attrs[6]])).toEqual([
      ["st-mep.1", "Rough-In Phase", "2027-02-01T00:00:00", "2027-02-20T00:00:00"],
      ["st-mep.2", "Final Trim & Tie-In", "2027-03-01T00:00:00", "2027-03-20T00:00:00"],
    ]);

    expect(out.report.workSchedule).toMatchObject({
      workSchedules: 2,
      stages: 5,
      nestedTasks: 2,
      baselineTasks: 3,
      tasks: 10,
      milestones: 1,
      sequences: 3,
      assignments: 3,
    });
    expect(out.report.byEntity).toMatchObject({ IfcWorkSchedule: 2, IfcTask: 10, IfcRelSequence: 3 });
    expect(out.report.skipped.construction_stage).toBeUndefined();
  });

  it("reports planned + baseline schedules and nested tasks through the IFC format point", () => {
    const res = exportTo("ifc", { model: m, project, timeStamp: TIME_STAMP, scope: { kind: "model" }, options: { include4d: true } });
    expect(res.row.counts).toMatchObject({ workSchedules: 2, tasks: 10, milestones: 1, nestedTasks: 2, baselineTasks: 3, taskSequences: 3, taskAssignments: 3 });
    expect(res.row.summary).toContain("2 work schedules (planned and baseline) of 10 tasks (1 milestone, 2 nested segment tasks, 3 baseline tasks)");
  });
});

describe("later step 3: IFC work schedule import & full round-trip (#2306)", () => {
  it("round-trips construction stages, planned + baseline dates, Completion, split segments, links, and element assignments with 0 dropped records", () => {
    const m = twoLevels("work-schedule-round-trip");
    m.ok({ type: "create_element", elementId: "w1", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    m.ok({ type: "create_element", elementId: "w2", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 3000 }, end: { x: 6000, y: 3000 } } });
    m.ok({ type: "create_element", elementId: "w3", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 6000 }, end: { x: 6000, y: 6000 } } });
    m.ok({
      type: "add_construction_stage",
      stageId: "st-1",
      name: "Core Walls",
      order: 1,
      plannedStart: "2027-01-04",
      plannedFinish: "2027-01-29",
      baselineStart: "2027-01-02",
      baselineFinish: "2027-01-25",
      percentComplete: 100,
    });
    m.ok({
      type: "add_construction_stage",
      stageId: "st-2",
      name: "Perimeter Partitions",
      order: 2,
      plannedStart: "2027-02-01",
      plannedFinish: "2027-03-15",
      baselineStart: "2027-01-28",
      baselineFinish: "2027-03-05",
      percentComplete: 42.5,
      dependencies: [{ predecessorId: "st-1", type: "FS", lagDays: 3 }],
      segments: [
        { start: "2027-02-01", finish: "2027-02-18", label: "North Wing" },
        { start: "2027-02-26", finish: "2027-03-15", label: "South Wing" },
      ],
    });
    m.ok({
      type: "add_construction_stage",
      stageId: "ms-1",
      name: "Dry-In Milestone",
      kind: "milestone",
      order: 3,
      plannedStart: "2027-03-15",
      baselineStart: "2027-03-05",
      dependencies: [{ predecessorId: "st-2", type: "FF", lagDays: -2 }],
    });
    m.ok({
      type: "add_construction_stage",
      stageId: "st-3",
      name: "Future Unscheduled",
      order: 4,
    });
    m.ok({ type: "set_construction_stage", elementIds: ["w1"], stageId: "st-1" });
    m.ok({ type: "set_construction_stage", elementIds: ["w2", "w3"], stageId: "st-2" });

    const exported = exportIfc({ model: m.head, project, timeStamp: TIME_STAMP, include4d: true });
    const empty: ModelState = { modelId: "rt", revision: asRevision(0), elements: {}, connections: [], settings: m.head.settings };

    const { plan, landed } = withUpgradePolicy(
      () => true,
      () => {
        const p = importIfc(exported.text, {
          model: empty,
          referenceId: "ref-ws",
          sourceKey: "rt",
          sourceId: "rt-v1",
          label: "Work schedule round-trip",
          disciplines: listDisciplines().map((d) => d.id),
        });
        return { plan: p, landed: landImport(empty, p.records) };
      },
    );

    expect(landed.dropped).toEqual([]);
    expect(landed.dependents).toEqual([]);
    expect(plan.report.workSchedule).toMatchObject({
      schedules: 1,
      baselineSchedules: 1,
      stages: 4,
      milestones: 1,
      segments: 2,
      baselineDates: 3,
      completions: 2,
      sequences: 2,
      assignments: 3,
      unmatchedProducts: 0,
      linksLeftOut: 0,
    });

    const importedStages = constructionStages(landed.model.elements);
    expect(importedStages.map((s) => s.stage.name)).toEqual(["Core Walls", "Perimeter Partitions", "Dry-In Milestone", "Future Unscheduled"]);

    const [s1, s2, ms1, s3] = importedStages as [typeof importedStages[0], typeof importedStages[0], typeof importedStages[0], typeof importedStages[0]];
    expect(s1.stage).toMatchObject({
      name: "Core Walls",
      plannedStart: "2027-01-04",
      plannedFinish: "2027-01-29",
      baselineStart: "2027-01-02",
      baselineFinish: "2027-01-25",
      percentComplete: 100,
    });
    expect(s2.stage).toMatchObject({
      name: "Perimeter Partitions",
      plannedStart: "2027-02-01",
      plannedFinish: "2027-03-15",
      baselineStart: "2027-01-28",
      baselineFinish: "2027-03-05",
      percentComplete: 42.5,
      dependencies: [{ predecessorId: s1.id, type: "FS", lagDays: 3 }],
      segments: [
        { start: "2027-02-01", finish: "2027-02-18", label: "North Wing" },
        { start: "2027-02-26", finish: "2027-03-15", label: "South Wing" },
      ],
    });
    expect(ms1.stage).toMatchObject({
      name: "Dry-In Milestone",
      kind: "milestone",
      plannedStart: "2027-03-15",
      plannedFinish: "2027-03-15",
      baselineStart: "2027-03-05",
      baselineFinish: "2027-03-05",
      dependencies: [{ predecessorId: s2.id, type: "FF", lagDays: -2 }],
    });
    expect(ms1.stage.percentComplete).toBeUndefined();
    expect(s3.stage.plannedStart).toBeUndefined();
    expect(s3.stage.plannedFinish).toBeUndefined();
    expect(s3.stage.baselineStart).toBeUndefined();
    expect(s3.stage.percentComplete).toBeUndefined();

    // Element assignments restored to the exact imported walls.
    const members = stageMembersOf(landed.model.elements);
    const w1Id = plan.converted.get(exported.report.globalIds["w1"]!)!;
    const w2Id = plan.converted.get(exported.report.globalIds["w2"]!)!;
    const w3Id = plan.converted.get(exported.report.globalIds["w3"]!)!;
    expect([...(members.byStage.get(s1.id) ?? [])]).toEqual([w1Id]);
    expect([...(members.byStage.get(s2.id) ?? [])].sort()).toEqual([w2Id, w3Id].sort());
    expect(s1.provenance?.ifcGlobalId).toBe(exported.report.globalIds["st-1"]);
  });

  it("handles external WBS nested sub-tasks, unmatched products, invalid links, standalone safety tasks, and older-server gating", () => {
    const t = IfcText.start("mm");
    t.storey("Level 1", 0);
    const w1 = t.wall("Level 1", "Wall 1", [0, 0], 6000, 200, 3000);
    // An unconvertible proxy (no geometry) assigned to a task -> must be reported as unmatched.
    const proxy = t.add("IFCBUILDINGELEMENTPROXY", `${t.guid()},$,'Unplaced item',$,$,$,$,$,.ELEMENT.`);
    const timeSummary = t.add("IFCTASKTIME", "$,$,$,.ELAPSEDTIME.,'P30D','2027-05-01T00:00:00','2027-05-31T00:00:00',$,$,$,$,$,$,$,$,$,$,$,$,0.5");
    const timeChild = t.add("IFCTASKTIME", "$,$,$,.ELAPSEDTIME.,'P10D','2027-05-01T00:00:00','2027-05-11T00:00:00',$,$,$,$,$,$,$,$,$,$,$,$,$");
    const summaryTask = t.add("IFCTASK", `${t.guid()},$,'Superstructure',$,$,'WBS-1',$,$,$,.F.,$,#${timeSummary},.CONSTRUCTION.`);
    const childTask = t.add("IFCTASK", `${t.guid()},$,'Wall Erection',$,$,'WBS-1.1',$,$,$,.F.,$,#${timeChild},.CONSTRUCTION.`);
    // Standalone safety task NOT controlled by any IfcWorkSchedule -> must NOT be imported as a stage.
    t.add("IFCTASK", `${t.guid()},$,'Crane Exclusion Zone',$,$,'safety-1',$,$,$,.F.,$,#${timeChild},.SAFETY.`);
    const ws = t.add("IFCWORKSCHEDULE", `${t.guid()},$,'Master',$,$,$,'2027-04-01T00:00:00',$,$,$,$,'2027-05-01T00:00:00','2027-05-31T00:00:00',.PLANNED.`);
    t.add("IFCRELASSIGNSTOCONTROL", `${t.guid()},$,$,$,(#${summaryTask}),$,#${ws}`);
    t.add("IFCRELNESTS", `${t.guid()},$,$,$,#${summaryTask},(#${childTask})`);
    // Child task owns wall + unmatched proxy -> WBS child imported as its own stage so assignments are never dropped!
    t.add("IFCRELASSIGNSTOPROCESS", `${t.guid()},$,$,$,(#${w1},#${proxy}),$,#${childTask},$`);
    // Invalid sequence type -> left out and reported.
    t.add("IFCRELSEQUENCE", `${t.guid()},$,$,$,#${summaryTask},#${childTask},$,.USERDEFINED.,$`);

    const source = readIfcSource(t.text(), { sourceId: "ext", label: "External WBS", disciplines: ["architecture"] });
    const plan = planIfcImport(source, { model: hostModel(), referenceId: "ref", sourceKey: "ext" });
    const stages = plan.records.filter((r) => r.kind === "construction_stage");
    expect(stages.map((s) => s.stage.name)).toEqual(["Superstructure", "Wall Erection"]);
    expect(plan.report.workSchedule).toMatchObject({
      schedules: 1,
      baselineSchedules: 0,
      stages: 2,
      assignments: 1,
      unmatchedProducts: 1,
      linksLeftOut: 1,
    });
    expect(plan.report.workSchedule?.unmatchedProductDetails[0]?.reason).toBe("it stays in the linked model");
    expect(plan.report.workSchedule?.linksLeftOutDetails[0]?.reason).toContain("USERDEFINED");

    // Older server without construction:stages feature leaves stages out cleanly.
    const blocked = planIfcImport(source, { model: hostModel(), referenceId: "ref", sourceKey: "ext", stagesBlocked: "the server can't store construction stages yet" });
    expect(blocked.records.some((r) => r.kind === "construction_stage")).toBe(false);
    expect(blocked.report.workSchedule?.stages).toBe(0);
    expect(blocked.report.notes).toContainEqual("Left the file's work schedule in the linked file: the server can't store construction stages yet.");
  });

  it("preserves outgoing-only task links and child progress without turning working days into elapsed days", () => {
    const t = IfcText.start("mm");
    t.storey("Level 1", 0);
    const task = (name: string, progress = "$") => {
      const time = t.add("IFCTASKTIME", `$,$,$,.ELAPSEDTIME.,'P2D','2027-05-01T00:00:00','2027-05-03T00:00:00',$,$,$,$,$,$,$,$,$,$,$,$,${progress}`);
      return t.add("IFCTASK", `${t.guid()},$,'${name}',$,$,'${name}',$,$,$,.F.,$,#${time},.CONSTRUCTION.`);
    };
    const root = task("Structure"), form = task("Form"), pour = task("Pour");
    const work = task("Finishes"), paint = task("Paint", "0.25"), inspect = task("Inspect");
    const ws = t.add("IFCWORKSCHEDULE", `${t.guid()},$,'Master',$,$,$,'2027-04-01T00:00:00',$,$,$,$,'2027-05-01T00:00:00','2027-05-31T00:00:00',.PLANNED.`);
    t.add("IFCRELASSIGNSTOCONTROL", `${t.guid()},$,$,$,(#${root},#${pour},#${work},#${inspect}),$,#${ws}`);
    t.add("IFCRELNESTS", `${t.guid()},$,$,$,#${root},(#${form},#${inspect})`);
    t.add("IFCRELNESTS", `${t.guid()},$,$,$,#${work},(#${paint})`);
    t.add("IFCRELSEQUENCE", `${t.guid()},$,$,$,#${form},#${pour},$,.FINISH_START.,$`);
    const lag = t.add("IFCLAGTIME", "$,$,$,IFCDURATION('P2D'),.WORKTIME.");
    t.add("IFCRELSEQUENCE", `${t.guid()},$,$,$,#${pour},#${work},#${lag},.FINISH_START.,$`);
    const source = readIfcSource(t.text(), { sourceId: "ext", label: "External WBS", disciplines: ["architecture"] });
    const plan = planIfcImport(source, { model: hostModel(), referenceId: "ref", sourceKey: "ext" });
    const stages = plan.records.filter((r) => r.kind === "construction_stage");
    expect(stages.map((s) => s.stage.name)).toEqual(["Structure", "Form", "Pour", "Finishes", "Paint", "Inspect"]);
    expect(stages[2]?.stage.dependencies).toEqual([{ predecessorId: stages[1]?.id, type: "FS" }]);
    expect(stages[3]?.stage.dependencies).toBeUndefined();
    expect(stages[4]?.stage.percentComplete).toBe(25);
    expect(plan.report.workSchedule).toMatchObject({ sequences: 1, linksLeftOut: 1, completions: 1 });
  });

  it("retains every task when a split exceeds the native segment limit and rejects ambiguous baselines", () => {
    const t = IfcText.start("mm");
    t.storey("Level 1", 0);
    const time = t.add("IFCTASKTIME", "$,$,$,.ELAPSEDTIME.,'P2D','2027-05-01T00:00:00','2027-05-03T00:00:00',$,$,$,$,$,$,$,$,$,$,$,$,$");
    const task = (name: string, id: string) => t.add("IFCTASK", `${t.guid()},$,'${name}',$,$,'${id}',$,$,$,.F.,$,#${time},.CONSTRUCTION.`);
    const root = task("Walls", "W");
    const children = Array.from({ length: 25 }, (_, i) => `#${task(`Wall ${i}`, `W.${i}`)}`);
    t.add("IFCRELNESTS", `${t.guid()},$,$,$,#${root},(${children.join(",")})`);
    const schedule = (type: string, tasks: number[]) => {
      const ws = t.add("IFCWORKSCHEDULE", `${t.guid()},$,'Schedule',$,$,$,'2027-04-01T00:00:00',$,$,$,$,'2027-05-01T00:00:00','2027-05-31T00:00:00',.${type}.`);
      t.add("IFCRELASSIGNSTOCONTROL", `${t.guid()},$,$,$,(${tasks.map((id) => `#${id}`).join(",")}),$,#${ws}`);
    };
    schedule("PLANNED", [root]);
    schedule("BASELINE", [task("Walls", "W"), task("Another baseline", "W"), task("Wall 4", "Other")]);
    const source = readIfcSource(t.text(), { sourceId: "ext", label: "External WBS", disciplines: ["architecture"] });
    const plan = planIfcImport(source, { model: hostModel(), referenceId: "ref", sourceKey: "ext" });
    expect(plan.report.workSchedule).toMatchObject({ stages: 26, segments: 0, baselineDates: 0 });
  });
});

describe("later step 4: IFC4 Reference-View export, scoped selection, and preflight report (#2306)", () => {
  function ifc4ScheduledModel(): ModelState {
    const m = twoLevels("ifc4-rv-4d");
    m.ok({ type: "create_element", elementId: "w1", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    m.ok({ type: "create_element", elementId: "w2", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 4000 }, end: { x: 6000, y: 4000 } } });
    m.ok({ type: "create_element", elementId: "w3", levelId: "L2", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    m.ok({
      type: "add_construction_stage",
      stageId: "st-l1",
      name: "Level 1 Shell",
      order: 1,
      plannedStart: "2027-01-04",
      plannedFinish: "2027-01-29",
      baselineStart: "2027-01-01",
      baselineFinish: "2027-01-25",
      percentComplete: 100,
    });
    m.ok({
      type: "add_construction_stage",
      stageId: "st-l2",
      name: "Level 2 & Split Partitions",
      order: 2,
      plannedStart: "2027-02-01",
      plannedFinish: "2027-03-15",
      baselineStart: "2027-01-28",
      baselineFinish: "2027-03-05",
      percentComplete: 35.5,
      dependencies: [{ predecessorId: "st-l1", type: "FS", lagDays: 3 }],
      segments: [
        { start: "2027-02-01", finish: "2027-02-18", label: "Phase A" },
        { start: "2027-02-26", finish: "2027-03-15", label: "Phase B" },
      ],
    });
    m.ok({
      type: "add_construction_stage",
      stageId: "ms-top",
      name: "Topping Out",
      kind: "milestone",
      order: 3,
      plannedStart: "2027-03-15",
      baselineStart: "2027-03-05",
      dependencies: [{ predecessorId: "st-l2", type: "FF", lagDays: -2 }],
    });
    m.ok({
      type: "add_construction_stage",
      stageId: "st-tbd",
      name: "Future Fit-Out",
      order: 4,
    });
    m.ok({ type: "set_construction_stage", elementIds: ["w1", "w2"], stageId: "st-l1" });
    m.ok({ type: "set_construction_stage", elementIds: ["w3"], stageId: "st-l2" });
    return m.head;
  }

  it("refuses construction stages in exportIfc4Architecture unless include4d is enabled, and rejects overlong stage names", () => {
    const m = ifc4ScheduledModel();
    expect(() => exportIfc4Architecture({ model: m, project, timeStamp: TIME_STAMP })).toThrow(Ifc4ArchitectureRefusal);
    expect(() => exportIfc4Architecture({ model: m, project, timeStamp: TIME_STAMP })).toThrow(/include4d/);

    const tooLong: ModelState = {
      ...m,
      elements: {
        ...m.elements,
        "st-l1": { ...m.elements["st-l1"]!, stage: { ...(m.elements["st-l1"] as Extract<BimElement, { kind: "construction_stage" }>).stage, name: "A".repeat(260) } } as BimElement,
      },
    };
    expect(() => exportIfc4Architecture({ model: tooLong, project, timeStamp: TIME_STAMP, include4d: true })).toThrow(/255 characters/);
  });

  it("writes valid IFC4 work schedules in exportIfc4Architecture and round-trips every schedule, date, baseline, completion, segment, lag link and assignment", () => {
    const m = ifc4ScheduledModel();
    const out = exportIfc4Architecture({ model: m, project, timeStamp: TIME_STAMP, include4d: true });
    expect(out.report.schema).toBe("IFC4");
    expect(out.text).toContain("FILE_SCHEMA(('IFC4'))");
    expect(danglingReferences(readStep(out.text))).toEqual([]);
    expect(out.report.workSchedule).toMatchObject({
      workSchedules: 2,
      stages: 4,
      milestones: 1,
      nestedTasks: 2,
      baselineTasks: 3,
      tasks: 9,
      sequences: 2,
      assignments: 3,
      membersNotInFile: 0,
      undated: [{ stageId: "st-tbd", name: "Future Fit-Out", why: "it has no planned dates" }],
      linksLeftOut: [],
    });
    expect(out.report.byEntity).toMatchObject({
      IfcWorkSchedule: 2,
      IfcTask: 9,
      IfcRelSequence: 2,
      IfcRelAssignsToProcess: 2,
    });
    expect(out.report.skipped.construction_stage).toBeUndefined();

    // Preflight reportIfc4Architecture agrees with exportIfc4Architecture without serializing STEP text.
    const preflight = reportIfc4Architecture({ model: m, project, timeStamp: TIME_STAMP, include4d: true });
    expect(preflight.report).toEqual(out.report);

    // Format point write & report match identically for schema: "IFC4", include4d: true.
    const fmtInput = { model: m, project, timeStamp: TIME_STAMP, scope: { kind: "model" }, options: { schema: "IFC4", include4d: true } } as const;
    const fmtOut = exportTo("ifc", fmtInput);
    const fmtReport = exportReportOf("ifc", fmtInput);
    expect(fmtOut.row.schema).toBe("IFC4");
    expect(fmtReport.counts).toEqual(fmtOut.row.counts);
    expect(fmtReport.summary).toBe(fmtOut.row.summary);
    expect(fmtReport.warnings).toEqual(fmtOut.row.warnings);
    expect(fmtOut.row.counts).toMatchObject({
      workSchedules: 2,
      tasks: 9,
      milestones: 1,
      nestedTasks: 2,
      baselineTasks: 3,
      taskSequences: 2,
      taskAssignments: 3,
    });

    // Full round-trip through readWorkSchedules / importIfc + landImport.
    const empty: ModelState = { modelId: "rt-ifc4", revision: asRevision(0), elements: {}, connections: [], settings: m.settings };
    const { plan, landed } = withUpgradePolicy(
      () => true,
      () => {
        const p = importIfc(out.text, {
          model: empty,
          referenceId: "ref-ifc4-ws",
          sourceKey: "rt-ifc4",
          sourceId: "rt-ifc4-v1",
          label: "IFC4 4D round-trip",
          disciplines: listDisciplines().map((d) => d.id),
        });
        return { plan: p, landed: landImport(empty, p.records) };
      },
    );
    expect(landed.dropped).toEqual([]);
    expect(landed.dependents).toEqual([]);
    expect(plan.report.workSchedule).toMatchObject({
      schedules: 1,
      baselineSchedules: 1,
      stages: 4,
      milestones: 1,
      segments: 2,
      baselineDates: 3,
      completions: 2,
      sequences: 2,
      assignments: 3,
      unmatchedProducts: 0,
      linksLeftOut: 0,
    });

    const importedStages = constructionStages(landed.model.elements);
    expect(importedStages.map((s) => s.stage.name)).toEqual([
      "Level 1 Shell",
      "Level 2 & Split Partitions",
      "Topping Out",
      "Future Fit-Out",
    ]);
    const [s1, s2, ms, s4] = importedStages as [typeof importedStages[0], typeof importedStages[0], typeof importedStages[0], typeof importedStages[0]];
    expect(s1.stage).toMatchObject({
      plannedStart: "2027-01-04",
      plannedFinish: "2027-01-29",
      baselineStart: "2027-01-01",
      baselineFinish: "2027-01-25",
      percentComplete: 100,
    });
    expect(s2.stage).toMatchObject({
      plannedStart: "2027-02-01",
      plannedFinish: "2027-03-15",
      baselineStart: "2027-01-28",
      baselineFinish: "2027-03-05",
      percentComplete: 35.5,
      dependencies: [{ predecessorId: s1.id, type: "FS", lagDays: 3 }],
      segments: [
        { start: "2027-02-01", finish: "2027-02-18", label: "Phase A" },
        { start: "2027-02-26", finish: "2027-03-15", label: "Phase B" },
      ],
    });
    expect(ms.stage).toMatchObject({
      kind: "milestone",
      plannedStart: "2027-03-15",
      plannedFinish: "2027-03-15",
      baselineStart: "2027-03-05",
      baselineFinish: "2027-03-05",
      dependencies: [{ predecessorId: s2.id, type: "FF", lagDays: -2 }],
    });
    expect(s4.stage.plannedStart).toBeUndefined();

    const members = stageMembersOf(landed.model.elements);
    const w1Id = plan.converted.get(out.report.globalIds["w1"]!)!;
    const w2Id = plan.converted.get(out.report.globalIds["w2"]!)!;
    const w3Id = plan.converted.get(out.report.globalIds["w3"]!)!;
    expect([...(members.byStage.get(s1.id) ?? [])].sort()).toEqual([w1Id, w2Id].sort());
    expect([...(members.byStage.get(s2.id) ?? [])]).toEqual([w3Id]);
  });

  it("honestly scopes element assignments in both exportIfcSelection and level-scoped IFC4 exports", () => {
    const m = ifc4ScheduledModel();
    const l1 = m.elements["L1"]!;
    const w1 = m.elements["w1"]!;

    // Direct exportIfcSelection with include4d: only w1 exported; w2 and w3 reported in membersNotInFile.
    const sel = exportIfcSelection({ model: m, project, timeStamp: TIME_STAMP, include4d: true }, [l1, w1]);
    expect(danglingReferences(readStep(sel.text))).toEqual([]);
    expect(sel.report.workSchedule).toMatchObject({
      workSchedules: 2,
      stages: 4,
      tasks: 9,
      sequences: 2,
      assignments: 1,
      membersNotInFile: 2,
    });
    // Task GlobalIds match the whole-model export.
    const fullReport = reportIfc({ model: m, project, timeStamp: TIME_STAMP, include4d: true }).report;
    expect(sel.report.globalIds["st-l1"]).toBe(fullReport.globalIds["st-l1"]);
    expect(sel.report.globalIds["w1"]).toBe(fullReport.globalIds["w1"]);

    // Level-scoped IFC4 export (Level 1 only): w1 & w2 exported, w3 on Level 2 reported honestly as not in file.
    const l1Ifc4 = exportTo("ifc", {
      model: m,
      project,
      timeStamp: TIME_STAMP,
      scope: { kind: "level", levelId: asElementId("L1") },
      options: { schema: "IFC4", include4d: true },
    });
    expect(l1Ifc4.row.schema).toBe("IFC4");
    expect(danglingReferences(readStep(new TextDecoder().decode(l1Ifc4.bytes)))).toEqual([]);
    expect(l1Ifc4.row.counts).toMatchObject({
      workSchedules: 2,
      tasks: 9,
      milestones: 1,
      nestedTasks: 2,
      baselineTasks: 3,
      taskSequences: 2,
      taskAssignments: 2,
    });
    expect(l1Ifc4.row.warnings).toEqual(expect.arrayContaining([
      expect.stringMatching(/^1 element assigned to a construction stage is not a product in this file/),
    ]));
    // Preflight report matches write identically for level-scoped IFC4.
    const l1Ifc4Report = exportReportOf("ifc", {
      model: m,
      project,
      timeStamp: TIME_STAMP,
      scope: { kind: "level", levelId: asElementId("L1") },
      options: { schema: "IFC4", include4d: true },
    });
    expect(l1Ifc4Report.counts).toEqual(l1Ifc4.row.counts);
    expect(l1Ifc4Report.warnings).toEqual(l1Ifc4.row.warnings);
  });
});
