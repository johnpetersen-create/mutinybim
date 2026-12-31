/**
 * @jest-environment node
 *
 * Water and sanitary sizing on the drawn 7492 (Sample Market)
 * model, and auto-sizing on edit. Before this, only gas sized: the project's
 * "auto" setting was stored and never applied, and water and drain pipe had
 * no sizing at all (no `plumbing.size_system`, nothing for auto to apply).
 *
 * Golden numbers: the issued P1 sheet: 43.25 WSFU on ASHRAE Curve A
 * reads 48 gpm at the service; the pressure report leaves 50 − 4.5 − 0.28 −
 * 9.8 (fixed) − 25 (critical fixture) − static = the pressure for friction;
 * the sanitary main runs 20 → 26 → 59 → 88 DFU to the outfall.
 */
import { PackSet, activePackSet, contribute, definePack, withPackSet } from "@permitzip/bim-kernel/packs";
import { DEFAULT_SETTINGS, PIPE_RUN_CHECK_POINT, executeCommand, planCommit, slopeInPerFt, type BimElement, type Command, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { PLUMBING_SETTINGS_NAME, flowTestSupplyPsi, hunterStyleGpm, waterReportOf } from "../src";
import { sampleMarketLoadPointCommand, sampleMarket } from "../../bim-kernel/__tests__/fixtures/sample-market";
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { hunterChart, isAutoSizeExempt, planAutoSize, plumbingAdoptionFrom, systemsTouched, type PipeSystemSizing } from "../src";

const registry = builtinCalcRegistry();

function commit(head: ModelState, command: Command): ModelState {
  const d = planCommit(head, [], { idempotencyKey: `k-${head.revision}-${command.type}`, baseRevision: head.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command }, () => "2026-10-24T12:00:00.000Z", []);
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d.model;
}

function sampleMarketModel(sizingMode: "check" | "auto" = "check"): ModelState {
  let m: ModelState = { modelId: "7492", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const build = sampleMarket();
  for (const c of build.setup) m = commit(m, c);
  m = commit(m, sampleMarketLoadPointCommand(build.points));
  m = commit(m, { type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode, buildingType: "restaurant" } });
  // The sheet's pressure report: 50 psi design minimum; meter 4.5 + tap 0.28 + RPZ 9.8 fixed; 25 psi at the critical fixture.
  m = commit(m, { type: "set_system_design", systemId: "sys-cw", design: { pipe: { supplyPressurePsi: 50, fixedLossesPsi: 14.58, minFixturePressurePsi: 25 } } });
  return m;
}

function size(model: ModelState, systemId: string): PipeSystemSizing {
  const r = registry.run({ calc: "plumbing.size_system", inputs: { system_id: systemId }, model, state: "VA" });
  if (!r.ok) throw new Error(r.reason);
  return r.run.detail as PipeSystemSizing;
}
const proposed = (s: PipeSystemSizing, id: string) => s.proposals.find((p) => p.segmentId === id)?.proposed;
const nominal = (m: ModelState, id: string) => {
  const el = m.elements[id] as RunSegment;
  return el.size.shape === "pipe" ? Math.round((el.size.nominalMm / 25.4) * 1000) / 1000 : null;
};

describe("domestic water sizing (plumbing.size_system)", () => {
  const model = sampleMarketModel();
  const cw = size(model, "sys-cw");

  it("reads the restaurant's 43.25 WSFU on ASHRAE Curve A as the sheet's 48 gpm, not the old fit's 23.4", () => {
    expect(cw.curve?.id).toBe("ashrae_a");
    expect(cw.designPoint).toEqual({ wsfu: 43.25, gpm: 48 });
    expect(Math.round(hunterStyleGpm(43.25) * 10) / 10).toBe(23.4);
  });

  it("allows friction from the pressure left after fixed losses, static head and the critical fixture, over the developed length", () => {
    // 50 − 14.58 − 25 − static (9 ft pipe above the service end, which is level with it: 0) = 10.42 psi.
    expect(cw.availablePsi).toBe(10.42);
    expect(cw.developedLengthFt).toBeGreaterThan(90);
    expect(cw.allowablePsiPer100Ft).toBeCloseTo((10.42 / (cw.developedLengthFt! * 1.3)) * 100, 2);
  });

  it("keeps the 2\" service at 48 gpm, raises the water closet branches to 3/4\", and holds every fixture supply at 1/2\" or more", () => {
    expect(proposed(cw, "cw-s1")).toBe("2");
    expect(["cw-P01-1-s1", "cw-P01-2-s1", "cw-P01A-1-s1", "cw-P01A-2-s1"].map((id) => proposed(cw, id))).toEqual(["3/4", "3/4", "3/4", "3/4"]);
    expect(proposed(cw, "cw-K02-1-s1")).toBe("1/2");
    expect(cw.proposals.find((p) => p.segmentId === "cw-K02-1-s1")?.governs).toMatch(/604\.5/);
    expect(cw.proposals.every((p) => p.proposedIn >= 0.5)).toBe(true);
    expect(cw.findings.filter((f) => f.code === "undersized_pipe").map((f) => f.elementId)).toEqual(expect.arrayContaining(["cw-P01-1-s1", "cw-P01A-2-s1"]));
    expect(cw.sizingMode).toBe("check");
  });

  it("caps a branch at what its fixtures can draw: a hand sink's branch carries 2 gpm, not Curve A's 22", () => {
    const sink = cw.proposals.find((p) => p.segmentId === "cw-K01-1-s1");
    expect(sink?.carries).toMatch(/^1\.5 WSFU, 2 gpm \(all its fixtures at once\)$/);
  });

  it("sizes hot water on velocity alone, and says so, when the system has no supply pressure", () => {
    const hw = size(model, "sys-hw");
    expect(hw.maxVelocityFps).toBe(5);
    expect(hw.allowablePsiPer100Ft).toBeNull();
    expect(hw.findings.find((f) => f.code === "no_supply_pressure")?.elementId).toBe("sys-hw");
    expect(proposed(hw, "hw-s2")).toBe("1-1/2");
  });

  it("refuses to size without a demand curve rather than falling back to the old fit", () => {
    const m = commit(model, { type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check" } });
    const s = size(m, "sys-cw");
    expect(s.proposals).toEqual([]);
    expect(s.findings[0]).toMatchObject({ code: "no_demand_curve", severity: "error" });
  });
});

describe("the pressure report (plumbing.pipe_system) checks velocity on the flow the sizer sizes on", () => {
  // The system names ASHRAE Curve A, so the report and the sizer read the same curve; what is left is the branch ceiling.
  const model = commit(sampleMarketModel(), { type: "set_system_design", systemId: "sys-cw", design: { pipe: { supplyPressurePsi: 50, fixedLossesPsi: 14.58, minFixturePressurePsi: 25, demandCurve: "ashrae_a" } } });
  const sizing = size(model, "sys-cw");
  const report = waterReportOf(model.elements, "sys-cw");

  it("worked example: the hand sink's 1.5 WSFU branch carries the ~2 gpm its fixture can draw, not Curve A's building-level reading, and its velocity is Q / A", () => {
    const proposal = sizing.proposals.find((p) => p.segmentId === "cw-K01-1-s1");
    expect(proposal?.carries).toBe("1.5 WSFU, 2 gpm (all its fixtures at once)");
    const seg = report?.segments.find((s) => s.elementId === "cw-K01-1-s1");
    expect(seg?.fixtureUnits).toBe(1.5);
    // A hand sink has no Table 604.3 row by that name, so its own 1.5 units go on the Hunter-style fit
    // the code cites: Q = 1.47 x 1.5^0.735 = 1.98 gpm (the sizer prints it to 0.1 gpm: "2 gpm").
    const q = 1.47 * 1.5 ** 0.735;
    expect(q).toBeCloseTo(1.98, 2);
    expect(seg?.gpm).toBeCloseTo(q, 3);
    // V = Q / (448.831 gpm per cfs x A), A from the pipe's bore.
    const areaFt2 = (Math.PI * ((seg?.idIn ?? 0) / 12) ** 2) / 4;
    expect(seg?.velocityFps).toBeCloseTo(q / 448.831 / areaFt2, 2);
    expect(seg?.overVelocity).toBe(false);
  });

  it("every branch the sizer holds at its fixtures' flow carries that flow in the report, and the report says why", () => {
    const capped = sizing.proposals.filter((p) => p.demandBasis === "fixture_sum_branch");
    expect(capped.length).toBeGreaterThan(0);
    for (const p of capped) {
      const gpm = Number(/, ([\d.]+) gpm/.exec(p.carries)?.[1]);
      expect(report?.segments.find((s) => s.elementId === p.segmentId)?.gpm).toBeCloseTo(gpm, 1);
    }
    expect(report?.basis.some((line) => /carry what their fixtures draw at once/.test(line))).toBe(true);
  });
});

/** The sanitary system's minimum slopes set from VPC Table 704.1 (2-1/2" and under 1/4", 3"–6" 1/8"), as the engineer enters them. */
const CODE_SLOPES = [
  { maxNominalIn: 2.5, inPerFt: 0.25 },
  { maxNominalIn: 6, inPerFt: 0.125 },
  { maxNominalIn: 1000, inPerFt: 0.0625 },
];
const withCodeSlopes = (m: ModelState) => commit(m, { type: "set_system_design", systemId: "sys-san", design: { pipe: { slopes: CODE_SLOPES } } });

describe("sanitary sizing (plumbing.size_system)", () => {
  const san = size(withCodeSlopes(sampleMarketModel()), "sys-san");

  it("with no slopes set, sizes by Table 704.1 as adopted: 3\" may fall 1/8\" (#279)", () => {
    const built = size(sampleMarketModel(), "sys-san");
    expect(["san-s1", "san-s2", "san-s3", "san-s4"].map((id) => proposed(built, id))).toEqual(["3", "3", "4", "4"]);
    expect(built.findings.find((f) => f.code === "system_slope_rule")).toBeUndefined();
  });

  it("uses an additional pack's minimum in the same size check as the routing command", () => {
    const model = sampleMarketModel();
    const district = definePack(
      { id: "district", name: "District drain standard", version: "1.0.0", kernel: "^1.0.0" },
      [contribute(PIPE_RUN_CHECK_POINT, [{
        id: "district.sanitary",
        minSlope: (_read, system, inches) => system.systemKind === "sanitary" && inches <= 3 ? 0.25 : null,
      }])],
    );
    const report = withPackSet(PackSet.create([...activePackSet().packs, district]), () => size(model, "sys-san"));
    expect(proposed(report, "san-s1")).toBe("4");
    expect(report.findings.some(f => f.code === "system_slope_rule")).toBe(true);
    expect(proposed(size(model, "sys-san"), "san-s1")).toBe("3");
  });

  it("where the system asks 1/4\" of 3\" the 1/8\" main stays 4\", and says the rule is stricter than the code", () => {
    const strict = size(commit(sampleMarketModel(), { type: "set_system_design", systemId: "sys-san", design: { pipe: { slopes: [{ maxNominalIn: 3, inPerFt: 0.25 }, { maxNominalIn: 1000, inPerFt: 0.125 }] } } }), "sys-san");
    expect(["san-s1", "san-s2", "san-s3", "san-s4"].map((id) => proposed(strict, id))).toEqual(["4", "4", "4", "4"]);
    expect(strict.findings.find((f) => f.code === "system_slope_rule")?.message).toMatch(/Table 704\.1/);
  });

  it("sizes the building drain at its 1/8\" fall by Table 710.1(1): 20 and 26 DFU 3\", 59 and 88 DFU 4\"", () => {
    expect(["san-s1", "san-s2", "san-s3", "san-s4"].map((id) => san.proposals.find((p) => p.segmentId === id)?.carries)).toEqual(["20 DFU at 0.125 in/ft", "26 DFU at 0.125 in/ft", "59 DFU at 0.125 in/ft", "88 DFU at 0.125 in/ft"]);
    expect(["san-s1", "san-s2", "san-s3", "san-s4"].map((id) => proposed(san, id))).toEqual(["3", "3", "4", "4"]);
    expect(san.proposals.find((p) => p.segmentId === "san-s4")?.role).toBe("building_drain");
    expect(san.totalLoad).toBe(88);
  });

  it("gives a water closet's branch 3\" and a hand sink's 1-1/2\" (Table 710.1(2))", () => {
    expect(proposed(san, "san-P01-1-s1")).toBe("3");
    expect(san.proposals.find((p) => p.segmentId === "san-P01-1-s1")?.governs).toMatch(/water closet/);
    expect(proposed(san, "san-K01-1-s1")).toBe("1-1/2");
    expect(san.findings.find((f) => f.elementId === "san-K01-1-s1")?.code).toBe("oversized_pipe");
  });

  it("distinguishes a named fixture from a schematic group on the same connection", () => {
    const m = withCodeSlopes(sampleMarketModel());
    const sink = Object.values(m.elements).find((e) => e.kind === "load_point" && e.host?.elementId === "san-K01-1-s1");
    if (sink?.kind !== "load_point") throw new Error("Hand sink load point missing");
    const run = (values: typeof sink.values, schematic = false) =>
      size({ ...m, elements: { ...m.elements, [sink.id]: { ...sink, schematic, values } } }, "sys-san");
    expect(proposed(run(sink.values), "san-K01-1-s1")).toBe("1-1/2");
    expect(proposed(run({ ...sink.values, sizes: { w: '3"' } }), "san-K01-1-s1")).toBe("3");
    // A written but unreadable connection is unresolved at any load.
    const small = run({ ...sink.values, dfu: 1, sizes: { w: "DN80" } });
    expect(proposed(small, "san-K01-1-s1")).toBeUndefined();
    expect(proposed(small, "san-s4")).toBeUndefined();
    expect(proposed(small, "san-P01-1-s1")).toBe("3");
    expect(small.findings.some((f) => f.code === "walk" && f.elementId === sink.id && f.message.includes("DN80"))).toBe(true);
    expect(proposed(run({ ...sink.values, dfu: 1, sizes: { w: '2"' } }), "san-K01-1-s1")).toBe("2");
    const entry = { designator: "K01", trade: "plumbing" as const, description: "Hand sink and unknown group", quantities: { dfu: 3 } };
    const unidentified = size(commit(m, { type: "save_connection_type", entry }), "sys-san");
    expect(unidentified.findings.some((f) => f.code === "walk" && /whether it includes a water closet/.test(f.message))).toBe(true);
    for (const unresolved of [unidentified, run(sink.values, true), run({ ...sink.values, sizes: { w: "DN80" } })]) {
      expect(proposed(unresolved, "san-K01-1-s1")).toBeUndefined();
      expect(proposed(unresolved, "san-s4")).toBeUndefined();
      expect(proposed(unresolved, "san-P01-1-s1")).toBe("3");
    }
  });

  it("never sizes a drain smaller than a pipe draining into it (704.2)", () => {
    const into = san.proposals.find((p) => p.segmentId === "san-s3")?.proposedIn ?? 0;
    expect(into).toBeGreaterThanOrEqual(3);
    for (const leg of ["san-s1", "san-s2", "san-s3"]) {
      const i = ["san-s1", "san-s2", "san-s3", "san-s4"].indexOf(leg);
      const down = san.proposals.find((p) => p.segmentId === `san-s${i + 2}`)?.proposedIn ?? 0;
      expect(down).toBeGreaterThanOrEqual(san.proposals.find((p) => p.segmentId === leg)?.proposedIn ?? 0);
    }
  });
});

describe("auto-sizing on edit", () => {
  it("does nothing while the project checks (the default)", () => {
    expect(planAutoSize(registry, sampleMarketModel("check"), { state: "VA" }, { idPrefix: "auto" }).edits).toEqual([]);
  });

  it("with auto on, returns one set_pipe_sizes per system that needs one (hot water is already right); applied, the next plan is empty", () => {
    let m = withCodeSlopes(sampleMarketModel("auto"));
    const plan = planAutoSize(registry, m, { state: "VA" }, { idPrefix: "auto" });
    expect(plan.edits.map((e) => e.systemId).sort()).toEqual(["sys-cw", "sys-san"]);
    expect(size(m, "sys-hw").proposals.every((p) => p.change === "same")).toBe(true);
    expect(plan.edits.every((e) => e.command.type === "set_pipe_sizes")).toBe(true);
    for (const e of plan.edits) {
      const run = executeCommand(m, e.command);
      if (!run.ok) throw new Error(`${e.systemId}: ${run.error.message}`);
      m = commit(m, e.command);
    }
    expect(nominal(m, "cw-P01-1-s1")).toBe(0.75);
    expect(nominal(m, "san-P01-1-s1")).toBe(3);
    expect(nominal(m, "san-s1")).toBe(3);
    expect(planAutoSize(registry, m, { state: "VA" }, { idPrefix: "auto" }).edits).toEqual([]);
  });

  it("never changes a slope: 8\" drains keep their 1/8, or the 1/16 a person gave them", () => {
    const mains = ["san-s1", "san-s2", "san-s3", "san-s4"];
    /** Fall in sixteenths of an inch per ft: 2 is 1/8. */
    const pitches = (m: ModelState) => mains.map((id) => Math.round(slopeInPerFt(m.elements[id] as RunSegment) * 16 * 10) / 10);
    const start = sampleMarketModel("auto");
    const sanitary = Object.values(start.elements).flatMap((e) => (e.kind === "run_segment" && e.systemId === "sys-san" ? [e.id] : []));
    const eighth = commit(start, { type: "set_pipe_sizes", idPrefix: "big", systemId: "sys-san", sizes: sanitary.map((segmentId) => ({ segmentId, nominalIn: 8 })) });
    expect(pitches(eighth)).toEqual([2, 2, 2, 2]);
    // The sizes proposed at 1/8 are those of the same drains drawn smaller.
    expect(mains.map((id) => proposed(size(eighth, "sys-san"), id))).toEqual(["3", "3", "4", "4"]);
    const flat = [...mains].reverse().reduce((m, segmentId) => commit(m, { type: "set_slope", segmentId, inPerFt: 0.0625, keep: "downstream" }), eighth);
    for (const m of [eighth, flat]) {
      const plan = planAutoSize(registry, m, { state: "VA" }, { idPrefix: "auto", systemIds: ["sys-san"] });
      expect(plan.edits.length).toBeGreaterThan(0);
      expect(plan.edits.every((e) => e.command.type === "set_pipe_sizes")).toBe(true);
    }
    // At 1/16 the mains stay 8", as no smaller drain may lie that flat, and the edit leaves their fall alone.
    const sized = planAutoSize(registry, flat, { state: "VA" }, { idPrefix: "auto", systemIds: ["sys-san"] }).edits.reduce((m, e) => commit(m, e.command), flat);
    expect(pitches(sized)).toEqual([1, 1, 1, 1]);
    expect(mains.map((id) => nominal(sized, id))).toEqual([8, 8, 8, 8]);
  });

  it("a system set to check keeps its sizes when the project is on auto", () => {
    const m = commit(sampleMarketModel("auto"), { type: "set_system_design", systemId: "sys-san", design: { pipe: { sizingMode: "check" } } });
    expect(planAutoSize(registry, m, { state: "VA" }, { idPrefix: "auto" }).edits.map((e) => e.systemId)).toEqual(["sys-cw"]);
  });

  it("a system set to auto sizes when the project checks; limited to the systems an edit touched", () => {
    const m = commit(sampleMarketModel("check"), { type: "set_system_design", systemId: "sys-san", design: { pipe: { sizingMode: "auto" } } });
    expect(planAutoSize(registry, m, { state: "VA" }, { idPrefix: "auto" }).edits.map((e) => e.systemId)).toEqual(["sys-san"]);
    expect(planAutoSize(registry, m, { state: "VA" }, { idPrefix: "auto", systemIds: ["sys-cw"] }).edits).toEqual([]);
  });

  it("without a plumbing code it sizes nothing and says why", () => {
    const plan = planAutoSize(registry, sampleMarketModel("auto"), {}, { idPrefix: "auto" });
    expect(plan.edits).toEqual([]);
    expect(plan.skipped.map((s) => s.systemId).sort()).toEqual(["sys-cw", "sys-hw", "sys-san"]);
    expect(plan.skipped[0]?.reason).toMatch(/plumbing code/);
    expect(plan.skipped.map((s) => s.cause)).toEqual(["no_code_edition", "no_code_edition", "no_code_edition"]);
  });

  it("knows which edits it follows and which systems they touched", () => {
    expect(isAutoSizeExempt("set_pipe_sizes")).toBe(true);
    expect(isAutoSizeExempt("undo")).toBe(true);
    expect(isAutoSizeExempt("route_run")).toBe(false);
    const m = sampleMarketModel();
    expect(systemsTouched(m, m, ["san-s1", "cw-s1"])).toEqual(["sys-san", "sys-cw"]);
    expect(systemsTouched(m, m, [Object.keys(m.elements).find((k) => m.elements[k]?.kind === "load_point") ?? ""])).toBeUndefined();
  });

  it("reads the plumbing code from Code Study rows by name", () => {
    expect(plumbingAdoptionFrom([{ code_name: "Virginia Fuel Gas Code", edition: "2021", status: "confirmed" }, { code_name: "Virginia Plumbing Code (VPC)", edition: "2021", status: "unconfirmed" }])).toEqual({ codeName: "Virginia Plumbing Code (VPC)", edition: "2021", status: "unconfirmed" });
  });
});

describe("Hunter curve chart", () => {
  it("draws the four ASHRAE curves with each water system's design point on its curve", () => {
    const chart = hunterChart(sampleMarketModel());
    expect(chart.curves.map((c) => c.id)).toEqual(["ashrae_a", "ashrae_b", "ashrae_c", "ashrae_d"]);
    expect(chart.curves.find((c) => c.id === "ashrae_a")?.used).toBe(true);
    expect(chart.points).toEqual([
      { systemId: "sys-cw", systemName: "Domestic Cold Water", curveId: "ashrae_a", wsfu: 43.25, gpm: 48 },
      { systemId: "sys-hw", systemName: "Domestic Hot Water", curveId: "ashrae_a", wsfu: 15.75, gpm: 30.9 },
    ]);
    expect(chart.missing).toEqual([]);
  });
});

describe("fixture flow ceiling edge cases (typical groups and root flow cap)", () => {
  const FT = 304.8;
  const IN = 25.4;
  const copper = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "copper" as const });
  const lavEntry = { designator: "LAV", trade: "plumbing" as const, description: "Hand sink", quantities: { wsfu_cold: 1 } };

  it("caps root peakGpm and hydrant flow-test supply pressure at the fixture ceiling on Curve A", () => {
    let m: ModelState = { modelId: "small-cw", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const flowTest = { staticPsi: 65, residualPsi: 45, testGpm: 300 };
    m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = commit(m, { type: "save_connection_type", entry: lavEntry });
    m = commit(m, {
      type: "save_catalog_entry",
      entry: { type: "plumbing_settings", name: PLUMBING_SETTINGS_NAME, sizingMode: "check", buildingType: "restaurant", flowTests: { "sys-cw": flowTest } },
    });
    m = commit(m, {
      type: "route_run",
      idPrefix: "cw",
      levelId: "lvl-1",
      domain: "pipe",
      size: copper(0.75),
      elevationMm: 2 * FT,
      system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold Water" },
      points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }],
    });
    m = commit(m, { type: "set_system_design", systemId: "sys-cw", design: { pipe: { demandCurve: "ashrae_a", minFixturePressurePsi: 15 } } });
    m = commit(m, { type: "create_load_point", points: [{ hostId: "cw-s1", port: "end", connectionType: "LAV", mark: "L-1" }] });

    const rep = waterReportOf(m.elements, "sys-cw");
    expect(rep).not.toBeNull();
    // 1 WSFU on Curve A is > 20 gpm, but the single fixture's ceiling caps root peakGpm well below Curve A.
    const cappedGpm = hunterStyleGpm(1);
    expect(rep!.peakGpm).toBeCloseTo(cappedGpm, 1);
    expect(rep!.peakGpm).toBeLessThan(3);
    expect(rep!.flowTest).toBeDefined();
    const expectedSupply = flowTestSupplyPsi(flowTest, cappedGpm, 2).availableAtDesignPsi;
    expect(rep!.supplyPsi).toBeCloseTo(expectedSupply, 9);
    expect(size(m, "sys-cw").flowTest?.availableAtDesignPsi).toBeCloseTo(expectedSupply, 9);

    // At 1.47 gpm the 1/2 in Type L candidate needs 1.880336... psi/100 ft.
    // The two pressure budgets round to the same 0.49 psi, but only one is enough.
    const friction = 4.52 * (cappedGpm / 140) ** 1.852 / 0.545 ** 4.8704 * 100;
    const limit = expectedSupply - friction * 20 * 1.3 / 100;
    for (const delta of [-0.00002, 0.00002]) {
      const model = commit(m, { type: "set_system_design", systemId: "sys-cw", design: { pipe: { demandCurve: "ashrae_a", minFixturePressurePsi: limit + delta } } });
      const result = size(model, "sys-cw");
      expect(proposed(result, "cw-s1")).toBe(delta > 0 ? "3/4" : "1/2");
    }
  });

  it("keeps the hydrant lift, riser and developed distance on their own connected paths", () => {
    const flowTest = { staticPsi: 55, residualPsi: 35, testGpm: 500, elevationFt: 0 };
    const system = { id: "sys-cw", kind: "domestic_cold_water", name: "Cold Water" } as const;
    let m: ModelState = { modelId: "risers", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = commit(m, { type: "save_catalog_entry", entry: {
      type: "plumbing_settings", name: PLUMBING_SETTINGS_NAME, sizingMode: "check", flowTests: { "sys-cw": flowTest },
    } });
    for (const [idPrefix, y, length, from, to] of [
      ["riser", 0, 0, 0, 10],
      ["upper", 1000, 20, 10, 10],
      ["lower", 2000, 30, 0, 0],
    ] as const) {
      m = commit(m, { type: "route_run", idPrefix, levelId: "lvl-1", domain: "pipe", size: copper(0.75), system, elevationMm: from * FT,
        points: [{ x: 0, y, elevationMm: from * FT }, { x: length * FT, y, elevationMm: to * FT }] });
      m = commit(m, { type: "create_load_point", points: [{ hostId: idPrefix + "-s1", port: "end", values: { wsfu_cold: 1 }, mark: idPrefix }] });
    }
    // Both elevated fixtures finish 10 ft above the hydrant. Each loses 4.33 psi once.
    m = commit(m, { type: "set_system_design", systemId: "sys-cw", design: { pipe: { demandCurve: "ashrae_a", minFixturePressurePsi: 50.3 } } });
    const result = size(m, "sys-cw");
    const upperSupply = 55 - 20 * (1.47 / 500) ** 1.85 - 4.33;
    expect(result.findings.some(f => f.code === "no_pressure_left")).toBe(false);
    expect(result.flowTest?.availableAtDesignPsi).toBeCloseTo(upperSupply, 9);
    expect(result.developedLengthFt).toBe(20);
    expect(result.availablePsi).toBe(0.37);
    expect(result.allowablePsiPer100Ft).toBeCloseTo((upperSupply - 50.3) * 100 / 26, 3);
    // The 10 ft riser needs only half the friction budget of the upper run.
    expect(["riser", "upper", "lower"].map(id => proposed(result, id + "-s1"))).toEqual(["1/2", "3/4", "1/2"]);
  });

  /** A 2" main outside a 24-instance typical unit whose 3/4" branch serves one lavatory. `teeInUnit` puts the branch's tee on the main inside the unit too. */
  function typicalUnitsOnMain(teeInUnit: boolean): Record<string, BimElement> {
    let m: ModelState = { modelId: "typ-cw", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = commit(m, { type: "save_connection_type", entry: lavEntry });
    m = commit(m, { type: "save_catalog_entry", entry: { type: "plumbing_settings", name: PLUMBING_SETTINGS_NAME, sizingMode: "check", buildingType: "restaurant" } });
    // Main outside the typical group feeding a branch inside the 24-instance typical group.
    m = commit(m, {
      type: "route_run",
      idPrefix: "main",
      levelId: "lvl-1",
      domain: "pipe",
      size: copper(2),
      elevationMm: 2 * FT,
      system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold Water" },
      points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }],
    });
    m = commit(m, { type: "set_system_design", systemId: "sys-cw", design: { pipe: { demandCurve: "ashrae_a", supplyPressurePsi: 60, minFixturePressurePsi: 15 } } });
    m = commit(m, {
      type: "route_run",
      idPrefix: "unit",
      levelId: "lvl-1",
      domain: "pipe",
      size: copper(0.75),
      elevationMm: 2 * FT,
      system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold Water" },
      points: [{ x: 10 * FT, y: 10 * FT }, { x: 10 * FT, y: 0 }],
      to: { kind: "run_branch", segmentId: "main-s1" },
    });
    m = commit(m, { type: "create_load_point", points: [{ hostId: "unit-s1", port: "start", connectionType: "LAV", mark: "L-1" }] });
    const lpId = Object.keys(m.elements).find((k) => m.elements[k]?.kind === "load_point")!;
    const copies = Array.from({ length: 23 }, (_, i) => ({ id: `g-unit:${i + 2}`, mark: String(i + 2).padStart(3, "0"), offset: { x: (i + 1) * 6000, y: 0 }, rotationDeg: 0 }));
    const groupEl = {
      id: "g-unit",
      kind: "organization",
      entry: { type: "group", name: "Typical Unit 001", color: "#336699", description: "", locked: false, defaultVisibility: "show", order: 1, typical: { label: "Unit", mark: "001", basePoint: { x: 10 * FT, y: 0 }, copies } },
    } as unknown as BimElement;
    const elements: Record<string, BimElement> = {
      ...m.elements,
      "g-unit": groupEl,
      "unit-s1": { ...m.elements["unit-s1"]!, groupId: "g-unit" } as BimElement,
      [lpId]: { ...m.elements[lpId]!, groupId: "g-unit" } as BimElement,
    };
    if (teeInUnit) {
      const tee = Object.values(m.elements).find((e) => e.kind === "run_fitting" && e.host?.segmentId === "main-s1");
      expect(tee).toBeDefined();
      elements[tee!.id] = { ...tee!, groupId: "g-unit" } as BimElement;
    }
    return elements;
  }

  it("multiplies fixture flow ceilings across typical-group boundaries so a trunk serving 24 copies is not capped at one unit", () => {
    const rep = waterReportOf(typicalUnitsOnMain(false), "sys-cw");
    expect(rep).not.toBeNull();
    // 24 instances * 1 WSFU = 24 WSFU on Curve A (~37.7 gpm), well below 24 * 2 gpm = 48 gpm — must NOT be capped at 2 gpm!
    expect(rep!.peakGpm).toBeGreaterThan(30);
    const mainSeg = rep!.segments.find((s) => s.elementId === "main-s1");
    expect(mainSeg?.gpm).toBeGreaterThan(30);
  });

  it("a main whose branch tee belongs to the typical unit carries all 24 copies, not one unit's flow", () => {
    const rep = waterReportOf(typicalUnitsOnMain(true), "sys-cw");
    expect(rep).not.toBeNull();
    // The tee sits on the main but inside the unit, so the main splits its flow at a unit's own fitting:
    // that exit draws 24 copies' load (24 WSFU, the same as peakGpm), not one copy's (1 WSFU, ~22 gpm on Curve A).
    const mainSeg = rep!.segments.find((s) => s.elementId === "main-s1");
    expect(rep!.peakGpm).toBeGreaterThan(30);
    expect(mainSeg?.gpm).toBeCloseTo(rep!.peakGpm, 2);
  });
});
