/**
 * @jest-environment node
 *
 * #2291: installed status per element and progress against the 4D plan. A
 * status write goes through the edit spine (`set_install_status`), keeps each
 * step's own day, refuses to overwrite a step already recorded unless told to
 * replace it, and is refused while any peer doesn't read it. The progress
 * read compares the plan on a day with what was recorded by then, by count
 * and by measured quantity, beside the stage's hand-entered percent.
 */
import {
  asElementId,
  canonicalJson,
  executeCommand,
  INSTALL_STATUS_FEATURE,
  installProgress,
  installProgressOptionsProblem,
  planCommit,
  plannedProgressAt,
  readInstallRecord,
  threeWayMerge,
  withUpgradePolicy,
  type BimElement,
  type ElementId,
  type ModelState,
  type Wall,
} from "../src";
import { INSTALL_PROGRESS_SHEET_ID, calcSheetTemplate, evaluateCalcSheet, installProgressInputFromOptions, installProgressSheetOptions, installProgressSheetSpec } from "../src/calc-sheets";
import { calcBlockInputSchema } from "../src/blocks/schema";
import { commit, threeOffices, tryCommit } from "./q7-fixtures";

/** Stage A (W-11..W-13 and door D-12) runs 2027-01-04 to 2027-01-29, 20% recorded; stage B (W-14, W-15) runs through February. */
function planned(): ModelState {
  let m = threeOffices();
  m = commit(m, { type: "add_construction_stage", stageId: "st-a", name: "Stage A", plannedStart: "2027-01-04", plannedFinish: "2027-01-29", percentComplete: 20 });
  m = commit(m, { type: "add_construction_stage", stageId: "st-b", name: "Stage B", plannedStart: "2027-02-01", plannedFinish: "2027-02-26" });
  m = commit(m, { type: "add_construction_stage", stageId: "st-c", name: "Stage C, undated" });
  m = commit(m, { type: "set_construction_stage", elementIds: ["W-11", "W-12", "W-13", "D-12"], stageId: "st-a" });
  m = commit(m, { type: "set_construction_stage", elementIds: ["W-14", "W-15"], stageId: "st-b" });
  return m;
}

const status = (m: ModelState, id: string) => (m.elements[id] as Wall).installStatus;
const set = (elementIds: string[], rest: Record<string, unknown>) => ({ type: "set_install_status", elementIds, ...rest });
const refusal = (m: ModelState, command: unknown, policy?: (f: string) => boolean): string => {
  const r = tryCommit(m, command, policy);
  if (r.ok) throw new Error("expected a refusal");
  return r.message;
};

describe("#2291 set_install_status", () => {
  it("records installed then inspected, each with its own day, and changes no design value", () => {
    const before = planned();
    const a = tryCommit(before, set(["W-11", "W-12"], { status: "installed", on: "2027-01-10", by: "Crew A" }));
    if (!a.ok) throw new Error(a.message);
    expect(status(a.model, "W-11")).toEqual({ installed: { on: "2027-01-10", by: "Crew A" } });
    expect(a.changeset.elements.map((e) => e.id).sort()).toEqual(["W-11", "W-12"]);
    const said = withUpgradePolicy(() => true, () => executeCommand(before, set(["W-11", "W-12"], { status: "installed", on: "2027-01-10" }) as never));
    expect(said.ok && said.summary?.join(" ")).toMatch(/2 elements recorded installed on 2027-01-10/);
    const b = commit(a.model, set(["W-11"], { status: "inspected", on: "2027-01-12", by: "Inspector" }));
    // The inspection never erases the install.
    expect(status(b, "W-11")).toEqual({ installed: { on: "2027-01-10", by: "Crew A" }, inspected: { on: "2027-01-12", by: "Inspector" } });
    const { installStatus: _s, version: _v, authoredRev: _r, ...rest } = b.elements["W-11"] as Wall & { installStatus?: unknown };
    const { version: _v0, authoredRev: _r0, ...restBefore } = before.elements["W-11"] as Wall;
    expect(canonicalJson(rest)).toBe(canonicalJson(restBefore));
  });

  it("reads additive metadata and preserves it on inspection and correction", () => {
    const m = planned();
    const record = { installed: { on: "2027-01-10", evidence: ["photo-a"] }, crewLog: { number: 42 } };
    const newer = { ...m, elements: { ...m.elements, "W-11": { ...m.elements["W-11"]!, installStatus: record } as BimElement } };
    expect(readInstallRecord(newer.elements["W-11"]!)).toEqual({ record });
    const report = installProgress(newer.elements, "2027-01-31", { stageIds: ["st-a"] });
    expect(report.totals.installed).toBe(1);
    expect(report.problems).toEqual([]);
    const inspected = commit(newer, set(["W-11"], { status: "inspected", on: "2027-01-12" }));
    const corrected = commit(inspected, set(["W-11"], { status: "installed", on: "2027-01-11", replace: true }));
    expect(status(corrected, "W-11")).toEqual({ ...record, installed: { ...record.installed, on: "2027-01-11" }, inspected: { on: "2027-01-12" } });
  });

  it("an undo that clears status conflicts with an older session trying to reinstate it", () => {
    const saved = tryCommit(planned(), set(["W-11"], { status: "installed", on: "2027-01-10" }));
    if (!saved.ok) throw new Error(saved.message);
    const undone = withUpgradePolicy(() => true, () => planCommit(saved.model, [], {
      actor: saved.changeset.actor, baseRevision: saved.model.revision, idempotencyKey: "undo-status",
      command: { type: "undo", revision: saved.changeset.revision },
    }, undefined, [saved.changeset]));
    if (!undone.ok) throw new Error(undone.error.message);
    expect(undone.changeset.authored).toContainEqual({ elementId: "W-11", field: "installStatus", value: "" });
    const stale = withUpgradePolicy(() => true, () => planCommit(undone.model, [undone.changeset], {
      actor: { id: "other", name: "Other crew", kind: "human" }, baseRevision: saved.model.revision, idempotencyKey: "stale-install",
      command: { type: "set_install_status", elementIds: ["W-11"], status: "installed", on: "2027-01-11", replace: true },
    }));
    expect(stale).toMatchObject({ ok: false, error: { code: "conflict" } });
  });

  it("refuses a stale correction when another crew recorded an inspection", () => {
    const base = commit(planned(), set(["W-11"], { status: "installed", on: "2027-01-10" }));
    const checked = tryCommit(base, set(["W-11"], { status: "inspected", on: "2027-01-11" }));
    if (!checked.ok) throw new Error(checked.message);
    const result = withUpgradePolicy(() => true, () => planCommit(checked.model, [checked.changeset], {
      actor: { id: "crew-b", name: "Crew B", kind: "human" }, baseRevision: base.revision,
      command: { type: "set_install_status", elementIds: ["W-11"], status: "not_started", replace: true },
      idempotencyKey: "stale-clear",
    }, () => "2027-01-12T12:00:00Z"));
    expect(result).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(status(checked.model, "W-11")?.inspected?.on).toBe("2027-01-11");
  });

  it("matches 4D playback on start, finish, milestone and undated days", () => {
    const model = commit(planned(), { type: "add_construction_stage", stageId: "handoff", name: "Handoff", kind: "milestone", plannedStart: "2027-01-29" });
    for (const on of ["2027-01-03", "2027-01-04", "2027-01-28", "2027-01-29", "2027-02-26"]) {
      const playback = plannedProgressAt(model.elements, on);
      const stages = installProgress(model.elements, on).stages;
      for (const stage of playback.stages) expect(stages.find((s) => s.stageId === stage.id)).toMatchObject({
        plannedState: stage.state, plannedStart: stage.plannedStart, plannedFinish: stage.plannedFinish, elementCount: stage.elementIds.length,
      });
      expect(stages.filter((s) => s.plannedState === "undated").map((s) => s.stageId)).toEqual(playback.undatedStageIds);
    }
  });

  it("refuses to overwrite a step already recorded unless replace, and repeats are no-ops", () => {
    const m = commit(planned(), set(["W-11"], { status: "installed", on: "2027-01-10", by: "Crew A" }));
    expect(refusal(m, set(["W-11"], { status: "installed", on: "2027-01-11" }))).toMatch(/already recorded installed on 2027-01-10 by Crew A\. Pass replace: true/);
    expect(refusal(m, set(["W-11"], { status: "installed", on: "2027-01-10", by: "Crew B" }))).toMatch(/already recorded/);
    // A retry with the same day (by left out) writes nothing.
    const again = withUpgradePolicy(() => true, () => executeCommand(m, set(["W-11"], { status: "installed", on: "2027-01-10" }) as never));
    expect(again.ok && again.changedIds).toEqual([]);
    const replaced = commit(m, set(["W-11"], { status: "installed", on: "2027-01-11", by: "Crew B", replace: true }));
    expect(status(replaced, "W-11")).toEqual({ installed: { on: "2027-01-11", by: "Crew B" } });
  });

  it("refuses an inspection without an install, before it, or an install after the inspection", () => {
    const m = planned();
    expect(refusal(m, set(["W-11"], { status: "inspected", on: "2027-01-12" }))).toMatch(/isn't recorded installed/);
    const installed = commit(m, set(["W-11"], { status: "installed", on: "2027-01-10" }));
    expect(refusal(installed, set(["W-11"], { status: "inspected", on: "2027-01-09" }))).toMatch(/can't be dated before that/);
    // The same day is allowed: the boundary is inclusive.
    const inspected = commit(installed, set(["W-11"], { status: "inspected", on: "2027-01-10" }));
    expect(refusal(inspected, set(["W-11"], { status: "installed", on: "2027-01-11", replace: true }))).toMatch(/An install can't follow its inspection/);
  });

  it("going back to not started is a correction: refused without replace, clears with it", () => {
    const m = commit(commit(planned(), set(["W-11"], { status: "installed", on: "2027-01-10" })), set(["W-11"], { status: "inspected", on: "2027-01-12" }));
    expect(refusal(m, set(["W-11"], { status: "not_started" }))).toMatch(/recorded installed on 2027-01-10 and inspected on 2027-01-12\. Going back to not started erases that/);
    expect(refusal(m, set(["W-11"], { status: "not_started", on: "2027-01-13", replace: true }))).toMatch(/Not started has no day/);
    const cleared = commit(m, set(["W-11"], { status: "not_started", replace: true }));
    expect("installStatus" in cleared.elements["W-11"]!).toBe(false);
    // Nothing recorded: not started is a no-op, replace or not.
    const again = withUpgradePolicy(() => true, () => executeCommand(cleared, set(["W-11"], { status: "not_started" }) as never));
    expect(again.ok && again.changedIds).toEqual([]);
  });

  it("names a missing day, a bad day, a missing or unbuilt element, and refuses an empty list", () => {
    const m = planned();
    expect(refusal(m, set(["W-11"], { status: "installed" }))).toMatch(/needs the day/);
    expect(refusal(m, set(["W-11"], { status: "installed", on: "2027-02-30" }))).toMatch(/needs the day/);
    expect(refusal(m, set(["W-99"], { status: "installed", on: "2027-01-10" }))).toMatch(/There is no element W-99/);
    expect(refusal(m, set(["lvl-1"], { status: "installed", on: "2027-01-10" }))).toMatch(/isn't built/);
    expect(refusal(m, set([], { status: "installed", on: "2027-01-10" }))).toBeTruthy();
    expect(refusal(m, set(["W-11"], { status: "fitted", on: "2027-01-10" }))).toBeTruthy();
    expect(refusal(m, set(["W-11"], { status: "installed", on: "2027-01-10", colour: "red" }))).toBeTruthy();
  });

  it("is refused while a peer doesn't read installed status, so an older peer never receives the field", () => {
    const older = (f: string) => f !== INSTALL_STATUS_FEATURE;
    expect(refusal(planned(), set(["W-11"], { status: "installed", on: "2027-01-10" }), older)).toMatch(/Installed status can't be saved yet/);
  });

  it("an unreadable stored record is reported, never written over, and cleared only on purpose", () => {
    const m = planned();
    const bad = { ...m, elements: { ...m.elements, "W-12": { ...m.elements["W-12"]!, installStatus: { installed: { on: "soon" } } } as BimElement } };
    expect(readInstallRecord(bad.elements["W-12"]!)).toEqual({ problem: "its installed day is not a date" });
    expect(refusal(bad, set(["W-12"], { status: "installed", on: "2027-01-10" }))).toMatch(/installed day is not a date\. Clear it first/);
    const p = installProgress(bad.elements, "2027-01-31");
    expect(p.problems).toEqual([{ elementId: "W-12", message: "its installed day is not a date" }]);
    expect(p.stages.find((s) => s.stageId === "st-a")?.late).toContain("W-12");
    const cleared = commit(bad, set(["W-12"], { status: "not_started", replace: true }));
    expect("installStatus" in cleared.elements["W-12"]!).toBe(false);
  });
});

describe("#2291 installProgress", () => {
  function recorded(): ModelState {
    let m = planned();
    m = commit(m, set(["W-11", "W-12"], { status: "installed", on: "2027-01-10" }));
    m = commit(m, set(["W-11"], { status: "inspected", on: "2027-01-20" }));
    // Recorded after the day the tests read: not counted then.
    m = commit(m, set(["W-13"], { status: "installed", on: "2027-02-02" }));
    return m;
  }

  it("compares the plan on a day with what was recorded by then", () => {
    const p = installProgress(recorded().elements, "2027-01-31");
    const a = p.stages.find((s) => s.stageId === "st-a")!;
    expect(a).toMatchObject({ plannedState: "complete", plannedPercent: 100, elementCount: 4, installed: 2, inspected: 1, percentByCount: 50, recordedPercent: 20 });
    expect(a.late).toEqual(["D-12", "W-13"]);
    expect(a.recordedAfter).toEqual(["W-13"]);
    expect(a.disagreement).toEqual({ recorded: 20, counted: 50, difference: 30 });
    // Walls measure by length, the door by count: two measures, so no single percent by quantity.
    expect(a.percentByQuantity).toBeNull();
    expect(a.quantities.map((q) => q.key).sort()).toEqual(["qto.count", "qto.length"].sort());
    const b = p.stages.find((s) => s.stageId === "st-b")!;
    expect(b).toMatchObject({ plannedState: "not-started", plannedPercent: 0, installed: 0, late: [], recordedPercent: null, disagreement: null });
    expect(p.stages.find((s) => s.stageId === "st-c")).toMatchObject({ plannedState: "undated", plannedPercent: null, elementCount: 0, percentByCount: null });
    expect(p.totals).toEqual({ elements: 6, installed: 2, inspected: 1, late: 2, percentByCount: 33.3 });
  });

  it("counts a step on the day itself, and reads the stage's finish day as due done", () => {
    const p = installProgress(recorded().elements, "2027-01-29");
    const a = p.stages.find((s) => s.stageId === "st-a")!;
    expect(a.plannedState).toBe("complete");
    expect(installProgress(recorded().elements, "2027-01-28").stages.find((s) => s.stageId === "st-a")).toMatchObject({ plannedState: "in-progress", late: [] });
    const onTheDay = installProgress(recorded().elements, "2027-02-02").stages.find((s) => s.stageId === "st-a")!;
    expect(onTheDay.installed).toBe(3);
    expect(onTheDay.recordedAfter).toEqual([]);
    expect(installProgress(recorded().elements, "2027-01-09").stages.find((s) => s.stageId === "st-a")?.installed).toBe(0);
  });

  it("percent by quantity when the stage has one measure", () => {
    const m = commit(planned(), set(["W-14"], { status: "installed", on: "2027-02-10" }));
    const b = installProgress(m.elements, "2027-02-15").stages.find((s) => s.stageId === "st-b")!;
    expect(b.quantities).toHaveLength(1);
    expect(b.percentByQuantity).toBe(50);
    expect(b.plannedPercent).toBe(56); // 14 of 25 days
  });

  it("disagrees only when further apart than the threshold (the boundary agrees)", () => {
    const m = recorded();
    expect(installProgress(m.elements, "2027-01-31", { disagreeOver: 30 }).stages.find((s) => s.stageId === "st-a")?.disagreement).toBeNull();
    expect(installProgress(m.elements, "2027-01-31", { disagreeOver: 29.9 }).stages.find((s) => s.stageId === "st-a")?.disagreement?.difference).toBe(30);
  });

  it("applies the stage filter everywhere: omitted reads all, empty reads none, unknown is named", () => {
    let m = recorded();
    m = commit(m, { type: "set_construction_stage", elementIds: ["W-15"], stageId: null });
    m = commit(m, set(["W-15"], { status: "installed", on: "2027-01-05" }));
    const all = installProgress(m.elements, "2027-01-31");
    expect(all.unstaged).toEqual(["W-15"]);
    const none = installProgress(m.elements, "2027-01-31", { stageIds: [] });
    expect(none.stages).toEqual([]);
    expect(none.totals).toEqual({ elements: 0, installed: 0, inspected: 0, late: 0, percentByCount: null });
    expect(none.unstaged).toEqual([]);
    const onlyB = installProgress(m.elements, "2027-01-31", { stageIds: ["st-b"] });
    expect(onlyB.totals.installed).toBe(0);
    expect(onlyB.unstaged).toEqual([]);
    expect(installProgressOptionsProblem(m.elements, "2027-01-31", { stageIds: ["st-z"] })).toMatch(/There is no construction stage st-z/);
    expect(installProgressOptionsProblem(m.elements, "2027-01-31", { stageIds: ["st-a", 3] } as never)).toMatch(/stageIds is a list/);
    expect(installProgressOptionsProblem(m.elements, "31/01/2027")).toMatch(/is not a date/);
    expect(installProgressOptionsProblem(m.elements, "2027-01-31", { disagreeOver: -1 })).toMatch(/disagreeOver/);
    expect(installProgressOptionsProblem(m.elements, "2027-01-31", { stages: ["st-a"] } as never)).toMatch(/stages isn't an option/);
  });

  it("names an element recorded installed in a stage the model no longer has", () => {
    let m = commit(recorded(), set(["W-14"], { status: "installed", on: "2027-01-05" }));
    m = commit(m, { type: "delete_construction_stage", stageId: "st-b" });
    // Deleting the stage takes the element out of it, so it reads as in no stage.
    expect(installProgress(m.elements, "2027-01-31").unstaged).toEqual(["W-14"]);
  });

  it("merges two branches that set status on different elements, and conflicts on the same one", () => {
    const base = planned();
    const main = commit(base, set(["W-11"], { status: "installed", on: "2027-01-10" }));
    const branch = commit(base, set(["W-12"], { status: "installed", on: "2027-01-11" }));
    const at = (m: ModelState) => (id: ElementId) => m.elements[id] ?? null;
    const apart = threeWayMerge(at(base), at(main), at(branch), [asElementId("W-12")], [asElementId("W-11")]);
    expect(apart.conflicts).toEqual([]);
    expect((apart.writes.find((w) => w.elementId === "W-12")?.record as Wall | null)?.installStatus).toEqual({ installed: { on: "2027-01-11" } });

    const other = commit(base, set(["W-11"], { status: "installed", on: "2027-01-12" }));
    const clash = threeWayMerge(at(base), at(main), at(other), [asElementId("W-11")], [asElementId("W-11")]);
    expect(clash.conflicts).toHaveLength(1);
    expect(clash.conflicts[0]?.fields?.map((f) => f.path)).toContain("installStatus");
  });
});

describe("#2291 live progress block (kernel.install_progress)", () => {
  it("is a kernel template whose block options round-trip, empty stages reading none", () => {
    expect(calcSheetTemplate(INSTALL_PROGRESS_SHEET_ID)?.readsWholeModel).toBe(true);
    expect(installProgressInputFromOptions(installProgressSheetOptions({ on: "2027-01-31", stageIds: ["st-a", "st-b"], disagreeOver: 5 }))).toEqual({ on: "2027-01-31", stageIds: ["st-a", "st-b"], disagreeOver: 5 });
    const special = { on: "2027-01-31", stageIds: ["st-a,st-b", "[handoff]", " east "] };
    expect(installProgressInputFromOptions(installProgressSheetOptions(special))).toEqual(special);
    expect(installProgressInputFromOptions({ on: special.on, stages: "[1]" })).toHaveProperty("refused");
    expect(installProgressInputFromOptions({ on: "2027-01-31", stages: "" })).toEqual({ on: "2027-01-31", stageIds: [] });
    expect(installProgressInputFromOptions({ on: "2027-01-31" })).toEqual({ on: "2027-01-31" });
    expect(installProgressInputFromOptions({})).toMatchObject({ refused: expect.stringMatching(/names the day/) });
    expect(installProgressInputFromOptions({ on: "2027-01-31", rows: 3 })).toMatchObject({ refused: expect.stringMatching(/rows is not one of them/) });
  });

  it("round-trips long filters through the real block schema and refuses a lost chunk", () => {
    const input = { on: "2027-01-31", stageIds: Array.from({ length: 70 }, (_, i) => "construction-stage-" + i) };
    const options = installProgressSheetOptions(input);
    expect(calcBlockInputSchema.safeParse({ template: INSTALL_PROGRESS_SHEET_ID, options }).success).toBe(true);
    expect(installProgressInputFromOptions(options)).toEqual(input);
    const { s1: _lost, ...incomplete } = options;
    expect(installProgressInputFromOptions(incomplete)).toHaveProperty("refused");
    expect(installProgressInputFromOptions({ ...options, stages: "other" })).toHaveProperty("refused");
  });

  it("builds a sheet that evaluates, with the late elements and what it did not count", () => {
    let m = planned();
    m = commit(m, set(["W-11", "W-12"], { status: "installed", on: "2027-01-10" }));
    m = commit(m, set(["W-13"], { status: "installed", on: "2027-02-02" }));
    const spec = installProgressSheetSpec(m, { on: "2027-01-31" });
    if ("refused" in spec) throw new Error(spec.refused);
    const evaluation = evaluateCalcSheet(m, spec, { tables: { table: () => null }, limits: {} as never });
    expect("refused" in evaluation).toBe(false);
    const byStage = spec.sections?.find((s) => s.title === "By stage");
    expect(byStage?.rows[0]).toEqual(["Stage A", "2027-01-04 to 2027-01-29", "Due done", "100%", "4", "2", "0", "50%", "mixed measures", "20%", "NO, 30 pts apart"]);
    expect(spec.sections?.find((s) => s.title === "Late")?.rows).toEqual([["Stage A", "D-12"], ["Stage A", "W-13"]]);
    expect(JSON.stringify(spec.sections?.find((s) => s.title === "Not counted")?.rows)).toContain("W-13 recorded installed after 2027-01-31: not counted yet");
    expect(installProgressSheetSpec(m, { on: "2027-01-31", stageIds: ["nope"] })).toMatchObject({ refused: expect.stringMatching(/no construction stage nope/) });
  });
});
