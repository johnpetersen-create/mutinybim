/**
 * @jest-environment node
 *
 * Unit & calc-sheet tests for `electrical.nac_voltage_drop` (NFPA 72-2022
 * Fire Alarm NAC Voltage Drop, End-of-Line Minimum Operating Voltage,
 * AHJ Spare Current Reserve, and §10.6.7.2 Secondary Battery Sizing).
 */
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, renderCalcBlock, type ModelState } from "@permitzip/bim-kernel";
import {
  NAC_VOLTAGE_DROP_CALC_ID,
  NAC_VOLTAGE_DROP_REFERENCES,
  NAC_VOLTAGE_DROP_SHEET,
  NAC_VOLTAGE_DROP_SHEET_ID,
  NacVoltageDropInputError,
  calculateNacVoltageDrop,
  copperDcResistanceOhmPerKft,
  nacVoltageDropInputFromOptions,
  nacVoltageDropSheetOptions,
  nacVoltageDropSheetSpec,
  runNacVoltageDrop,
} from "@permitzip/bim-pack-electrical";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

function emptyModel(): ModelState {
  return {
    modelId: "nac-vd-unit-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("electrical.nac_voltage_drop (NFPA 72-2022)", () => {
  it("is registered in the builtin calc registry at v1.0.0 with 4 hand-worked reference cases", () => {
    const entry = registry.get(NAC_VOLTAGE_DROP_CALC_ID);
    expect(entry).not.toBeNull();
    expect(entry?.info.version).toBe("1.0.0");
    expect(entry?.info.domain).toBe("electrical");
    expect(entry?.references?.length).toBe(4);
    expect(entry?.references?.filter((c) => c.edge).length).toBe(1);
  });

  it.each(NAC_VOLTAGE_DROP_REFERENCES.map((c) => [c.label, c] as const))(
    "reference case agrees with registry run: %s",
    (_label, ref) => {
      const outcome = runReferenceCase(registry, ref);
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error(outcome.reason);
      expect(outcome.mismatches).toEqual([]);
    },
  );

  it("verifies Class B point-to-point cumulative segment currents and node voltages", () => {
    const res = calculateNacVoltageDrop({
      mark: "NAC-1",
      circuit_class: "class_b",
      wire_awg: "14",
      segments: [
        { label: "Zone 1", distance_from_prev_ft: 100, appliance_count: 3, current_per_appliance_a: 0.15 },
        { label: "Zone 2", distance_from_prev_ft: 90, appliance_count: 3, current_per_appliance_a: 0.15 },
        { label: "Zone 3", distance_from_prev_ft: 80, appliance_count: 3, current_per_appliance_a: 0.15 },
        { label: "Zone 4", distance_from_prev_ft: 80, appliance_count: 3, current_per_appliance_a: 0.15 },
      ],
      standby_current_a: 0.2,
    });

    expect(res.status).toBe("PASS");
    expect(res.segments).toHaveLength(4);
    expect(res.segments[0]?.cumulativeCurrentA).toBeCloseTo(1.8, 4);
    expect(res.segments[1]?.cumulativeCurrentA).toBeCloseTo(1.35, 4);
    expect(res.segments[2]?.cumulativeCurrentA).toBeCloseTo(0.9, 4);
    expect(res.segments[3]?.cumulativeCurrentA).toBeCloseTo(0.45, 4);
    expect(res.worstCaseVdV).toBeCloseTo(2.51433, 4);
    expect(res.eolVoltageV).toBeCloseTo(17.88567, 4);
    expect(res.recommendedWireAwg).toBe("16");
    expect(res.battery.requiredBatteryAh).toBeCloseTo(5.94, 4);
    expect(res.battery.selectedBatteryAh).toBe(7);
  });

  it("detects Class A reverse-feed governing when return leg is longer than outgoing feed", () => {
    const res = calculateNacVoltageDrop({
      mark: "NAC-LOOP",
      circuit_class: "class_a",
      wire_awg: "12",
      segments: [
        { label: "North Wing", distance_from_prev_ft: 60, appliance_count: 4, current_per_appliance_a: 0.2 },
        { label: "South Wing", distance_from_prev_ft: 90, appliance_count: 4, current_per_appliance_a: 0.2 },
      ],
      return_leg_ft: 240,
      standby_current_a: 0.25,
    });

    expect(res.governingFeedDirection).toBe("return_feed");
    expect(res.reverseVdV).not.toBeNull();
    expect(res.reverseVdV!).toBeGreaterThan(res.forwardVdV);
    expect(res.worstCaseVdV).toBeCloseTo(res.reverseVdV!, 6);
    expect(res.effectiveFaultLoopFt).toBe(390);
    expect(res.reverseSegments).toHaveLength(2);
  });

  it("applies NEC Ch. 9 Table 8 Note 2 copper resistance temperature adjustment", () => {
    const r75 = copperDcResistanceOhmPerKft("14", 75);
    const r40 = copperDcResistanceOhmPerKft("14", 40);
    const r90 = copperDcResistanceOhmPerKft("14", 90);
    expect(r75).toBe(3.07);
    expect(r40).toBeCloseTo(3.07 * ((234.5 + 40) / 309.5), 6);
    expect(r90).toBeCloseTo(3.07 * ((234.5 + 90) / 309.5), 6);

    const hot = calculateNacVoltageDrop({
      wire_awg: "14",
      ambient_temp_c: 90,
      total_run_ft: 300,
      total_alarm_current_a: 1.5,
    });
    const base = calculateNacVoltageDrop({
      wire_awg: "14",
      ambient_temp_c: 75,
      total_run_ft: 300,
      total_alarm_current_a: 1.5,
    });
    expect(hot.worstCaseVdV).toBeGreaterThan(base.worstCaseVdV);
  });

  it("returns null recommendedWireAwg when even 10 AWG cannot meet EOL voltage", () => {
    const extreme = calculateNacVoltageDrop({
      wire_awg: "10",
      total_run_ft: 1200,
      total_alarm_current_a: 2.2,
    });
    expect(extreme.status).toBe("FAIL");
    expect(extreme.compliance.eolVoltageOk).toBe(false);
    expect(extreme.recommendedWireAwg).toBeNull();
    expect(extreme.warnings.some((w) => w.includes("booster"))).toBe(true);
  });

  it("fails battery_capacity_ok when provided_battery_ah is undersized", () => {
    const res = calculateNacVoltageDrop({
      wire_awg: "12",
      total_run_ft: 150,
      total_alarm_current_a: 1.5,
      standby_current_a: 0.4,
      standby_hours: 24,
      alarm_minutes: 15,
      provided_battery_ah: 8,
    });
    expect(res.battery.requiredBatteryAh).toBeCloseTo((0.4 * 24 + 1.5 * 0.25) * 1.2, 4);
    expect(res.compliance.eolVoltageOk).toBe(true);
    expect(res.compliance.spareMarginOk).toBe(true);
    expect(res.compliance.batteryCapacityOk).toBe(false);
    expect(res.status).toBe("FAIL");
  });

  it("keeps all CalcValue keys strictly alphabetical snake_case with zero digits and non-empty citations", () => {
    const out = runNacVoltageDrop({
      wire_awg: "14",
      total_run_ft: 200,
      total_alarm_current_a: 1.2,
      standby_current_a: 0.1,
    });
    for (const v of out.values) {
      expect(v.key).toMatch(/^[a-z]+(?:_[a-z]+)*$/);
      expect(v.cite.length).toBeGreaterThan(0);
    }
  });

  it("retains the Class A return when appliance loads are lumped, without doubling a full loop", () => {
    const spec = { circuit_class: "class_a", method: "lumped_end_of_line", wire_awg: "14" } as const;
    const segments = [{ label: "Horn", distance_from_prev_ft: 300, appliance_count: 5, current_per_appliance_a: 0.2 }];
    const bySegment = calculateNacVoltageDrop({ ...spec, segments });
    expect(bySegment.returnLegFt).toBe(300);
    expect(bySegment.effectiveFaultLoopFt).toBe(600);
    expect(bySegment.worstCaseVdV).toBeCloseTo(3.684, 6);
    expect(calculateNacVoltageDrop({ ...spec, segments, return_leg_ft: 125 }).effectiveFaultLoopFt).toBe(425);
    expect(calculateNacVoltageDrop({ ...spec, total_run_ft: 600, total_alarm_current_a: 1 }).worstCaseVdV).toBeCloseTo(3.684, 6);
    expect(() => calculateNacVoltageDrop({ ...spec, segments, total_alarm_current_a: 3 })).toThrow(/current disagrees/);
    expect(() => calculateNacVoltageDrop({ ...spec, segments, total_run_ft: 400 })).toThrow(/length disagrees/);
  });

  it("refuses invalid inputs fail-closed", () => {
    expect(() => calculateNacVoltageDrop({ wire_awg: "14" })).toThrow(NacVoltageDropInputError);
    expect(() =>
      calculateNacVoltageDrop({
        wire_awg: "13" as never,
        total_run_ft: 200,
        total_alarm_current_a: 1.0,
      }),
    ).toThrow(NacVoltageDropInputError);
    expect(() =>
      calculateNacVoltageDrop({
        wire_awg: "14",
        panel_battery_min_v: 15.5,
        min_appliance_operating_v: 16.0,
        total_run_ft: 100,
        total_alarm_current_a: 1.0,
      }),
    ).toThrow(NacVoltageDropInputError);
  });

  it("encodes, decodes, builds, and renders the live calc sheet block with zero pipes and zero unresolved tokens", () => {
    const input = NAC_VOLTAGE_DROP_REFERENCES[0]!.inputs as Parameters<typeof nacVoltageDropSheetOptions>[0];
    const options = nacVoltageDropSheetOptions(input, { mark: "NAC-1 | Corridor" });
    const decoded = nacVoltageDropInputFromOptions(options);
    expect("refused" in decoded).toBe(false);

    const spec = nacVoltageDropSheetSpec({ options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.template).toBe(NAC_VOLTAGE_DROP_SHEET_ID);

    // Verify zero pipe characters in any header or table cell and single-line headers.
    for (const section of spec.sections ?? []) {
      for (const h of section.headers) {
        expect(h).not.toContain("|");
        expect(h).not.toContain("\n");
      }
      for (const row of section.rows) {
        for (const cell of row) {
          expect(cell).not.toContain("|");
          expect(cell).not.toContain("\n");
        }
      }
    }
    // Strictly digit-free keys on inputs & steps
    for (const inp of spec.inputs) expect(inp.key).toMatch(/^[a-z]+(?:_[a-z]+)*$/);
    for (const st of spec.steps) expect(st.key).toMatch(/^[a-z]+(?:_[a-z]+)*$/);

    const rendered = renderCalcBlock(emptyModel(), { template: NAC_VOLTAGE_DROP_SHEET.id, options }, undefined);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("Segment Voltage Drop Schedule");
    expect(rendered.text).toContain("Compliance and Secondary Battery Summary");
    expect(rendered.text).toContain("Overall NAC Status | PASS");
  });

  it("refuses unknown or corrupted options on the calc sheet template", () => {
    const unknown = nacVoltageDropInputFromOptions({ bogus: "1" });
    expect("refused" in unknown && unknown.refused).toContain("bogus");

    const empty = nacVoltageDropInputFromOptions({});
    expect("refused" in empty && empty.refused).toContain("nac0");

    const corrupt = nacVoltageDropInputFromOptions({ nac0: "{not-json" });
    expect("refused" in corrupt && corrupt.refused).toContain("not valid JSON");
  });
});
