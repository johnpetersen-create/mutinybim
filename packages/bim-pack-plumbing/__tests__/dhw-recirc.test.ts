/**
 * @jest-environment node
 *
 * Unit, engineering physics, reference-case, edge-case, and live calculation
 * sheet block tests for `plumbing.dhw_recirculation_loop` (ASPE Vol. 2 /
 * ASHRAE 90.1-2022 Table 6.8.3-1 / IECC C404.4 / ASHRAE 188).
 */
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { CALC_OPTION_LENGTH, calcSheetTemplate } from "@permitzip/bim-kernel/calc-sheets";
import {
  DHW_RECIRC_CALC_ID,
  DHW_RECIRC_REFERENCES,
  DHW_RECIRC_SHEET_ID,
  DHW_RECIRC_VERSION,
  dhwRecircInputSchema,
  dhwRecircInputsFromOptions,
  dhwRecircSheetOptions,
  dhwRecircSheetSpec,
  requiredDhwInsulationIn,
  solveDhwRecirculationLoop,
  velocityLimitsFps,
  waterDensityLbFt3,
  type DhwRecircDetail,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

describe("plumbing.dhw_recirculation_loop calculation", () => {
  it("registers on CALC_POINT and CALC_SHEET_POINT with pinned v1.0.0 and 4 reference cases", () => {
    const plugin = registry.get(DHW_RECIRC_CALC_ID);
    expect(plugin).toBeDefined();
    expect(plugin?.info.version).toBe(DHW_RECIRC_VERSION);
    expect(plugin?.info.domain).toBe("plumbing");
    expect(DHW_RECIRC_REFERENCES).toHaveLength(4);
    expect(DHW_RECIRC_REFERENCES.some((c) => c.edge === true)).toBe(true);
    expect(calcSheetTemplate(DHW_RECIRC_SHEET_ID)).toBeDefined();
  });

  it("matches water density and ASHRAE 90.1-2022 Table 6.8.3-1 minimum insulation rules", () => {
    expect(waterDensityLbFt3(60)).toBeCloseTo(62.37, 1);
    expect(waterDensityLbFt3(135)).toBeCloseTo(61.48, 2);
    expect(waterDensityLbFt3(140)).toBeCloseTo(61.38, 2);

    expect(requiredDhwInsulationIn(0.5)).toBe(1.0);
    expect(requiredDhwInsulationIn(0.75)).toBe(1.0);
    expect(requiredDhwInsulationIn(1)).toBe(1.0);
    expect(requiredDhwInsulationIn(1.25)).toBe(1.0);
    expect(requiredDhwInsulationIn(1.5)).toBe(1.5);
    expect(requiredDhwInsulationIn(2)).toBe(1.5);
    expect(requiredDhwInsulationIn(4)).toBe(1.5);
  });

  it("enforces ASPE / CDA erosion-corrosion velocity thresholds across materials and temperatures", () => {
    expect(velocityLimitsFps("copper_l", 140)).toEqual({ maxFps: 4.0, recommendedFps: 3.0 });
    expect(velocityLimitsFps("copper_k", 130)).toEqual({ maxFps: 4.0, recommendedFps: 4.0 });
    expect(velocityLimitsFps("copper_l", 120)).toEqual({ maxFps: 5.0, recommendedFps: 5.0 });
    expect(velocityLimitsFps("pex", 140)).toEqual({ maxFps: 5.0, recommendedFps: 5.0 });
    expect(velocityLimitsFps("cpvc", 140)).toEqual({ maxFps: 5.0, recommendedFps: 5.0 });
    expect(velocityLimitsFps("stainless", 140)).toEqual({ maxFps: 5.0, recommendedFps: 5.0 });
  });

  it("runs Case 1 (4-story hotel copper loop) -> PASS with 0 errors and valid ASHRAE 90.1 control advisory", () => {
    const res = registry.run({ calc: DHW_RECIRC_CALC_ID, inputs: DHW_RECIRC_REFERENCES[0]!.inputs });
    if (!res.ok) throw new Error(res.reason);
    const detail = res.run.detail as DhwRecircDetail;
    expect(detail.status).toBe("pass");
    expect(detail.pass).toBe(true);
    expect(detail.compliance.allInsulationCompliant).toBe(true);
    expect(detail.compliance.velocityCompliant).toBe(true);
    expect(detail.velocity.governingVelocityFps).toBeLessThan(3.0);
    expect(res.run.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(res.run.issues.some((i) => i.message.includes("6.5.4.1"))).toBe(true);
  });

  it("runs Case 2 (hospital 1/2 in. copper return) -> FAIL on erosion-corrosion velocity", () => {
    const res = registry.run({ calc: DHW_RECIRC_CALC_ID, inputs: DHW_RECIRC_REFERENCES[1]!.inputs });
    if (!res.ok) throw new Error(res.reason);
    const detail = res.run.detail as DhwRecircDetail;
    expect(detail.status).toBe("fail");
    expect(detail.compliance.allInsulationCompliant).toBe(true);
    expect(detail.compliance.velocityCompliant).toBe(false);
    expect(detail.velocity.governingVelocityFps).toBeGreaterThan(4.0);
    expect(res.run.issues.some((i) => i.severity === "error" && /erosion-corrosion/i.test(i.message))).toBe(true);
  });

  it("runs Case 3 (bare 2 in. basement main) -> FAIL on ASHRAE 90.1 insulation", () => {
    const res = registry.run({ calc: DHW_RECIRC_CALC_ID, inputs: DHW_RECIRC_REFERENCES[2]!.inputs });
    if (!res.ok) throw new Error(res.reason);
    const detail = res.run.detail as DhwRecircDetail;
    expect(detail.status).toBe("fail");
    expect(detail.compliance.allInsulationCompliant).toBe(false);
    expect(detail.compliance.nonCompliantInsulationSegments).toEqual(["BSMT-MAIN"]);
    expect(detail.compliance.velocityCompliant).toBe(true);
    expect(detail.segments[0]!.rInsulationHrFtFBtu).toBe(0);
    expect(detail.segments[0]!.heatLossPerFtBtuh).toBeGreaterThan(60);
  });

  it("runs Case 4 (115 F PEX loop) -> PASS with ASHRAE 188 Legionella warning", () => {
    const res = registry.run({ calc: DHW_RECIRC_CALC_ID, inputs: DHW_RECIRC_REFERENCES[3]!.inputs });
    if (!res.ok) throw new Error(res.reason);
    const detail = res.run.detail as DhwRecircDetail;
    expect(detail.status).toBe("pass");
    expect(detail.compliance.legionellaRiskAdvisory).toBe(true);
    expect(res.run.issues.some((i) => i.severity === "warning" && /Legionella/i.test(i.message))).toBe(true);
  });

  it("flags copper >= 140 F caution between 3.0 and 4.0 fps, high-temp scald > 145 F, and undersized provided pump", () => {
    const res = registry.run({
      calc: DHW_RECIRC_CALC_ID,
      inputs: {
        supply_temp_f: 150,
        allowable_delta_t_f: 10,
        provided_pump_gpm: 2.5,
        provided_pump_head_ft: 3.0,
        return_pipe_size_in: 0.5,
        return_pipe_material: "copper_l",
        segments: [
          { id: "S1", nominal_size_in: 1.5, length_ft: 200, pipe_material: "copper_k", insulation_thickness_in: 1.5, segment_role: "supply_main" },
          { id: "R1", nominal_size_in: 0.75, length_ft: 200, pipe_material: "cpvc", insulation_thickness_in: 1.0, segment_role: "return_main" },
        ],
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const detail = res.run.detail as DhwRecircDetail;
    // 2.5 gpm in 0.5" Cu L (ID 0.545") = 3.438 fps -> caution (> 3.0, <= 4.0)
    expect(detail.velocity.governingVelocityFps).toBeCloseTo(3.438, 2);
    expect(detail.velocity.velocityCompliant).toBe(true);
    expect(detail.velocity.copperHighTempCaution).toBe(true);
    expect(detail.compliance.highTempScaldAdvisory).toBe(true);
    expect(detail.hydraulics.pumpHeadCompliant).toBe(false);
    expect(detail.status).toBe("fail");
    expect(res.run.issues.some((i) => i.severity === "warning" && /3\.0 fps/.test(i.message))).toBe(true);
    expect(res.run.issues.some((i) => i.severity === "warning" && /145 °F/.test(i.message))).toBe(true);
    expect(res.run.issues.some((i) => i.severity === "error" && /Provided circulator head/.test(i.message))).toBe(true);
  });

  it("supports all 5 pipe materials including stainless and rejects duplicate segment IDs or invalid sizes", () => {
    const ok = registry.run({
      calc: DHW_RECIRC_CALC_ID,
      inputs: {
        segments: [
          { id: "SS-1", nominal_size_in: 2, length_ft: 100, pipe_material: "stainless", insulation_thickness_in: 1.5 },
          { id: "CPVC-1", nominal_size_in: 2.5, length_ft: 100, pipe_material: "cpvc", insulation_thickness_in: 1.5 },
        ],
      },
    });
    expect(ok.ok).toBe(true);

    const dup = registry.run({
      calc: DHW_RECIRC_CALC_ID,
      inputs: {
        segments: [
          { id: "SEG-1", nominal_size_in: 1, length_ft: 50, pipe_material: "copper_l", insulation_thickness_in: 1 },
          { id: "seg-1", nominal_size_in: 0.75, length_ft: 50, pipe_material: "copper_l", insulation_thickness_in: 1 },
        ],
      },
    });
    expect(dup.ok).toBe(false);
    expect(!dup.ok && dup.reason).toMatch(/Duplicate segment id/i);

    const badSize = registry.run({
      calc: DHW_RECIRC_CALC_ID,
      inputs: {
        segments: [{ id: "S1", nominal_size_in: 6, length_ft: 50, pipe_material: "copper_l", insulation_thickness_in: 1.5 }],
      },
    });
    expect(badSize.ok).toBe(false);
  });

  it("builds a live calculation sheet spec that matches the solver and chunks > CALC_OPTION_LENGTH segments", () => {
    const manySegments = Array.from({ length: 10 }, (_, i) => ({
      id: `SEG-FLOOR-${i + 1}-LOOP-MAIN`,
      nominal_size_in: (i < 5 ? 1.5 : 0.75) as 1.5 | 0.75,
      length_ft: 45,
      pipe_material: "copper_l" as const,
      insulation_thickness_in: (i < 5 ? 1.5 : 1) as 1.5 | 1,
      insulation_k_btu_in_hr_ft2_f: 0.27,
      ambient_temp_f: 70,
      segment_role: (i < 5 ? "supply_main" : "return_main") as "supply_main" | "return_main",
    }));
    const rawInputs = {
      loop_name: "10-Segment Tower Loop",
      supply_temp_f: 140,
      allowable_delta_t_f: 10,
      segments: manySegments,
    };
    const encodedLen = JSON.stringify(manySegments).length;
    expect(encodedLen).toBeGreaterThan(CALC_OPTION_LENGTH);

    const opts = dhwRecircSheetOptions(rawInputs, "RP-2");
    expect(opts.segments_json).toBeUndefined();
    expect(opts.segments_json_0).toBeDefined();

    const parsedBack = dhwRecircInputsFromOptions(opts);
    expect("inputs" in parsedBack).toBe(true);

    const spec = dhwRecircSheetSpec({ options: opts });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toContain("RP-2");
    expect(spec.sections).toHaveLength(2);
    expect(spec.sections?.[0]?.rows).toHaveLength(10);

    const direct = solveDhwRecirculationLoop(dhwRecircInputSchema.parse(rawInputs));
    const qLossInput = spec.inputs.find((i) => i.key === "q_loss");
    expect(qLossInput?.bind).toEqual({ from: "typed", value: direct.detail.thermal.totalHeatLossBtuh });
  });

  it("refuses unknown or conflicting sheet options cleanly", () => {
    const unknown = dhwRecircSheetSpec({ options: { bogus_option: 1, segments_json: "[]" } });
    expect("refused" in unknown && unknown.refused).toMatch(/bogus_option/);

    const conflict = dhwRecircSheetSpec({
      options: { segments_json: "[]", segments_json_0: "[]" },
    });
    expect("refused" in conflict && conflict.refused).toMatch(/not both/i);
  });
});
