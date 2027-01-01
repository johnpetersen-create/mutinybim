/**
 * @jest-environment node
 *
 * Tests for `mech.ashrae15_refrigerant_rcl` (ASHRAE Standard 15-2022 &
 * ASHRAE Standard 34-2022 VRF/DX occupied-space RCL/EDVC and chiller machinery
 * room emergency exhaust ventilation), its 4 hand-worked reference cases,
 * refrigerant library, custom overrides, input refusals, and live sheet block.
 */
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  ASHRAE15_REFRIGERANT_RCL_CALC_ID,
  ASHRAE15_REFRIGERANT_RCL_REFERENCES,
  ASHRAE15_REFRIGERANT_RCL_SHEET,
  ASHRAE15_REFRIGERANT_RCL_SHEET_ID,
  ASHRAE34_REFRIGERANT_LIBRARY,
  ashrae15RefrigerantRclInputSchema,
  ashrae15RefrigerantRclInputsFromOptions,
  ashrae15RefrigerantRclSheetOptions,
  ashrae15RefrigerantRclSheetSpec,
  lookupAshrae34Refrigerant,
  type Ashrae15RefrigerantRclResult,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "test-ashrae15-rcl",
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function runCalc(inputs: unknown) {
  return registry.run({ calc: ASHRAE15_REFRIGERANT_RCL_CALC_ID, inputs });
}

describe("mech.ashrae15_refrigerant_rcl registration and 4 hand-worked reference cases", () => {
  it("registers the calc and passes all 4 pinned 1.0.0 reference cases", () => {
    const reg = registry.get(ASHRAE15_REFRIGERANT_RCL_CALC_ID);
    expect(reg).toBeDefined();
    expect(reg?.info.version).toBe("1.0.0");
    expect(reg?.info.domain).toBe("mechanical");
    expect(reg?.info.needsModel).toBe(false);
    expect(reg?.references).toHaveLength(4);
    expect(ASHRAE15_REFRIGERANT_RCL_REFERENCES).toHaveLength(4);
    for (const ref of ASHRAE15_REFRIGERANT_RCL_REFERENCES) {
      const check = runReferenceCase(registry, ref);
      expect(check.ok).toBe(true);
      if (check.ok) expect(check.mismatches).toEqual([]);
    }
  });

  it("includes all 10 required ASHRAE 34-2022 refrigerants with expected groups and RCLs", () => {
    expect(ASHRAE34_REFRIGERANT_LIBRARY).toHaveLength(10);
    const expected: Record<string, { group: string; rcl: number }> = {
      "R-410A": { group: "A1", rcl: 26 },
      "R-134a": { group: "A1", rcl: 13 },
      "R-407C": { group: "A1", rcl: 18 },
      "R-513A": { group: "A1", rcl: 20 },
      "R-514A": { group: "B1", rcl: 0.86 },
      "R-123": { group: "B1", rcl: 3.5 },
      "R-32": { group: "A2L", rcl: 2.2 },
      "R-454B": { group: "A2L", rcl: 4.6 },
      "R-1234ze(E)": { group: "A2L", rcl: 4.7 },
      "R-1233zd(E)": { group: "A1", rcl: 5.3 },
    };
    for (const [id, want] of Object.entries(expected)) {
      const rec = lookupAshrae34Refrigerant(id);
      expect(rec).toBeDefined();
      expect(rec?.safetyGroup).toBe(want.group);
      expect(rec?.rclLbPerKcf).toBe(want.rcl);
      // Case-insensitive lookup works too
      expect(lookupAshrae34Refrigerant(id.toLowerCase())?.id).toBe(id);
    }
  });

  it("Case 1 vs Case 2: institutional occupancy 50% derating turns passing R-410A VRF check into FAIL", () => {
    const commercial = runCalc(ASHRAE15_REFRIGERANT_RCL_REFERENCES[0]!.inputs);
    const institutional = runCalc(ASHRAE15_REFRIGERANT_RCL_REFERENCES[1]!.inputs);
    expect(commercial.ok && institutional.ok).toBe(true);
    if (!commercial.ok || !institutional.ok) return;

    const d1 = commercial.run.detail as Ashrae15RefrigerantRclResult;
    const d2 = institutional.run.detail as Ashrae15RefrigerantRclResult;

    expect(d1.status).toBe("pass");
    expect(d1.occupancy.occupancyFactor).toBe(1.0);
    expect(d1.chargeCheck.maxAllowableChargeLb).toBeCloseTo(52, 2);
    expect(d1.chargeCheck.actualConcentrationLbPerKcf).toBeCloseTo(22.5, 2);
    expect(d1.chargeCheck.rclUtilization).toBeCloseTo(45 / 52, 4);
    expect(d1.chargeCheck.minRequiredVolumeFt3).toBeCloseTo((45 / 26) * 1000, 1);

    expect(d2.status).toBe("fail");
    expect(d2.occupancy.occupancyFactor).toBe(0.5);
    expect(d2.occupancy.effectiveRclLbPerKcf).toBeCloseTo(13, 2);
    expect(d2.chargeCheck.maxAllowableChargeLb).toBeCloseTo(26, 2);
    expect(d2.chargeCheck.rclUtilization).toBeCloseTo(45 / 26, 4);
    expect(d2.chargeCheck.minRequiredVolumeFt3).toBeCloseTo((45 / 13) * 1000, 1);
    expect(institutional.run.issues.some((i) => i.severity === "error")).toBe(true);
  });

  it("Case 3: A2L R-454B hotel bedroom flags EDVC exceedance and mitigation requirements", () => {
    const res = runCalc(ASHRAE15_REFRIGERANT_RCL_REFERENCES[2]!.inputs);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as Ashrae15RefrigerantRclResult;

    expect(d.status).toBe("fail");
    expect(d.refrigerant.safetyGroup).toBe("A2L");
    expect(d.a2lMitigation).not.toBeNull();
    expect(d.chargeCheck.maxAllowableChargeLb).toBeCloseTo(8.28, 2);
    expect(d.a2lMitigation?.edvcLb).toBeCloseTo(9.7, 2);
    expect(d.a2lMitigation?.mitigationRequired).toBe(true);
    expect(d.a2lMitigation?.exceedsEdvc).toBe(true);
    expect(d.a2lMitigation?.quarterLflLbPerKcf).toBeCloseTo(4.625, 3);
    expect(d.a2lMitigation?.requirements.length).toBeGreaterThanOrEqual(3);
    expect(res.run.issues.some((i) => i.severity === "warning" && i.message.includes("EDVC"))).toBe(true);
  });

  it("Case 4: R-514A centrifugal chiller machinery room computes 100*sqrt(G), normal vent, ACH, louver area, and Group B1 safety provisions", () => {
    const res = runCalc(ASHRAE15_REFRIGERANT_RCL_REFERENCES[3]!.inputs);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as Ashrae15RefrigerantRclResult;

    expect(d.status).toBe("pass");
    expect(d.application).toBe("machinery_room");
    expect(d.machineryRoom).not.toBeNull();
    expect(d.machineryRoom?.emergencyExhaustCfm).toBeCloseTo(3000, 1);
    expect(d.machineryRoom?.normalExhaustCfm).toBeCloseTo(600, 1);
    expect(d.machineryRoom?.emergencyAch).toBeCloseTo(9.375, 3);
    expect(d.machineryRoom?.makeupLouverFreeAreaSf).toBeCloseTo(6.0, 2);
    expect(d.machineryRoom?.emergencyExhaustMarginCfm).toBeCloseTo(200, 1);
    expect(d.machineryRoom?.normalExhaustMarginCfm).toBeCloseTo(50, 1);
    expect(d.machineryRoom?.detectorRequirement).toContain("Group B1");
    expect(d.machineryRoom?.alarmSetpointNote).toContain("323 ppm");
  });
});

describe("ASHRAE 15 edge cases, connected volumes, custom refrigerants, and refusals", () => {
  it("adds connected space volume and eligible ducted return plenum volume to effective dispersal volume", () => {
    const res = runCalc({
      application: "occupied_space",
      refrigerant: "R-410A",
      occupancy_class: "institutional",
      total_charge_lb: 45,
      room_area_sf: 200,
      ceiling_height_ft: 10,
      connected_volume_ft3: 1000,
      ducted_plenum_volume_ft3: 600,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as Ashrae15RefrigerantRclResult;
    // V_eff = 2000 + 1000 + 600 = 3600 ft3 -> M_max = 13 * 3.6 = 46.8 lb >= 45 lb -> PASS
    expect(d.volume.effectiveVolumeFt3).toBe(3600);
    expect(d.chargeCheck.maxAllowableChargeLb).toBeCloseTo(46.8, 2);
    expect(d.status).toBe("pass");
  });

  it("supports custom refrigerant with explicit custom_rcl_lb_per_1000ft3 and safety_group", () => {
    const res = runCalc({
      application: "occupied_space",
      refrigerant: "R-452B",
      custom_rcl_lb_per_1000ft3: 4.8,
      safety_group: "A2L",
      custom_lfl_lb_per_1000ft3: 19.4,
      total_charge_lb: 6,
      effective_volume_ft3: 2000,
      ducted_system: true,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as Ashrae15RefrigerantRclResult;
    expect(d.status).toBe("review");
    expect(d.chargeCheck.withinRcl).toBe(true);
    expect(d.refrigerant.fromLibrary).toBe(false);
    expect(d.chargeCheck.maxAllowableChargeLb).toBeCloseTo(9.6, 2);
    expect(d.a2lMitigation?.edvcLb).toBeNull();
    expect(d.a2lMitigation?.exceedsEdvc).toBeNull();
    expect(d.a2lMitigation?.mitigationRequired).toBeNull();
  });

  it("applies the institutional factor to EDVC even when the RCL check alone would pass", () => {
    const check = runCalc({ application: "occupied_space", refrigerant: "R-454B",
      total_charge_lb: 5, effective_volume_ft3: 4000, occupancy_class: "institutional",
      a2l_mdef_lb: 10, a2l_lfl_factor: 0.96 });
    if (!check.ok) throw Error(check.reason);
    const d = check.run.detail as Ashrae15RefrigerantRclResult;
    expect(d.a2lMitigation?.edvcLb).toBeCloseTo(4.8);
    expect(d.chargeCheck.withinRcl).toBe(true);
    expect(d.status).toBe("fail");
    expect(d.a2lMitigation?.exceedsEdvc).toBe(true);
    expect(d.a2lMitigation?.exceedsThreshold).toBe(true);
  });

  it("separates sizing from verification, and compares full-precision exhaust values", () => {
    const base = { application: "machinery_room", refrigerant: "R-410A", largest_system_charge_lb: 2, room_area_sf: 1000, ceiling_height_ft: 10 };
    for (const [provided, expected] of [
      [{}, "not_checked"],
      [{ provided_normal_exhaust_cfm: 500 }, "not_checked"],
      [{ provided_emergency_exhaust_cfm: 141.42, provided_normal_exhaust_cfm: 500 }, "fail"],
      [{ provided_emergency_exhaust_cfm: 142, provided_normal_exhaust_cfm: 500 }, "pass"],
    ] as const) {
      const result = runCalc({ ...base, ...provided });
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const d = result.run.detail as Ashrae15RefrigerantRclResult;
      expect(d.status).toBe(expected);
      expect(d.machineryRoom?.makeupLouverFreeAreaSf).toBe(1);
      expect(d.machineryRoom?.alarmSetpointNote).toContain("OEL");
    }
  });

  it("prevents a safety downgrade and a rounded-up RCL pass", () => {
    const base = { application: "occupied_space", refrigerant: "R-410A", total_charge_lb: 26, effective_volume_ft3: 999.999 };
    expect(runCalc({ ...base, refrigerant: "R-32", safety_group: "A1" }).ok).toBe(false);
    const result = runCalc(base);
    expect(result.ok).toBe(true);
    if (result.ok) expect((result.run.detail as Ashrae15RefrigerantRclResult).status).toBe("fail");
  });

  it("fails machinery room when provided emergency or normal exhaust is below required airflow", () => {
    const res = runCalc({
      application: "machinery_room",
      refrigerant: "R-134a",
      largest_system_charge_lb: 400, // Q_emerg = 2000 cfm
      room_area_sf: 600, // 300 cfm by area
      ceiling_height_ft: 14,
      occupant_count: 20, // 400 cfm by occupants (governs!)
      provided_emergency_exhaust_cfm: 1800,
      provided_normal_exhaust_cfm: 350,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as Ashrae15RefrigerantRclResult;
    expect(d.status).toBe("fail");
    expect(d.machineryRoom?.emergencyExhaustCfm).toBe(2000);
    expect(d.machineryRoom?.normalExhaustCfm).toBe(400);
    expect(d.machineryRoom?.emergencyExhaustMarginCfm).toBe(-200);
    expect(d.machineryRoom?.normalExhaustMarginCfm).toBe(-50);
    expect(res.run.issues.filter((i) => i.severity === "error")).toHaveLength(2);
  });

  it("refuses unknown refrigerant without custom RCL/safety_group and conflicting geometry or charge inputs", () => {
    expect(
      ashrae15RefrigerantRclInputSchema.safeParse({
        refrigerant: "R-999Z",
        total_charge_lb: 20,
        effective_volume_ft3: 2000,
      }).success,
    ).toBe(false);

    expect(
      ashrae15RefrigerantRclInputSchema.safeParse({
        refrigerant: "R-410A",
        total_charge_lb: 20,
        room_area_sf: 200,
        ceiling_height_ft: 10,
        effective_volume_ft3: 5000, // conflicts with 200 * 10 = 2000
      }).success,
    ).toBe(false);

    expect(
      ashrae15RefrigerantRclInputSchema.safeParse({
        application: "machinery_room",
        refrigerant: "R-514A",
        largest_system_charge_lb: 900,
        effective_volume_ft3: 19200, // missing room_area_sf for 0.5 cfm/ft2
      }).success,
    ).toBe(false);
  });
});

describe("mech.ashrae15_refrigerant_rcl live calculation sheet block", () => {
  it("registers on CALC_SHEET_POINT and renders both occupied_space and machinery_room modes", () => {
    expect(calcSheetTemplate(ASHRAE15_REFRIGERANT_RCL_SHEET_ID)).toBe(ASHRAE15_REFRIGERANT_RCL_SHEET);

    for (const [idx, mark] of [
      [0, "VRF-1"],
      [2, "VRF-A2L-2"],
      [3, "CH-1"],
    ] as const) {
      const ref = ASHRAE15_REFRIGERANT_RCL_REFERENCES[idx]!;
      const options = ashrae15RefrigerantRclSheetOptions(ref.inputs as never, mark);
      const spec = ashrae15RefrigerantRclSheetSpec({ options }, EMPTY_MODEL);
      expect("refused" in spec).toBe(false);
      if ("refused" in spec) return;

      const evaluated = evaluateCalcSheet({ elements: EMPTY_MODEL.elements }, spec, {
        tables: { table: () => null },
        limits: {},
      });
      expect("refused" in evaluated).toBe(false);
      if ("refused" in evaluated) return;
      const rendered = renderCalcSheet(spec, evaluated);
      expect(rendered.unresolved).toEqual([]);
      expect(rendered.text).toContain(mark);
      if (idx !== 3) {
        // Permit wrapping on either side of 1000 in the narrow unit column.
        expect(rendered.text).toContain("lb / 1000 ft3");
        expect(rendered.text).not.toContain("lb/1000ft3");
      }
      expect(rendered.text.split("\n").length).toBeGreaterThan(10);
    }
  });

  it("refuses unknown sheet options rather than silently dropping them", () => {
    const res = ashrae15RefrigerantRclInputsFromOptions({
      refrigerant: "R-410A",
      total_charge_lb: 45,
      effective_volume_ft3: 2000,
      bogus_option: 123,
    });
    expect("refused" in res).toBe(true);
  });
});
