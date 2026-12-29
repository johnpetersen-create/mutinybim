/**
 * @jest-environment node
 *
 * Building-performance, psychrometric, thermal-envelope, and EUI unit kinds
 * in `@permitzip/bim-units`.
 */
import {
  KIND_IDS,
  PROFILE_METRIC_MM,
  PROFILE_US_FEET_INCHES,
  UNITS,
  convert,
  formatQuantity,
  measure,
  measureIn,
  qty,
} from "../src";

const near = (a: number, b: number, rel = 1e-4) => {
  const tol = Math.max(Math.abs(b) * rel, 1e-6);
  expect(Math.abs(a - b)).toBeLessThan(tol);
};

describe("thermal, psychrometric, and EUI unit kinds", () => {
  it("registers all building-performance kinds", () => {
    for (const kind of [
      "temperature",
      "temperature_delta",
      "thermal_power",
      "thermal_transmittance",
      "thermal_resistance",
      "thermal_resistance_area",
      "thermal_conductivity",
      "specific_heat",
      "humidity_ratio",
      "specific_enthalpy",
      "specific_volume",
      "energy",
      "energy_use_intensity",
      "air_change_rate",
      "power_per_area",
      "airflow_per_area",
      "airflow_per_person",
    ] as const) {
      expect(KIND_IDS).toContain(kind);
    }
  });

  it("reads low air speeds in millimetres per second without treating them as airflow", () => {
    expect(measureIn(measure("velocity", 12, "mm/s"), "m/s")).toBeCloseTo(0.012, 10);
    expect(convert(-0.008, "m/s", "mm/s")).toBeCloseTo(-8, 10);
    expect(convert(1, "ft/min", "mm/s")).toBeCloseTo(5.08, 10);
    expect(() => convert(1, "mm/s", "L/s")).toThrow();
  });

  it("converts thermal power between Btu/h, MBH, tons, W, and kW", () => {
    near(convert(12_000, "Btu/h", "ton_r"), 1);
    near(convert(1, "ton_r", "W"), 3516.852842);
    near(convert(1, "MBH", "Btu/h"), 1000);
    near(convert(1, "kW", "Btu/h"), 3412.141633);
    near(convert(3412.141633, "Btu/h", "kW"), 1);
  });

  it("converts U-value (thermal_transmittance), R-value, and thermal conductivity", () => {
    // 1 Btu/(h·ft²·°F) = 5.6782633411 W/(m²·K)
    near(convert(1, "Btu/h.ft2.degF", "W/m2.K"), 5.6782633411);
    near(convert(0.35, "Btu/h.ft2.degF", "W/m2.K"), 0.35 * 5.6782633411);
    // R-19 US = 19 * 0.1761101838 m²·K/W
    near(convert(19, "h.ft2.degF/Btu", "m2.K/W"), 19 * 0.1761101838);
    // Inverse relationship: U_SI * R_SI = 1
    const uSi = convert(0.05, "Btu/h.ft2.degF", "W/m2.K");
    const rSi = convert(20, "h.ft2.degF/Btu", "m2.K/W");
    near(uSi * rSi, 1);
    // Thermal conductivity: 1 Btu·in/(h·ft²·°F) = 0.144227889 W/(m·K)
    near(convert(1, "Btu.in/h.ft2.degF", "W/m.K"), 0.144227889);
    near(convert(1, "Btu/h.ft.degF", "Btu.in/h.ft2.degF"), 12);
  });

  it("converts psychrometric humidity ratio, specific enthalpy, and specific volume", () => {
    // 7000 grains/lb = 1 lb/lb = 1 kg/kg = 1000 g/kg
    near(convert(70, "gr/lb", "kg/kg"), 0.01);
    near(convert(0.01, "kg/kg", "g/kg"), 10);
    near(convert(0.01, "kg/kg", "lb/lb"), 0.01);
    // Specific enthalpy: 1 Btu/lb = 2.326 kJ/kg = 2326 J/kg
    near(convert(1, "Btu/lb", "kJ/kg"), 2.326);
    near(convert(30, "Btu/lb", "J/kg"), 30 * 2326);
    // Specific volume: 1 ft³/lb ≈ 0.06242796 m³/kg
    near(convert(13.5, "ft3/lb", "m3/kg"), 13.5 * 0.0624279606);
  });

  it("converts energy, EUI, ACH, power density, and ventilation rates", () => {
    near(convert(1, "kWh", "MBtu"), 3.412141633);
    near(convert(1, "therm", "Btu"), 100_000);
    near(convert(50, "kBtu/ft2.yr", "kWh/m2.yr"), 50 * 3.154590745);
    near(convert(1, "ACH", "1/s"), 1 / 3600);
    near(convert(1, "W/ft2", "W/m2"), 10.7639104167);
    near(convert(20, "cfm/occ", "L/s/occ"), 20 * 0.4719474432);
  });

  it("formats thermal, psychrometric, and EUI quantities in US and Metric profiles", () => {
    const mCooling = measure("thermal_power", 36_000, "Btu/h");
    near(measureIn(mCooling, "ton_r"), 3);
    const qCooling = qty("thermal_power", 36_000, "Btu/h");
    expect(formatQuantity(qCooling, "thermal_power", PROFILE_US_FEET_INCHES)).toContain("MBH");
    expect(formatQuantity(qCooling, "thermal_power", PROFILE_METRIC_MM)).toContain("kW");

    const qU = qty("thermal_transmittance", 0.35, "Btu/h.ft2.degF");
    expect(formatQuantity(qU, "thermal_transmittance", PROFILE_US_FEET_INCHES)).toContain("Btu/(h·ft²·°F)");
    expect(formatQuantity(qU, "thermal_transmittance", PROFILE_METRIC_MM)).toContain("W/(m²·K)");

    const qEui = qty("energy_use_intensity", 45, "kBtu/ft2.yr");
    expect(formatQuantity(qEui, "energy_use_intensity", PROFILE_US_FEET_INCHES)).toContain("kBtu/(ft²·yr)");
    expect(formatQuantity(qEui, "energy_use_intensity", PROFILE_METRIC_MM)).toContain("kWh/(m²·yr)");

    const qW = qty("humidity_ratio", 70, "gr/lb");
    expect(formatQuantity(qW, "humidity_ratio", PROFILE_US_FEET_INCHES)).toContain("gr/lb");
    expect(formatQuantity(qW, "humidity_ratio", PROFILE_METRIC_MM)).toContain("g/kg");

    expect(Object.keys(UNITS).length).toBeGreaterThan(80);
  });
});
