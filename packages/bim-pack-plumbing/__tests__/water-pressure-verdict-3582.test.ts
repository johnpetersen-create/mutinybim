/** @jest-environment node */
import { catalogElementId, renderFieldBlock, type ElementId } from "@permitzip/bim-kernel";
import { COPPER, CW, IN, K15Model } from "../../bim-kernel/__tests__/k15-fixtures";
import { WATER_PRESSURE_LOSS_TEMPLATE_ID, pipeSystemReportOf, waterReportOf, type WaterReport } from "../src";

/**
 * The water pressure loss sheet and the pressure report must never pass a system its own inputs would fail (#3582).
 * Synthetic runs only.
 */

type Pipe = Record<string, unknown>;
const FLOW_TEST = { staticPsi: 70, residualPsi: 40, testGpm: 60, safetyMarginPsi: 2 };

function design(m: K15Model, pipe: Pipe): void {
  m.ok({ type: "set_system_design", systemId: "sys-cw", design: { pipe } } as never);
}
function run(m: K15Model, idPrefix: string, y: number, lengthMm: number, inches: number): void {
  m.ok({ type: "route_run", domain: "pipe", idPrefix, levelId: "lvl-1", size: COPPER(inches), system: CW, elevationMm: 0, points: [{ x: 0, y }, { x: lengthMm, y }] } as never);
}
function load(m: K15Model, hostId: string, wsfu: number, mark: string): void {
  m.ok({ type: "create_load_point", points: [{ hostId, port: "end", values: { wsfu_cold: wsfu }, mark }] } as never);
}
function report(m: K15Model): WaterReport {
  const r = pipeSystemReportOf(m.head.elements, "sys-cw");
  if (r?.kind !== "water") throw new Error(`expected a water report, got ${r?.kind}`);
  return r;
}
/** The sheet as a person reads it: its lines by label. */
function sheet(m: K15Model, options: Record<string, unknown> = {}, subjectId = "sys-cw") {
  const text = renderFieldBlock(m.head, { template: "x", subjectId: subjectId as ElementId, calc: { template: WATER_PRESSURE_LOSS_TEMPLATE_ID, options } } as never).text;
  const line = (label: string) => text.split("\n").find((l) => l.startsWith(label)) ?? "";
  const value = (label: string) => {
    const v = line(label).split(" | ")[1] ?? "";
    return v === "—" ? null : Number(v.replace(/,/g, ""));
  };
  return { text, line, residual: value("Residual at critical fixture |"), passes: value("Pressure adequate"), supply: value("Street static"), velocity: value("Max system velocity") };
}

/** 43.25 WSFU lumped on one point, so no branch ceiling hides the curve. */
function restaurant(pipe: Pipe): K15Model {
  const m = new K15Model();
  run(m, "main", 0, 15_240, 1.5);
  load(m, "main-s1", 43.25, "KITCHEN");
  design(m, { fixedLossesPsi: 14.58, minFixturePressurePsi: 35, ...pipe });
  m.ok({ type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", flowTest: FLOW_TEST } } as never);
  return m;
}

describe("a demand curve picked on the sheet", () => {
  test("gives what storing the curve on the system gives, supply pressure included", () => {
    const picked = sheet(restaurant({}), { hunterCurve: "ashrae_a" });
    const stored = sheet(restaurant({ demandCurve: "ashrae_a" }));
    expect(stored.passes).toBe(0);
    expect(picked.passes).toBe(0);
    expect(picked.residual).toBe(stored.residual);
    // 70 − 30 × (48 / 60)^1.85 − 2 margin, by hand.
    expect(picked.supply).toBeCloseTo(70 - 30 * 0.8 ** 1.85 - 2, 1);
  });

  test("replaces the system's own demand table", () => {
    const own = { demandMethod: "table", demandTable: [{ fu: 0, gpm: 0 }, { fu: 500, gpm: 40 }] };
    expect(sheet(restaurant(own)).passes).toBe(1);
    expect(sheet(restaurant(own), { hunterCurve: "ashrae_a" }).residual).toBe(sheet(restaurant({ demandCurve: "ashrae_a" })).residual);
  });

  test("a typed supply pressure is used as typed, with no flow test on top", () => {
    const s = sheet(restaurant({ demandCurve: "ashrae_a" }), { supplyPsi: 80 });
    expect(s.supply).toBe(80);
    expect(s.passes).toBe(1);
    expect(s.text).not.toContain("flow test");
  });
});

describe("the method named is the method used", () => {
  test("a system's own table is named, not the curve stored beside it", () => {
    const m = restaurant({ demandCurve: "ashrae_a", demandMethod: "table", demandTable: [{ fu: 0, gpm: 0 }, { fu: 500, gpm: 40 }] });
    expect(report(m).peakGpm).toBeCloseTo(3.46, 2);
    expect(sheet(m).text).not.toContain("ASHRAE Curve A");
    expect(sheet(m).line("Pipe & fitting friction")).toContain("own demand table");
    expect(report(m).warnings.map((w) => w.message).join()).toContain("ASHRAE Curve A (Restaurants) is stored but not used");
  });

  test("a table the system isn't set to use doesn't switch its curve off", () => {
    const r = report(restaurant({ demandCurve: "ashrae_a", demandTable: [{ fu: 0, gpm: 0 }, { fu: 500, gpm: 40 }] }));
    expect(r.peakGpm).toBeCloseTo(48, 6);
    expect(r.method.demandCurveLabel).toContain("ASHRAE Curve A");
  });

  test.each(["ipc_e_valve", "ipc_e_tank"])("a stored %s curve solves as the same curve picked on the sheet", (curve) => {
    const stored = restaurant({ demandCurve: curve });
    const picked = sheet(restaurant({}), { hunterCurve: curve });
    expect(sheet(stored).residual).toBe(picked.residual);
    expect(report(stored).method.demandCurveLabel).toContain("IPC Table E103.3");
    // Between the 40 and 50 WSFU points: valve 46 to 51 gpm, tank 33 to 37.5 gpm.
    expect(report(stored).peakGpm).toBeCloseTo(curve === "ipc_e_valve" ? 47.625 : 34.4625, 2);
  });

  test("a firm curve with no points says the fit was used", () => {
    const r = report(restaurant({ demandCurve: "firm" }));
    expect(r.method.demandCurveLabel).toContain("Hunter power fit");
    expect(r.warnings.map((w) => w.message).join()).toContain("Firm demand curve has no points");
  });

  test("control: a system with no curve keeps its answer, and is named for the fit it uses", () => {
    const m = restaurant({});
    expect(report(m).peakGpm).toBeCloseTo(1.47 * 43.25 ** 0.735, 3);
    expect(sheet(m).passes).toBe(1);
    expect(sheet(m).text).toContain("Hunter power fit");
  });
});

describe("a PEX bend with no loss coefficient", () => {
  function pex(minFixturePressurePsi: number): K15Model {
    const m = new K15Model();
    m.ok({ type: "route_run", domain: "pipe", idPrefix: "cw", levelId: "lvl-1", size: { shape: "pipe", material: "pex", nominalMm: IN / 2 }, system: CW, elevationMm: 0, points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }], fittings: { pipe_elbow_90: { family: "pipe.water.pex_bend_90", params: { r_over_d: 8 } } } } as never);
    load(m, "cw-s2", 1.5, "F1");
    design(m, { demandCurve: "ashrae_d", supplyPressurePsi: 60, minFixturePressurePsi });
    return m;
  }

  test("the sheet gives no verdict and says why", () => {
    const s = sheet(pex(30));
    expect(report(pex(30)).pass).toBeNull();
    expect(s.passes).toBeNull();
    expect(s.text).toMatch(/Needs: Pressure adequate.*coefficient/);
  });

  test("a system that fails without the bend's loss still fails", () => {
    expect(sheet(pex(70)).passes).toBe(0);
  });

  test("a typed supply can't turn the missing loss into a pass", () => {
    expect(sheet(pex(70), { supplyPsi: 90 }).passes).toBeNull();
  });

  test("control: the coefficient brings the verdict back", () => {
    const m = pex(30);
    m.ok({ type: "set_fitting_coefficient", fittingId: m.fits()[0]!.id, role: "body", c: 0.4, by: "Test", at: "2026-10-19T00:00:00.000Z" } as never);
    expect(report(m).pass).toBe(true);
    expect(sheet(m).passes).toBe(1);
  });
});

describe("a system drawn in unconnected runs", () => {
  function runs(a: number | null, b: number | null): K15Model {
    const m = new K15Model();
    if (a !== null) run(m, "a", 0, 3048, 0.5);
    if (a) load(m, "a-s1", a, "A");
    if (b !== null) run(m, "b", 9000, 30_480, 0.5);
    if (b) load(m, "b-s1", b, "B");
    design(m, { supplyPressurePsi: 55, minFixturePressurePsi: 25 });
    return m;
  }

  test.each(["sys-cw", "a-s1", "b-s1"])("fails on its worst run, asked from %s", (subject) => {
    const alone = sheet(runs(null, 40));
    const both = sheet(runs(1, 40), {}, subject);
    expect(alone.passes).toBe(0);
    expect(both.passes).toBe(0);
    expect(both.residual).toBe(alone.residual);
    expect(both.velocity).toBe(alone.velocity);
    expect(report(runs(1, 40)).pass).toBe(false);
  });

  test("gives no verdict when every run would pass alone, since nothing says what feeds them", () => {
    const m = runs(1, 1);
    expect(report(m).pass).toBeNull();
    expect(waterReportOf(m.head.elements, "sys-cw")?.pass).toBeNull();
    expect(sheet(m).passes).toBeNull();
    expect(sheet(m).text).toMatch(/Needs: Pressure adequate.*2 unconnected runs/);
  });

  test("control: a stub that serves nothing changes nothing", () => {
    const m = runs(1, 0);
    expect(report(m).pass).toBe(true);
    expect(sheet(m).passes).toBe(1);
    expect(sheet(m).residual).toBe(sheet(runs(1, null)).residual);
  });

  test("asking about one run still answers for that run", () => {
    const r = pipeSystemReportOf(runs(1, 40).head.elements, "sys-cw", {}, "a-s1" as ElementId);
    expect(r?.kind === "water" ? r.pass : null).toBe(true);
  });

  test("the sheet redraws when any run it read changes", () => {
    const m = runs(1, 40);
    const block = renderFieldBlock(m.head, { template: "x", subjectId: "sys-cw" as ElementId, calc: { template: WATER_PRESSURE_LOSS_TEMPLATE_ID } } as never);
    expect(block.dependsOn).toEqual(expect.arrayContaining(["a-s1", "b-s1"]));
  });
});

describe("the pressure check uses the solve before formatting", () => {
  function branch(needed: number, extra: Pipe = {}) {
    const m = new K15Model();
    run(m, "feed", 0, 4572, 0.5);
    load(m, "feed-s1", 1, "A");
    design(m, { supplyPressurePsi: 55, minFixturePressurePsi: needed, ...extra });
    return m;
  }

  test("rounding friction cannot turn a pressure failure into a pass", () => {
    // Type L 1/2 inch copper: 0.625 OD less two 0.040 walls. A single
    // WSFU gives 1.47 gpm. 15 ft at C=140 loses 0.28205 psi, not 0.28.
    const residual = 55 - 15 * 4.52 * (1.47 / 140) ** 1.852 / 0.545 ** 4.8704;
    const m = branch(54.72);
    expect(report(m).critical?.pressure).toBeCloseTo(residual, 5);
    expect(report(m).pass).toBe(false);
    for (const options of [{}, { supplyPsi: 55 }, { hunterCurve: "legacy_fit" }]) {
      expect(sheet(m, options).passes).toBe(0);
      expect(sheet(m, options).residual).toBeCloseTo(residual, 3);
    }
    expect(sheet(branch(54.717)).passes).toBe(1);
    expect(sheet(branch(54.718)).passes).toBe(0);
    expect(sheet(branch(54.71795)).passes).toBe(0);
  });

  test("hydrant supply retains the flow-test drop through the fixture pressure check", () => {
    // NFPA 291 flow-test curve at 1.47 gpm, then Hazen-Williams in 2.75 m of 1/2 inch Type L copper.
    // Rounding the supply to 55 psi would turn 54.829936 psi into a pass at 54.83 psi.
    const flowTest = { staticPsi: 55, residualPsi: 35, testGpm: 500 };
    const supply = 55 - (55 - 35) * (1.47 / 500) ** 1.85;
    const residual = supply - (2750 / 304.8) * 4.52 * (1.47 / 140) ** 1.852 / 0.545 ** 4.8704;
    function testedBranch(minFixturePressurePsi: number) {
      const m = new K15Model();
      run(m, "feed", 0, 2750, 0.5);
      load(m, "feed-s1", 1, "A");
      design(m, { minFixturePressurePsi });
      m.ok({ type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", flowTests: { "sys-cw": flowTest } } } as never);
      return m;
    }
    const m = testedBranch(54.83);
    expect(report(m).pass).toBe(false);
    expect(report(m).supplyPsi).toBeCloseTo(supply, 9);
    expect(report(m).critical?.pressure).toBeCloseTo(residual, 9);
    expect(sheet(m).passes).toBe(0);
    expect(sheet(testedBranch(54.82)).passes).toBe(1);
    expect(sheet(m, { supplyPsi: 55 }).passes).toBe(1);
  });

  test("the worked verdict follows the solver at the numeric tolerance boundary", () => {
    const residual = report(branch(25)).critical!.pressure;
    for (const delta of [-2e-9, 0, 5e-10, 2e-9]) {
      const model = branch(residual + delta);
      expect(sheet(model).passes).toBe(report(model).pass ? 1 : 0);
    }
  });

  test("shows the actual friction basis, including a system override", () => {
    expect(sheet(branch(25)).text).toContain("H-W C by material");
    expect(sheet(branch(25, { hazenC: 125 })).text).toContain("H-W C=125");
    const direct = sheet(branch(25, { demandMethod: "flow_is_gpm" }), { hunterCurve: "ashrae_a" });
    expect(direct.text).toContain("Loads read as gpm");
    expect(direct.text).not.toMatch(/WSFU|ASHRAE Curve A/);
  });

  test("a project flow test and the pipe elevation are inputs to the sheet", () => {
    const m = restaurant({});
    const block = renderFieldBlock(m.head, { template: "x", subjectId: "sys-cw" as ElementId, calc: { template: WATER_PRESSURE_LOSS_TEMPLATE_ID, options: { hunterCurve: "ashrae_a" } } } as never);
    expect(block.dependsOn).toEqual(expect.arrayContaining([catalogElementId("plumbing_settings", "Project"), "lvl-1"]));
  });

  test("a dry stub never supplies a verdict for an unsolved study valve", () => {
    const m = new K15Model();
    run(m, "stub", 0, 3048, 0.5);
    run(m, "feed", 9000, 4572, 0.5);
    load(m, "feed-s1", 1, "A");
    design(m, { supplyPressurePsi: 55, minFixturePressurePsi: 25 });
    m.ok({ type: "place_run_accessory", accessoryId: "valve", segmentId: "feed-s1", atMm: 500, family: "pipe.valve.study_ball" });
    expect(pipeSystemReportOf(m.head.elements, "sys-cw")).toMatchObject({ kind: "not_calculated", reason: expect.stringMatching(/study valve/i) });
    expect(sheet(m).passes).toBeNull();
    expect(sheet(m).text).toMatch(/Needs: Pressure adequate.*study valve/i);
  });

  test("missing supply or minimum stays blank even when a curve is picked", () => {
    for (const absent of [{ supplyPressurePsi: 55 }, { minFixturePressurePsi: 25 }]) {
      const m = new K15Model();
      run(m, "feed", 0, 4572, 0.5);
      load(m, "feed-s1", 1, "A");
      design(m, absent);
      expect(report(m).pass).toBeNull();
      expect(sheet(m, { hunterCurve: "ashrae_a" }).passes).toBeNull();
    }
  });
});
