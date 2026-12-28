// SPDX-License-Identifier: Apache-2.0
import { defineChartSpace, siteOf, siteBarometricPressurePa, SITE_ID, type ChartGridLine, type Vec2 } from "@permitzip/bim-kernel";
import { fromSI, toSI } from "@permitzip/bim-units";
import { z } from "zod";
import { humidityRatioKgPerKg, saturationVaporPressurePa, type PsychrometricStateInput } from "../calc/psychrometrics/engine";

/**
 * A psychrometric chart's axes: dry bulb across, humidity ratio up the right,
 * with relative humidity and wet bulb lines worked out at the site's own
 * barometric pressure. The kernel draws it; every curve comes from the same
 * equations the psychrometric calculations use.
 *
 * Enthalpy doesn't place a point: the inch-pound and SI scales start from
 * different zeros (0 °F and 0 °C dry air), so a converted value lands on the
 * wrong air.
 */
export const PSYCHROMETRIC_SPACE_ID = "mech.psychrometric";

/** Where the curves are drawn, °C and kg/kg: past any axis a person is likely to set. */
const COLDEST_C = -40;
const HOTTEST_C = 90;
const WETTEST = 0.1;
/** How far past saturation a point may read and still be rounding: a state typed to 0.1 °F and 1 gr/lb. */
const ROUNDING = 0.02;

const celsius = (si: number) => fromSI(si, "degC");
const kelvin = (c: number) => toSI(c, "degC");

/** Humidity ratio, or null when the two values can't both be true of moist air. */
function moisture(input: PsychrometricStateInput): number | null {
  try {
    return humidityRatioKgPerKg(input);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function curves(barometricPressurePa: number) {
  const point = (c: number, w: number): Vec2 => ({ x: kelvin(c), y: w });
  const atHumidity = (dryBulbC: number, relativeHumidity: number) => moisture({ dryBulbC, relativeHumidity, barometricPressurePa });
  /** Constant relative humidity, cold to hot. */
  const relativeHumidity = (rh: number): readonly Vec2[] | null => {
    if (!(rh >= 0 && rh <= 1)) return null;
    const line: Vec2[] = [];
    for (let c = COLDEST_C; c <= HOTTEST_C; c++) {
      const w = atHumidity(c, rh);
      if (w === null || w > WETTEST) break;
      line.push(point(c, w));
    }
    return line;
  };
  /** Constant wet bulb, from dry air up to saturation. */
  const wetBulb = (si: number): readonly Vec2[] | null => {
    const wetBulbC = celsius(si);
    const line: Vec2[] = [];
    let dry = wetBulbC;
    for (let c = wetBulbC; c <= HOTTEST_C; c++) {
      const w = moisture({ dryBulbC: c, wetBulbC, barometricPressurePa });
      if (w === null) break;
      if (w <= WETTEST) line.push(point(c, w));
      dry = c;
    }
    if (line.length === 0) return null;
    // Down to dry air, which falls between two whole degrees.
    let [wet, none] = [dry, dry + 1];
    for (let i = 0; i < 30 && dry < HOTTEST_C; i++) {
      const mid = (wet + none) / 2;
      if (moisture({ dryBulbC: mid, wetBulbC, barometricPressurePa }) === null) none = mid;
      else wet = mid;
    }
    const end = moisture({ dryBulbC: wet, wetBulbC, barometricPressurePa });
    if (end !== null && wet > dry) line.push(point(wet, end));
    return line.toReversed();
  };
  /** Constant dew point: level from saturation to the hot side. */
  const dewPoint = (si: number): readonly Vec2[] | null => {
    const w = atHumidity(celsius(si), 1);
    return w === null || w > WETTEST ? null : [point(celsius(si), w), point(HOTTEST_C, w)];
  };
  return { relativeHumidity, wetBulb, dewPoint };
}

const DRY_BULB = { id: "dry_bulb", label: "Dry bulb", kind: "temperature" } as const;
const HUMIDITY_RATIO = { id: "humidity_ratio", label: "Humidity ratio", kind: "humidity_ratio" } as const;
const RELATIVE_HUMIDITY = { id: "relative_humidity", label: "Relative humidity", kind: "ratio" } as const;
const WET_BULB = { id: "wet_bulb", label: "Wet bulb", kind: "temperature" } as const;
const DEW_POINT = { id: "dew_point", label: "Dew point", kind: "temperature" } as const;

export const PSYCHROMETRIC_CHART_SPACE = defineChartSpace({
  id: PSYCHROMETRIC_SPACE_ID,
  label: "Psychrometric chart",
  options: z.strictObject({
    /** Wet bulb lines in the grid. On unless false. */
    wetBulbLines: z.boolean().optional(),
  }),
  positions: [
    [DRY_BULB, HUMIDITY_RATIO],
    [DRY_BULB, WET_BULB],
    [DRY_BULB, RELATIVE_HUMIDITY],
    [DRY_BULB, DEW_POINT],
  ],
  guides: [RELATIVE_HUMIDITY, WET_BULB, DEW_POINT],
  // A process is read in the order the air goes through it.
  lineOrder: "rows",
  frame: ({ model, units }, { wetBulbLines = true }) => {
    const site = siteOf(model);
    const barometricPressurePa = siteBarometricPressurePa(site);
    const { relativeHumidity, wetBulb, dewPoint } = curves(barometricPressurePa);
    const imperial = units === "imperial";
    const temperature = (v: number) => toSI(v, imperial ? "degF" : "degC");
    const ratio = (v: number) => toSI(v, imperial ? "gr/lb" : "g/kg");
    const saturation = relativeHumidity(1) ?? [];
    const grid: ChartGridLine[] = [];
    if (wetBulbLines) {
      const [from, to, step] = imperial ? [10, 110, 10] : [-10, 45, 5];
      for (let t = from; t <= to; t += step) {
        const points = wetBulb(temperature(t));
        if (points) grid.push({ points, dash: "dashed", label: `${t}°` });
      }
    }
    for (let percent = 10; percent < 100; percent += 10) grid.push({ points: relativeHumidity(percent / 100) ?? [], ...(percent % 20 === 0 ? { label: `${percent}%` } : {}) });
    grid.push({ points: saturation, pen: "medium", label: "100% RH" });
    const elevationMm = site.location?.elevationMm;
    const at = elevationMm === undefined ? "Air at sea level: the site has no elevation" : `Air at the site's elevation, ${Math.round(imperial ? elevationMm / 304.8 : elevationMm / 1000).toLocaleString("en-US")} ${imperial ? "ft" : "m"}`;
    return {
      axes: {
        x: { label: "Dry bulb", kind: "temperature", min: temperature(imperial ? 30 : 0), max: temperature(imperial ? 110 : 45), step: imperial ? temperature(10) - temperature(0) : 5 },
        y: { label: "Humidity ratio", kind: "humidity_ratio", min: 0, max: ratio(imperial ? 200 : 30), step: ratio(imperial ? 20 : 5), side: "right" },
      },
      grid,
      region: [{ x: kelvin(COLDEST_C), y: 0 }, ...saturation, { x: kelvin(HOTTEST_C), y: WETTEST }, { x: kelvin(HOTTEST_C), y: 0 }],
      notes: [wetBulbLines ? `${at}. Thin dashed lines: wet bulb, ${imperial ? "°F" : "°C"}` : at],
      reads: { ids: [SITE_ID] },
      place: (channels) => {
        const { dry_bulb: dryBulb, humidity_ratio: given, wet_bulb: wet, relative_humidity: rh, dew_point: dew } = channels;
        if (dryBulb === undefined) return null;
        const dryBulbC = celsius(dryBulb);
        if (saturationVaporPressurePa(dryBulbC) >= barometricPressurePa) return null;
        const pair = given !== undefined ? { humidityRatioKgPerKg: given } : wet !== undefined ? { wetBulbC: celsius(wet) } : rh !== undefined ? { relativeHumidity: rh } : dew !== undefined ? { dewPointC: celsius(dew) } : null;
        const w = pair && moisture({ dryBulbC, barometricPressurePa, ...pair });
        const most = atSaturation(dryBulbC, barometricPressurePa);
        if (w === null || most === null || w > most * (1 + ROUNDING)) return null;
        return { x: dryBulb, y: Math.min(w, most) };
      },
      guide: (id, value) => (id === RELATIVE_HUMIDITY.id ? relativeHumidity(value) : id === WET_BULB.id ? wetBulb(value) : id === DEW_POINT.id ? dewPoint(value) : null),
    };
  },
});

function atSaturation(dryBulbC: number, barometricPressurePa: number): number | null {
  return moisture({ dryBulbC, relativeHumidity: 1, barometricPressurePa });
}
