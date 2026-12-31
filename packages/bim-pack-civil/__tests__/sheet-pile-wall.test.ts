// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Tests for `civil.sheet_pile_wall` (USACE EM 1110-2-2504 / USS Steel Sheet
 * Piling Design Manual / Das Ch. 9) and its live calculation sheet block.
 */
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import { calcSheetRowProblems, calcSheetTemplates } from "@permitzip/bim-kernel/calc-sheets";
import {
  SHEET_PILE_WALL_ID,
  SHEET_PILE_WALL_REFERENCES,
  SHEET_PILE_WALL_SHEET,
  sheetPileWallInputsFromOptions,
  sheetPileWallSheetOptions,
  sheetPileWallSheetSpec,
  solveSheetPileWall,
  type SheetPileWallDetail,
} from "../src";

const CIVIL_SET = PackSet.create(installedFirstPartyPacks());
const runCalc = (inputs: unknown) =>
  runPackCalc(CIVIL_SET, { calc: SHEET_PILE_WALL_ID, inputs });

describe("civil.sheet_pile_wall solver & registry", () => {
  it("runs all 4 hand-worked reference cases deterministically through the calc registry", () => {
    expect(SHEET_PILE_WALL_REFERENCES).toHaveLength(4);
    expect(SHEET_PILE_WALL_REFERENCES.some((c) => c.edge)).toBe(true);

    for (const ref of SHEET_PILE_WALL_REFERENCES) {
      const a = runCalc(ref.inputs);
      const b = runCalc(ref.inputs);
      if (!a.ok || !b.ok) throw new Error(a.ok ? (b.ok ? "" : b.reason) : a.reason);
      expect(a.run.runKey).toBe(b.run.runKey);
      expect(JSON.stringify(a.run)).toBe(JSON.stringify(b.run));
    }
  });

  it("solves cantilever wall in dry sand with surcharge and auto-selects lightest compliant section", () => {
    const res = runCalc({
      wall_type: "cantilever",
      retained_height_ft: 12,
      friction_angle_deg: 32,
      soil_unit_weight_pcf: 120,
      surcharge_psf: 200,
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as SheetPileWallDetail;
    expect(d.earthPressureTheory).toBe("Rankine");
    expect(d.soil.ka).toBeCloseTo(0.3073, 4);
    expect(d.soil.kp).toBeCloseTo(3.2546, 3);
    expect(d.soil.kpDesign).toBeCloseTo(2.1697, 3);
    expect(d.embedment.zeroPressureDepthBelowDredgeFt).toBeCloseTo(2.2546, 3);
    expect(d.embedment.theoreticalEmbedmentFt).toBeCloseTo(16.0415, 3);
    expect(d.embedment.designEmbedmentFt).toBeCloseTo(20.8539, 3);
    expect(d.embedment.totalPileLengthFt).toBeCloseTo(32.8539, 3);
    expect(d.forces.maxMomentKipFtPerFt).toBeCloseTo(39.262, 2);
    expect(d.forces.anchorForceKipPerFt).toBeNull();
    expect(d.section.requiredSxIn3PerFt).toBeCloseTo(14.497, 2);
    expect(d.section.selectedSection).toBe("PZC13");
    expect(d.section.bendingPass).toBe(true);
    expect(d.embedment.embedmentPass).toBe(true);
    expect(d.status).toBe("pass");
  });

  it("solves anchored free-earth bulkhead with balanced GWT, tieback tension, and Rowe note", () => {
    const res = runCalc({
      wall_type: "anchored_free_earth",
      retained_height_ft: 22,
      anchor_depth_ft: 4,
      water_table_depth_ft: 5,
      friction_angle_deg: 34,
      soil_unit_weight_pcf: 120,
      saturated_unit_weight_pcf: 125,
      provided_section: "PZ35",
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as SheetPileWallDetail;
    expect(d.geometry.differentialWaterHeadFt).toBe(0);
    expect(d.piping.applicable).toBe(false);
    expect(d.embedment.theoreticalEmbedmentFt).toBeCloseTo(10.2784, 3);
    expect(d.embedment.designEmbedmentFt).toBeCloseTo(12.3341, 3);
    expect(d.forces.anchorForceKipPerFt).toBeCloseTo(3.8384, 3);
    expect(d.forces.designAnchorForceKipPerFt).toBeCloseTo(4.798, 3);
    expect(d.forces.maxMomentKipFtPerFt).toBeCloseTo(26.807, 2);
    expect(d.forces.roweReductionNote).toContain("Rowe (1952)");
    expect(d.section.selectedSection).toBe("PZ35");
    expect(d.status).toBe("pass");
  });

  it("flags undersized section and insufficient provided embedment as fail", () => {
    const res = runCalc({
      wall_type: "cantilever",
      retained_height_ft: 16,
      friction_angle_deg: 30,
      soil_unit_weight_pcf: 120,
      provided_section: "PZ22",
      provided_embedment_ft: 14,
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as SheetPileWallDetail;
    expect(d.section.bendingPass).toBe(false);
    expect(d.section.bendingUtilization).toBeGreaterThan(1.5);
    expect(d.embedment.embedmentPass).toBe(false);
    expect(d.embedment.embedmentUtilization).toBeGreaterThan(1.9);
    expect(d.status).toBe("fail");
    expect(res.run.issues.filter((i) => i.severity === "error")).toHaveLength(2);
  });

  it("evaluates differential hydrostatic head and emits hydraulic piping advisory/warning", () => {
    const infoCase = runCalc({
      wall_type: "anchored_free_earth",
      retained_height_ft: 16,
      anchor_depth_ft: 3,
      water_table_depth_ft: 4,
      dredge_water_depth_ft: 12,
      friction_angle_deg: 32,
    });
    if (!infoCase.ok) throw new Error(infoCase.reason);
    const dInfo = infoCase.run.detail as SheetPileWallDetail;
    expect(dInfo.piping.applicable).toBe(true);
    expect(dInfo.piping.differentialHeadFt).toBe(8);
    expect(dInfo.piping.safetyFactor).toBeCloseTo(4.826, 2);
    expect(infoCase.run.issues.some((i) => i.severity === "info" && i.message.includes("Unbalanced hydrostatic head"))).toBe(true);

    // Shallow provided embedment with 12 ft unbalanced head triggers piping warning (FS < 2.0).
    const warnCase = runCalc({
      wall_type: "anchored_free_earth",
      retained_height_ft: 18,
      anchor_depth_ft: 3,
      water_table_depth_ft: 2,
      dredge_water_depth_ft: 14,
      friction_angle_deg: 34,
      provided_embedment_ft: 10,
    });
    if (!warnCase.ok) throw new Error(warnCase.reason);
    const dWarn = warnCase.run.detail as SheetPileWallDetail;
    expect(dWarn.piping.safetyFactor).toBeLessThan(2.0);
    expect(warnCase.run.issues.some((i) => i.severity === "warning" && i.message.includes("piping/heave"))).toBe(true);
  });

  it("supports Coulomb wall friction (delta > 0), cohesive c-phi soil, and custom provided_sx_in3_per_ft", () => {
    const coulomb = solveSheetPileWall({
      wall_type: "cantilever",
      retained_height_ft: 12,
      friction_angle_deg: 32,
      wall_friction_deg: 15,
      cohesion_psf: 100,
      provided_sx_in3_per_ft: 25,
    });
    expect(coulomb.detail.earthPressureTheory).toBe("Coulomb");
    expect(coulomb.detail.soil.ka).toBeLessThan(0.3073);
    expect(coulomb.detail.soil.kp).toBeGreaterThan(3.2546);
    expect(coulomb.detail.section.selectionMode).toBe("provided_sx");
    expect(coulomb.detail.section.providedSxIn3PerFt).toBe(25);
    expect(coulomb.detail.status).toBe("pass");

    // High delta > phi/2 emits planar Coulomb warning.
    const highDelta = solveSheetPileWall({
      wall_type: "cantilever",
      retained_height_ft: 10,
      friction_angle_deg: 30,
      wall_friction_deg: 20,
    });
    expect(highDelta.issues.some((i) => i.severity === "warning" && i.message.includes("Coulomb passive"))).toBe(true);
  });

  it("refuses invalid geometry, conflicting section options, and unphysical combinations", () => {
    // Anchored wall missing anchor_depth_ft
    expect(
      runCalc({ wall_type: "anchored_free_earth", retained_height_ft: 18, friction_angle_deg: 32 }).ok,
    ).toBe(false);

    // Cantilever wall given anchor_depth_ft
    expect(
      runCalc({ wall_type: "cantilever", retained_height_ft: 12, anchor_depth_ft: 3, friction_angle_deg: 32 }).ok,
    ).toBe(false);

    // Anchor deeper than retained height
    expect(
      runCalc({ wall_type: "anchored_free_earth", retained_height_ft: 12, anchor_depth_ft: 12, friction_angle_deg: 32 }).ok,
    ).toBe(false);

    // Both provided_section and provided_sx_in3_per_ft
    expect(
      runCalc({
        wall_type: "cantilever",
        retained_height_ft: 12,
        friction_angle_deg: 32,
        provided_section: "PZ27",
        provided_sx_in3_per_ft: 30,
      }).ok,
    ).toBe(false);

    // dredge_water_depth_ft without water_table_depth_ft
    expect(
      runCalc({
        wall_type: "cantilever",
        retained_height_ft: 12,
        dredge_water_depth_ft: 8,
        friction_angle_deg: 32,
      }).ok,
    ).toBe(false);

    // delta >= phi
    expect(
      runCalc({
        wall_type: "cantilever",
        retained_height_ft: 12,
        friction_angle_deg: 30,
        wall_friction_deg: 30,
      }).ok,
    ).toBe(false);
  });
});

describe("civil.sheet_pile_wall live calc sheet template", () => {
  it("registers cleanly in CALC_SHEET_POINT with zero conformance problems", () => {
    expect(calcSheetRowProblems([SHEET_PILE_WALL_SHEET])).toEqual([]);
    const civilTemplates = calcSheetTemplates().filter((t) => t.discipline === "civil");
    expect(civilTemplates.some((t) => t.id === SHEET_PILE_WALL_ID)).toBe(true);
  });

  it("round-trips options cleanly and refuses unknown options", () => {
    const opts = sheetPileWallSheetOptions(
      {
        wall_type: "anchored_free_earth",
        retained_height_ft: 20,
        anchor_depth_ft: 4,
        water_table_depth_ft: 5,
        dredge_water_depth_ft: 11,
        friction_angle_deg: 33,
        provided_section: "PZC26",
        basis: "Geotech Report B-2",
      },
      "SPW-2",
    );
    const parsed = sheetPileWallInputsFromOptions(opts);
    expect("refused" in parsed).toBe(false);

    const spec = sheetPileWallSheetSpec({ options: opts });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;
    expect(spec.title).toContain("SPW-2");
    expect(spec.title).toContain("[PASS]");
    expect(spec.sections?.length).toBeGreaterThanOrEqual(2);

    const refused = sheetPileWallSheetSpec({
      options: { ...opts, bogus_option: 42 },
    });
    expect("refused" in refused).toBe(true);
    if ("refused" in refused) {
      expect(refused.refused).toContain("bogus_option");
    }
  });
});
