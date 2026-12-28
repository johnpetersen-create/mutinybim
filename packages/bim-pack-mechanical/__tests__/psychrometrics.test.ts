/**
 * @jest-environment node
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Tests for the ASHRAE Handbook—Fundamentals (Ch. 1) moist-air psychrometrics
 * engine and the four `mech.psychrometric_*` calc plugins.
 */

import { CalcRegistry } from "@permitzip/bim-calc";
import { siteBarometricPressurePa, STANDARD_BAROMETRIC_PRESSURE_PA } from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import {
  barometricPressureAtElevationPa,
  coilProcess,
  enthalpyBtuPerLbFromSI,
  ervProcess,
  mixAir,
  PSYCHROMETRIC_CALCS,
  psychrometricState,
  saturationVaporPressurePa,
  sensibleProcess,
  type PsychrometricState,
} from "../src/calc/psychrometrics";

function makeRegistry(): CalcRegistry {
  const registry = new CalcRegistry();
  for (const calc of PSYCHROMETRIC_CALCS) registry.register(calc);
  return registry;
}

describe("ASHRAE Ch. 1 saturation vapor pressure & barometric pressure", () => {
  it("matches Hyland–Wexler saturation vapor pressure over both ice and liquid water", () => {
    // ASHRAE Fundamentals Ch. 1 Hyland–Wexler Eqs. 5 & 6 reference values (Pa)
    expect(saturationVaporPressurePa(-33)).toBeCloseTo(27.72, 1);
    expect(saturationVaporPressurePa(-20)).toBeCloseTo(103.25, 1);
    expect(saturationVaporPressurePa(0)).toBeCloseTo(611.21, 1);
    expect(saturationVaporPressurePa(20)).toBeCloseTo(2338.8, 0);
    expect(saturationVaporPressurePa(35)).toBeCloseTo(5627.8, 0);
    expect(saturationVaporPressurePa(100)).toBeCloseTo(101418, -1);

    // Strictly monotonic across the entire domain including the 0 °C branch boundary
    const temps = [-100, -60, -33, -10, -0.01, 0, 0.01, 10, 20, 50, 100, 150, 200];
    for (let i = 1; i < temps.length; i++) {
      expect(saturationVaporPressurePa(temps[i]!)).toBeGreaterThan(saturationVaporPressurePa(temps[i - 1]!));
    }
  });

  it("rejects out-of-range temperatures", () => {
    expect(() => saturationVaporPressurePa(-101)).toThrow(RangeError);
    expect(() => saturationVaporPressurePa(201)).toThrow(RangeError);
    expect(() => saturationVaporPressurePa(Number.NaN)).toThrow(RangeError);
  });

  it("matches kernel siteBarometricPressurePa at sea level, Denver, and extremes", () => {
    expect(barometricPressureAtElevationPa(0)).toBe(STANDARD_BAROMETRIC_PRESSURE_PA);
    const denverM = convert(5280, "ft", "m");
    const denverPa = barometricPressureAtElevationPa(denverM);
    expect(denverPa).toBeCloseTo(83427.5, 0);
    expect(denverPa).toBeCloseTo(
      siteBarometricPressurePa({ location: { latitudeDeg: 39.7392, longitudeDeg: -104.9903, elevationMm: denverM * 1000 } }),
      6,
    );
    expect(barometricPressureAtElevationPa(10_000)).toBe(
      siteBarometricPressurePa({ location: { latitudeDeg: 0, longitudeDeg: 0, elevationMm: 10_000_000 } }),
    );
  });
});

describe("ASHRAE Fundamentals Ch. 1 published reference points", () => {
  it("sea level: 20 °C DB / 50% RH", () => {
    const s = psychrometricState({ dryBulbC: 20, relativeHumidity: 0.5 });
    expect(s.barometricPressurePa).toBe(101_325);
    expect(s.saturationPressurePa).toBeCloseTo(2338.8, 0);
    expect(s.vaporPressurePa).toBeCloseTo(1169.4, 0);
    expect(s.humidityRatioKgPerKg).toBeCloseTo(0.007262, 5);
    expect(s.enthalpyKJPerKg).toBeCloseTo(38.55, 1);
    expect(s.specificVolumeM3PerKg).toBeCloseTo(0.8402, 3);
    expect(s.dewPointC).toBeCloseTo(9.27, 1);
    expect(s.wetBulbC).toBeCloseTo(13.79, 1);
    expect(s.moistAirDensityKgPerM3).toBeCloseTo((1 + s.humidityRatioKgPerKg) / s.specificVolumeM3PerKg, 6);
    expect(s.saturated).toBe(false);
  });

  it("sea level: 35 °C DB / 24 °C WB", () => {
    const s = psychrometricState({ dryBulbC: 35, wetBulbC: 24 });
    expect(s.humidityRatioKgPerKg).toBeCloseTo(0.01424, 4);
    expect(s.relativeHumidity).toBeCloseTo(0.4029, 3);
    expect(s.enthalpyKJPerKg).toBeCloseTo(71.75, 1);
    expect(s.dewPointC).toBeCloseTo(19.51, 1);
    expect(s.specificVolumeM3PerKg).toBeCloseTo(0.8926, 3);
    expect(s.wetBulbC).toBeCloseTo(24, 6);
    expect(s.saturated).toBe(false);
  });

  it("sea level: 0 °C DB / 100% RH (saturated water boundary)", () => {
    const s = psychrometricState({ dryBulbC: 0, relativeHumidity: 1 });
    expect(s.saturated).toBe(true);
    expect(s.wetBulbC).toBeCloseTo(0, 6);
    expect(s.dewPointC).toBeCloseTo(0, 6);
    expect(s.degreeOfSaturation).toBeCloseTo(1, 6);
    expect(s.humidityRatioKgPerKg).toBeCloseTo(0.003775, 5);
    expect(s.enthalpyKJPerKg).toBeCloseTo(9.44, 1);
    expect(s.specificVolumeM3PerKg).toBeCloseTo(0.7785, 3);
  });

  it("sea level: -33 °C DB / 80% RH (Winnipeg winter design, ice branch)", () => {
    const s = psychrometricState({ dryBulbC: -33, relativeHumidity: 0.8 });
    expect(s.saturationPressurePa).toBeCloseTo(27.72, 1);
    expect(s.vaporPressurePa).toBeCloseTo(22.18, 1);
    expect(s.humidityRatioKgPerKg).toBeCloseTo(0.0001361, 6);
    expect(s.enthalpyKJPerKg).toBeCloseTo(-32.87, 1);
    expect(s.dewPointC).toBeCloseTo(-35.1, 0);
    expect(s.wetBulbC).toBeLessThan(-33);
    expect(s.wetBulbC).toBeGreaterThan(-33.5);
    expect(s.specificVolumeM3PerKg).toBeCloseTo(0.6805, 3);
    expect(s.dryAirDensityKgPerM3).toBeCloseTo(1.47, 2);
    expect(s.saturated).toBe(false);
  });

  it("high altitude: Denver 5,280 ft, 95 °F DB / 60 °F WB", () => {
    const denverM = convert(5280, "ft", "m");
    const dbC = convert(95, "degF", "degC");
    const wbC = convert(60, "degF", "degC");
    const s = psychrometricState({ dryBulbC: dbC, wetBulbC: wbC, elevationM: denverM });

    expect(s.barometricPressurePa).toBeCloseTo(83427.5, 0);
    // Altitude increases humidity ratio significantly vs sea level at same DB/WB
    expect(s.humidityRatioKgPerKg).toBeCloseTo(0.00544, 4);
    expect(convert(s.humidityRatioKgPerKg, "kg/kg", "gr/lb")).toBeCloseTo(38.1, 0);
    expect(s.relativeHumidity).toBeCloseTo(0.128, 2);
    expect(convert(s.specificVolumeM3PerKg, "m3/kg", "ft3/lb")).toBeCloseTo(17.12, 1);
    expect(enthalpyBtuPerLbFromSI(s.dryBulbC, s.humidityRatioKgPerKg)).toBeCloseTo(28.8, 0);

    // Compare to sea level at identical DB/WB: lower humidity ratio & specific volume
    const sea = psychrometricState({ dryBulbC: dbC, wetBulbC: wbC });
    expect(s.humidityRatioKgPerKg).toBeGreaterThan(sea.humidityRatioKgPerKg * 1.5);
    expect(s.specificVolumeM3PerKg).toBeGreaterThan(sea.specificVolumeM3PerKg * 1.2);
  });
});

describe("Round-trip closure across all 5 input pairs & input validation", () => {
  const cases: readonly { readonly name: string; readonly state: PsychrometricState }[] = [
    { name: "20 °C / 50% RH (sea level)", state: psychrometricState({ dryBulbC: 20, relativeHumidity: 0.5 }) },
    { name: "35 °C / 24 °C WB (sea level)", state: psychrometricState({ dryBulbC: 35, wetBulbC: 24 }) },
    { name: "-33 °C / 80% RH (ice branch)", state: psychrometricState({ dryBulbC: -33, relativeHumidity: 0.8 }) },
    { name: "-10 °C / 60% RH (sub-freezing)", state: psychrometricState({ dryBulbC: -10, relativeHumidity: 0.6 }) },
    {
      name: "Denver 5,280 ft 95 °F / 60 °F WB",
      state: psychrometricState({
        dryBulbC: convert(95, "degF", "degC"),
        wetBulbC: convert(60, "degF", "degC"),
        elevationM: convert(5280, "ft", "m"),
      }),
    },
  ];

  for (const { name, state: ref } of cases) {
    it(`closes cleanly across all 5 pairs for ${name}`, () => {
      const p = ref.barometricPressurePa;
      const fromRh = psychrometricState({ dryBulbC: ref.dryBulbC, relativeHumidity: ref.relativeHumidity, barometricPressurePa: p });
      const fromWb = psychrometricState({ dryBulbC: ref.dryBulbC, wetBulbC: ref.wetBulbC, barometricPressurePa: p });
      const fromDp = psychrometricState({ dryBulbC: ref.dryBulbC, dewPointC: ref.dewPointC, barometricPressurePa: p });
      const fromW = psychrometricState({ dryBulbC: ref.dryBulbC, humidityRatioKgPerKg: ref.humidityRatioKgPerKg, barometricPressurePa: p });
      const fromH = psychrometricState({ dryBulbC: ref.dryBulbC, enthalpyKJPerKg: ref.enthalpyKJPerKg, barometricPressurePa: p });

      for (const s of [fromRh, fromWb, fromDp, fromW, fromH]) {
        expect(s.dryBulbC).toBeCloseTo(ref.dryBulbC, 6);
        expect(s.wetBulbC).toBeCloseTo(ref.wetBulbC, 4);
        expect(s.dewPointC).toBeCloseTo(ref.dewPointC, 4);
        expect(s.relativeHumidity).toBeCloseTo(ref.relativeHumidity, 5);
        expect(s.humidityRatioKgPerKg).toBeCloseTo(ref.humidityRatioKgPerKg, 7);
        expect(s.enthalpyKJPerKg).toBeCloseTo(ref.enthalpyKJPerKg, 4);
        expect(s.specificVolumeM3PerKg).toBeCloseTo(ref.specificVolumeM3PerKg, 5);
      }
    });
  }

  it("validates physical constraints and clamps supersaturated humidity ratio", () => {
    expect(() => psychrometricState({ dryBulbC: 20, wetBulbC: 21 })).toThrow(RangeError);
    expect(() => psychrometricState({ dryBulbC: 20, dewPointC: 21 })).toThrow(RangeError);
    expect(() => psychrometricState({ dryBulbC: 20, relativeHumidity: 1.05 })).toThrow(RangeError);
    expect(() => psychrometricState({ dryBulbC: 20, relativeHumidity: -0.01 })).toThrow(RangeError);
    expect(() => psychrometricState({ dryBulbC: 20, humidityRatioKgPerKg: -0.001 })).toThrow(RangeError);
    expect(() => psychrometricState({ dryBulbC: 20, enthalpyKJPerKg: 5 })).toThrow(RangeError);

    // Supersaturated W clamps cleanly to saturation
    const clamped = psychrometricState({ dryBulbC: 20, humidityRatioKgPerKg: 0.05 });
    const sat = psychrometricState({ dryBulbC: 20, relativeHumidity: 1 });
    expect(clamped.saturated).toBe(true);
    expect(clamped.relativeHumidity).toBeCloseTo(1, 6);
    expect(clamped.humidityRatioKgPerKg).toBeCloseTo(sat.humidityRatioKgPerKg, 8);
  });
});

describe("Psychrometric processes: mixAir, sensibleProcess, coilProcess, ervProcess", () => {
  it("adiabatic mixing conserves dry-air mass, enthalpy, and humidity ratio", () => {
    const oa = psychrometricState({ dryBulbC: 35, wetBulbC: 24 });
    const ra = psychrometricState({ dryBulbC: 24, relativeHumidity: 0.5 });
    const vOa = 0.5;
    const vRa = 1.5;

    const mixed = mixAir([
      { state: oa, airflowM3PerS: vOa },
      { state: ra, airflowM3PerS: vRa },
    ]);

    const mOa = vOa / oa.specificVolumeM3PerKg;
    const mRa = vRa / ra.specificVolumeM3PerKg;
    const mTot = mOa + mRa;

    expect(mixed.condensed).toBe(false);
    expect(mixed.condensateKgPerS).toBe(0);
    expect(mixed.dryAirMassFlowKgPerS).toBeCloseTo(mTot, 8);
    expect(mixed.state.enthalpyKJPerKg).toBeCloseTo((mOa * oa.enthalpyKJPerKg + mRa * ra.enthalpyKJPerKg) / mTot, 6);
    expect(mixed.state.humidityRatioKgPerKg).toBeCloseTo(
      (mOa * oa.humidityRatioKgPerKg + mRa * ra.humidityRatioKgPerKg) / mTot,
      8,
    );
  });

  it("adiabatic mixing clamps supersaturated mixtures to saturation and reports condensate while conserving enthalpy", () => {
    const cold = psychrometricState({ dryBulbC: -33, relativeHumidity: 0.9 });
    const warmHumid = psychrometricState({ dryBulbC: 28, relativeHumidity: 0.95 });
    const mCold = 1.0;
    const mWarm = 1.0;

    const mixed = mixAir([
      { state: cold, dryAirMassFlowKgPerS: mCold },
      { state: warmHumid, dryAirMassFlowKgPerS: mWarm },
    ]);

    const hExpected = (mCold * cold.enthalpyKJPerKg + mWarm * warmHumid.enthalpyKJPerKg) / (mCold + mWarm);
    const wAvg = (mCold * cold.humidityRatioKgPerKg + mWarm * warmHumid.humidityRatioKgPerKg) / (mCold + mWarm);

    expect(mixed.condensed).toBe(true);
    expect(mixed.state.saturated).toBe(true);
    expect(mixed.state.relativeHumidity).toBeCloseTo(1, 6);
    expect(mixed.state.enthalpyKJPerKg).toBeCloseTo(hExpected, 3);
    expect(mixed.condensateKgPerS).toBeCloseTo((mCold + mWarm) * (wAvg - mixed.state.humidityRatioKgPerKg), 8);
    expect(mixed.condensateKgPerS).toBeGreaterThan(0);
  });

  it("cooling + dehumidification coil: total = sensible + latent, SHR, condensate, and altitude factors", () => {
    const entering = psychrometricState({ dryBulbC: convert(80, "degF", "degC"), wetBulbC: convert(67, "degF", "degC") });
    const leaving = psychrometricState({ dryBulbC: convert(55, "degF", "degC"), relativeHumidity: 0.95 });
    const airflowM3PerS = convert(4000, "cfm", "m3/s");

    const coil = coilProcess(entering, leaving, airflowM3PerS);
    expect(coil.totalWatts).toBeLessThan(0);
    expect(coil.sensibleWatts).toBeLessThan(0);
    expect(coil.latentWatts).toBeLessThan(0);
    expect(coil.totalWatts).toBeCloseTo(coil.sensibleWatts + coil.latentWatts, 6);
    expect(coil.sensibleHeatRatio).toBeGreaterThan(0.6);
    expect(coil.sensibleHeatRatio).toBeLessThan(0.85);
    expect(coil.condensateKgPerS).toBeGreaterThan(0);
    // 80 °F humid air has dry-air density ~0.0722 lb/ft³ -> 1.04 / 4.33 vs standard 1.08 / 4.50
    expect(coil.sensibleFactorIp).toBeCloseTo(1.04, 2);
    expect(coil.totalFactorIp).toBeCloseTo(4.33, 2);

    // At ASHRAE standard dry air (70 °F / 0% RH, sea level), factors match 1.08 and 4.50
    const stdEnt = psychrometricState({ dryBulbC: convert(69.4, "degF", "degC"), relativeHumidity: 0 });
    const stdCoil = coilProcess(stdEnt, leaving, airflowM3PerS);
    expect(stdCoil.sensibleFactorIp).toBeCloseTo(1.08, 2);
    expect(stdCoil.totalFactorIp).toBeCloseTo(4.5, 2);

    // Verify Denver high-altitude factor drops by ~18%
    const denverM = convert(5280, "ft", "m");
    const entDenver = psychrometricState({ dryBulbC: 24, relativeHumidity: 0.4, elevationM: denverM });
    const lvgDenver = psychrometricState({ dryBulbC: 13, relativeHumidity: 0.9, elevationM: denverM });
    const coilDenver = coilProcess(entDenver, lvgDenver, airflowM3PerS);
    expect(coilDenver.sensibleFactorIp).toBeCloseTo(0.87, 1);
    expect(coilDenver.totalFactorIp).toBeCloseTo(3.64, 1);
  });

  it("Station 9 MUA-2 sensible heating (-33 °C -> 22 °C) preserves humidity ratio and cold-air density", () => {
    const outdoor = psychrometricState({ dryBulbC: -33, relativeHumidity: 0.8 });
    const airflowM3PerS = 1.0;

    const heated = sensibleProcess(outdoor, { leavingDryBulbC: 22, airflowM3PerS });
    expect(heated.condensed).toBe(false);
    expect(heated.condensateKgPerS).toBe(0);
    expect(heated.leaving.dryBulbC).toBeCloseTo(22, 6);
    expect(heated.leaving.humidityRatioKgPerKg).toBeCloseTo(outdoor.humidityRatioKgPerKg, 8);
    expect(heated.leaving.relativeHumidity).toBeLessThan(0.02);
    expect(heated.latentWatts).toBeCloseTo(0, 6);
    expect(heated.totalWatts).toBeCloseTo(heated.sensibleWatts, 6);
    // At -33 °C, dry-air density ~1.47 kg/m³ -> ~81.3 kW per m³/s for ΔT = 55 K
    expect(heated.sensibleWatts).toBeCloseTo(81330, -2);

    // Round-trip via sensibleWatts spec reproduces 22 °C leaving dry-bulb
    const byWatts = sensibleProcess(outdoor, { sensibleWatts: heated.sensibleWatts, airflowM3PerS });
    expect(byWatts.leaving.dryBulbC).toBeCloseTo(22, 5);
    expect(byWatts.leaving.humidityRatioKgPerKg).toBeCloseTo(outdoor.humidityRatioKgPerKg, 8);

    // Coil process matches sensibleProcess and reflects cold-air IP factor (~1.32 vs 1.08)
    const coil = coilProcess(outdoor, heated.leaving, airflowM3PerS);
    expect(coil.sensibleWatts).toBeCloseTo(heated.sensibleWatts, 6);
    expect(coil.sensibleHeatRatio).toBeCloseTo(1, 6);
    expect(coil.sensibleFactorIp).toBeGreaterThan(1.3);
  });

  it("sensible cooling below dew point saturates along RH = 1 and reports condensate + latent load", () => {
    const entering = psychrometricState({ dryBulbC: 26, relativeHumidity: 0.6 });
    const cooled = sensibleProcess(entering, { leavingDryBulbC: 10, airflowM3PerS: 1.0 });

    expect(cooled.condensed).toBe(true);
    expect(cooled.leaving.saturated).toBe(true);
    expect(cooled.leaving.relativeHumidity).toBeCloseTo(1, 6);
    expect(cooled.leaving.dryBulbC).toBeCloseTo(10, 6);
    expect(cooled.condensateKgPerS).toBeGreaterThan(0);
    expect(cooled.latentWatts).toBeLessThan(0);
    expect(cooled.totalWatts).toBeCloseTo(cooled.sensibleWatts + cooled.latentWatts, 6);
  });

  it.each([10, 0, -5])("recovers a saturated %i °C outlet from the sensible part of a cooling coil load", (dryBulbC) => {
    const entering = psychrometricState({ dryBulbC: 26, relativeHumidity: 0.6, elevationM: 1200 });
    const leaving = psychrometricState({ dryBulbC, relativeHumidity: 1, elevationM: 1200 });
    const airflowM3PerS = 0.75;
    const coil = coilProcess(entering, leaving, airflowM3PerS);
    const result = sensibleProcess(entering, { sensibleWatts: coil.sensibleWatts, airflowM3PerS });
    expect(result.leaving.dryBulbC).toBeCloseTo(dryBulbC, 7);
    expect(result.sensibleWatts).toBeCloseTo(coil.sensibleWatts, 5);
    expect(result.latentWatts).toBeCloseTo(coil.latentWatts, 5);
    expect(result.condensateKgPerS).toBeCloseTo(coil.condensateKgPerS, 9);
  });

  it("keeps dry cooling at constant humidity and refuses cooling below the temperature range", () => {
    const entering = psychrometricState({ dryBulbC: 26, relativeHumidity: 0.6 });
    const airflowM3PerS = entering.specificVolumeM3PerKg; // 1 kg dry air per second
    const dry = sensibleProcess(entering, { sensibleWatts: -4000, airflowM3PerS });
    expect(dry.condensed).toBe(false);
    expect(dry.leaving.humidityRatioKgPerKg).toBe(entering.humidityRatioKgPerKg);
    expect(dry.sensibleWatts).toBeCloseTo(-4000, 6);
    // At −100 °C almost all moisture has dropped out. The sensible limit is about 126.8 kW.
    expect(() => sensibleProcess(entering, { sensibleWatts: -128000, airflowM3PerS })).toThrow(RangeError);
  });

  it("Station 9 ERV (-33 °C OA / 21 °C EA, 85% sensible effectiveness, 60 L/s)", () => {
    const outdoor = psychrometricState({ dryBulbC: -33, relativeHumidity: 0.8 });
    const exhaust = psychrometricState({ dryBulbC: 21, relativeHumidity: 0.4 });
    const erv = ervProcess(outdoor, exhaust, {
      airflowM3PerS: convert(60, "L/s", "m3/s"),
      sensibleEffectiveness: 0.85,
    });

    // -33 + 0.85 * (21 - (-33)) = +12.9 °C
    expect(erv.supplyLeaving.dryBulbC).toBeCloseTo(12.9, 4);
    expect(erv.supplyLeaving.humidityRatioKgPerKg).toBeCloseTo(outdoor.humidityRatioKgPerKg, 8);
    // 21 - 0.85 * 54 = -24.9 °C (condenses / frosts on exhaust side)
    expect(erv.exhaustLeaving.dryBulbC).toBeCloseTo(-24.9, 4);
    expect(erv.exhaustLeaving.saturated).toBe(true);
    expect(erv.frostRisk).toBe(true);
    expect(erv.latentRecoveredWatts).toBeCloseTo(0, 6);
    expect(erv.totalRecoveredWatts).toBeCloseTo(erv.sensibleRecoveredWatts, 6);
    // 0.060 / 0.6805 * 1.00625 * 45.9 * 1000 ≈ 4,072 W
    expect(erv.sensibleRecoveredWatts).toBeCloseTo(4072, -1);

    // Verify ERV with latent recovery (summer cooling/dehumidification)
    const summerOa = psychrometricState({ dryBulbC: 35, wetBulbC: 24 });
    const summerEa = psychrometricState({ dryBulbC: 24, relativeHumidity: 0.5 });
    const summerErv = ervProcess(summerOa, summerEa, {
      airflowM3PerS: 0.5,
      sensibleEffectiveness: 0.75,
      latentEffectiveness: 0.65,
    });
    expect(summerErv.supplyLeaving.dryBulbC).toBeCloseTo(35 + 0.75 * (24 - 35), 4);
    expect(summerErv.supplyLeaving.humidityRatioKgPerKg).toBeCloseTo(
      summerOa.humidityRatioKgPerKg + 0.65 * (summerEa.humidityRatioKgPerKg - summerOa.humidityRatioKgPerKg),
      7,
    );
    expect(summerErv.sensibleRecoveredWatts).toBeLessThan(0);
    expect(summerErv.latentRecoveredWatts).toBeLessThan(0);
    expect(summerErv.totalRecoveredWatts).toBeCloseTo(
      summerErv.sensibleRecoveredWatts + summerErv.latentRecoveredWatts,
      6,
    );
  });
});

describe("PSYCHROMETRIC_CALCS plugins via CalcRegistry", () => {
  const registry = makeRegistry();

  it("registers all 4 plugins with valid JSON Schemas", () => {
    expect(PSYCHROMETRIC_CALCS.map((c) => c.info.id)).toEqual([
      "mech.psychrometric_state",
      "mech.psychrometric_mix",
      "mech.psychrometric_coil",
      "mech.psychrometric_erv",
    ]);
    for (const calc of PSYCHROMETRIC_CALCS) {
      expect(calc.info.domain).toBe("mechanical");
      expect(calc.info.needsModel).toBe(false);
      expect(calc.info.inputSchema).not.toBeNull();
    }
  });

  it("mech.psychrometric_state runs cleanly for SI and high-altitude IP inputs with citations", () => {
    const si = registry.run({
      calc: "mech.psychrometric_state",
      inputs: { dry_bulb_c: 20, relative_humidity: 50 },
    });
    if (!si.ok) throw new Error(si.reason);
    const val = (k: string) => si.run.values.find((v) => v.key === k)?.value;
    expect(val("humidity_ratio_g_per_kg")).toBeCloseTo(7.262, 2);
    expect(val("wet_bulb_c")).toBeCloseTo(13.79, 1);
    expect(val("dew_point_c")).toBeCloseTo(9.27, 1);
    expect(val("enthalpy_kj_per_kg")).toBeCloseTo(38.55, 1);
    expect(si.run.citations.length).toBeGreaterThan(0);

    const ip = registry.run({
      calc: "mech.psychrometric_state",
      inputs: { dry_bulb_f: 95, wet_bulb_f: 60, altitude_ft: 5280 },
    });
    if (!ip.ok) throw new Error(ip.reason);
    expect(ip.run.values.find((v) => v.key === "barometric_pressure_pa")?.value).toBeCloseTo(83427.5, 0);
    expect(ip.run.values.find((v) => v.key === "humidity_ratio_gr_per_lb")?.value).toBeCloseTo(38.1, 0);
    expect(ip.run.citations.length).toBeGreaterThanOrEqual(2);

    // Rejects invalid inputs cleanly
    const bad = registry.run({
      calc: "mech.psychrometric_state",
      inputs: { dry_bulb_c: 20, wet_bulb_c: 25 },
    });
    expect(bad.ok).toBe(false);
  });

  it("mech.psychrometric_mix mixes streams in CFM and flags condensation when supersaturated", () => {
    const r = registry.run({
      calc: "mech.psychrometric_mix",
      inputs: {
        streams: [
          { label: "OA", dry_bulb_f: 95, wet_bulb_f: 75, cfm: 1000 },
          { label: "RA", dry_bulb_f: 75, relative_humidity: 50, cfm: 3000 },
        ],
      },
    });
    if (!r.ok) throw new Error(r.reason);
    const dbF = r.run.values.find((v) => v.key === "dry_bulb_f")?.value;
    expect(typeof dbF === "number" ? dbF : 0).toBeCloseTo(79.8, 0);
    expect(r.run.issues).toEqual([]);
    expect(r.run.citations.length).toBeGreaterThan(0);

    const fog = registry.run({
      calc: "mech.psychrometric_mix",
      inputs: {
        streams: [
          { dry_bulb_c: -33, relative_humidity: 90, m3_per_s: 1 },
          { dry_bulb_c: 28, relative_humidity: 95, m3_per_s: 1 },
        ],
      },
    });
    if (!fog.ok) throw new Error(fog.reason);
    expect(fog.run.issues.length).toBe(1);
    expect(fog.run.issues[0]?.severity).toBe("warning");
  });

  it("mech.psychrometric_coil returns total/sensible/latent W & Btu/h, SHR, and condensate", () => {
    const r = registry.run({
      calc: "mech.psychrometric_coil",
      inputs: {
        entering: { dry_bulb_f: 80, wet_bulb_f: 67 },
        leaving: { dry_bulb_f: 55, relative_humidity: 95 },
        cfm: 4000,
      },
    });
    if (!r.ok) throw new Error(r.reason);
    const num = (k: string) => {
      const v = r.run.values.find((item) => item.key === k)?.value;
      if (typeof v !== "number") throw new Error(`Expected numeric value for ${k}`);
      return v;
    };
    expect(num("total_w")).toBeCloseTo(num("sensible_w") + num("latent_w"), 0);
    expect(num("total_btu_per_h")).toBeCloseTo(num("sensible_btu_per_h") + num("latent_btu_per_h"), 0);
    expect(num("sensible_heat_ratio")).toBeGreaterThan(0.6);
    expect(num("sensible_heat_ratio")).toBeLessThan(0.85);
    expect(num("condensate_lb_per_h")).toBeGreaterThan(0);
    expect(r.run.citations.length).toBeGreaterThan(0);
  });

  it("mech.psychrometric_erv evaluates Station 9 ERV in L/s with frost warning and citations", () => {
    const r = registry.run({
      calc: "mech.psychrometric_erv",
      inputs: {
        outdoor: { dry_bulb_c: -33, relative_humidity: 80 },
        exhaust: { dry_bulb_c: 21, relative_humidity: 40 },
        l_per_s: 60,
        sensible_effectiveness: 0.85,
        latent_effectiveness: 0,
      },
    });
    if (!r.ok) throw new Error(r.reason);
    expect(r.run.values.find((v) => v.key === "supply_leaving_dry_bulb_c")?.value).toBeCloseTo(12.9, 1);
    expect(r.run.values.find((v) => v.key === "exhaust_leaving_dry_bulb_c")?.value).toBeCloseTo(-24.9, 1);
    expect(r.run.values.find((v) => v.key === "total_recovered_w")?.value).toBeCloseTo(4072, -1);
    expect(r.run.values.find((v) => v.key === "frost_risk")?.value).toBe(true);
    expect(r.run.issues.some((i) => i.severity === "warning" && /frost/i.test(i.message))).toBe(true);
    expect(r.run.citations.length).toBeGreaterThan(0);
  });
});
