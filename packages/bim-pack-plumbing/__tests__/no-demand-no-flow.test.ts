/** @jest-environment node */
import { renderFieldBlock, type ElementId } from "@permitzip/bim-kernel";
import { COPPER, CW, K15Model } from "../../bim-kernel/__tests__/k15-fixtures";
import { ASHRAE_CURVE_POINTS, WATER_PRESSURE_LOSS_TEMPLATE_ID, pipeSystemReportOf, waterDemandBasis, type WaterReport } from "../src";

/** A demand curve's first point is flow at a few fixture units, never the flow in a pipe that serves nothing. Synthetic runs only. */

type Pipe = Record<string, unknown>;

function run(m: K15Model, idPrefix: string, points: ReadonlyArray<{ x: number; y: number }>, inches: number, extra: object = {}): void {
  m.ok({ type: "route_run", domain: "pipe", idPrefix, levelId: "lvl-1", size: COPPER(inches), system: CW, elevationMm: 0, points, ...extra } as never);
}
function load(m: K15Model, hostId: string, values: object, mark: string): void {
  m.ok({ type: "create_load_point", points: [{ hostId, port: "end", values, mark }] } as never);
}
function report(m: K15Model): WaterReport {
  const r = pipeSystemReportOf(m.head.elements, "sys-cw");
  if (r?.kind !== "water") throw new Error(`expected a water report, got ${r?.kind}`);
  return r;
}
const segment = (m: K15Model, prefix: string) => report(m).segments.filter((s) => s.elementId.startsWith(prefix));

/** A 40 WSFU main with a ½ in. branch off its middle: `branch` is what the branch's point says it needs. */
function tee(branch: object | null, pipe: Pipe): K15Model {
  const m = new K15Model();
  run(m, "main", [{ x: 0, y: 0 }, { x: 12_192, y: 0 }], 2);
  load(m, "main-s1", { wsfu_cold: 40 }, "KITCHEN");
  run(m, "spur", [{ x: 6096, y: 0 }, { x: 6096, y: 6096 }], 0.5, { from: { kind: "run_branch", segmentId: "main-s1" } });
  if (branch) load(m, segment(m, "spur")[0]!.elementId, branch, "SPUR");
  m.ok({ type: "set_system_design", systemId: "sys-cw", design: { pipe: { supplyPressurePsi: 60, minFixturePressurePsi: 25, ...pipe } } } as never);
  return m;
}

const OWN_TABLE = { demandMethod: "table", demandTable: [{ fu: 10, gpm: 27 }, { fu: 100, gpm: 67 }] };

describe("a pipe that serves nothing carries nothing", () => {
  test.each([["ashrae_a"], ["ashrae_b"], ["ashrae_c"], ["ashrae_d"], ["ipc_e_valve"], ["ipc_e_tank"], ["legacy_fit"]])("on %s", (demandCurve) => {
    for (const branch of [{ wsfu_cold: 0 }, null]) {
      const m = tee(branch, { demandCurve });
      const [spur] = segment(m, "spur");
      expect(spur).toMatchObject({ fixtureUnits: 0, gpm: 0, velocityFps: 0, frictionPsi: 0, overVelocity: false });
      expect(report(m).pass).toBe(true);
    }
  });

  test("on the system's own table, whose first row isn't zero", () => {
    expect(segment(tee({ wsfu_cold: 0 }, OWN_TABLE), "spur")[0]).toMatchObject({ gpm: 0, frictionPsi: 0 });
  });

  test("so an unused branch no longer fails the sheet's velocity check", () => {
    const m = tee({ wsfu_cold: 0 }, { demandCurve: "ashrae_a" });
    const text = renderFieldBlock(m.head, { template: "x", subjectId: "sys-cw" as ElementId, calc: { template: WATER_PRESSURE_LOSS_TEMPLATE_ID } } as never).text;
    expect(text).toContain("PASS: Max system velocity");
    expect(report(m).warnings.filter((w) => /ft\/s/.test(w.message))).toEqual([]);
  });

  test("a rounding error left on a main is not demand", () => {
    const sys = tee(null, { demandCurve: "ashrae_a" });
    const left = 0.1 + 0.2 - 0.3;
    expect(left).toBeGreaterThan(0);
    const el = sys.head.elements["sys-cw"];
    if (el?.kind !== "mep_system") throw new Error("no system");
    expect(waterDemandBasis(sys.head.elements, el).toFlow(left)).toBe(0);
  });
});

describe("controls", () => {
  test("the main still reads the curve, and so does a small real load up to what its fixture draws", () => {
    const m = tee({ wsfu_cold: 2 }, { demandCurve: "ashrae_a" });
    // Curve A between 40 (46.0) and 43.25 (48.0) WSFU, at 42.
    expect(report(m).peakGpm).toBeCloseTo(46 + (2 * 2) / 3.25, 2);
    // One 2 WSFU fixture draws 1.47 × 2^0.735 gpm, less than the curve's 22.5.
    expect(segment(m, "spur")[0]!.gpm).toBeCloseTo(1.47 * 2 ** 0.735, 2);
    const el = m.head.elements["sys-cw"];
    if (el?.kind !== "mep_system") throw new Error("no system");
    expect(waterDemandBasis(m.head.elements, el).toFlow(5)).toBe(ASHRAE_CURVE_POINTS.ashrae_a[1]!.y);
  });

  test("a point with no fixture units set is unknown, not unused: no pass, and it says why", () => {
    const r = report(tee({}, { demandCurve: "ashrae_a" }));
    expect(r.pass).toBeNull();
    expect(r.unverified?.join()).toMatch(/SPUR has no .*fixture units/);
  });

  test("a system that fails anyway still fails with a value missing", () => {
    expect(report(tee({}, { demandCurve: "ashrae_a", minFixturePressurePsi: 70 })).pass).toBe(false);
  });
});
