/**
 * @jest-environment node
 *
 * #2306, first slice: with `include4d` the IFC 4.3 export writes the construction stages as one IfcWorkSchedule, an
 * IfcTask per stage (milestones too) with its planned dates, the stage links as IfcRelSequence with their lag, and
 * the elements built in each stage through IfcRelAssignsToProcess. The file is read back to check each of those.
 */
import { asElementId, plannedProgressAt, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { exportIfc, readStep, type StepToken } from "../src";
import { ifcDateTime, isoDays } from "../src/work-schedule";
import { exportReportOf, exportTo } from "@permitzip/bim-kernel/formats";
import "../src/formats";
import { PROJECT_ID, TIME_STAMP, syntheticModel } from "./c5i-model";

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

  it("refuses 4D in an IFC4 or chosen-element export", () => {
    expect(() => exportTo("ifc", { model: m, project, timeStamp: TIME_STAMP, scope: { kind: "model" }, options: { include4d: true, schema: "IFC4" } })).toThrow(/IFC4X3_ADD2 export only/);
    expect(() => exportTo("ifc", { model: m, project, timeStamp: TIME_STAMP, scope: { kind: "elements", ids: [asElementId("duct-1")] }, options: { include4d: true } })).toThrow(/whole-model/);
  });
});

test("durations and date times", () => {
  expect([isoDays(0), isoDays(12), isoDays(-10)]).toEqual(["P0D", "P12D", "-P10D"]);
  expect(ifcDateTime("2026-12-28T09:15:30.123Z")).toBe("2026-12-28T09:15:30Z");
  expect(ifcDateTime("2026-12-28")).toBe("2026-12-28T00:00:00");
});
