// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * FHWA HDS-5 (3rd Edition, Publication No. FHWA-HIF-12-026) highway culvert
 * hydraulics: inlet control (Appendix A, Eqs. A.1-A.3 & Table A.1), outlet
 * control (Chapter 3, Eq. 3.4b full-flow energy balance), governing headwater,
 * roadway overtopping/freeboard, outlet velocity, fail-closed input checks,
 * and live calculation sheet block (`CALC_SHEET_POINT`).
 */
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetSpecProblems, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PackSet, installedFirstPartyPacks, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import {
  CULVERT_ENTRANCE_TABLE,
  CULVERT_ENTRANCE_TYPES,
  CULVERT_HYDRAULICS_CALC_ID,
  CULVERT_HYDRAULICS_EXAMPLE,
  CULVERT_HYDRAULICS_REFERENCES,
  CULVERT_HYDRAULICS_SHEET,
  culvertHydraulicsInput,
  culvertHydraulicsSheetOptions,
  culvertHydraulicsSheetSpec,
  runCulvertHydraulics,
  solveCulvertHydraulics,
  type CulvertHydraulicsInput,
} from "../src";

const FIRST_PARTY_SET = PackSet.create(installedFirstPartyPacks());
const EMPTY_MODEL: ModelState = {
  modelId: "culvert-sheet-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

describe("civil.culvert_hydraulics (FHWA HDS-5)", () => {
  it("runs every pinned hand-worked reference case through the real calc registry", () => {
    expect(CULVERT_HYDRAULICS_REFERENCES).toHaveLength(4);
    for (const ref of CULVERT_HYDRAULICS_REFERENCES) {
      const res = runPackCalc(FIRST_PARTY_SET, { calc: CULVERT_HYDRAULICS_CALC_ID, inputs: ref.inputs });
      if (!res.ok) throw new Error(`${ref.label}: ${res.reason}`);
      for (const [key, expected] of Object.entries(ref.expect)) {
        const found = res.run.values.find((v) => v.key === key);
        expect(found).toBeDefined();
        if ("tol" in expected) {
          expect(typeof found?.value).toBe("number");
          expect(Math.abs((found?.value as number) - expected.value)).toBeLessThanOrEqual(expected.tol);
        } else {
          expect(found?.value).toBe(expected.value);
        }
      }
    }
  });

  it("supports all 9 HDS-5 Table A.1 entrance types with matching shape and monotonic headwater", () => {
    expect(CULVERT_ENTRANCE_TYPES).toHaveLength(9);
    for (const entranceType of CULVERT_ENTRANCE_TYPES) {
      const coeffs = CULVERT_ENTRANCE_TABLE[entranceType];
      const base: CulvertHydraulicsInput =
        coeffs.shape === "circular"
          ? {
              shape: "circular",
              diameter_in: 36,
              entrance_type: entranceType,
              flow_cfs: 35,
              length_ft: 80,
              inlet_invert_ft: 100,
              outlet_invert_ft: 98.4,
              tailwater_depth_ft: 1.0,
              roadway_crest_elev_ft: 112,
            }
          : {
              shape: "box",
              span_ft: 6,
              rise_ft: 4,
              entrance_type: entranceType,
              flow_cfs: 130,
              length_ft: 80,
              inlet_invert_ft: 100,
              outlet_invert_ft: 98.4,
              tailwater_depth_ft: 1.5,
              roadway_crest_elev_ft: 112,
            };
      const low = solveCulvertHydraulics(base);
      const high = solveCulvertHydraulics({ ...base, flow_cfs: base.flow_cfs * 2.5 });
      expect(low.inletHwDepthFt).toBeGreaterThan(0);
      expect(high.inletHwDepthFt).toBeGreaterThan(low.inletHwDepthFt);
      expect(high.outletHwDepthFt).toBeGreaterThan(low.outletHwDepthFt);
    }
  });

  it("applies +0.7 * S0 slope factor for mitered-to-slope CMP vs -0.5 * S0 for headwall CMP", () => {
    const common = {
      shape: "circular" as const,
      diameter_in: 36,
      flow_cfs: 30,
      length_ft: 100,
      inlet_invert_ft: 100,
      outlet_invert_ft: 96, // steep 4% slope
      tailwater_depth_ft: 1.0,
      roadway_crest_elev_ft: 110,
    };
    const miteredSteep = solveCulvertHydraulics({ ...common, entrance_type: "cmp_mitered_to_slope" });
    const miteredFlat = solveCulvertHydraulics({ ...common, outlet_invert_ft: 100, entrance_type: "cmp_mitered_to_slope" });
    // +0.7 * S0 makes inlet HW/D higher on steeper positive slope for mitered CMP.
    expect(miteredSteep.inletHwToD - miteredFlat.inletHwToD).toBeCloseTo(0.7 * 0.04, 6);

    const headwallSteep = solveCulvertHydraulics({ ...common, entrance_type: "cmp_headwall" });
    const headwallFlat = solveCulvertHydraulics({ ...common, outlet_invert_ft: 100, entrance_type: "cmp_headwall" });
    // -0.5 * S0 makes inlet HW/D lower on steeper positive slope for standard headwall.
    expect(headwallSteep.inletHwToD - headwallFlat.inletHwToD).toBeCloseTo(-0.5 * 0.04, 6);
  });

  it("interpolates inlet control smoothly across the 3.5 < Q/(A*D^0.5) < 4.0 transition band", () => {
    const D = 3.0;
    const A = (Math.PI * D * D) / 4;
    const qFor = (x: number) => x * A * Math.sqrt(D);
    const runAt = (x: number) =>
      solveCulvertHydraulics({
        shape: "circular",
        diameter_in: 36,
        entrance_type: "concrete_square_edge_headwall",
        flow_cfs: qFor(x),
        length_ft: 80,
        inlet_invert_ft: 100,
        outlet_invert_ft: 98.4,
        tailwater_depth_ft: 1.0,
        roadway_crest_elev_ft: 112,
      });

    const at35 = runAt(3.5);
    const at375 = runAt(3.75);
    const at40 = runAt(4.0);
    expect(at35.inletFlowState).toBe("unsubmerged");
    expect(at375.inletFlowState).toBe("transition");
    expect(at40.inletFlowState).toBe("submerged");
    expect(at375.inletHwToD).toBeCloseTo(0.5 * (at35.inletHwToD + at40.inletHwToD), 6);
  });

  it("handles zero and adverse barrel slopes honestly without fabricating normal depth", () => {
    const zeroSlope = runCulvertHydraulics({
      shape: "circular",
      diameter_in: 36,
      entrance_type: "concrete_square_edge_headwall",
      flow_cfs: 25,
      length_ft: 100,
      inlet_invert_ft: 100.0,
      outlet_invert_ft: 100.0,
      tailwater_depth_ft: 2.5,
      roadway_crest_elev_ft: 108.0,
    });
    expect(zeroSlope.detail.slopeKind).toBe("zero");
    expect(zeroSlope.detail.normalDepthFt).toBeNull();
    expect(zeroSlope.issues.some((i) => i.severity === "warning" && i.message.includes("zero"))).toBe(true);

    const adverse = runCulvertHydraulics({
      shape: "circular",
      diameter_in: 36,
      entrance_type: "concrete_square_edge_headwall",
      flow_cfs: 25,
      length_ft: 100,
      inlet_invert_ft: 100.0,
      outlet_invert_ft: 100.5,
      tailwater_depth_ft: 2.5,
      roadway_crest_elev_ft: 108.0,
    });
    expect(adverse.detail.slopeKind).toBe("adverse");
    expect(adverse.detail.barrelSlopeFtPerFt).toBeCloseTo(-0.005, 6);
    expect(adverse.detail.normalDepthFt).toBeNull();
    // Adverse slope raises outlet control HW relative to zero slope by 0.5 ft.
    expect(adverse.detail.outletHwDepthFt - zeroSlope.detail.outletHwDepthFt).toBeCloseTo(0.5, 4);
    expect(adverse.issues.some((i) => i.severity === "warning" && i.message.includes("adverse"))).toBe(true);
  });

  it("preserves submerged tailwater depth above barrel crown (TW > D) and flags freeboard / scour", () => {
    const highTw = runCulvertHydraulics({
      shape: "circular",
      diameter_in: 36,
      entrance_type: "concrete_square_edge_headwall",
      flow_cfs: 35,
      length_ft: 80,
      inlet_invert_ft: 100.0,
      outlet_invert_ft: 99.2,
      tailwater_depth_ft: 4.5, // > D = 3.0 ft
      roadway_crest_elev_ft: 105.0,
      max_hw_to_d: 2.0,
      min_freeboard_ft: 1.0,
    });
    expect(highTw.detail.outletControlDepthHoFt).toBeCloseTo(4.5, 6);
    expect(highTw.detail.controlRegime).toBe("outlet");
    expect(highTw.detail.overtopped).toBe(false);
    expect(highTw.detail.freeboardPass).toBe(false);
    expect(highTw.detail.passes).toBe(false);
    expect(highTw.issues.some((i) => i.severity === "error" && i.message.includes("freeboard"))).toBe(true);

    // High-velocity steep culvert emits scour warning while passing HW/D and freeboard.
    const steep = runCulvertHydraulics({
      shape: "circular",
      diameter_in: 36,
      entrance_type: "concrete_groove_end_headwall",
      flow_cfs: 55,
      length_ft: 80,
      inlet_invert_ft: 100.0,
      outlet_invert_ft: 96.0,
      tailwater_depth_ft: 0.5,
      roadway_crest_elev_ft: 110.0,
      max_hw_to_d: 1.5,
      max_outlet_velocity_fps: 8.0,
    });
    expect(steep.detail.passes).toBe(true);
    expect(steep.detail.scourWarning).toBe(true);
    expect(steep.issues.some((i) => i.severity === "warning" && i.message.includes("HEC-14"))).toBe(true);
  });

  it("splits total flow evenly across parallel barrels and respects HDPE / explicit manning_n", () => {
    const single = solveCulvertHydraulics({
      shape: "circular",
      barrels: 1,
      diameter_in: 36,
      entrance_type: "concrete_groove_end_headwall",
      flow_cfs: 30,
      length_ft: 100,
      inlet_invert_ft: 100,
      outlet_invert_ft: 99,
      roadway_crest_elev_ft: 108,
      material: "hdpe",
    });
    const twin = solveCulvertHydraulics({
      shape: "circular",
      barrels: 2,
      diameter_in: 36,
      entrance_type: "concrete_groove_end_headwall",
      flow_cfs: 60,
      length_ft: 100,
      inlet_invert_ft: 100,
      outlet_invert_ft: 99,
      roadway_crest_elev_ft: 108,
      manning_n: 0.012,
      manning_n_source: "DOT Table 4.1",
    });
    expect(single.manningN).toBe(0.012);
    expect(twin.barrelFlowCfs).toBe(30);
    expect(twin.hwDepthFt).toBeCloseTo(single.hwDepthFt, 6);
    expect(twin.manningNBasis).toContain("DOT Table 4.1");
  });

  it("fails closed on invalid inputs (non-positive values, missing dimensions, mismatched entrance, crest below invert)", () => {
    const base = { ...CULVERT_HYDRAULICS_EXAMPLE };
    expect(culvertHydraulicsInput.safeParse({ ...base, flow_cfs: 0 }).success).toBe(false);
    expect(culvertHydraulicsInput.safeParse({ ...base, flow_cfs: -10 }).success).toBe(false);
    expect(culvertHydraulicsInput.safeParse({ ...base, length_ft: 0 }).success).toBe(false);
    expect(culvertHydraulicsInput.safeParse({ ...base, diameter_in: -24 }).success).toBe(false);
    expect(culvertHydraulicsInput.safeParse({ ...base, diameter_in: undefined }).success).toBe(false);
    expect(culvertHydraulicsInput.safeParse({ ...base, barrels: 0 }).success).toBe(false);
    expect(culvertHydraulicsInput.safeParse({ ...base, barrels: 1.5 }).success).toBe(false);
    expect(culvertHydraulicsInput.safeParse({ ...base, manning_n: 0 }).success).toBe(false);
    expect(culvertHydraulicsInput.safeParse({ ...base, tailwater_depth_ft: -0.1 }).success).toBe(false);
    expect(culvertHydraulicsInput.safeParse({ ...base, roadway_crest_elev_ft: 99.5 }).success).toBe(false);
    expect(culvertHydraulicsInput.safeParse({ ...base, entrance_type: "box_wingwall_30_to_75" }).success).toBe(false);
    expect(
      culvertHydraulicsInput.safeParse({
        shape: "box",
        span_ft: 6,
        entrance_type: "box_wingwall_30_to_75",
        flow_cfs: 100,
        length_ft: 80,
        inlet_invert_ft: 100,
        outlet_invert_ft: 99,
        roadway_crest_elev_ft: 108,
      }).success,
    ).toBe(false);
    expect(
      culvertHydraulicsInput.safeParse({
        shape: "box",
        span_ft: 6,
        rise_ft: 4,
        entrance_type: "concrete_square_edge_headwall",
        flow_cfs: 100,
        length_ft: 80,
        inlet_invert_ft: 100,
        outlet_invert_ft: 99,
        roadway_crest_elev_ft: 108,
      }).success,
    ).toBe(false);
  });

  it("renders a valid, print-safe live CALC_SHEET_POINT block matching the calc solver exactly", () => {
    const options = culvertHydraulicsSheetOptions(CULVERT_HYDRAULICS_EXAMPLE, "CULV-1 | Main");
    const spec = culvertHydraulicsSheetSpec({ options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(calcSheetSpecProblems(spec)).toEqual([]);

    const rendered = withPackSet(FIRST_PARTY_SET, () => {
      const built = CULVERT_HYDRAULICS_SHEET.build(EMPTY_MODEL, { options });
      if ("refused" in built) throw new Error(built.refused);
      const ev = evaluateCalcSheet(EMPTY_MODEL, built, { tables: { table: () => null }, limits: {} });
      if ("refused" in ev) throw new Error(ev.refused);
      return { ev, block: renderCalcSheet(built, ev) };
    });

    const calc = runCulvertHydraulics(CULVERT_HYDRAULICS_EXAMPLE);
    expect(rendered.ev.missing).toEqual([]);
    expect(rendered.ev.values.hw_to_d).toBeCloseTo(calc.detail.hwToD, 6);
    expect(rendered.ev.values.freeboard_ft).toBeCloseTo(calc.detail.freeboardFt, 6);
    expect(rendered.block.text).toContain("INLET GOVERNS");
    expect(rendered.block.text).toContain("PASS");
    // Pipe characters inside user marks are sanitized so table column counts stay intact.
    expect(rendered.block.text).toContain("CULV-1 / MAIN");

    // Unknown options are refused cleanly.
    const bad = culvertHydraulicsSheetSpec({ options: { ...options, rogue_opt: 123 } });
    expect("refused" in bad && bad.refused).toContain("rogue_opt");
  });
});
