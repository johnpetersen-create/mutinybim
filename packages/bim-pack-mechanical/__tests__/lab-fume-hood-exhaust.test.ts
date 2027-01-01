/**
 * @jest-environment node
 *
 * Tests for `mech.lab_fume_hood_exhaust` (ANSI/ASSP Z9.5 / NFPA 45 / ASHRAE
 * Laboratory Design Guide / IMC §510 laboratory fume hood exhaust, VAV sash
 * diversity, negative room pressurization makeup air, and rooftop stack plume
 * rise calculator), its 4 hand-worked reference cases, and its live calculation
 * sheet block.
 */
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import {
  CALC_OPTION_LENGTH,
  calcSheetTemplate,
  evaluateCalcSheet,
  renderCalcSheet,
} from "@permitzip/bim-kernel/calc-sheets";
import {
  LAB_FUME_HOOD_EXHAUST_CALC_ID,
  LAB_FUME_HOOD_EXHAUST_REFERENCES,
  LAB_FUME_HOOD_EXHAUST_SHEET,
  LAB_FUME_HOOD_EXHAUST_SHEET_ID,
  labFumeHoodExhaustInputSchema,
  labFumeHoodExhaustInputsFromOptions,
  labFumeHoodExhaustSheetOptions,
  labFumeHoodExhaustSheetSpec,
  solveLabFumeHoodExhaust,
  type LabFumeHoodExhaustInput,
  type LabFumeHoodExhaustResult,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "test-lab-fume-hood",
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function runCalc(inputs: unknown) {
  return registry.run({ calc: LAB_FUME_HOOD_EXHAUST_CALC_ID, inputs });
}

describe("mech.lab_fume_hood_exhaust registration and 4 hand-worked reference cases", () => {
  it("registers the calc and all 4 pinned 1.0.0 reference cases in the global registry", () => {
    const reg = registry.get(LAB_FUME_HOOD_EXHAUST_CALC_ID);
    expect(reg).toBeDefined();
    expect(reg?.info.version).toBe("1.0.0");
    expect(reg?.info.domain).toBe("mechanical");
    expect(reg?.info.needsModel).toBe(false);
    expect(reg?.references).toHaveLength(4);
    expect(LAB_FUME_HOOD_EXHAUST_REFERENCES).toHaveLength(4);
    for (const ref of LAB_FUME_HOOD_EXHAUST_REFERENCES) {
      const check = runReferenceCase(registry, ref);
      expect(check.ok).toBe(true);
      if (check.ok) expect(check.mismatches).toEqual([]);
    }
  });

  it("Case 1: Research chemistry VAV lab passes all compliance checks with exact Briggs plume rise & fan power", () => {
    const res = runCalc(LAB_FUME_HOOD_EXHAUST_REFERENCES[0]!.inputs);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as LabFumeHoodExhaustResult;
    expect(d.status).toBe("pass");
    expect(d.overallPass).toBe(true);
    expect(d.failedChecks).toEqual([]);
    expect(d.exhaustDemand.totalPeakHoodCfm).toBeCloseTo(3720.24, 2);
    expect(d.exhaustDemand.diversifiedHoodExhaustCfm).toBeCloseTo(2790.18, 2);
    expect(d.roomBalance.governingExhaustDriver).toBe("fume_hoods");
    expect(d.roomBalance.supplyMakeupCfm).toBeCloseTo(2511.16, 1);
    expect(d.roomBalance.heatingMbh).toBeCloseTo(149.16, 1);
    expect(d.roomBalance.coolingTons).toBeCloseTo(4.52, 2);
    expect(d.ductAndStack.headerDuctVelocityFpm).toBeCloseTo(1578.92, 1);
    expect(d.ductAndStack.stackExitVelocityFpm).toBeCloseTo(3274.05, 1);
    expect(d.ductAndStack.plumeRiseFt).toBeCloseTo(11.63, 2);
    expect(d.ductAndStack.effectiveStackHeightFt).toBeCloseTo(23.63, 2);
    expect(d.fanPower.fanBhp).toBeCloseTo(2.7, 2);
    expect(d.fanPower.fanMotorHp).toBe(3);
    expect(d.fanPower.redundantFanRequired).toBe(true);
  });

  it("Case 2: Legacy CAV lab fails face velocity (> 150 fpm), stack height (< 10 ft), and stack exit velocity (< 3,000 fpm)", () => {
    const res = runCalc(LAB_FUME_HOOD_EXHAUST_REFERENCES[1]!.inputs);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as LabFumeHoodExhaustResult;
    expect(d.status).toBe("fail");
    expect(d.overallPass).toBe(false);
    expect(d.compliance.faceVelocityOk).toBe(false);
    expect(d.compliance.stackHeightOk).toBe(false);
    expect(d.compliance.stackExitVelocityOk).toBe(false);
    expect(d.failedChecks).toEqual(["face_velocity", "stack_height", "stack_exit_velocity"]);
    expect(res.run.issues.filter((i) => i.severity === "error")).toHaveLength(3);
  });

  it("Case 3: Small QC lab is governed by 8 ACH room ventilation over single 4 ft hood and auto-sizes duct & stack", () => {
    const res = runCalc(LAB_FUME_HOOD_EXHAUST_REFERENCES[2]!.inputs);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as LabFumeHoodExhaustResult;
    expect(d.status).toBe("pass");
    expect(d.roomBalance.governingExhaustDriver).toBe("room_ach");
    expect(d.roomBalance.occupiedExhaustCfm).toBeCloseTo(2000, 1);
    expect(d.roomBalance.actualOccupiedAch).toBeCloseTo(8, 2);
    expect(d.ductAndStack.headerDuctAutoSized).toBe(true);
    expect(d.ductAndStack.headerDuctDiameterIn).toBe(14);
    expect(d.ductAndStack.stackAutoSized).toBe(true);
    expect(d.ductAndStack.stackDiameterIn).toBe(11);
    expect(d.ductAndStack.stackExitVelocityFpm).toBeGreaterThanOrEqual(3000);
  });

  it("Case 4 (edge): High-plume dilution bypass fan preserves >= 3,000 fpm exit velocity during unoccupied turndown", () => {
    const res = runCalc(LAB_FUME_HOOD_EXHAUST_REFERENCES[3]!.inputs);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as LabFumeHoodExhaustResult;
    expect(d.status).toBe("pass");
    expect(d.roomBalance.roomPressureMode).toBe("negative_containment");
    expect(d.roomBalance.actualOffsetPct).toBeCloseTo(15, 1);
    expect(d.ductAndStack.bypassDilutionAirCfm).toBe(2000);
    expect(d.ductAndStack.stackExitVelocityFpm).toBeCloseTo(4471.56, 1);
    expect(d.ductAndStack.stackTurndownExitVelocityFpm).toBeCloseTo(3359.87, 1);
    expect(d.ductAndStack.stackTurndownExitVelocityFpm).toBeGreaterThanOrEqual(3000);
    // No turndown downwash warning because bypass dilution keeps velocity >= 3,000 fpm
    expect(res.run.issues.some((i) => i.message.includes("turndown stack exit velocity"))).toBe(false);
  });
});

describe("Engineering advisories, audits, and input validation", () => {
  it("warns on aggressive VAV diversity (< 0.60) and CAV diversity (< 1.00)", () => {
    const lowDiv = runCalc({
      hood_type: "standard_vav",
      hood_count: 6,
      nominal_width_ft: 6,
      diversity_factor: 0.5,
      lab_area_sf: 2000,
      ceiling_height_ft: 10,
    });
    expect(lowDiv.ok).toBe(true);
    if (lowDiv.ok) {
      expect(lowDiv.run.issues.some((i) => i.severity === "warning" && i.message.includes("below 0.60"))).toBe(true);
    }

    const cavDiv = runCalc({
      hood_type: "cav_bypass",
      hood_count: 4,
      nominal_width_ft: 6,
      diversity_factor: 0.8,
      lab_area_sf: 2000,
      ceiling_height_ft: 10,
    });
    expect(cavDiv.ok).toBe(true);
    if (cavDiv.ok) {
      expect(cavDiv.run.issues.some((i) => i.severity === "warning" && i.message.includes("CAV"))).toBe(true);
    }
  });

  it("flags positive/insufficient room negative pressurization when explicit supplied_makeup_cfm is too high", () => {
    const res = runCalc({
      hood_type: "standard_vav",
      hood_count: 2,
      nominal_width_ft: 6,
      lab_area_sf: 1200,
      ceiling_height_ft: 10,
      supplied_makeup_cfm: 1700,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as LabFumeHoodExhaustResult;
    expect(d.compliance.negativePressureOk).toBe(false);
    expect(d.overallPass).toBe(false);
    expect(d.failedChecks).toContain("negative_pressure");
  });

  it("flags low header duct transport velocity (< 1,000 fpm) per IMC §510", () => {
    const res = runCalc({
      hood_type: "high_performance_low_flow",
      hood_count: 2,
      nominal_width_ft: 4,
      lab_area_sf: 1000,
      ceiling_height_ft: 10,
      header_duct_diameter_in: 24,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as LabFumeHoodExhaustResult;
    expect(d.compliance.ductTransportVelocityOk).toBe(false);
    expect(d.overallPass).toBe(false);
    expect(d.failedChecks).toContain("duct_transport_velocity");
  });

  it("supports multi-group mixed hoods (walk-in + high-performance) and total enthalpy cooling tons", () => {
    const res = runCalc({
      hood_groups: [
        { label: "Walk-In Distillation", hood_type: "walk_in", hood_count: 1, nominal_width_ft: 8, face_velocity_fpm: 100 },
        { label: "Bench HP VAV", hood_type: "high_performance_low_flow", hood_count: 3, nominal_width_ft: 6, face_velocity_fpm: 80 },
      ],
      lab_area_sf: 2500,
      ceiling_height_ft: 12,
      room_pressure_mode: "custom",
      custom_offset_pct: 12,
      min_makeup_offset_cfm: 120,
      cooling_enthalpy_delta_btu_lb: 14,
      heating_delta_t_f: 60,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as LabFumeHoodExhaustResult;
    expect(d.hoodGroups).toHaveLength(2);
    expect(d.exhaustDemand.totalHoodCount).toBe(4);
    expect(d.roomBalance.coolingTons).toBeCloseTo((4.5 * d.roomBalance.supplyMakeupCfm * 14) / 12000, 1);
    expect(d.overallPass).toBe(true);
  });

  it("refuses conflicting hood_groups + shorthand, missing hood specs, and invalid ranges", () => {
    expect(
      runCalc({
        hood_groups: [{ hood_type: "standard_vav", hood_count: 2, nominal_width_ft: 6 }],
        hood_type: "standard_vav",
        lab_area_sf: 1200,
      }).ok,
    ).toBe(false);

    expect(runCalc({ lab_area_sf: 1200 }).ok).toBe(false);

    expect(
      runCalc({
        hood_type: "standard_vav",
        hood_count: 2,
        nominal_width_ft: 6,
        min_sash_height_in: 24,
        design_sash_height_in: 18,
        lab_area_sf: 1200,
      }).ok,
    ).toBe(false);

    expect(
      runCalc({
        hood_type: "standard_vav",
        hood_count: 2,
        nominal_width_ft: 6,
        lab_area_sf: 1200,
        min_occupied_ach: 4,
        min_unoccupied_ach: 6,
      }).ok,
    ).toBe(false);
  });

  it("keeps every CalcValue key strictly alphabetical snake_case with zero digits", () => {
    const res = runCalc(LAB_FUME_HOOD_EXHAUST_REFERENCES[0]!.inputs);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    for (const v of res.run.values) {
      expect(v.key).toMatch(/^[a-z]+(?:_[a-z]+)*$/);
    }
  });
});

describe("live calculation sheet block (CALC_SHEET_POINT mech.lab_fume_hood_exhaust)", () => {
  it("registers on CALC_SHEET_POINT, renders pipe-free tables with zero unresolved tokens, and agrees with solver", () => {
    const template = calcSheetTemplate(LAB_FUME_HOOD_EXHAUST_SHEET_ID);
    expect(template).toBe(LAB_FUME_HOOD_EXHAUST_SHEET);

    const refInput = LAB_FUME_HOOD_EXHAUST_REFERENCES[0]!.inputs as LabFumeHoodExhaustInput;
    const options = labFumeHoodExhaustSheetOptions(refInput);
    const spec = labFumeHoodExhaustSheetSpec({ options }, EMPTY_MODEL);
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;

    const ev = evaluateCalcSheet({ elements: EMPTY_MODEL.elements }, spec, {
      tables: { table: () => null },
      limits: {},
    });
    expect("refused" in ev).toBe(false);
    if ("refused" in ev) return;

    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("PASS");
    expect(rendered.text).toContain("LAB-1");

    // Pipe-free cells and single-line headers
    for (const sec of spec.sections ?? []) {
      for (const h of sec.headers) {
        expect(h).not.toContain("\n");
        expect(h).not.toContain("|");
      }
      for (const row of sec.rows) {
        for (const cell of row) {
          expect(cell).not.toContain("|");
        }
      }
    }

    // Sheet inputs and steps match solver
    const direct = solveLabFumeHoodExhaust(labFumeHoodExhaustInputSchema.parse(refInput)).detail;
    expect(ev.values.occupied_exhaust_cfm).toBeCloseTo(direct.roomBalance.occupiedExhaustCfm, 0);
    expect(ev.values.conditioned_makeup_cfm).toBeCloseTo(direct.roomBalance.supplyMakeupCfm, 0);
  });

  it("chunks long hood_groups_json across hood_groups_json_0..N and round-trips cleanly", () => {
    const manyGroups = Array.from({ length: 8 }, (_, idx) => ({
      label: `Bench Chemistry Fume Hood Bank ${idx + 1} with Long Descriptor`,
      hood_type: "high_performance_low_flow" as const,
      hood_count: 2,
      nominal_width_ft: 6,
      face_velocity_fpm: 80,
    }));
    expect(JSON.stringify(manyGroups).length).toBeGreaterThan(CALC_OPTION_LENGTH);

    const options = labFumeHoodExhaustSheetOptions({
      mark: "LAB-MULTI",
      hood_groups: manyGroups,
      lab_area_sf: 6000,
      ceiling_height_ft: 10,
    });
    expect(options.hood_groups_json).toBeUndefined();
    expect(options.hood_groups_json_0).toBeDefined();

    const spec = labFumeHoodExhaustSheetSpec({ options }, EMPTY_MODEL);
    expect("refused" in spec).toBe(false);
  });

  it("refuses unknown options, conflicting chunk + inline JSON, and malformed JSON", () => {
    expect("refused" in labFumeHoodExhaustInputsFromOptions({ bad_opt: 1, hood_groups_json: "[]" })).toBe(true);
    expect(
      "refused" in
        labFumeHoodExhaustInputsFromOptions({
          hood_groups_json: "[]",
          hood_groups_json_0: "[]",
        }),
    ).toBe(true);
    expect("refused" in labFumeHoodExhaustInputsFromOptions({ hood_groups_json: "{bad" })).toBe(true);
    expect("refused" in labFumeHoodExhaustSheetSpec({ options: { lab_area_sf: 1000 } })).toBe(true);
  });
});
