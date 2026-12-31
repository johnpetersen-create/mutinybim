/**
 * @jest-environment node
 *
 * #2291 in the kit: `schedule.setInstallStatus` records steps through the
 * edit spine, `schedule.installStatus` reads them back, `schedule.progress`
 * reads the plan against them on a day (whole model only), and
 * `schedule.progressBlock` places the same table live. Bad options, unknown
 * keys, empty lists and area-only slices are refused in words.
 */
import { DEFAULT_SETTINGS, gatedRecordFeatures, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { wallRecord } from "../../bim-kernel/__tests__/q7-fixtures";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, cost, defineScript, documents, kitDeclarations, runScript, schedule, searchReference, sliceModel, units, type ChecklistTemplate, type EarnedValueReport, type InstallProgress, type InstallStatusFilter, type InstallStatusRead, type SetInstallStatusFromChecklistResult, type ViewInstallStatusFilter } from "../src";

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

function baseModel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  // A record of a kind the narrow reads leave out, so their slice is incomplete.
  const type = { id: "T1", version: 1, authoredRev: {}, kind: "element_type", name: "Partition", forKinds: ["wall"] } as unknown as BimElement;
  return { modelId: "install-status-kit", revision: 1 as Revision, elements: { L1: level, T1: type }, connections: [], settings: DEFAULT_SETTINGS };
}

type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];
const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

function walls(ctx: Ctx) {
  const wall = (x: number) => building.wall(ctx, { level: "L1", from: at(x, 0), to: at(x, 4000), thickness: units.mm(150), height: units.m(3) });
  const east = [wall(0), wall(3000), wall(6000)];
  const west = [wall(9000)];
  const a = schedule.addStage(ctx, { id: "st-east", name: "East", plannedStart: "2027-01-04", plannedFinish: "2027-01-29", percentComplete: 20, elementIds: east });
  const b = schedule.addStage(ctx, { id: "st-west", name: "West", plannedStart: "2027-02-01", plannedFinish: "2027-02-26", elementIds: west });
  return { east, west, a, b };
}

async function run(body: (ctx: Ctx) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }, areaOnly = false) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  const slice = sliceModel(baseModel(), reads, [], FEATURES);
  return runScript(script, { slice: areaOnly ? { ...slice, areaOnly: true } : slice, values: {}, scriptHash: "sha256:install-status-kit" });
}

describe("installed status in the kit (#2291)", () => {
  it("records, reads back and reads progress on a day, counted by hand", async () => {
    let p: InstallProgress | undefined;
    let back: InstallStatusRead | undefined;
    let early: InstallStatusRead | undefined;
    const out = await run((ctx) => {
      const { east } = walls(ctx);
      schedule.setInstallStatus(ctx, [east[0]!, east[1]!, east[1]!], { status: "installed", on: "2027-01-10", by: "Framing crew" });
      schedule.setInstallStatus(ctx, [east[0]!], { status: "inspected", on: "2027-01-20" });
      p = schedule.progress(ctx, { on: "2027-01-31" });
      back = schedule.installStatus(ctx, [east[0]!, "gone-1"]);
      early = schedule.installStatus(ctx, [east[0]!], { on: "2027-01-15" });
    });
    const east = p!.stages.find((s) => s.stageId === "st-east")!;
    expect(east).toMatchObject({ plannedState: "complete", elementCount: 3, installed: 2, inspected: 1, percentByCount: 66.7, percentByQuantity: 66.7, recordedPercent: 20 });
    expect(east.disagreement).toEqual({ recorded: 20, counted: 66.7, difference: 46.7 });
    expect(east.late).toHaveLength(1);
    expect(p!.stages.find((s) => s.stageId === "st-west")).toMatchObject({ plannedState: "not-started", late: [] });
    expect(back!.rows[0]).toMatchObject({ status: "inspected", installed: { on: "2027-01-10", by: "Framing crew" }, inspected: { on: "2027-01-20" } });
    expect(back!.missing).toEqual(["gone-1"]);
    expect(early!.rows[0]?.status).toBe("installed");
    if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
    // The repeated id is sent once; the inspection is its own step.
    const sent = JSON.stringify(out.batches).match(/"set_install_status"/g) ?? [];
    expect(sent).toHaveLength(2);
  });

  it("rolls back all 500 earlier edits when a caught second batch fails", async () => {
    const ids = Array.from({ length: 500 }, (_, i) => "wall-" + i);
    const base = baseModel();
    const elements = Object.fromEntries(ids.map((id, i) => [id, wallRecord(id, { x: i * 1000, y: 0 }, { x: i * 1000, y: 4000 })]));
    const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      expect(() => schedule.setInstallStatus(ctx, [...ids, "missing"], { status: "installed", on: "2027-01-10" })).toThrow(/missing/);
      expect(schedule.installStatus(ctx, ids).rows.filter(row => row.status !== "not_started")).toEqual([]);
      schedule.setInstallStatus(ctx, ["wall-0"], { status: "installed", on: "2027-01-11" });
    } });
    const slice = sliceModel({ ...base, elements: { ...base.elements, ...elements } }, { all: true }, [], FEATURES);
    const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:install-rollback" });
    if (out.kind !== "edits") throw new Error("expected the later successful edit");
    expect(JSON.stringify(out.batches)).not.toContain("2027-01-10");
    expect(JSON.stringify(out.batches)).toContain("2027-01-11");
  });

  it("places a live block that stores only the day and the stages", async () => {
    let block: ReturnType<typeof schedule.progressBlock> | undefined;
    await run((ctx) => {
      walls(ctx);
      block = schedule.progressBlock({ on: "2027-01-31", stages: ["st-east"] });
    });
    expect(block).toEqual({ template: "kernel.install_progress", options: { on: "2027-01-31", stages: "st-east" } });
    expect(schedule.progressBlock({ on: "2027-01-31", stages: [] }).options).toEqual({ on: "2027-01-31", stages: "" });
  });

  it("refuses bad input in words", async () => {
    await expect(run((ctx) => { const { east } = walls(ctx); schedule.setInstallStatus(ctx, east, { status: "installed", day: "2027-01-10" } as never); })).rejects.toThrow(/schedule\.setInstallStatus option "day"/);
    await expect(run((ctx) => { walls(ctx); schedule.setInstallStatus(ctx, [], { status: "installed", on: "2027-01-10" }); })).rejects.toThrow(/list of elements is empty/);
    await expect(run((ctx) => { const { east } = walls(ctx); schedule.setInstallStatus(ctx, east, { status: "fitted" as never, on: "2027-01-10" }); })).rejects.toThrow(/status is not_started, installed, inspected/);
    await expect(run((ctx) => { const { east } = walls(ctx); schedule.setInstallStatus(ctx, east, { status: "installed" }); })).rejects.toThrow(/needs the day/);
    await expect(run((ctx) => {
      const { east } = walls(ctx);
      schedule.setInstallStatus(ctx, [east[0]!], { status: "installed", on: "2027-01-10" });
      schedule.setInstallStatus(ctx, [east[0]!], { status: "installed", on: "2027-01-11" });
    })).rejects.toThrow(/already recorded installed on 2027-01-10\. Pass replace: true/);
    await expect(run((ctx) => { walls(ctx); schedule.progress(ctx, { on: "next week" }); })).rejects.toThrow(/never reads the clock/);
    await expect(run((ctx) => { walls(ctx); schedule.progress(ctx, { on: "2027-01-31", stages: ["st-nope"] }); })).rejects.toThrow(/There is no construction stage st-nope/);
    await expect(run((ctx) => { walls(ctx); schedule.progress(ctx, { on: "2027-01-31", stage: ["st-east"] } as never); })).rejects.toThrow(/option "stage".*did you mean "stages"/);
    expect(() => schedule.progressBlock({ on: "2027-01-31", disagreeOver: 200 })).toThrow(/disagreeOver is percentage points from 0 to 100/);
  });

  it("needs the whole model: refuses an incomplete or area-only slice", async () => {
    await expect(run((ctx) => { schedule.progress(ctx, { on: "2027-01-31" }); }, { levels: true, kinds: ["wall", "construction_stage"] })).rejects.toThrow(/counts every element of every stage: set reads: \{ all: true \}/);
    await expect(run((ctx) => { schedule.progress(ctx, { on: "2027-01-31" }); }, { all: true }, true)).rejects.toThrow(/needs the whole model\. Run without a level or zone filter/);
  });

  it("is in the reference and the declarations", () => {
    const decl = kitDeclarations();
    expect(decl).toContain("setInstallStatus(ctx: ScriptContext, elementIds: readonly string[], spec: SetInstallStatusSpec): void");
    expect(decl).toContain("progress(ctx: ScriptContext, options: ScheduleProgressOptions): InstallProgress");
    expect(decl).toContain("export interface StageInstallProgress");
    expect(searchReference("installed progress against plan late").map((h) => h.name)).toEqual(expect.arrayContaining(["schedule.progress"]));
  });

  it("reads the installed-status filter the editor colours by, and places its key live", async () => {
    let f: InstallStatusFilter | undefined;
    let mine: string[] = [];
    await run((ctx) => {
      const { east, west } = walls(ctx);
      mine = [...east, ...west];
      schedule.setInstallStatus(ctx, [east[0]!], { status: "installed", on: "2027-01-10" });
      schedule.setInstallStatus(ctx, [east[0]!], { status: "inspected", on: "2027-01-20" });
      schedule.setInstallStatus(ctx, [east[1]!], { status: "installed", on: "2027-02-05" });
      f = schedule.installStatusFilter(ctx, { on: "2027-01-31" });
    });
    const byClass = Object.fromEntries(f!.groups.map((g) => [g.status, g.elementIds.length]));
    // East is due done: one inspected, one installed only after the day (late), one with nothing (late). West hasn't started.
    expect(byClass).toEqual({ inspected: 1, installed: 0, late: 2, not_started: 1, unreadable: 0 });
    expect(f!.classed).toBe(mine.length);
    expect(schedule.installStatusKeyBlock({ on: "2027-01-31" })).toEqual({ template: "kernel.install_status_key", options: { on: "2027-01-31" } });
    await expect(run((ctx) => { walls(ctx); schedule.installStatusFilter(ctx, { on: "today" }); })).rejects.toThrow(/never reads the clock/);
    await expect(run((ctx) => { walls(ctx); schedule.installStatusFilter(ctx, { on: "2027-01-31", day: "x" } as never); })).rejects.toThrow(/schedule\.installStatusFilter option "day"/);
    await expect(run((ctx) => { schedule.installStatusFilter(ctx, { on: "2027-01-31" }); }, { levels: true, kinds: ["wall", "construction_stage"] })).rejects.toThrow(/classes every staged element: set reads: \{ all: true \}/);
    expect(() => schedule.installStatusKeyBlock({ on: "soon" })).toThrow(/YYYY-MM-DD/);
    expect(kitDeclarations()).toContain("installStatusFilter(ctx: ScriptContext, options: { on: string }): InstallStatusFilter");
    expect(searchReference("colour by installed status").map((h) => h.name)).toEqual(expect.arrayContaining(["schedule.installStatusFilter"]));
  });

  it("saves and reads back a view's installStatusFilter via documents.setView and documents.viewSettings", async () => {
    let saved: ViewInstallStatusFilter | null | undefined;
    let cleared: ViewInstallStatusFilter | null | undefined;
    const out = await run((ctx) => {
      walls(ctx);
      const plan = documents.planView(ctx, { level: "L1", name: "Status Plan", scale: 100 });
      documents.setView(ctx, plan, {
        installStatusFilter: { on: "2027-01-31", display: { not_started: "hide", installed: "halftone" }, other: "halftone", hatch: true },
      });
      saved = documents.viewSettings(ctx, plan).installStatusFilter;
      documents.setView(ctx, plan, { installStatusFilter: null });
      cleared = documents.viewSettings(ctx, plan).installStatusFilter;
    });
    expect(saved).toEqual({ on: "2027-01-31", display: { not_started: "hide", installed: "halftone" }, other: "halftone", hatch: true });
    expect(cleared).toBeNull();
    if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
    await expect(run((ctx) => {
      const plan = documents.planView(ctx, { level: "L1", name: "Bad Status Plan", scale: 100 });
      documents.setView(ctx, plan, { installStatusFilter: { on: "bad-date" } });
    })).rejects.toThrow(/YYYY-MM-DD/);
  });

  it("computes earned value (BAC, PV, EV, SV, SPI) with cost.earnedValue without storing money in the model", async () => {
    let report: EarnedValueReport | undefined;
    const out = await run((ctx) => {
      const { east, a, b } = walls(ctx);
      schedule.setInstallStatus(ctx, [east[0]!], { status: "installed", on: "2027-01-10", by: "Crew A" });
      schedule.setInstallStatus(ctx, [east[0]!], { status: "inspected", on: "2027-01-12", by: "Inspector" });
      const table = [
        "class,measure,per,rate,description",
        "arch.wall,qto.length,m,250.00,Wall ($250/m)",
      ].join("\n");
      const imported = cost.sourceFromTable(ctx, table, {
        id: "gc-kit-ev",
        party: { kind: "gc", id: "gc-1", label: "GC" },
        basis: "estimate",
        currency: "USD",
        effectiveDate: "2027-01-01",
        visibility: { kind: "party_only" },
        target: { selector: "classId" },
        columns: { code: "class", measure: "measure", per: "per", rate: "rate", description: "description" },
      });
      report = cost.earnedValue(ctx, imported.source.id, "gc-1", { on: "2027-01-31", stages: [a, b], sources: [imported.source] });
    });
    expect(report).toBeDefined();
    const stEast = report!.stages.find((s) => s.stageId === "st-east")!;
    // 3 walls × 4 m = 12 m × $250 = $3000 BAC; 1 wall (4 m) installed = $1000 EV; due done = $3000 PV -> SV = -$2000, SPI = 0.333.
    expect(stEast.bac).toEqual({ minor: 300000, currency: "USD" });
    expect(stEast.pv).toEqual({ minor: 300000, currency: "USD" });
    expect(stEast.ev).toEqual({ minor: 100000, currency: "USD" });
    expect(stEast.sv).toEqual({ minor: -200000, currency: "USD" });
    expect(stEast.spi).toBe(0.333);
    expect(stEast.coverage.status).toBe("complete");
    if (out.kind === "edits") expect(JSON.stringify(out.batches)).not.toContain("gc-kit-ev");
    expect(kitDeclarations()).toContain("earnedValue(ctx: ScriptContext, sourceId: string, reader: ReaderParty, options: EarnedValueOptions): EarnedValueReport");
    expect(searchReference("earned value from installed quantity").map((h) => h.name)).toEqual(expect.arrayContaining(["cost.earnedValue"]));
    await expect(run((ctx) => {
      cost.earnedValue(ctx, "gc-kit-ev", "gc-1", { on: "2027-01-31" });
    }, { levels: true, kinds: ["wall", "construction_stage"] })).rejects.toThrow(/reads: \{ all: true \}/);
  });

  it("advances only fully-passed elements with schedule.setInstallStatusFromChecklist, supports dryRun and targetStatus, and reads back through progress", async () => {
    const template: ChecklistTemplate = {
      name: "East wall QC",
      filter: { classes: ["arch.wall"], stages: ["East"] },
      items: ["Plumb", "Fastened", "Tagged"],
    };

    // 1. Dry-run audit emits zero set_install_status commands after initial setup.
    let dryReport: SetInstallStatusFromChecklistResult | undefined;
    let liveReport: SetInstallStatusFromChecklistResult | undefined;
    let installRead: InstallStatusRead | undefined;
    let progressAfter: InstallProgress | undefined;
    const out = await run((ctx) => {
      const { east } = walls(ctx);
      schedule.setInstallStatus(ctx, [east[0]!, east[1]!], { status: "installed", on: "2027-01-10", by: "Framing crew" });
      const list = documents.checklist(ctx, template);

      const results = [
        // east[0]: all 3 checks pass -> eligible for inspected
        { elementId: east[0]!, checkId: "check_1", outcome: "pass" as const },
        { elementId: east[0]!, checkId: "check_2", outcome: "pass" as const },
        { elementId: east[0]!, checkId: "check_3", outcome: "pass" as const },
        // east[1]: fails check_2 -> blocked
        { elementId: east[1]!, checkId: "check_1", outcome: "pass" as const },
        { elementId: east[1]!, checkId: "check_2", outcome: "fail" as const },
        { elementId: east[1]!, checkId: "check_3", outcome: "pass" as const },
        // east[2]: missing checks (and not installed) -> blocked
      ];

      dryReport = schedule.setInstallStatusFromChecklist(ctx, {
        checklist: list,
        results,
        on: "2027-01-15",
        by: "QC walk",
        note: "Pre-cover audit",
        dryRun: true,
      });
      // Dry run must NOT have changed east[0]'s status.
      expect(schedule.installStatus(ctx, [east[0]!]).rows[0]?.status).toBe("installed");

      // Now run in edit mode: only east[0] advances to inspected.
      liveReport = schedule.setInstallStatusFromChecklist(ctx, {
        checklist: list,
        results,
        on: "2027-01-15",
        by: "QC walk",
        note: "Pre-cover audit",
      });

      // Running a second time on the same day puts east[0] into alreadyAtStatus and emits 0 commands.
      const secondPass = schedule.setInstallStatusFromChecklist(ctx, {
        checklist: template,
        results,
        on: "2027-01-15",
        by: "QC walk",
      });
      expect(secondPass.updated).toEqual([]);
      expect(secondPass.alreadyAtStatus.map((a) => a.elementId)).toEqual([east[0]!]);
      expect(secondPass.emittedCommands).toBe(0);

      // targetStatus: "installed" advances east[2] when all checks pass.
      const installChecklist = schedule.setInstallStatusFromChecklist(ctx, {
        checklist: template,
        results: [
          { elementId: east[2]!, checkId: "check_1", outcome: "pass" },
          { elementId: east[2]!, checkId: "check_2", outcome: "pass" },
          { elementId: east[2]!, checkId: "check_3", outcome: "pass" },
        ],
        on: "2027-01-16",
        by: "Crew lead",
        targetStatus: "installed",
      });
      expect(installChecklist.updated.map((u) => u.elementId)).toEqual([east[2]!]);
      expect(installChecklist.emittedCommands).toBe(1);

      installRead = schedule.installStatus(ctx, east);
      progressAfter = schedule.progress(ctx, { on: "2027-01-31", stages: ["st-east"] });
    });

    expect(dryReport!.dryRun).toBe(true);
    expect(dryReport!.emittedCommands).toBe(0);
    expect(dryReport!.updated).toHaveLength(1);
    expect(dryReport!.blocked).toHaveLength(2);

    expect(liveReport!.dryRun).toBe(false);
    expect(liveReport!.emittedCommands).toBe(1);
    expect(liveReport!.updated).toHaveLength(1);
    expect(liveReport!.updated[0]?.note).toBe("East wall QC (3/3 passed) — Pre-cover audit");
    expect(liveReport!.blocked.find((b) => b.failedChecks.includes("check_2"))).toBeDefined();

    // Verify readback via schedule.installStatus and schedule.progress.
    expect(installRead!.rows[0]).toMatchObject({
      status: "inspected",
      inspected: { on: "2027-01-15", by: "QC walk", note: "East wall QC (3/3 passed) — Pre-cover audit" },
    });
    expect(installRead!.rows[1]?.status).toBe("installed");
    expect(installRead!.rows[2]).toMatchObject({
      status: "installed",
      installed: { on: "2027-01-16", by: "Crew lead", note: "East wall QC (3/3 passed)" },
    });
    expect(progressAfter!.stages[0]).toMatchObject({ elementCount: 3, installed: 3, inspected: 1, late: [] });

    if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
    // 1 initial installed + 1 inspected from checklist + 1 installed from checklist = 3 set_install_status commands (0 from dryRun & 0 from secondPass).
    const sent = JSON.stringify(out.batches).match(/"set_install_status"/g) ?? [];
    expect(sent).toHaveLength(3);
  });

  it("refuses unknown options, bad dates, invalid targetStatus, and partial slices for template input on setInstallStatusFromChecklist", async () => {
    const template: ChecklistTemplate = {
      name: "Wall QC",
      filter: { classes: ["arch.wall"] },
      items: ["Plumb"],
    };
    await expect(run((ctx) => {
      schedule.setInstallStatusFromChecklist(ctx, { checklist: template, results: [], on: "2027-01-15", badOpt: 1 } as never);
    })).rejects.toThrow(/badOpt/);
    await expect(run((ctx) => {
      schedule.setInstallStatusFromChecklist(ctx, { checklist: template, results: [{ elementId: "w-1", checkId: "check_1", outcome: "pass", extraKey: 1 } as never], on: "2027-01-15" });
    })).rejects.toThrow(/extraKey/);
    await expect(run((ctx) => {
      schedule.setInstallStatusFromChecklist(ctx, { checklist: template, results: [], on: "2027-02-30" });
    })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(run((ctx) => {
      schedule.setInstallStatusFromChecklist(ctx, { checklist: template, results: [], on: "2027-01-15", targetStatus: "not_started" as never });
    })).rejects.toThrow(/inspected or installed/);
    await expect(run((ctx) => {
      schedule.setInstallStatusFromChecklist(ctx, { checklist: template, results: [], on: "2027-01-15" });
    }, { levels: true, kinds: ["wall"] })).rejects.toThrow(/reads: \{ all: true \}/);

    expect(kitDeclarations()).toContain("setInstallStatusFromChecklist(ctx: ScriptContext, spec: SetInstallStatusFromChecklistSpec): SetInstallStatusFromChecklistResult");
    expect(searchReference("set install status from checklist").map((h) => h.name)).toEqual(expect.arrayContaining(["schedule.setInstallStatusFromChecklist"]));
  });
});
