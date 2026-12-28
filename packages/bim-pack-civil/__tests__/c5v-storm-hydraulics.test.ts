/**
 * @jest-environment node
 *
 * Issue #316 — Stormwater Hydraulics & Hydrology test suite (100% synthetic data):
 * - Hydrology: Kirpich & TR-55 Tc, 2D IDF bilinear lookup, composite C, calc plugin.
 * - HEC-22: circular & box partial/surcharged flow, multi-branch storm network with
 *   roof-leader tie-in (Tc + pipe travel time, IDF drop, HGL/EGL backwater), profile
 *   series, standalone calc, and 3 hydraulic lint rules (flag & clear).
 * - Inlets: HEC-22 gutter spread, sag weir/orifice with clogging, on-grade grate/curb/
 *   combo efficiency, standard 1D curves, calc plugin, and live `ChartKind` markers.
 * - Detention: TR-55 CN runoff & SCS curvilinear hydrograph, Modified Puls pond &
 *   underground chamber routing (attenuation + volume conservation), HEC-14 riprap
 *   apron sizing, detention calc plugin, and EPA SWMM 5 `.inp` adapter export.
 */
import { runInNewContext } from "node:vm";
import { runPackLint } from "@permitzip/bim-pack";
import { isCalcUnit, type CalcContext } from "@permitzip/bim-pack/runtime";
import {
  DETENTION_ROUTING_CALC,
  DETENTION_ROUTING_EXAMPLE,
  SWMM_ANALYSIS_SPEC,
  buildSwmmInp,
  routeDetentionBasin,
  sizeRiprapApron,
  tr55RunoffDepthIn,
  tr55UnitHydrograph,
} from "../src/detention";
import {
  GRAVITY_FPS2,
  HEC22_HGL_CALC,
  HEC22_HGL_EXAMPLE,
  HGL_SURCHARGE_RULE,
  HYDRAULIC_LINT_RULES,
  PIPE_UNDERSIZED_RULE,
  VELOCITY_OUT_OF_RANGE_RULE,
  boxPartialFlow,
  circularPartialFlow,
  solveStormHydraulics,
  stormProfileHydraulicSeries,
} from "../src/hec22";
import {
  DEFAULT_IDF_CURVES,
  TIME_OF_CONCENTRATION_CALC,
  TIME_OF_CONCENTRATION_EXAMPLE,
  compositeRunoffCoefficient,
  computeTimeOfConcentration,
  kirpichTcMin,
  lookupIdfIntensity,
  tr55ChannelFlowMin,
  tr55ShallowConcentratedMin,
  tr55SheetFlowMin,
} from "../src/hydrology";
import { CIVIL_CLASS, CIVIL_PARAM } from "../src/ids";
import {
  INLET_CAPACITY_CALC,
  INLET_CAPACITY_CHART_KIND,
  INLET_CAPACITY_EXAMPLE,
  STANDARD_INLET_CURVES,
  evaluateGrateInletSag,
  evaluateInletCapacity,
  gutterSpreadFt,
  lookupRequiredInletHead,
  lookupStandardInletCapacity,
} from "../src/inlets";
import { CIVIL_SET, FT, commit, segmentOf, syntheticSiteModel } from "./fixtures/synthetic-site";

const TEST_CALC_CTX: CalcContext = {
  code: null,
  criteria: {
    id: "test-criteria",
    version: "1.0.0",
    title: "Synthetic Test Criteria",
    electrical: {
      branchVoltageDropPct: 3,
      feederVoltageDropPct: 2,
      combinedVoltageDropPct: 5,
      powerFactor: 0.9,
      ambientC: 30,
    },
  },
  model: null,
};

function runHydraulicLint(model: ReturnType<typeof syntheticSiteModel>) {
  const hydraulicIds = new Set(HYDRAULIC_LINT_RULES.map((r) => r.id));
  return runPackLint(model, CIVIL_SET).filter((f) => hydraulicIds.has(f.rule));
}

describe("hydrology: Kirpich, TR-55 Tc, IDF curves, composite C", () => {
  it("matches hand-checked Kirpich and TR-55 travel-time equations", () => {
    // Kirpich: 0.0078 * 600^0.77 * 0.02^(-0.385) = 4.8459 min -> floored at 5 min.
    expect(kirpichTcMin(600, 0.02)).toBeCloseTo(4.8459, 3);
    const floored = computeTimeOfConcentration({ method: "kirpich", lengthFt: 600, slopeFtPerFt: 0.02 });
    expect(floored.floorApplied).toBe(true);
    expect(floored.tcMin).toBe(5);

    // Kirpich above 5 min floor: 0.0078 * 1200^0.77 * 0.01^(-0.385) = 10.792 min.
    const longer = computeTimeOfConcentration({ method: "kirpich", lengthFt: 1200, slopeFtPerFt: 0.01 });
    expect(longer.floorApplied).toBe(false);
    expect(longer.tcMin).toBeCloseTo(10.792, 2);

    // TR-55 sheet flow: 60 * 0.007 * (0.15 * 100)^0.8 / (3.0^0.5 * 0.02^0.4) = 10.1193 min.
    const sheetMin = tr55SheetFlowMin(0.15, 100, 3.0, 0.02);
    expect(sheetMin).toBeCloseTo(10.1193, 3);

    // TR-55 shallow concentrated: paved V = 20.3282 * sqrt(0.01) = 2.03282 fps -> 300 / (60 * V) = 2.4596 min.
    const shallowPaved = tr55ShallowConcentratedMin(300, 0.01, "paved");
    expect(shallowPaved).toBeCloseTo(2.4596, 3);
    const shallowUnpaved = tr55ShallowConcentratedMin(300, 0.01, "unpaved");
    expect(shallowUnpaved).toBeCloseTo(3.0989, 3);
    expect(shallowUnpaved).toBeGreaterThan(shallowPaved);

    // TR-55 channel flow: V = (1.485919 / 0.015) * 0.5^(2/3) * 0.01^0.5 = 6.2405 fps -> 1.0683 min.
    const channelMin = tr55ChannelFlowMin(400, 0.5, 0.01, 0.015);
    expect(channelMin).toBeCloseTo(1.0683, 3);

    const multi = computeTimeOfConcentration({
      method: "tr55",
      segments: [
        { kind: "sheet", manningN: 0.15, lengthFt: 100, p2In: 3.0, slopeFtPerFt: 0.02 },
        { kind: "shallow_concentrated", lengthFt: 300, slopeFtPerFt: 0.01, surface: "paved" },
        { kind: "channel", lengthFt: 400, hydraulicRadiusFt: 0.5, slopeFtPerFt: 0.01, manningN: 0.015 },
      ],
    });
    expect(multi.segments).toHaveLength(3);
    expect(multi.tcMin).toBeCloseTo(sheetMin + shallowPaved + channelMin, 6);
    expect(multi.warnings).toEqual([]);
  });

  it("evaluates 2D IDF curves via bilinear lookupTable2D and computes area-weighted composite C", () => {
    expect(lookupIdfIntensity(DEFAULT_IDF_CURVES, 10, 5).intensityInPerHr).toBeCloseTo(6.1, 6);
    expect(lookupIdfIntensity(DEFAULT_IDF_CURVES, 10, 10).intensityInPerHr).toBeCloseTo(4.92, 6);
    // Midpoint duration interpolation on 10-yr curve: (6.10 + 4.92) / 2 = 5.51 in/h.
    expect(lookupIdfIntensity(DEFAULT_IDF_CURVES, 10, 7.5).intensityInPerHr).toBeCloseTo(5.51, 6);
    // Return-period interpolation halfway between 10-yr (6.10) and 25-yr (6.95) at 5 min -> 6.525 in/h.
    expect(lookupIdfIntensity(DEFAULT_IDF_CURVES, 17.5, 5).intensityInPerHr).toBeCloseTo(6.525, 6);

    const comp = compositeRunoffCoefficient([
      { label: "Parking", areaFt2: 30000, surface: "paved" },
      { label: "Lawn", areaFt2: 10000, surface: "lawn_heavy_average" },
    ]);
    // (30000 * 0.95 + 10000 * 0.20) / 40000 = 0.7625 exact.
    expect(comp.compositeC).toBeCloseTo(0.7625, 6);
    expect(comp.totalAreaFt2).toBe(40000);
    expect(comp.breakdown).toHaveLength(2);
    expect(comp.breakdown[0]?.weightPct).toBeCloseTo(75, 6);
  });

  it("runs TIME_OF_CONCENTRATION_CALC with valid calc units and citations", () => {
    const res = TIME_OF_CONCENTRATION_CALC.execute(TIME_OF_CONCENTRATION_EXAMPLE, TEST_CALC_CTX);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    for (const v of res.output.values) {
      if (v.unit !== null) expect(isCalcUnit(v.unit)).toBe(true);
    }
    const tcVal = res.output.values.find((v) => v.key === "tc_min");
    expect(typeof tcVal?.value === "number" && tcVal.value > 10).toBe(true);
    const idfVal = res.output.values.find((v) => v.key === "idf_intensity_in_per_h");
    expect(typeof idfVal?.value === "number" && idfVal.value > 3 && idfVal.value < 6).toBe(true);
  });
});

describe("hec22: partial flow, multi-branch backwater HGL/EGL, profile series, and lint rules", () => {
  it("solves circular and box partial-flow and surcharged hydraulics accurately", () => {
    // 18 in. (1.5 ft) RCP at 0.5%, n = 0.013.
    const fullCheck = circularPartialFlow(1.5, 0.005, 0.013, 0);
    expect(fullCheck.fullCapacityCfs).toBeCloseTo(7.4271, 3);

    // Exact half-full symmetry check: Q = 0.5 * Q_full -> dn = D/2 = 0.75 ft, V = V_full.
    const half = circularPartialFlow(1.5, 0.005, 0.013, fullCheck.fullCapacityCfs / 2);
    expect(half.surcharged).toBe(false);
    expect(half.normalDepthFt).toBeCloseTo(0.75, 5);
    expect(half.velocityFps).toBeCloseTo(fullCheck.fullVelocityFps, 4);
    expect(half.velocityHeadFt).toBeCloseTo((half.velocityFps * half.velocityFps) / (2 * GRAVITY_FPS2), 6);
    expect(half.frictionSlopeFtPerFt).toBeCloseTo(0.005, 5);
    expect(half.criticalDepthFt).toBeGreaterThan(0.5);
    expect(half.criticalDepthFt).toBeLessThan(1.2);

    // Surcharged pressure flow: Q = 10 cfs > 7.4271 cfs.
    const surcharged = circularPartialFlow(1.5, 0.005, 0.013, 10.0);
    expect(surcharged.surcharged).toBe(true);
    expect(surcharged.normalDepthFt).toBe(1.5);
    const fullArea = (Math.PI * 1.5 * 1.5) / 4;
    expect(surcharged.velocityFps).toBeCloseTo(10.0 / fullArea, 5);
    expect(surcharged.frictionSlopeFtPerFt).toBeCloseTo(0.005 * Math.pow(10.0 / fullCheck.fullCapacityCfs, 2), 5);

    // Rectangular box culvert: 4 ft × 3 ft at 0.5%, n = 0.013, Q = 40 cfs.
    const box = boxPartialFlow(4.0, 3.0, 0.005, 0.013, 40.0);
    expect(box.surcharged).toBe(false);
    const expectedDc = Math.cbrt((40 * 40) / (GRAVITY_FPS2 * 4 * 4));
    expect(box.criticalDepthFt).toBeCloseTo(expectedDc, 5);
    expect(box.normalDepthFt).toBeGreaterThan(0.5);
    expect(box.normalDepthFt).toBeLessThan(3.0);
    expect(box.frictionSlopeFtPerFt).toBeCloseTo(0.005, 4);
  });

  it("solves multi-branch storm network with roof-leader tie-in, Tc accumulation, IDF drop, HGL/EGL backwater, and profile series", () => {
    let model = syntheticSiteModel("c5v-hydraulics-branch");
    // Steepen outfall invert to 93.5 ft so P103 (200 ft) has a healthy 0.75% slope,
    // and add a roof-leader catchment C_ROOF tied directly into MH1.
    model = commit(model, {
      type: "set_element_values",
      elementIds: ["OF1"],
      values: { [CIVIL_PARAM.invertElevation]: 93.5 * FT },
    });
    model = commit(model, {
      type: "create_zone",
      zoneId: "C_ROOF",
      name: "Building Roof Leader",
      purpose: "drainage_catchment",
      outline: {
        levelId: "lvl-site",
        outline: [
          { x: 150 * FT, y: -150 * FT },
          { x: 250 * FT, y: -150 * FT },
          { x: 250 * FT, y: -50 * FT },
          { x: 150 * FT, y: -50 * FT },
        ],
      },
      servedBy: "MH1",
    });
    model = commit(model, { type: "set_element_class", elementIds: ["C_ROOF"], classId: CIVIL_CLASS.catchment });
    model = commit(model, { type: "set_element_values", elementIds: ["C_ROOF"], values: { [CIVIL_PARAM.surface]: "roof" } });

    const res = solveStormHydraulics(model.elements, { returnPeriodYr: 10, useIdf: true, minInletTimeMin: 5 });
    expect(res.pipeCapacity).toHaveLength(3);
    expect(res.hgl).toHaveLength(3);

    const p101Id = segmentOf(model, "P101");
    const p102Id = segmentOf(model, "P102");
    const p103Id = segmentOf(model, "P103");
    const cap101 = res.pipeCapacity.find((p) => p.pipeId === p101Id)!;
    const cap102 = res.pipeCapacity.find((p) => p.pipeId === p102Id)!;
    const cap103 = res.pipeCapacity.find((p) => p.pipeId === p103Id)!;

    // Upstream inlets start at 5.0 min; MH1 accumulates downstream pipe travel time so Tc > 5 min and IDF intensity drops.
    expect(cap101.inletTimeMin).toBeCloseTo(5.0, 5);
    expect(cap101.pipeTimeMin).toBeGreaterThan(0.3);
    expect(cap103.inletTimeMin).toBeCloseTo(Math.max(cap101.inletTimeMin + cap101.pipeTimeMin, cap102.inletTimeMin + cap102.pipeTimeMin), 5);
    expect(cap103.inletTimeMin).toBeGreaterThan(5.0);
    expect(cap103.intensityInPerHr).toBeLessThan(cap101.intensityInPerHr);

    // Roof-leader tie-in increases incremental area/CA at MH1 above zero.
    expect(cap103.incAc).toBeCloseTo(10000 / 43560, 4);
    expect(cap103.totalAc).toBeCloseTo(cap101.totalAc + cap102.totalAc + cap103.incAc, 5);
    expect(cap103.accumCa).toBeCloseTo(cap101.accumCa + cap102.accumCa + cap103.incrCa, 5);

    // Hand-checked HEC-22 backwater energy conservation on outfall run P103.
    const hgl103 = res.hgl.find((h) => h.pipeId === p103Id)!;
    const hgl101 = res.hgl.find((h) => h.pipeId === p101Id)!;
    expect(hgl103.hglOutFt).toBeCloseTo(93.5 + 1.5, 4); // default crown control at outfall
    expect(hgl103.eglOutFt).toBeCloseTo(hgl103.hglOutFt + hgl103.velHeadFt, 5);
    expect(hgl103.pipeLossFt).toBeCloseTo(hgl103.sfFtPerFt * hgl103.lengthFt, 5);
    expect(hgl103.eglInFt).toBeGreaterThanOrEqual(hgl103.eglOutFt + hgl103.pipeLossFt - 1e-6);
    expect(hgl103.eaFt).toBeGreaterThan(0);
    expect(hgl103.eglAdjFt).toBeCloseTo(hgl103.eglInFt + hgl103.eaFt, 6);
    expect(hgl103.freeboardFt).toBeCloseTo((hgl103.usTocFt ?? 0) - hgl103.eglAdjFt, 6);
    // Upstream branch HGL >= downstream MH1 adjusted EGL minus velocity head.
    expect(hgl101.eglOutFt).toBeGreaterThanOrEqual(hgl103.eglAdjFt - 1e-6);

    // Profile overlay series for profile views.
    const stations = new Map<string, number>([
      ["OF1", 0],
      ["MH1", 200 * FT],
      ["I1", 350 * FT],
    ]);
    const hglOnly = stormProfileHydraulicSeries(res, stations, { returnPeriodYr: 10 });
    expect(hglOnly).toHaveLength(1);
    expect(hglOnly[0]).toMatchObject({ label: "10-YR HGL", style: "dashed", pen: "medium" });
    expect(hglOnly[0]!.points.length).toBeGreaterThanOrEqual(4);

    expect(stormProfileHydraulicSeries(res, Object.fromEntries(stations), { returnPeriodYr: 10 })).toEqual(hglOnly);
    const otherRealm = runInNewContext("new Map(stations)", { stations });
    expect(stormProfileHydraulicSeries(res, otherRealm, { returnPeriodYr: 10 })).toEqual(hglOnly);
    expect(stormProfileHydraulicSeries(res, Object.create(Object.fromEntries(stations)))).toEqual([]);

    const withEgl = stormProfileHydraulicSeries(res, stations, { returnPeriodYr: 10, includeEgl: true });
    expect(withEgl).toHaveLength(2);
    expect(withEgl[1]).toMatchObject({ label: "10-YR EGL", style: "halftone", pen: "thin" });

    // Standalone HEC-22 HGL calc executes cleanly with valid units.
    const calcRun = HEC22_HGL_CALC.execute(HEC22_HGL_EXAMPLE, TEST_CALC_CTX);
    expect(calcRun.ok).toBe(true);
    if (calcRun.ok) {
      for (const v of calcRun.output.values) {
        if (v.unit !== null) expect(isCalcUnit(v.unit)).toBe(true);
      }
      expect(calcRun.output.steps).toHaveLength(2);
    }
  });

  it("flags HGL surcharge, undersized pipe, and out-of-range velocity via LintEngine and clears when fixed", () => {
    // Default synthetic site has flat 0.05% P103 (undersized & surcharges) and low-velocity / high-HGL issues.
    const defective = syntheticSiteModel("c5v-hydraulics-lint-defect");
    const findings = runHydraulicLint(defective);
    const rules = new Set(findings.map((f) => f.rule));
    expect(rules.has(PIPE_UNDERSIZED_RULE)).toBe(true);
    expect(rules.has(HGL_SURCHARGE_RULE)).toBe(true);

    // Also trigger VELOCITY_OUT_OF_RANGE (> 10 fps) by making I2->MH1 very steep (10% slope: I2 inv 105 -> MH1 inv 95).
    const steep = commit(defective, {
      type: "set_element_values",
      elementIds: ["I2"],
      values: { [CIVIL_PARAM.rimElevation]: 112 * FT, [CIVIL_PARAM.invertElevation]: 105 * FT },
    });
    const steepFindings = runHydraulicLint(steep);
    expect(steepFindings.some((f) => f.rule === VELOCITY_OUT_OF_RANGE_RULE)).toBe(true);

    // Fix the site: lower OF1 to 92.0 ft (1.5% slope on 18 in. P103 -> 12.86 cfs capacity > 6.5 cfs, V ~ 6 fps)
    // and ensure rims give ample freeboard (> 2 ft above HGL).
    let fixed = commit(defective, {
      type: "set_element_values",
      elementIds: ["OF1"],
      values: { [CIVIL_PARAM.invertElevation]: 92.0 * FT },
    });
    fixed = commit(fixed, {
      type: "set_element_values",
      elementIds: ["MH1"],
      values: { [CIVIL_PARAM.rimElevation]: 101.0 * FT, [CIVIL_PARAM.invertElevation]: 95.0 * FT },
    });
    fixed = commit(fixed, {
      type: "set_element_values",
      elementIds: ["I1"],
      values: { [CIVIL_PARAM.rimElevation]: 102.0 * FT, [CIVIL_PARAM.invertElevation]: 96.5 * FT },
    });
    fixed = commit(fixed, {
      type: "set_element_values",
      elementIds: ["I2"],
      values: { [CIVIL_PARAM.rimElevation]: 102.0 * FT, [CIVIL_PARAM.invertElevation]: 96.2 * FT },
    });

    const afterFix = runHydraulicLint(fixed);
    expect(afterFix.filter((f) => f.rule === PIPE_UNDERSIZED_RULE)).toEqual([]);
    expect(afterFix.filter((f) => f.rule === HGL_SURCHARGE_RULE)).toEqual([]);
    expect(afterFix.filter((f) => f.rule === VELOCITY_OUT_OF_RANGE_RULE)).toEqual([]);
  });
});

describe("inlets: HEC-22 gutter spread, sag/on-grade capacity, standard curves, and live ChartKind", () => {
  it("computes HEC-22 Eq. 4-2 gutter spread and sag weir/orifice capacities with clogging", () => {
    // T = (2.0 * 0.016 / (0.56 * 0.02^1.67 * 0.01^0.5))^(1/2.67) = 9.3676 ft.
    expect(gutterSpreadFt(2.0, 0.01, 0.02, 0.016)).toBeCloseTo(9.3676, 3);

    // Sag grate: 2.0 ft² open area, 6.0 ft perimeter.
    const weir = evaluateGrateInletSag(0.2, 2.0, 6.0, 0);
    expect(weir.regime).toBe("weir");
    expect(weir.capacityCfs).toBeCloseTo(3.0 * 6.0 * Math.pow(0.2, 1.5), 5);

    const orifice = evaluateGrateInletSag(1.2, 2.0, 6.0, 0);
    expect(orifice.regime).toBe("orifice");
    expect(orifice.capacityCfs).toBeCloseTo(0.67 * 2.0 * Math.sqrt(2 * GRAVITY_FPS2 * 1.2), 5);

    // 50% clogging halves capacity cleanly.
    const clogged = evaluateGrateInletSag(1.2, 2.0, 6.0, 0.5);
    expect(clogged.capacityCfs).toBeCloseTo(orifice.capacityCfs * 0.5, 6);
  });

  it.each<Record<string, number | boolean>>([{}, { autoZoom: false }, { maxHeadFt: 0.4, maxFlowCfs: 3 }])("keeps every inlet curve and marker at the same physical head and flow: %j", (params) => {
    const model = syntheticSiteModel("c5v-inlet-chart-metric");
    const metric = { ...model, settings: { ...model.settings, unitSystem: "metric" as const } };
    const us = INLET_CAPACITY_CHART_KIND.evaluate(model, params);
    const si = INLET_CAPACITY_CHART_KIND.evaluate(metric, params);
    if ("reason" in us || "reason" in si) throw new Error("Expected an inlet chart in both systems");
    expect(us.x.label).toBe("Head above grate (ft)");
    expect(us.y.label).toBe("Inlet capacity (cfs)");
    expect(si.x.label).toBe("Head above grate (mm)");
    expect(si.y.label).toBe("Inlet capacity (L/s)");
    for (const key of ["max", "step"] as const) {
      expect(si.x[key]).toBeCloseTo(us.x[key] * 304.8, 9);
      expect(si.y[key]).toBeCloseTo(us.y[key] * 28.316846592, 9);
    }
    expect(si.note).toContain(" mm");
    expect(si.series[0]?.label).toBe("609.6 × 609.6 mm Grate (sag)");
    expect(si.series[3]?.label).toBe("1828.8 mm Combo Inlet (sag)");
    for (const [i, curve] of us.series.entries()) {
      const plotted = si.series[i]!;
      expect(plotted.id).toBe(curve.id);
      expect(plotted.points).toHaveLength(curve.points.length);
      for (const [j, pt] of curve.points.entries()) {
        expect(plotted.points[j]!.x).toBeCloseTo(pt.x * 304.8, 9);
        expect(plotted.points[j]!.y).toBeCloseTo(pt.y * 28.316846592, 9);
      }
    }
    for (const [i, marker] of us.markers.entries()) {
      const plotted = si.markers[i]!;
      expect(plotted.at.x).toBeCloseTo(marker.at.x * 304.8, 9);
      expect(plotted.at.y).toBeCloseTo(marker.at.y * 28.316846592, 9);
      expect(plotted.label).toContain(`${plotted.at.y.toFixed(1)} L/s @ ${plotted.at.x.toFixed(1)} mm`);
    }
  });

  it("evaluates on-grade and sag inlets, standard 1D curves, calc plugin, and INLET_CAPACITY_CHART_KIND", () => {
    const onGrade = evaluateInletCapacity({
      placement: "on_grade",
      inletType: "grate",
      flowCfs: 2.5,
      longitudinalSlope: 0.015,
      crossSlope: 0.02,
      maxSpreadFt: 8.0,
    });
    expect(onGrade.interceptedCfs + onGrade.bypassCfs).toBeCloseTo(2.5, 6);
    expect(onGrade.efficiencyPct).toBeGreaterThan(50);
    expect(onGrade.efficiencyPct).toBeLessThanOrEqual(100);
    expect(onGrade.spreadFt).toBeGreaterThan(8.0);
    expect(onGrade.spreadOk).toBe(false);

    const combo = evaluateInletCapacity({
      placement: "on_grade",
      inletType: "combo",
      flowCfs: 2.5,
      longitudinalSlope: 0.015,
      crossSlope: 0.02,
      curbLengthFt: 6.0,
      grateLengthFt: 2.0,
    });
    expect(combo.efficiencyPct).toBeGreaterThan(onGrade.efficiencyPct);

    // Standard lookup curves round-trip head <-> flow via lookupTable1D.
    expect(Object.keys(STANDARD_INLET_CURVES)).toEqual(["grate_24x24", "grate_24x36", "combo_4ft", "combo_6ft"]);
    const capAtHalfFt = lookupStandardInletCapacity("grate_24x24", 0.5);
    expect(capAtHalfFt).toBeGreaterThan(5);
    expect(lookupRequiredInletHead("grate_24x24", capAtHalfFt)).toBeCloseTo(0.5, 4);

    // Calc plugin check.
    const calcRes = INLET_CAPACITY_CALC.execute(INLET_CAPACITY_EXAMPLE, TEST_CALC_CTX);
    expect(calcRes.ok).toBe(true);
    if (calcRes.ok) {
      for (const v of calcRes.output.values) {
        if (v.unit !== null) expect(isCalcUnit(v.unit)).toBe(true);
      }
    }

    // Live ChartKind check on synthetic site (I1 and I2 marked with operating points).
    const model = syntheticSiteModel("c5v-inlet-chart");
    const chart = INLET_CAPACITY_CHART_KIND.evaluate(model, { curve: "grate_24x24" });
    expect("reason" in chart).toBe(false);
    if ("reason" in chart) return;
    expect(chart.series).toHaveLength(4);
    expect(chart.markers).toHaveLength(2);
    for (const m of chart.markers) {
      expect(m.at.x).toBeGreaterThan(0);
      expect(m.at.x).toBeLessThanOrEqual(chart.x.max);
      expect(m.at.y).toBeGreaterThan(0);
      expect(m.at.y).toBeLessThanOrEqual(chart.y.max);
    }
  });
});

describe("detention: TR-55 CN runoff, Modified Puls pond & chamber routing, riprap apron, and SWMM export", () => {
  it("computes TR-55 CN runoff and volume-conserving SCS unit hydrograph", () => {
    // P = 5.0 in, CN = 80 -> S = 2.5 in, Ia = 0.5 in, Q = 4.5^2 / 7.0 = 2.892857 in.
    const r = tr55RunoffDepthIn(5.0, 80);
    expect(r.retentionSIn).toBeCloseTo(2.5, 6);
    expect(r.initialAbstractionIn).toBeCloseTo(0.5, 6);
    expect(r.runoffDepthIn).toBeCloseTo(20.25 / 7.0, 6);
    expect(tr55RunoffDepthIn(0.4, 80).runoffDepthIn).toBe(0);

    const uh = tr55UnitHydrograph(3.0, r.runoffDepthIn, 15, 1);
    expect(uh.peakCfs).toBeGreaterThan(0);
    // Verify exact trapezoidal volume integration matches area * depth.
    let integratedFt3 = 0;
    for (let i = 1; i < uh.points.length; i++) {
      const a = uh.points[i - 1]!;
      const b = uh.points[i]!;
      integratedFt3 += 0.5 * (a.flowCfs + b.flowCfs) * (b.timeMin - a.timeMin) * 60;
    }
    expect(integratedFt3).toBeCloseTo(uh.volumeFt3, 2);
  });

  it("routes open pond and underground chamber vault with Modified Puls peak attenuation and mass conservation", () => {
    const r = tr55RunoffDepthIn(4.5, 86);
    const uh = tr55UnitHydrograph(2.5, r.runoffDepthIn, 15, 1);

    const pond = routeDetentionBasin({
      inflow: uh.points,
      dtMin: uh.dtMin,
      basin: {
        kind: "pond",
        stages: [
          { stageFt: 90, areaFt2: 4000 },
          { stageFt: 92, areaFt2: 6500 },
          { stageFt: 94, areaFt2: 9500 },
          { stageFt: 96, areaFt2: 13000 },
        ],
      },
      outlets: [
        { kind: "orifice_circular", invertFt: 90, diameterFt: 0.75 },
        { kind: "weir_rectangular", crestFt: 94.5, lengthFt: 6.0 },
      ],
    });
    expect(pond.overflowWarning).toBe(false);
    expect(pond.peakOutflowCfs).toBeLessThan(pond.peakInflowCfs);
    expect(pond.attenuationPct).toBeGreaterThan(40);
    expect(pond.volumeBalanceErrorPct).toBeLessThan(1.0);
    expect(pond.maxStorageFt3).toBeGreaterThan(5000);

    const chambers = routeDetentionBasin({
      inflow: uh.points,
      dtMin: uh.dtMin,
      basin: {
        kind: "underground_chambers",
        invertFt: 90,
        count: 8,
        diameterFt: 4.0,
        lengthFt: 200,
        stoneVoidRatio: 0.4,
      },
      outlets: [
        { kind: "orifice_circular", invertFt: 89.5, diameterFt: 0.85 },
        { kind: "riser_overflow", crestFt: 93.5, diameterFt: 3.0 },
      ],
    });
    expect(chambers.overflowWarning).toBe(false);
    expect(chambers.peakOutflowCfs).toBeLessThan(chambers.peakInflowCfs);
    expect(chambers.attenuationPct).toBeGreaterThan(30);
    expect(chambers.volumeBalanceErrorPct).toBeLessThan(1.0);

    // Calc plugin check.
    const calcRes = DETENTION_ROUTING_CALC.execute(DETENTION_ROUTING_EXAMPLE, TEST_CALC_CTX);
    expect(calcRes.ok).toBe(true);
    if (calcRes.ok) {
      for (const v of calcRes.output.values) {
        if (v.unit !== null) expect(isCalcUnit(v.unit)).toBe(true);
      }
    }
  });

  it("sizes HEC-14 outfall riprap aprons and generates valid EPA SWMM 5 .inp files", () => {
    const lowTw = sizeRiprapApron({ pipeDiameterFt: 2.0, dischargeCfs: 20, tailwaterFt: 0.5 });
    const highTw = sizeRiprapApron({ pipeDiameterFt: 2.0, dischargeCfs: 20, tailwaterFt: 1.5 });
    expect(lowTw.tailwaterCondition).toBe("low");
    expect(highTw.tailwaterCondition).toBe("high");
    expect(lowTw.upstreamWidthFt).toBeCloseTo(6.0, 6);
    expect(lowTw.downstreamWidthFt).toBeCloseTo(lowTw.upstreamWidthFt + lowTw.apronLengthFt, 5);
    expect(highTw.downstreamWidthFt).toBeCloseTo(highTw.upstreamWidthFt + 0.4 * highTw.apronLengthFt, 5);
    expect(lowTw.d50Ft).toBeGreaterThanOrEqual(0.5);
    expect(lowTw.d50Ft).toBeGreaterThanOrEqual(highTw.d50Ft);

    const model = syntheticSiteModel("c5v-swmm-export");
    const hydraulics = solveStormHydraulics(model.elements, { returnPeriodYr: 10 });
    const inp = buildSwmmInp(hydraulics, { title: "Synthetic Storm Network 10-YR" });

    expect(SWMM_ANALYSIS_SPEC.id).toBe("civil.swmm_dynamic_wave");
    for (const section of [
      "[TITLE]",
      "[OPTIONS]",
      "[RAINGAGES]",
      "[SUBCATCHMENTS]",
      "[SUBAREAS]",
      "[INFILTRATION]",
      "[JUNCTIONS]",
      "[OUTFALLS]",
      "[CONDUITS]",
      "[XSECTIONS]",
      "[TIMESERIES]",
      "[REPORT]",
      "[COORDINATES]",
    ]) {
      expect(inp).toContain(section);
    }
    expect(inp).toContain("MH1");
    expect(inp).toContain("OF1");
    expect(inp).toContain("CIRCULAR");
  });
});
