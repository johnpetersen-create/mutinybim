/** @jest-environment node */
import { KIND_UNITS, PROFILE_METRIC_MM, PROFILE_US_DECIMAL_FEET, PROFILE_US_FEET_INCHES, UNITS, precisionForUnit, profileUnitSystem, unitAllowed, unitForProfile, unitSystemOfUnit, type Kind, type UnitCode } from "../src";

describe("a pinned unit reads in the profile's system", () => {
  it("pairs a US pin with the metric unit of the same scale on a metric profile", () => {
    expect(unitForProfile("ft", "length", PROFILE_METRIC_MM)).toBe("m");
    expect(unitForProfile("in", "length", PROFILE_METRIC_MM)).toBe("mm");
    expect(unitForProfile("ft2", "area", PROFILE_METRIC_MM)).toBe("m2");
    expect(unitForProfile("acre", "area", PROFILE_METRIC_MM)).toBe("ha");
    expect(unitForProfile("cfs", "flow_liquid", PROFILE_METRIC_MM)).toBe("L/s");
    expect(unitForProfile("cfm", "flow_air", PROFILE_METRIC_MM)).toBe("L/s");
    expect(unitForProfile("ft/ft", "slope", PROFILE_METRIC_MM)).toBe("m/m");
    expect(unitForProfile("ft/s", "velocity", PROFILE_METRIC_MM)).toBe("m/s");
    expect(unitForProfile("ft/min", "velocity", PROFILE_METRIC_MM)).toBe("m/s");
    expect(unitForProfile("psf", "area_load", PROFILE_METRIC_MM)).toBe("kPa");
    expect(unitForProfile("MBH", "thermal_power", PROFILE_METRIC_MM)).toBe("kW");
    expect(unitForProfile("hp", "power_mechanical", PROFILE_METRIC_MM)).toBe("kW");
    expect(unitForProfile("ton_r", "thermal_power", PROFILE_METRIC_MM)).toBe("kW");
    expect(unitForProfile("cfm/ft2", "airflow_per_area", PROFILE_METRIC_MM)).toBe("L/s/m2");
    expect(unitForProfile("cfm/occ", "airflow_per_person", PROFILE_METRIC_MM)).toBe("L/s/occ");
  });

  it("pairs a metric pin with the profile's own US unit when it is one of the pairs", () => {
    expect(unitForProfile("L/s", "flow_liquid", PROFILE_US_FEET_INCHES)).toBe("gpm");
    expect(unitForProfile("L/s", "flow_air", PROFILE_US_FEET_INCHES)).toBe("cfm");
    expect(unitForProfile("m/m", "slope", PROFILE_US_FEET_INCHES)).toBe("ft/ft");
    expect(unitForProfile("m/s", "velocity", PROFILE_US_FEET_INCHES)).toBe("ft/min");
    expect(unitForProfile("mm/s", "velocity", PROFILE_US_FEET_INCHES)).toBe("ft/min");
    expect(unitForProfile("m", "length", PROFILE_US_DECIMAL_FEET)).toBe("ft");
    expect(unitForProfile("mm", "length", PROFILE_US_FEET_INCHES)).toBe("in");
    expect(unitForProfile("L/s/occ", "airflow_per_person", PROFILE_US_FEET_INCHES)).toBe("cfm/occ");
  });

  it("keeps a pin from the profile's own system, and one both systems use", () => {
    expect(unitForProfile("ft", "length", PROFILE_US_FEET_INCHES)).toBe("ft");
    expect(unitForProfile("in", "length", PROFILE_US_FEET_INCHES)).toBe("in");
    expect(unitForProfile("m", "length", PROFILE_METRIC_MM)).toBe("m");
    expect(unitForProfile("mm/s", "velocity", PROFILE_METRIC_MM)).toBe("mm/s");
    expect(unitForProfile("kW", "thermal_power", PROFILE_US_FEET_INCHES)).toBe("kW");
    expect(unitForProfile("W", "power_real", PROFILE_METRIC_MM)).toBe("W");
    expect(unitForProfile("%", "slope", PROFILE_METRIC_MM)).toBe("%");
  });

  it("every pair it picks measures the kind it was asked for", () => {
    for (const [kind, units] of Object.entries(KIND_UNITS) as [Kind, readonly UnitCode[]][]) {
      for (const unit of units) {
        for (const profile of [PROFILE_METRIC_MM, PROFILE_US_FEET_INCHES]) {
          const out = unitForProfile(unit, kind, profile);
          expect(unitAllowed(kind, out)).toBe(true);
          const from = unitSystemOfUnit(unit);
          const to = profileUnitSystem(profile);
          // A unit from the other system never survives on a profile with a system of its own.
          if (from !== null && to !== null && from !== to && profile.kinds[kind] !== undefined) expect(unitSystemOfUnit(out)).not.toBe(from);
        }
      }
    }
  });

  it("moves decimals with the size of the unit", () => {
    const d = (digits: number) => ({ kind: "decimals" as const, digits });
    expect(precisionForUnit(d(2), "ft", "m")).toEqual(d(3));
    expect(precisionForUnit(d(1), "ft", "m")).toEqual(d(2));
    expect(precisionForUnit(d(1), "in", "mm")).toEqual(d(0));
    expect(precisionForUnit(d(0), "in", "mm")).toEqual(d(0));
    expect(precisionForUnit(d(2), "cfs", "L/s")).toEqual(d(1));
    expect(precisionForUnit(d(0), "ft2", "m2")).toEqual(d(1));
    expect(precisionForUnit(d(3), "acre", "ha")).toEqual(d(3));
    expect(precisionForUnit({ kind: "fraction", denominator: 16 }, "in", "mm")).toEqual(d(0));
    expect(precisionForUnit(d(2), "ft", "ft")).toEqual(d(2));
    // The symbol a `{unit}` heading names is the unit's own.
    expect(UNITS["ft/s"].symbol.toUpperCase()).toBe("FPS");
  });
});
