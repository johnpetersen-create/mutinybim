/** @jest-environment node */
import { fittingBody, straightPiece } from "@permitzip/bim-kernel";
import { COPPER, CW, IN, K15Model } from "../../bim-kernel/__tests__/k15-fixtures";
import { PipeHydraulicsEngine } from "../src";

const pex = { shape: "pipe", material: "pex", nominalMm: IN / 2 } as const;
function turn(angle: 45 | 90, length = 1000) {
  return {
    type: "route_run" as const, domain: "pipe" as const, idPrefix: "cw", levelId: "lvl-1", size: pex, system: CW, elevationMm: 1500,
    points: [{ x: 0, y: 0 }, { x: length, y: 0 }, { x: length + (angle === 45 ? 1000 : 0), y: 1000 }],
  };
}
function bend(angle: 45 | 90, length = 1000) {
  return {
    ...turn(angle, length),
    fittings: { [`pipe_elbow_${angle}`]: { family: `pipe.water.pex_bend_${angle}`, params: { r_over_d: 8 } } },
  };
}

describe("continuous PEX water bends", () => {
  it.each([45, 90] as const)("takes out the tangent on both sides of a %s° turn, with no joints or hubs", (angle) => {
    const m = new K15Model();
    m.ok(bend(angle));
    const f = m.fits()[0]!;
    expect(f).toMatchObject({ family: `pipe.water.pex_bend_${angle}`, angleDeg: angle });
    expect(f.params).toEqual({ r_over_d: 8 });
    const body = fittingBody(m.head.elements, f);
    // Half-inch SDR 9 has a 5/8-inch OD. At 8 OD the centreline radius is exactly 5 inches.
    const tangent = angle === 45 ? 127 * (Math.SQRT2 - 1) : 127;
    expect(body.radiusMm).toBeCloseTo(127, 6);
    expect(body.tubes).toHaveLength(1);
    expect(Object.values(body.takeoffs)).toEqual([expect.closeTo(tangent, 6), expect.closeTo(tangent, 6)]);
    expect(straightPiece(m.head.elements, m.seg("cw-s1")).lengthMm).toBeCloseTo(1000 - tangent, 6);
  });

  it("leaves an ordinary PEX turn jointed and keeps the elbow radius limit", () => {
    const m = new K15Model();
    m.ok(turn(90));
    const f = m.fits()[0]!;
    expect(f).toMatchObject({ family: "pipe.water.elbow_90", params: { joint: "pex_crimp", r_over_d: 1 } });
    expect(fittingBody(m.head.elements, f).tubes).toHaveLength(3);
    expect(m.refused({ type: "swap_fitting", fittingId: f.id, family: "pipe.water.elbow_90", params: { r_over_d: 8 } })).toMatch(/between 0.5 and 6/);
    m.ok({ type: "swap_fitting", fittingId: f.id, family: "pipe.water.pex_bend_90", params: { r_over_d: 10 } });
    const field = m.fits()[0]!;
    expect(field.params).toEqual({ r_over_d: 10 });
    expect(fittingBody(m.head.elements, field).radiusMm).toBeCloseTo(158.75, 6);
    m.ok({ type: "swap_fitting", fittingId: f.id, family: "pipe.water.elbow_90" });
    expect(m.fits()[0]?.params).toEqual(f.params);
  });

  it("rejects copper, insufficient room and incompatible joint or take-out overrides", () => {
    const m = new K15Model();
    expect(m.refused({ ...bend(90), size: COPPER(0.5) })).toMatch(/copper/);
    expect(m.refused(bend(90, 100))).toMatch(/short|room|fit|long/i);
    m.ok(turn(90));
    const f = m.fits()[0]!;
    const incompatible: Record<string, string | number>[] = [{ joint: "pex_crimp" }, { end_type: "plumbing_gas.pex_crimp" }, { takeout_mm: 10 }];
    for (const params of incompatible) {
      expect(m.refused({ type: "swap_fitting", fittingId: f.id, family: "pipe.water.pex_bend_90", params })).toMatch(/joint|end_type|takeout_mm/);
    }
  });

  it("warns about missing bend loss until a coefficient is supplied", () => {
    const m = new K15Model();
    m.ok(bend(90));
    const f = m.fits()[0]!;
    m.ok({ type: "set_system_design", systemId: CW.id, design: { pipe: { supplyPressurePsi: 60, minFixturePressurePsi: 20 } } });
    function report() {
      const result = new PipeHydraulicsEngine().report(m.head, CW.id);
      if (result?.kind !== "water") throw new Error("Expected a water report");
      return result;
    }
    expect(report().pass).toBeNull();
    expect(report().fittings[0]?.paths).toEqual([]);
    expect(report().warnings).toContainEqual({ elementId: f.id, message: expect.stringMatching(/loss/i) });
    m.ok({ type: "set_fitting_coefficient", fittingId: f.id, role: "body", c: 0.4, by: "Test", at: "2026-10-19T00:00:00.000Z" });
    expect(report().pass).toBe(true);
    expect(report().fittings[0]?.paths[0]?.k).toBe(0.4);
    expect(report().warnings.some((w) => w.elementId === f.id && /loss/i.test(w.message))).toBe(false);
  });
});
