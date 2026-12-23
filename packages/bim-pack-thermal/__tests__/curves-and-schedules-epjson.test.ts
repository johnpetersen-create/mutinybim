// SPDX-License-Identifier: Apache-2.0

import { runInNewContext } from "node:vm";
import { canonicalJson, type OperatingSchedule, type PartTypeDefinition, type PerformanceCurve } from "@permitzip/bim-kernel";
import {
  compileOperatingScheduleToEpJson,
  compilePartSectionsToEpJson,
  compilePerformanceCurveToEpJson,
  mergeEpJsonFragments,
} from "../src/epjson/curves-and-schedules";

describe("@permitzip/bim-pack-thermal epJSON curve, schedule & part-section compilers (#308)", () => {
  it("compiles 1D table_lookup into Table:IndependentVariable + Table:IndependentVariableList + Table:Lookup", () => {
    const curve: PerformanceCurve = {
      kind: "table_lookup",
      independentVar: "flow_rate",
      independentUnit: "m3/s",
      dependentVar: "head_ratio",
      dependentUnit: "dimensionless",
      interpolation: "cubic",
      extrapolation: "linear",
      points: [
        { x: 0.04, y: 0.72 },
        { x: 0.0, y: 1.15 },
        { x: 0.02, y: 1.0 },
      ],
      minY: 0.2,
      maxY: 1.2,
    };

    const res = compilePerformanceCurveToEpJson("Pump-1 Head Map", curve);
    expect(res.objectName).toBe("Pump-1_Head_Map");
    expect(res.objectType).toBe("Table:Lookup");
    expect(res.warnings).toEqual([]);

    const indVars = res.epJson["Table:IndependentVariable"]!;
    const indVarName = Object.keys(indVars)[0]!;
    expect(indVarName).toBe("Pump-1_Head_Map_Var_flow_rate");
    expect(indVars[indVarName]).toEqual({
      extrapolation_method: "Linear",
      interpolation_method: "Cubic",
      maximum_value: 0.04,
      minimum_value: 0,
      unit_type: "VolumetricFlow",
      values: [{ value: 0 }, { value: 0.02 }, { value: 0.04 }],
    });

    const lists = res.epJson["Table:IndependentVariableList"]!;
    expect(lists["Pump-1_Head_Map_VarList"]).toEqual({
      independent_variables: [{ independent_variable_name: indVarName }],
    });

    const lookups = res.epJson["Table:Lookup"]!;
    expect(lookups["Pump-1_Head_Map"]).toEqual({
      independent_variable_list_name: "Pump-1_Head_Map_VarList",
      maximum_output: 1.2,
      minimum_output: 0.2,
      normalization_method: "None",
      output_unit_type: "Dimensionless",
      values: [{ output_value: 1.15 }, { output_value: 1 }, { output_value: 0.72 }],
    });
  });

  it("compiles 2D table_lookup_nd into multi-axis independent variables and row-major Table:Lookup", () => {
    const curve2D: PerformanceCurve = {
      kind: "table_lookup_nd",
      axes: [
        { variable: "entering_wb", unit: "degC", values: [14, 19.4, 24], interpolation: "linear", extrapolation: "clamp" },
        { variable: "outdoor_db", unit: "degC", values: [25, 35], interpolation: "linear", extrapolation: "clamp" },
      ],
      dependentVar: "cap_ratio",
      values: [0.92, 0.85, 1.05, 1.0, 1.18, 1.11],
      minY: 0.5,
      maxY: 1.4,
    };

    const res = compilePerformanceCurveToEpJson("DX_Coil_Cap_2D", curve2D);
    expect(res.objectType).toBe("Table:Lookup");
    expect(res.warnings).toEqual([]);

    const indVars = res.epJson["Table:IndependentVariable"]!;
    expect(Object.keys(indVars)).toEqual([
      "DX_Coil_Cap_2D_Var_1_entering_wb",
      "DX_Coil_Cap_2D_Var_2_outdoor_db",
    ]);
    expect(indVars["DX_Coil_Cap_2D_Var_1_entering_wb"]?.unit_type).toBe("Temperature");
    expect(indVars["DX_Coil_Cap_2D_Var_2_outdoor_db"]?.values).toEqual([{ value: 25 }, { value: 35 }]);

    const list = res.epJson["Table:IndependentVariableList"]!["DX_Coil_Cap_2D_VarList"];
    expect(list?.independent_variables).toEqual([
      { independent_variable_name: "DX_Coil_Cap_2D_Var_1_entering_wb" },
      { independent_variable_name: "DX_Coil_Cap_2D_Var_2_outdoor_db" },
    ]);

    const lookup = res.epJson["Table:Lookup"]!["DX_Coil_Cap_2D"];
    expect(lookup?.values).toEqual([
      { output_value: 0.92 },
      { output_value: 0.85 },
      { output_value: 1.05 },
      { output_value: 1 },
      { output_value: 1.18 },
      { output_value: 1.11 },
    ]);
  });

  it("compiles quadratic, cubic, and biquadratic curves into EnergyPlus Curve:* objects", () => {
    const quad = compilePerformanceCurveToEpJson("DX_EIR_PLR", {
      kind: "quadratic",
      independentVar: "plr",
      dependentVar: "eir_mod",
      coefficients: [0.15, 0.75, 0.1],
      minX: 0.1,
      maxX: 1.0,
      minY: 0.2,
      maxY: 1.1,
    });
    expect(quad.objectType).toBe("Curve:Quadratic");
    expect(quad.epJson["Curve:Quadratic"]?.["DX_EIR_PLR"]).toEqual({
      coefficient1_constant: 0.15,
      coefficient2_x: 0.75,
      coefficient3_x_2: 0.1,
      input_unit_type_for_x: "Dimensionless",
      maximum_curve_output: 1.1,
      maximum_value_of_x: 1,
      minimum_curve_output: 0.2,
      minimum_value_of_x: 0.1,
      output_unit_type: "Dimensionless",
    });

    const cubic = compilePerformanceCurveToEpJson("VAV_Fan_Power", {
      kind: "cubic",
      independentVar: "flow_fraction",
      dependentVar: "power_fraction",
      coefficients: [0.040759894, 0.08804497, -0.07292612, 0.943739823],
      minX: 0.2,
      maxX: 1.0,
    });
    expect(cubic.objectType).toBe("Curve:Cubic");
    expect(cubic.epJson["Curve:Cubic"]?.["VAV_Fan_Power"]).toMatchObject({
      coefficient1_constant: 0.04075989,
      coefficient2_x: 0.08804497,
      coefficient3_x_2: -0.07292612,
      coefficient4_x_3: 0.94373982,
      minimum_value_of_x: 0.2,
      maximum_value_of_x: 1,
    });

    const biquad = compilePerformanceCurveToEpJson("Chiller_Cap_FT", {
      kind: "biquadratic",
      independentVars: ["chws_c", "cws_c"],
      independentUnits: ["degC", "degC"],
      dependentVar: "cap_mod",
      coefficients: [1.0215158, 0.037035864, 0.0002332476, -0.003894048, -6.52536e-5, -0.0002680452],
      minX: 4.44,
      maxX: 12.78,
      minY: 12.78,
      maxY: 35.0,
      minOut: 0.5,
      maxOut: 1.5,
    });
    expect(biquad.objectType).toBe("Curve:Biquadratic");
    expect(biquad.epJson["Curve:Biquadratic"]?.["Chiller_Cap_FT"]).toMatchObject({
      coefficient1_constant: 1.0215158,
      coefficient2_x: 0.03703586,
      coefficient3_x_2: 0.00023325,
      coefficient4_y: -0.00389405,
      coefficient5_y_2: -0.00006525,
      coefficient6_x_y: -0.00026805,
      input_unit_type_for_x: "Temperature",
      input_unit_type_for_y: "Temperature",
      minimum_value_of_x: 4.44,
      maximum_value_of_x: 12.78,
      minimum_value_of_y: 12.78,
      maximum_value_of_y: 35,
      minimum_curve_output: 0.5,
      maximum_curve_output: 1.5,
    });
  });

  it("compiles OperatingSchedule into ScheduleTypeLimits + Schedule:Compact with chronological seasonal blocks", () => {
    const officeSchedule: OperatingSchedule = {
      id: "Sample_Office_HVAC",
      name: "Sample Office HVAC Schedule",
      valueType: "fraction",
      rules: [
        // Deliberately placed out of chronological order to test deterministic sorting
        {
          throughMonth: 12,
          throughDay: 31,
          dayTypes: ["all_other_days"],
          periods: [{ untilHour: 24, untilMinute: 0, value: 0.0 }],
        },
        {
          throughMonth: 12,
          throughDay: 31,
          dayTypes: ["weekday", "summer_design_day"],
          periods: [
            { untilHour: 7, untilMinute: 30, value: 0.0 },
            { untilHour: 18, untilMinute: 0, value: 1.0 },
            { untilHour: 24, untilMinute: 0, value: 0.1 },
          ],
        },
        {
          throughMonth: 4,
          throughDay: 30,
          dayTypes: ["all_days"],
          hourly: [
            0, 0, 0, 0, 0, 0,
            0.5, 0.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
            0, 0, 0, 0, 0, 0,
          ],
        },
      ],
    };

    const a = compileOperatingScheduleToEpJson(officeSchedule);
    const b = compileOperatingScheduleToEpJson(officeSchedule);
    expect(canonicalJson(a.epJson)).toBe(canonicalJson(b.epJson));
    expect(a.warnings).toEqual([]);
    expect(a.scheduleName).toBe("Sample_Office_HVAC");
    expect(a.scheduleTypeLimitsName).toBe("Fraction");

    expect(a.epJson.ScheduleTypeLimits["Fraction"]).toEqual({
      lower_limit_value: 0,
      numeric_type: "Continuous",
      unit_type: "Dimensionless",
      upper_limit_value: 1,
    });

    const compact = a.epJson["Schedule:Compact"]["Sample_Office_HVAC"];
    expect(compact?.schedule_type_limits_name).toBe("Fraction");
    expect(compact?.data).toEqual([
      { field: "Through: 04/30" },
      { field: "For: AllDays" },
      { field: "Until: 06:00" },
      { field: 0 },
      { field: "Until: 08:00" },
      { field: 0.5 },
      { field: "Until: 18:00" },
      { field: 1 },
      { field: "Until: 24:00" },
      { field: 0 },
      { field: "Through: 12/31" },
      { field: "For: Weekdays SummerDesignDay" },
      { field: "Until: 07:30" },
      { field: 0 },
      { field: "Until: 18:00" },
      { field: 1 },
      { field: "Until: 24:00" },
      { field: 0.1 },
      { field: "For: AllOtherDays" },
      { field: "Until: 24:00" },
      { field: 0 },
    ]);

    // Custom temperature bounds emit a dedicated ScheduleTypeLimits entry
    const tempSched = compileOperatingScheduleToEpJson({
      id: "Zone_Cooling_SP",
      name: "Zone Cooling Setpoint",
      valueType: "temperature",
      minValue: 18,
      maxValue: 30,
      rules: [
        {
          dayTypes: ["all_days"],
          periods: [
            { untilHour: 8, value: 27.0 },
            { untilHour: 18, value: 23.9 },
            { untilHour: 24, value: 27.0 },
          ],
        },
      ],
    });
    expect(tempSched.scheduleTypeLimitsName).toBe("Zone_Cooling_SP_Limits");
    expect(tempSched.epJson.ScheduleTypeLimits["Zone_Cooling_SP_Limits"]).toEqual({
      lower_limit_value: 18,
      numeric_type: "Continuous",
      unit_type: "Temperature",
      upper_limit_value: 30,
    });
  });

  it("compiles composable PartTypeDefinition sections, inline/library curves, and schedules into a merged epJSON fragment", () => {
    const libraryCurve: PerformanceCurve = {
      kind: "biquadratic",
      independentVars: ["ewb_c", "odb_c"],
      independentUnits: ["degC", "degC"],
      dependentVar: "cap_f_t",
      coefficients: [0.94, 0.01, 0.0005, -0.006, 0.0001, -0.0001],
      minX: 13,
      maxX: 24,
      minY: 18,
      maxY: 46,
    };

    const librarySchedule: OperatingSchedule = {
      id: "AHU_Avail",
      name: "AHU Availability",
      valueType: "on_off",
      rules: [
        {
          dayTypes: ["weekday"],
          periods: [
            { untilHour: 6, value: 0 },
            { untilHour: 20, value: 1 },
            { untilHour: 24, value: 0 },
          ],
        },
        {
          dayTypes: ["all_other_days"],
          periods: [{ untilHour: 24, value: 0 }],
        },
      ],
    };

    const partType: Pick<PartTypeDefinition, "sections" | "curves" | "scheduleKey"> = {
      scheduleKey: "firm:ahu_avail",
      curves: {
        design_esp: {
          kind: "table_lookup",
          independentVar: "flow_cfm",
          independentUnit: "cfm",
          dependentVar: "esp_in_wc",
          points: [
            { x: 2000, y: 0.8 },
            { x: 6000, y: 2.2 },
          ],
        },
      },
      sections: [
        {
          id: "fan",
          name: "Supply Fan",
          role: "blower",
          order: 2,
          connectorIds: ["supply"],
          curves: {
            power_f_flow: {
              kind: "cubic",
              independentVar: "flow_fraction",
              dependentVar: "power_fraction",
              coefficients: [0.04, 0.15, -0.05, 0.86],
              minX: 0.2,
              maxX: 1.0,
            },
            external_ref: "firm:unloaded_vendor_curve",
          },
        },
        {
          id: "coil",
          name: "DX Cooling Coil",
          role: "coil",
          order: 1,
          params: { ratedTons: 15 },
          scheduleKey: "firm:ahu_avail",
          curves: {
            cap_f_t: "firm:dx_cap_ft",
          },
        },
      ],
    };

    const compiled = compilePartSectionsToEpJson("RTU-1", partType, {
      curveLibrary: { "firm:dx_cap_ft": libraryCurve },
      scheduleLibrary: { "firm:ahu_avail": librarySchedule },
    });

    expect(compiled.warnings).toEqual([]);
    expect(compiled.compiledScheduleName).toBe("AHU_Avail");
    expect(compilePartSectionsToEpJson("RTU-1", partType, {
      curveLibrary: runInNewContext('new Map([["firm:dx_cap_ft", curve]])', { curve: libraryCurve }),
      scheduleLibrary: runInNewContext('new Map([["firm:ahu_avail", schedule]])', { schedule: librarySchedule }),
    })).toEqual(compiled);
    expect(compiled.topLevelCurves["design_esp"]?.objectType).toBe("Table:Lookup");
    expect(compiled.sections.map((s) => s.sectionId)).toEqual(["coil", "fan"]);
    expect(compiled.sections[0]?.curves["cap_f_t"]).toEqual({
      key: "cap_f_t",
      objectName: "RTU-1_coil_cap_f_t",
      objectType: "Curve:Biquadratic",
      source: "library",
      libraryKey: "firm:dx_cap_ft",
    });
    expect(compiled.sections[1]?.curves["power_f_flow"]?.objectType).toBe("Curve:Cubic");
    expect(compiled.sections[1]?.curves["external_ref"]).toEqual({
      key: "external_ref",
      objectName: "firm:unloaded_vendor_curve",
      source: "reference",
      libraryKey: "firm:unloaded_vendor_curve",
    });

    // Verify all compiled EnergyPlus classes coexist cleanly in the merged epJSON fragment
    expect(compiled.epJson["Table:Lookup"]?.["RTU-1_design_esp"]).toBeDefined();
    expect(compiled.epJson["Curve:Biquadratic"]?.["RTU-1_coil_cap_f_t"]).toBeDefined();
    expect(compiled.epJson["Curve:Cubic"]?.["RTU-1_fan_power_f_flow"]).toBeDefined();
    expect(compiled.epJson["Schedule:Compact"]?.["AHU_Avail"]).toBeDefined();
    expect(compiled.epJson.ScheduleTypeLimits?.["OnOff"]).toBeDefined();

    // Verify mergeEpJsonFragments composes multiple fragments deterministically without mutating inputs
    const extra = compilePerformanceCurveToEpJson("Aux_Pump_Quad", {
      kind: "quadratic",
      independentVar: "plr",
      dependentVar: "eff",
      coefficients: [0.2, 0.7, 0.1],
      minX: 0,
      maxX: 1,
    });
    const combined = mergeEpJsonFragments(
      compiled.epJson as Readonly<Record<string, unknown>>,
      extra.epJson as Readonly<Record<string, unknown>>,
    );
    expect(combined["Curve:Quadratic"]?.["Aux_Pump_Quad"]).toBeDefined();
    expect(combined["Curve:Cubic"]?.["RTU-1_fan_power_f_flow"]).toBeDefined();
  });
});
