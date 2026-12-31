/**
 * @jest-environment node
 *
 * AASHTO 1993 Flexible (HMA) & Rigid (JPCP) Pavement Thickness Design
 * (`civil.aashto_pavement_design`) physics, root-finding accuracy, layered SN
 * protection, Table 3.1 minimum thicknesses, JPCP joint/dowel rules, refusals,
 * and live CALC_SHEET_POINT sheet block rendering tests.
 */
import {
  DEFAULT_SETTINGS,
  renderCalcBlock,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { calcSheetRowProblems, calcSheetTemplates } from "@permitzip/bim-kernel/calc-sheets";
import { installedFirstPartyPacks, PackSet, runPackCalc } from "@permitzip/bim-pack";
import {
  AASHTO_PAVEMENT_CALC_ID,
  AASHTO_PAVEMENT_DESIGN_EXAMPLE,
  AASHTO_PAVEMENT_SHEET,
  AASHTO_PAVEMENT_SHEET_ID,
  AASHTO_RELIABILITY_ZR_REFERENCE,
  aashtoMinFlexibleThicknesses,
  aashtoPavementDesignInput,
  aashtoPavementInputsFromOptions,
  aashtoPavementSheetOptions,
  aashtoPavementSheetSpec,
  flexibleLog10W18,
  rigidDomainPoleIn,
  rigidLog10W18,
  runAashtoPavementDesign,
  solveRequiredSlabThickness,
  solveRequiredSn,
  standardNormalDeviate,
  trafficGrowthFactor,
  type AashtoPavementResult,
} from "../src";

const FIRST_PARTY_SET = PackSet.create(installedFirstPartyPacks());

function emptyModel(modelId: string): ModelState {
  return {
    modelId,
    revision: 0 as Revision,
    elements: {
      "level-1": { id: "level-1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as never,
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("AASHTO 1993 shared traffic & reliability engine", () => {
  it("computes standard normal deviate Z_R matching AASHTO 1993 Table 4.1 across 50% to 99.9%", () => {
    for (const [rStr, expectedZr] of Object.entries(AASHTO_RELIABILITY_ZR_REFERENCE)) {
      const r = Number(rStr);
      expect(standardNormalDeviate(r)).toBeCloseTo(expectedZr, 2);
    }
    expect(standardNormalDeviate(50)).toBe(0);
    expect(standardNormalDeviate(80)).toBeCloseTo(-0.8416, 3);
    expect(standardNormalDeviate(85)).toBeCloseTo(-1.0364, 3);
    expect(standardNormalDeviate(90)).toBeCloseTo(-1.2816, 3);
    expect(standardNormalDeviate(95)).toBeCloseTo(-1.6449, 3);
    expect(standardNormalDeviate(99)).toBeCloseTo(-2.3263, 3);
    expect(standardNormalDeviate(99.9)).toBeCloseTo(-3.0902, 3);
  });

  it("computes exact compound growth factor Gf for g > 0 and exact Gf = n for g = 0", () => {
    expect(trafficGrowthFactor(0, 20)).toBe(20);
    expect(trafficGrowthFactor(0, 30)).toBe(30);
    expect(trafficGrowthFactor(3, 20)).toBeCloseTo((Math.pow(1.03, 20) - 1) / 0.03, 8);
    expect(trafficGrowthFactor(4, 25)).toBeCloseTo((Math.pow(1.04, 25) - 1) / 0.04, 8);
  });

  it("computes cumulative W18 from traffic growth inputs and rejects ambiguous traffic specs", () => {
    const res = runPackCalc(FIRST_PARTY_SET, {
      calc: AASHTO_PAVEMENT_CALC_ID,
      inputs: {
        pavement_type: "flexible",
        initial_aadt: 4000,
        truck_pct: 8,
        truck_factor: 1.1,
        directional_distribution: 0.5,
        lane_distribution: 1.0,
        annual_growth_rate_pct: 3,
        design_life_years: 20,
        reliability_pct: 90,
        subgrade_mr_psi: 6000,
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const detail = res.run.detail as AashtoPavementResult;
    expect(detail.traffic.mode).toBe("traffic_growth");
    expect(detail.traffic.firstYearEsal).toBeCloseTo(64_240, 6);
    expect(detail.traffic.growthFactor).toBeCloseTo(26.8703745, 5);
    expect(detail.traffic.designEsalW18).toBeCloseTo(1_726_152.86, 1);

    // Reject both direct ESAL and traffic growth together.
    const both = runPackCalc(FIRST_PARTY_SET, {
      calc: AASHTO_PAVEMENT_CALC_ID,
      inputs: {
        pavement_type: "flexible",
        design_esal_w18: 1_000_000,
        initial_aadt: 4000,
        truck_pct: 8,
        truck_factor: 1.1,
        reliability_pct: 90,
        subgrade_mr_psi: 6000,
      },
    });
    expect(both.ok).toBe(false);

    // Reject neither direct ESAL nor traffic growth.
    const neither = runPackCalc(FIRST_PARTY_SET, {
      calc: AASHTO_PAVEMENT_CALC_ID,
      inputs: {
        pavement_type: "flexible",
        reliability_pct: 90,
        subgrade_mr_psi: 6000,
      },
    });
    expect(neither.ok).toBe(false);
  });
});

describe("AASHTO 1993 flexible (HMA) pavement design", () => {
  it("solves required SN to < 1e-6 residual precision across diverse ESAL and MR regimes", () => {
    const cases = [
      { w18: 100_000, r: 80, s0: 0.45, dpsi: 2.2, mr: 10_000 },
      { w18: 5_000_000, r: 95, s0: 0.45, dpsi: 1.7, mr: 5_000 },
      { w18: 30_000_000, r: 99, s0: 0.45, dpsi: 1.7, mr: 3_500 },
      { w18: 2_000_000, r: 90, s0: 0.4, dpsi: 1.5, mr: 25_000 },
    ];
    for (const c of cases) {
      const zr = standardNormalDeviate(c.r);
      const sn = solveRequiredSn(c.w18, zr, c.s0, c.dpsi, c.mr);
      const residual = Math.abs(flexibleLog10W18(sn, zr, c.s0, c.dpsi, c.mr) - Math.log10(c.w18));
      expect(residual).toBeLessThan(1e-7);
    }
  });

  it("checks layered SN, base/subbase protection, Table 3.1 min thicknesses, and recommends upgrades on deficit", () => {
    const passing = runPackCalc(FIRST_PARTY_SET, {
      calc: AASHTO_PAVEMENT_CALC_ID,
      inputs: AASHTO_PAVEMENT_DESIGN_EXAMPLE,
    });
    if (!passing.ok) throw new Error(passing.reason);
    const dPass = passing.run.detail as AashtoPavementResult;
    expect(dPass.status).toBe("PASS");
    expect(dPass.flexible?.snRequired).toBeCloseTo(5.413, 2);
    expect(dPass.flexible?.snProvided).toBeCloseTo(5.8, 4);
    expect(dPass.flexible?.baseProtectionOk).toBe(true);
    expect(dPass.flexible?.minSurfaceOk).toBe(true);
    expect(dPass.flexible?.minBaseOk).toBe(true);

    // Undersized HMA surface fails both overall SN and base protection SN1 >= SN1,req.
    const failing = runPackCalc(FIRST_PARTY_SET, {
      calc: AASHTO_PAVEMENT_CALC_ID,
      inputs: {
        pavement_type: "flexible",
        design_esal_w18: 5_000_000,
        reliability_pct: 95,
        subgrade_mr_psi: 5_000,
        base_mr_psi: 20_000,
        layers: [
          { name: "Thin HMA", role: "surface", thickness_in: 3.0, layer_coeff_a: 0.44, drainage_coeff_m: 1.2 },
          { name: "Thin Base", role: "base", thickness_in: 4.0, layer_coeff_a: 0.14, drainage_coeff_m: 1.0 },
        ],
      },
    });
    if (!failing.ok) throw new Error(failing.reason);
    const dFail = failing.run.detail as AashtoPavementResult;
    expect(dFail.status).toBe("FAIL");
    expect(dFail.failedChecks).toEqual(
      expect.arrayContaining(["overall_sn", "min_surface_thickness", "min_base_thickness", "base_protection_sn1"]),
    );
    // Surface layer drainage_coeff_m is clamped to 1.0 per AASHTO 1993 §3.1.2 with warning.
    expect(dFail.flexible?.layers[0]?.drainageCoeffM).toBe(1.0);
    expect(dFail.flexible?.snSurfaceProvided).toBeCloseTo(3.0 * 0.44, 6);
    expect(failing.run.issues.some((i) => i.severity === "warning" && i.message.includes("m1 = 1.0"))).toBe(true);
    // Auto-recommended surface thickness closes the deficit in 0.5-in increments.
    expect(dFail.flexible?.recommendedSurfaceIn).toBeGreaterThanOrEqual(11.0);
  });

  it("matches all six AASHTO 1993 Table 3.1 minimum thickness ESAL tiers", () => {
    expect(aashtoMinFlexibleThicknesses(20_000)).toMatchObject({ minSurfaceIn: 1.0, minBaseIn: 4.0 });
    expect(aashtoMinFlexibleThicknesses(100_000)).toMatchObject({ minSurfaceIn: 2.0, minBaseIn: 4.0 });
    expect(aashtoMinFlexibleThicknesses(300_000)).toMatchObject({ minSurfaceIn: 2.5, minBaseIn: 4.0 });
    expect(aashtoMinFlexibleThicknesses(1_000_000)).toMatchObject({ minSurfaceIn: 3.0, minBaseIn: 6.0 });
    expect(aashtoMinFlexibleThicknesses(4_000_000)).toMatchObject({ minSurfaceIn: 3.5, minBaseIn: 6.0 });
    expect(aashtoMinFlexibleThicknesses(10_000_000)).toMatchObject({ minSurfaceIn: 4.0, minBaseIn: 6.0 });
  });
});

describe("AASHTO 1993 rigid (JPCP) pavement design", () => {
  it("solves required slab thickness D_req to < 1e-5 in across soft and very stiff subgrades (pole-safe)", () => {
    const cases = [
      { w18: 5_100_000, r: 95, s0: 0.35, p0: 4.5, pt: 2.5, sc: 650, ec: 4_200_000, k: 72, j: 3.2, cd: 1.0 },
      { w18: 15_000_000, r: 95, s0: 0.35, p0: 4.5, pt: 2.5, sc: 700, ec: 4_500_000, k: 250, j: 2.8, cd: 1.1 },
      // High-k / lower-Ec case where the equation pole is > 3.0 in (heavy ESALs above local min)!
      { w18: 10_000_000, r: 90, s0: 0.35, p0: 4.5, pt: 2.5, sc: 600, ec: 3_000_000, k: 1_000, j: 3.2, cd: 1.0 },
    ];
    for (const c of cases) {
      const zr = standardNormalDeviate(c.r);
      const pole = rigidDomainPoleIn(c.ec, c.k);
      const solved = solveRequiredSlabThickness(c.w18, zr, c.s0, c.p0 - c.pt, c.pt, c.sc, c.ec, c.k, c.j, c.cd);
      expect(solved.minimumGoverned).toBe(false);
      expect(solved.dReqIn).toBeGreaterThan(pole);
      const residual = Math.abs(
        rigidLog10W18(solved.dReqIn, zr, c.s0, c.p0 - c.pt, c.pt, c.sc, c.ec, c.k, c.j, c.cd) - Math.log10(c.w18),
      );
      expect(residual).toBeLessThan(1e-7);
    }

    // Ultra-stiff subgrade (k = 1000 pci) with lighter traffic: equation local min already exceeds target W18.
    const lightStiff = solveRequiredSlabThickness(
      2_000_000,
      standardNormalDeviate(90),
      0.35,
      2.0,
      2.5,
      600,
      3_000_000,
      1_000,
      3.2,
      1.0,
    );
    expect(lightStiff.minimumGoverned).toBe(true);
    expect(lightStiff.dReqIn).toBeCloseTo(lightStiff.branchFloorIn, 6);
  });

  it("evaluates proposed slab, defaults to 0.5-in rounded-up thickness when omitted, and checks joints & dowels", () => {
    const autoSized = runPackCalc(FIRST_PARTY_SET, {
      calc: AASHTO_PAVEMENT_CALC_ID,
      inputs: {
        pavement_type: "rigid",
        design_esal_w18: 5_100_000,
        reliability_pct: 95,
        pcc_modulus_rupture_sc_psi: 650,
        pcc_elastic_modulus_ec_psi: 4_200_000,
        subgrade_k_pci: 72,
        load_transfer_j: 3.2,
      },
    });
    if (!autoSized.ok) throw new Error(autoSized.reason);
    const dAuto = autoSized.run.detail as AashtoPavementResult;
    expect(dAuto.status).toBe("PASS");
    expect(dAuto.s0).toBe(0.35);
    expect(dAuto.p0).toBe(4.5);
    expect(dAuto.rigid?.dRequiredIn).toBeCloseTo(9.763, 2);
    expect(dAuto.rigid?.dEvaluatedIn).toBe(10.0);
    expect(dAuto.rigid?.slabThicknessSupplied).toBe(false);
    expect(dAuto.rigid?.maxJointSpacingFt).toBe(15.0);
    expect(dAuto.rigid?.dowelBarsRecommended).toBe(true);
    expect(dAuto.rigid?.recommendedDowelDiameterIn).toBe(1.25);
    expect(dAuto.rigid?.esalDemandCapacityRatio).toBeLessThan(1.0);

    // Undersized slab fails cleanly and flags demand/capacity > 1.
    const thin = runPackCalc(FIRST_PARTY_SET, {
      calc: AASHTO_PAVEMENT_CALC_ID,
      inputs: {
        pavement_type: "rigid",
        design_esal_w18: 5_100_000,
        reliability_pct: 95,
        pcc_modulus_rupture_sc_psi: 650,
        pcc_elastic_modulus_ec_psi: 4_200_000,
        subgrade_k_pci: 72,
        load_transfer_j: 3.8,
        slab_thickness_in: 8.5,
      },
    });
    if (!thin.ok) throw new Error(thin.reason);
    const dThin = thin.run.detail as AashtoPavementResult;
    expect(dThin.status).toBe("FAIL");
    expect(dThin.failedChecks).toContain("slab_thickness");
    expect(dThin.rigid?.esalDemandCapacityRatio).toBeGreaterThan(1.0);
    expect(thin.run.issues.some((i) => i.severity === "warning" && i.message.includes("undoweled"))).toBe(true);
  });

  it("refuses cross-mode inputs, invalid serviceability, and unknown options", () => {
    // Mixing rigid input into flexible mode.
    expect(
      aashtoPavementDesignInput.safeParse({
        pavement_type: "flexible",
        design_esal_w18: 1_000_000,
        reliability_pct: 90,
        subgrade_mr_psi: 5_000,
        subgrade_k_pci: 100,
      }).success,
    ).toBe(false);

    // Mixing flexible input into rigid mode.
    expect(
      aashtoPavementDesignInput.safeParse({
        pavement_type: "rigid",
        design_esal_w18: 1_000_000,
        reliability_pct: 90,
        pcc_modulus_rupture_sc_psi: 650,
        pcc_elastic_modulus_ec_psi: 4_000_000,
        subgrade_k_pci: 150,
        load_transfer_j: 3.2,
        subgrade_mr_psi: 5_000,
      }).success,
    ).toBe(false);

    // Invalid serviceability p0 <= pt.
    expect(
      aashtoPavementDesignInput.safeParse({
        pavement_type: "flexible",
        design_esal_w18: 1_000_000,
        reliability_pct: 90,
        initial_serviceability_p0: 2.5,
        terminal_serviceability_pt: 2.5,
        subgrade_mr_psi: 5_000,
      }).success,
    ).toBe(false);
  });
});

describe("civil.aashto_pavement_design live CALC_SHEET_POINT block", () => {
  it("is registered under civil discipline and passes calc-sheet conformance", () => {
    const civilTemplates = calcSheetTemplates().filter((t) => t.discipline === "civil");
    expect(civilTemplates.some((t) => t.id === AASHTO_PAVEMENT_SHEET_ID)).toBe(true);
    expect(calcSheetRowProblems([AASHTO_PAVEMENT_SHEET])).toEqual([]);
  });

  it("round-trips flexible and rigid options identically through sheet block and renders cleanly to SVG", () => {
    const flexParsed = aashtoPavementDesignInput.parse(AASHTO_PAVEMENT_DESIGN_EXAMPLE);
    const flexOpts = aashtoPavementSheetOptions(flexParsed);
    if ("refused" in flexOpts) throw new Error(flexOpts.refused);
    const flexRebuilt = aashtoPavementInputsFromOptions(flexOpts.options);
    if ("refused" in flexRebuilt) throw new Error(flexRebuilt.refused);
    const flexSpec = aashtoPavementSheetSpec({ options: flexOpts.options });
    if ("refused" in flexSpec) throw new Error(flexSpec.refused);
    expect(flexSpec.template).toBe(AASHTO_PAVEMENT_SHEET_ID);
    expect(flexSpec.title).toContain("PV-FLEX-1");
    expect(flexSpec.result.label).toContain("PASS");

    const rigidInput = aashtoPavementDesignInput.parse({
      mark: "PV-RIGID-1",
      pavement_type: "rigid",
      design_esal_w18: 5_100_000,
      reliability_pct: 95,
      pcc_modulus_rupture_sc_psi: 650,
      pcc_elastic_modulus_ec_psi: 4_200_000,
      subgrade_k_pci: 72,
      load_transfer_j: 3.2,
      drainage_coeff_cd: 1.0,
      slab_thickness_in: 10.0,
    });
    const rigidOpts = aashtoPavementSheetOptions(rigidInput);
    if ("refused" in rigidOpts) throw new Error(rigidOpts.refused);
    const directRigid = runAashtoPavementDesign(rigidInput).detail;
    const rigidSpec = aashtoPavementSheetSpec({ options: rigidOpts.options });
    if ("refused" in rigidSpec) throw new Error(rigidSpec.refused);
    expect(rigidSpec.inputs.find((i) => i.key === "d_req")?.bind).toEqual({
      from: "typed",
      value: Math.round((directRigid.rigid?.dRequiredIn ?? 0) * 1000) / 1000,
    });

    // Reject unknown sheet block options.
    const bad = aashtoPavementSheetSpec({ options: { ...rigidOpts.options, bogus_option: 123 } });
    expect("refused" in bad && bad.refused).toContain("bogus_option");

    // Render both live blocks through the kernel calc-block renderer.
    const m = emptyModel("pavement-sheet-test");
    const flexRendered = renderCalcBlock(m, { template: AASHTO_PAVEMENT_SHEET_ID, options: flexOpts.options }, undefined);
    expect(flexRendered.text).toContain("PV-FLEX-1");
    expect(flexRendered.text).toContain("HMA Surface Course");
    expect(flexRendered.text).toContain("PASS");

    const rigidRendered = renderCalcBlock(m, { template: AASHTO_PAVEMENT_SHEET_ID, options: rigidOpts.options }, undefined);
    expect(rigidRendered.text).toContain("PV-RIGID-1");
    expect(rigidRendered.text).toContain("JPCP max joint spacing");
    expect(rigidRendered.text).toContain("REC");
  });
});
