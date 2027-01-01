// SPDX-License-Identifier: Apache-2.0

import { thermalCategory } from "../epjson/thermal-mass";
import { designHumidity } from "../design-air";
import {
  extractModelAnalyticalBoundaries,
  isUnfilledOpening,
  outlineAreaMm2,
  planAzimuthToTrueAzimuthDeg,
  planPiecesOutside,
  saturationVaporPressurePa as saturationPressure,
  siteBarometricPressurePa,
  siteOf,
  type AnalyticalSubSurface,
  type AnalyticalSurface,
  type ElementId,
  type ModelAnalyticalBoundaries,
  type ModelState,
  type SiteDesignCondition,
  type SpaceAnalyticalBoundaries,
  type Vec2,
} from "@permitzip/bim-kernel";
import { DEFAULT_DESIGN_CONDITIONS, DEFAULT_DOOR_U_SI, DEFAULT_SITE_COORDINATES, compileModelToEpJson, resolveSpaceInternalLoads } from "../epjson/compiler";
import { glazedWallFenestration, storefrontFenestration, usableShgc } from "../epjson/glazed-wall";
import { plenumGeometry } from "../epjson/return-plenum";
import { personSensibleW } from "../gain-inputs";
import { coolingDayGainHours, roomGainSchedulesByKind, type RoomGainSchedule } from "../gain-schedules";
import type { GainKind } from "../internal-loads";
import { resolveSpaceDesignOutdoorAir } from "../internal-loads";
import { preflightEpJson } from "../epjson/schema-check";
import {
  computeThermalInputFingerprint,
  solveCompileOptions,
  sumThermalSpaceLoads,
  type ThermalAirflowBasis,
  type ThermalAnalysisDiagnostic,
  type ThermalSolveRequest,
  type ThermalSolveResult,
  type SolvedThermalSpaceLoadResult,
  type ThermalSolver,
  type ThermalSpaceLoadComponents,
} from "./types";
import type { RoomCoolingHour } from "./unit-peak";
import { DEFAULT_COOLING_SUPPLY_DELTA_T_C, DEFAULT_HEATING_SUPPLY_DELTA_T_C, roomSupplyAirflow } from "./room-airflow";

/**
 * The built-in quick estimate of design-day loads (`engine: "ashrae_design_day_reference"`,
 * a name saved results keep). It is not a heat balance: each gain counts in the
 * room load in the hour it happens, with no radiant share stored in the
 * building. EnergyPlus is the heat balance load calculation. Both read the
 * same room inputs (`resolveSpaceInternalLoads`).
 *
 * Uses MutinyBIM's exact #304 3D analytical space boundaries, site elevation
 * ISA barometric pressure, moist-air psychrometrics, ASHRAE Clear-Sky solar
 * irradiance by latitude/azimuth/tilt, the shade canopies and eaves cast on
 * windows and glass walls at each hour, and evaluates ALL stored site design
 * days per space so peak cooling (e.g. RTU sensible DB vs. DOAS peak enthalpy)
 * and worst-case winter heating are captured immediately in-browser with zero
 * external server.
 */

const DEG_TO_RAD = Math.PI / 180;
const CP_AIR_J_PER_KG_K = 1006;
const H_FG_J_PER_KG = 2_501_000;
/** Invert the latent load convention used by the analytical room balance. */
export const roomMoistureKgPerS = (latentW: number): number => latentW / H_FG_J_PER_KG;
const H_EXTERIOR_W_PER_M2K = 22.7; // ASHRAE summer exterior film coefficient
const SOLAR_ABSORPTANCE_OPAQUE = 0.7;

// Default U-values [W/(m²·K)] when an assembly carries no explicit U/R/layer set.
const DEFAULT_U_SI: Readonly<Record<AnalyticalSurface["category"], number>> = {
  exterior_wall: 0.36, // ~R-15 IP
  interior_wall: 1.6,
  air_wall: 0,
  floor_ground: 0.45,
  floor_interior: 1.2,
  floor_exterior: 0.35,
  roof: 0.19, // ~R-30 IP
  ceiling: 1.4,
  shading: 0,
};
const DEFAULT_WINDOW_U_SI = 2.27;
const DEFAULT_WINDOW_SHGC = 0.38;

// ASHRAE Fundamentals clear-sky constants (A: W/m², B: optical depth, C: diffuse ratio) by month 1..12
const ASHRAE_SOLAR_MONTH: ReadonlyArray<readonly [number, number, number, number]> = [
  // [declinationDeg, A, B, C]
  [0, 1200, 0.142, 0.058], // index 0 unused
  [-20.0, 1230, 0.142, 0.058], // Jan 21
  [-10.8, 1214, 0.144, 0.06], // Feb 21
  [0.0, 1185, 0.156, 0.071], // Mar 21
  [11.6, 1135, 0.18, 0.097], // Apr 21
  [20.0, 1104, 0.196, 0.121], // May 21
  [23.45, 1088, 0.205, 0.134], // Jun 21
  [20.6, 1085, 0.207, 0.136], // Jul 21
  [12.3, 1107, 0.201, 0.122], // Aug 21
  [0.0, 1151, 0.177, 0.092], // Sep 21
  [-10.5, 1192, 0.16, 0.073], // Oct 21
  [-19.8, 1220, 0.149, 0.063], // Nov 21
  [-23.45, 1233, 0.142, 0.057], // Dec 21
];

// ASHRAE daily-range temperature fraction f(hour): T(h) = T_max - f(h) * dailyRange
const DAILY_RANGE_FRACTION: Readonly<Record<number, number>> = {
  // Complete the legacy solar window with EnergyPlus 26.1 WeatherManager
  // DefaultTempRangeMult (ASHRAE 2009 HOF ch. 14 table 6). Midnight is hour ending 24.
  0: 0.82, 1: 0.88, 2: 0.92, 3: 0.95, 4: 0.98, 5: 1, 6: 0.98, 7: 0.91,
  18: 0.24, 19: 0.39, 20: 0.50, 21: 0.59, 22: 0.68, 23: 0.75,
  8: 0.71,
  9: 0.55,
  10: 0.38,
  11: 0.23,
  12: 0.13,
  13: 0.05,
  14: 0.01,
  15: 0.0,
  16: 0.03,
  17: 0.1,
};

/** The solar hours worked on each cooling design day. A load still rising at `last` can peak later than shown. */
export const COOLING_SOLAR_HOURS = { first: 8, last: 17 } as const;

function round2(v: number): number {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

function round6(v: number): number {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

/** Saturation water-vapor pressure over liquid water / ice (Pa) via Buck's equation. */
function saturationVaporPressurePa(tempC: number): number {
  if (tempC >= 0) {
    return 611.21 * Math.exp((18.678 - tempC / 234.5) * (tempC / (257.14 + tempC)));
  }
  return 611.15 * Math.exp((23.036 - tempC / 333.7) * (tempC / (279.82 + tempC)));
}

/** Humidity ratio W [kg_w / kg_da] from partial vapor pressure and barometric pressure (Pa). */
function humidityRatioFromPw(pwPa: number, barometricPa: number): number {
  const safePw = Math.max(0, Math.min(pwPa, barometricPa * 0.95));
  return (0.621945 * safePw) / Math.max(100, barometricPa - safePw);
}

/** Moist air dry-air density [kg_da / m³] at (tempC, W, barometricPa). */
function moistAirDensityKgPerM3(tempC: number, humidityRatio: number, barometricPa: number): number {
  return barometricPa / (287.055 * (tempC + 273.15) * (1 + 1.6078 * humidityRatio));
}

/** Resolve design-day humidity ratio W [kg_w / kg_da] from any SiteDesignCondition basis. */
export function resolveDesignHumidityRatio(cond: SiteDesignCondition, barometricPa: number, requireExplicit = false): number {
  // A comparison of delivery states requires measured or declared moisture.
  // Do not let the existing allowance calculation's fallback become evidence.
  if (requireExplicit && (
    (cond.wetBulbC !== undefined && cond.wetBulbC > cond.dryBulbC) ||
    (cond.dewPointC !== undefined && cond.dewPointC > cond.dryBulbC) ||
    (cond.relativeHumidity !== undefined && (cond.relativeHumidity < 0 || cond.relativeHumidity > 1))
  )) throw new RangeError("Verify the outdoor moisture at the stated dry-bulb temperature.");
  const ratio = (w: number): number => {
    if (!requireExplicit) return Math.max(0.0005, Math.min(0.04, w));
    if (!Number.isFinite(w) || w < 0) throw new RangeError("Verify the design day's humidity ratio.");
    return w;
  };
  const db = cond.dryBulbC;
  const humidity = designHumidity(cond);
  if (humidity?.kind === "enthalpy") {
    const w = (humidity.kJPerKg - 1.006 * db) / (2501.0 + 1.86 * db);
    if (requireExplicit && w > coolingHumidityRatioAtTemperature(w, db, barometricPa) + 1e-8) {
      throw new RangeError("Outdoor air exceeds saturation at the stated dry-bulb temperature. Verify the design day.");
    }
    return ratio(w);
  }
  if (humidity?.kind === "dew_point") {
    return humidityRatioFromPw(saturationVaporPressurePa(humidity.tempC), barometricPa);
  }
  if (humidity?.kind === "wet_bulb") {
    const wb = Math.min(humidity.tempC, db);
    const wsWb = humidityRatioFromPw(saturationVaporPressurePa(wb), barometricPa);
    const w = ((2501.0 - 2.326 * wb) * wsWb - 1.006 * (db - wb)) / (2501.0 + 1.86 * db - 4.186 * wb);
    return ratio(w);
  }
  if (humidity?.kind === "relative_humidity") {
    const rh = requireExplicit ? humidity.fraction : Math.max(0.05, Math.min(1, humidity.fraction));
    return humidityRatioFromPw(rh * saturationVaporPressurePa(db), barometricPa);
  }
  if (requireExplicit) throw new RangeError("Provide the design day humidity.");
  const winter = isWinter(cond);
  if (winter) {
    return humidityRatioFromPw(0.7 * saturationVaporPressurePa(db), barometricPa);
  }
  // Summer fallback: 50% RH
  return humidityRatioFromPw(0.5 * saturationVaporPressurePa(db), barometricPa);
}

function isWinter(cond: SiteDesignCondition): boolean {
  return cond.season.toLowerCase() === "winter" || cond.basis === "heating_dry_bulb";
}

interface SunPosition {
  readonly sinAlt: number;
  /** Compass azimuth, clockwise from true north. */
  readonly azimuthDeg: number;
}

/** The month's row, with a month out of range read as the nearest. */
function solarMonth(month: number): (typeof ASHRAE_SOLAR_MONTH)[number] {
  const row = ASHRAE_SOLAR_MONTH[Math.max(1, Math.min(12, Math.round(month)))];
  if (!row) throw new Error(`No solar data for month ${month}`);
  return row;
}

/** Where the sun stands at `solarHour` (0..24) on the month's 21st, or null when it is down. */
function sunPosition(latDeg: number, month: number, solarHour: number): SunPosition | null {
  const lat = latDeg * DEG_TO_RAD;
  const decl = solarMonth(month)[0] * DEG_TO_RAD;
  const hourAngle = (solarHour - 12) * 15 * DEG_TO_RAD;
  const sinAlt = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle);
  if (sinAlt <= 0.02) return null;
  const cosAlt = Math.max(1e-4, Math.cos(Math.asin(Math.min(1, sinAlt))));
  const cosAzN = Math.max(-1, Math.min(1, (Math.sin(decl) - Math.sin(lat) * sinAlt) / (Math.cos(lat) * cosAlt)));
  const azimuthDeg = Math.acos(cosAzN) / DEG_TO_RAD;
  return { sinAlt, azimuthDeg: solarHour > 12 ? 360 - azimuthDeg : azimuthDeg };
}

/**
 * ASHRAE Clear-Sky incident total solar irradiance [W/m²] on a tilted surface
 * of compass azimuth `surfaceAzimuthDeg` (0 = N, 90 = E, 180 = S, 270 = W) and
 * `tiltDeg` (0 = horizontal roof, 90 = vertical wall) at `solarHour` (0..24).
 */
function incidentSolarIrradianceWPerM2(
  latDeg: number,
  month: number,
  solarHour: number,
  surfaceAzimuthDeg: number,
  tiltDeg: number,
  skyClearness: number,
  sunlitFraction = 1.0,
): number {
  if (skyClearness <= 0) return 0;
  const sun = sunPosition(latDeg, month, solarHour);
  if (!sun) return 0;
  const [, A, B, C] = solarMonth(month);
  const { sinAlt } = sun;
  const cosAlt = Math.max(1e-4, Math.cos(Math.asin(Math.min(1, sinAlt))));

  const idn = A * skyClearness * Math.exp(-B / sinAlt);
  const tilt = tiltDeg * DEG_TO_RAD;
  const azDiff = (sun.azimuthDeg - surfaceAzimuthDeg) * DEG_TO_RAD;
  const cosTheta = Math.max(0, sinAlt * Math.cos(tilt) + cosAlt * Math.sin(tilt) * Math.cos(azDiff));

  const beam = idn * cosTheta * sunlitFraction;
  const skyView = (1 + Math.cos(tilt)) / 2;
  const groundView = (1 - Math.cos(tilt)) / 2;
  const diffuse = C * idn * skyView;
  const groundReflected = 0.2 * idn * (sinAlt + C) * groundView;
  return Math.max(0, beam + diffuse + groundReflected);
}

function surfaceUValueSi(surface: AnalyticalSurface): number {
  if (surface.uValue?.parsedNumericSi !== undefined && surface.uValue.parsedNumericSi > 0) {
    return surface.uValue.parsedNumericSi;
  }
  if (surface.rValue?.parsedNumericSi !== undefined && surface.rValue.parsedNumericSi > 0) {
    return 1 / (surface.rValue.parsedNumericSi + 0.17);
  }
  const layered = surface.assemblyThermal?.uValueWPerM2K;
  if (layered !== null && layered !== undefined && layered > 0) {
    return layered;
  }
  return DEFAULT_U_SI[thermalCategory(surface)] ?? 0.4;
}

interface GlassArea {
  readonly areaM2: number;
  readonly uSi: number;
  readonly shgc: number;
}

/** The wall itself when it is glass, over its net area: it conducts and takes in sun like a window. */
function glassWall(model: ModelState, surface: AnalyticalSurface): GlassArea | null {
  if (!surface.glazedWall || surface.category !== "exterior_wall") return null;
  const { uSi, shgc } = glazedWallFenestration(model, surface);
  return { areaM2: surface.netAreaM2, uSi, shgc };
}

/** The holes with nothing in them. They conduct like the wall around them and let no sun in, as in the EnergyPlus model. */
function emptyAreaM2(surface: AnalyticalSurface): number {
  return surface.subSurfaces.reduce((sum, sub) => sum + (isUnfilledOpening(sub) ? sub.grossAreaM2 : 0), 0);
}

/** The doors, windows and storefronts in a surface, each with its own ratings. */
function fenestrationOf(model: ModelState, surface: AnalyticalSurface): readonly (GlassArea & { readonly sub: AnalyticalSubSurface })[] {
  return surface.subSurfaces.filter((sub) => !isUnfilledOpening(sub)).map((sub) => {
    const storefront = storefrontFenestration(model, sub);
    return { sub, areaM2: sub.grossAreaM2, uSi: storefront?.uSi ?? subSurfaceUValueSi(sub), shgc: storefront?.shgc ?? subSurfaceShgc(sub) };
  });
}

function subSurfaceUValueSi(sub: AnalyticalSubSurface): number {
  if (sub.uValue.parsedNumericSi !== undefined && sub.uValue.parsedNumericSi > 0) {
    return sub.uValue.parsedNumericSi;
  }
  return sub.openingType === "door" ? DEFAULT_DOOR_U_SI : DEFAULT_WINDOW_U_SI;
}

function subSurfaceShgc(sub: AnalyticalSubSurface): number {
  if (sub.openingType === "door") return usableShgc(sub.shgc.parsedNumericSi) ?? 0;
  if (sub.shgc.parsedNumericSi !== undefined && sub.shgc.parsedNumericSi > 0 && sub.shgc.parsedNumericSi <= 1) {
    return sub.shgc.parsedNumericSi;
  }
  return DEFAULT_WINDOW_SHGC;
}

type Vec3 = AnalyticalSurface["normal"];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * The share of glazing the direct sun reaches past the shading surfaces: each
 * is cast along the sun's rays onto the glazing's own plane, and what no shadow
 * covers is sunlit. `toSun` is a unit vector in plan axes, up being z.
 */
export function sunlitShare(
  glazingMm: readonly Vec3[],
  normal: Vec3,
  shades: readonly (readonly Vec3[])[],
  toSun: Vec3,
  openings: readonly AnalyticalSubSurface[] = [],
): number {
  const at = glazingMm[0];
  const facing = dot(normal, toSun);
  // Sun behind the glass or along it: no direct sun to shade.
  if (!at || facing < 0.01 || shades.length === 0) return 1;
  const run = Math.hypot(normal[0], normal[1]);
  const u: Vec3 = run > 1e-6 ? [-normal[1] / run, normal[0] / run, 0] : [1, 0, 0];
  const v: Vec3 = [normal[1] * u[2] - normal[2] * u[1], normal[2] * u[0] - normal[0] * u[2], normal[0] * u[1] - normal[1] * u[0]];
  const from = (p: Vec3): Vec3 => [p[0] - at[0], p[1] - at[1], p[2] - at[2]];
  const flat = (d: Vec3): Vec2 => ({ x: dot(d, u), y: dot(d, v) });
  const shadows = shades.flatMap((shade) => {
    // Only the part in front of the glass can shade it.
    const front: Vec2[] = [];
    shade.forEach((p, i) => {
      const a = from(p);
      const b = from(shade[(i + 1) % shade.length] ?? p);
      const [da, db] = [dot(a, normal), dot(b, normal)];
      const cast = (d: Vec3, out: number): void => {
        const t = out / facing;
        front.push(flat([d[0] - toSun[0] * t, d[1] - toSun[1] * t, d[2] - toSun[2] * t]));
      };
      if (da >= 0) cast(a, da);
      if (da >= 0 !== db >= 0) {
        const t = da / (da - db);
        cast([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], 0);
      }
    });
    return front.length >= 3 ? [front] : [];
  });
  if (shadows.length === 0) return 1;
  const outline = glazingMm.map((p) => flat(from(p)));
  // Openings have their own gain. Exclude them from both the net glass area
  // and the sunlit part, cutting them together with any overlapping shadows.
  let whole = outlineAreaMm2(outline);
  for (const opening of openings) {
    const hole = opening.verticesMm.map((p) => flat(from(p)));
    whole -= outlineAreaMm2(hole);
    shadows.push(hole);
  }
  if (whole <= 0) return 1;
  return Math.min(1, planPiecesOutside(outline, shadows).reduce((sum, piece) => sum + outlineAreaMm2(piece), 0) / whole);
}

interface CoolingEval {
  readonly conditionId: string;
  readonly sensibleW: number;
  readonly latentW: number;
  readonly totalW: number;
  readonly components: ThermalSpaceLoadComponents;
}

/** Hourly air temperature shared by the room estimate and outdoor-air studies. */
export function coolingDryBulbAtHour(cond: SiteDesignCondition, hour: number): number {
  return cond.dryBulbC - (DAILY_RANGE_FRACTION[hour] ?? 0) * (cond.dailyRangeC ?? 10.5);
}

/** A design-day humidity ratio is constant until cooler air reaches saturation.
 * EnergyPlus 26.1 WeatherManager, ConstantHumidityRatio. The specified design
 * point must itself be valid before deriving cooler hours. */
export function coolingHumidityRatioAtTemperature(designW: number, dryBulbC: number, pressurePa: number): number {
  return Math.min(designW, humidityRatioFromPw(saturationPressure(dryBulbC), pressurePa));
}

function evaluateSpaceCooling(
  model: ModelState,
  sp: SpaceAnalyticalBoundaries,
  loads: ReturnType<typeof resolveSpaceInternalLoads>,
  cond: SiteDesignCondition,
  latDeg: number,
  trueNorthDeg: number,
  barometricPa: number,
  indoorTempC: number,
  indoorW: number,
  infiltrationAch: number,
  shadingSurfaces: readonly AnalyticalSurface[],
  gains: Readonly<Record<GainKind, RoomGainSchedule | undefined>>,
  fullDay: boolean,
  signedMoistureBalance = false,
): { readonly coil: CoolingEval; readonly roomSensibleW: number; readonly hours: readonly RoomCoolingHour[] } {
  const month = cond.month ?? 7;
  const clearness = cond.skyClearness ?? 1.0;
  const shades = shadingSurfaces.map((sh) => sh.verticesMm);
  const designW = resolveDesignHumidityRatio(cond, barometricPa, signedMoistureBalance);
  const hasExteriorEnvelope = sp.surfaces.some((s) => s.adjacency.kind === "outside");
  const infilM3PerS = hasExteriorEnvelope ? (sp.volumeM3 * infiltrationAch) / 3600 : 0;

  // A night shift can peak outside the solar window. Keep all rooms on the same clock for unit loads.
  const day = { month, day: cond.day ?? 21 };
  const peopleHours = coolingDayGainHours(gains.people, day);
  const lightingHours = coolingDayGainHours(gains.lighting, day);
  const equipmentHours = coolingDayGainHours(gains.equipment, day);
  const { people, equipment } = loads.gains;
  const personW = personSensibleW(people.heatW.value, indoorTempC, people.sensibleFraction.value);
  const equipmentLatent = equipment.latentFraction.value;
  const equipmentSensible = 1 - equipmentLatent - equipment.ventedFraction.value;
  const exposed = sp.surfaces.map((s) => ({
    s,
    glass: s.adjacency.kind === "outside" ? glassWall(model, s) : null,
    fenestration: s.adjacency.kind === "outside" ? fenestrationOf(model, s) : [],
  }));
  const hoursToCheck = fullDay ? { first: 0, last: 23 } : COOLING_SOLAR_HOURS;
  let best: CoolingEval | null = null;
  // The room's own sensible peak, which sizes its airflow. It can fall at another hour than the coil's.
  let roomPeakSensibleW = 0;
  const hours: RoomCoolingHour[] = [];
  for (let hour = hoursToCheck.first; hour <= hoursToCheck.last; hour++) {
    const outdoorT = coolingDryBulbAtHour(cond, hour);
    const outdoorW = coolingHumidityRatioAtTemperature(designW, outdoorT, barometricPa);
    const rho = moistAirDensityKgPerM3(outdoorT, outdoorW, barometricPa);

    let envelopeW = 0;
    let glazingSolarW = 0;
    let glazingConductionW = 0;
    const sun = shades.length > 0 ? sunPosition(latDeg, month, hour) : null;

    for (const { s, glass, fenestration } of exposed) {
      if (s.adjacency.kind === "outside") {
        const trueAz = planAzimuthToTrueAzimuthDeg(s.azimuthDeg, trueNorthDeg);
        // The sun in plan axes: the surface's own plan bearing, turned by the angle between it and the sun.
        const bearing = sun ? (s.azimuthDeg + sun.azimuthDeg - trueAz) * DEG_TO_RAD : 0;
        const level = sun ? Math.sqrt(1 - sun.sinAlt * sun.sinAlt) : 0;
        const toSun: Vec3 | null = sun ? [Math.sin(bearing) * level, Math.cos(bearing) * level, sun.sinAlt] : null;
        const sunlit = glass && glass.areaM2 > 0 && glass.shgc > 0 && toSun
          ? sunlitShare(s.verticesMm, s.normal, shades, toSun, s.subSurfaces)
          : 1;
        const irr = incidentSolarIrradianceWPerM2(latDeg, month, hour, trueAz, s.tiltDeg, clearness, sunlit);
        if (glass) {
          glazingConductionW += glass.uSi * glass.areaM2 * (outdoorT - indoorTempC);
          glazingSolarW += glass.shgc * glass.areaM2 * irr;
          envelopeW += glass.uSi * emptyAreaM2(s) * (outdoorT - indoorTempC);
        }
        const solAirDelta = (SOLAR_ABSORPTANCE_OPAQUE * irr) / H_EXTERIOR_W_PER_M2K - (s.tiltDeg < 45 ? 3.5 : 0);
        const tSolAir = outdoorT + solAirDelta;
        if (!glass) envelopeW += surfaceUValueSi(s) * (s.netAreaM2 + emptyAreaM2(s)) * (tSolAir - indoorTempC);

        for (const { sub, areaM2, uSi, shgc } of fenestration) {
          const subIrr = incidentSolarIrradianceWPerM2(latDeg, month, hour, trueAz, s.tiltDeg, clearness, toSun && shgc > 0 ? sunlitShare(sub.verticesMm, s.normal, shades, toSun) : 1);
          glazingConductionW += uSi * areaM2 * (outdoorT - indoorTempC);
          glazingSolarW += shgc * areaM2 * subIrr;
        }
      } else if (s.adjacency.kind === "ground") {
        // Ground slab slight summer conductive sink (capped)
        const tGround = Math.min(indoorTempC, 18.0 + 0.15 * (cond.dryBulbC - 20));
        const u = surfaceUValueSi(s);
        envelopeW += u * s.netAreaM2 * (tGround - indoorTempC) * 0.25;
      }
    }

    const peopleNow = (peopleHours[hour] ?? 1) * loads.occupants;
    const peopleSensibleW = peopleNow * personW;
    const peopleLatentW = peopleNow * (people.heatW.value - personW);
    // No return air path here, so the lights' return share counts in the room.
    const lightingW = (lightingHours[hour] ?? 1) * loads.lightingW;
    const equipmentNowW = (equipmentHours[hour] ?? 1) * loads.equipmentW;
    const equipmentSensibleW = equipmentNowW * equipmentSensible;
    const equipmentLatentW = equipmentNowW * equipmentLatent;

    const outdoorAirSensibleJPerM3 = rho * CP_AIR_J_PER_KG_K * (outdoorT - indoorTempC);
    // A signed stream study includes drying on a dry day. Preserve the
    // nonnegative ventilation and infiltration allowances for sizing.
    const moistureGain = signedMoistureBalance ? outdoorW - indoorW : Math.max(0, outdoorW - indoorW);
    const outdoorAirLatentJPerM3 = rho * H_FG_J_PER_KG * moistureGain;
    const ventilationSensibleW = outdoorAirSensibleJPerM3 * loads.totalOutdoorAirM3PerS;
    const ventilationLatentW = outdoorAirLatentJPerM3 * loads.totalOutdoorAirM3PerS;

    const infilSensibleW = rho * CP_AIR_J_PER_KG_K * infilM3PerS * (outdoorT - indoorTempC);
    const infilLatentW = rho * H_FG_J_PER_KG * infilM3PerS * moistureGain;

    const roomSensibleW = envelopeW + glazingSolarW + glazingConductionW + peopleSensibleW + lightingW + equipmentSensibleW + infilSensibleW;
    roomPeakSensibleW = Math.max(roomPeakSensibleW, roomSensibleW);
    hours.push({ conditionId: cond.id, hour, roomSensibleW, roomLatentW: peopleLatentW + equipmentLatentW + infilLatentW, outdoorAirSensibleJPerM3, outdoorAirLatentJPerM3 });
    const sensibleW = Math.max(0, roomSensibleW + ventilationSensibleW);
    const latentW = Math.max(0, peopleLatentW + equipmentLatentW + ventilationLatentW + infilLatentW);
    const totalW = sensibleW + latentW;

    if (!best || totalW > best.totalW) {
      best = {
        conditionId: cond.id,
        sensibleW,
        latentW,
        totalW,
        components: {
          envelopeW: round2(envelopeW),
          glazingSolarW: round2(glazingSolarW),
          glazingConductionW: round2(glazingConductionW),
          peopleSensibleW: round2(peopleSensibleW),
          peopleLatentW: round2(peopleLatentW),
          lightingW: round2(lightingW),
          equipmentW: round2(equipmentSensibleW + equipmentLatentW),
          ventilationSensibleW: round2(ventilationSensibleW),
          ventilationLatentW: round2(ventilationLatentW),
          infiltrationW: round2(infilSensibleW + infilLatentW),
        },
      };
    }
  }

  if (!best) throw new Error("No hours to work the cooling load for");
  return { coil: best, roomSensibleW: roomPeakSensibleW, hours };
}

function evaluateSpaceHeating(
  model: ModelState,
  sp: SpaceAnalyticalBoundaries,
  loads: ReturnType<typeof resolveSpaceInternalLoads>,
  cond: SiteDesignCondition,
  barometricPa: number,
  indoorTempC: number,
  infiltrationAch: number,
): { readonly conditionId: string; readonly heatingW: number; readonly roomLossW: number; readonly components: ThermalHeatingComponents } {
  const outdoorT = cond.dryBulbC;
  const outdoorW = resolveDesignHumidityRatio(cond, barometricPa);
  const rho = moistAirDensityKgPerM3(outdoorT, outdoorW, barometricPa);
  const deltaT = Math.max(0, indoorTempC - outdoorT);
  const hasExteriorEnvelope = sp.surfaces.some((s) => s.adjacency.kind === "outside");
  const infilM3PerS = hasExteriorEnvelope ? (sp.volumeM3 * infiltrationAch) / 3600 : 0;

  let envelopeW = 0;
  let glazingW = 0;
  let groundW = 0;
  for (const s of sp.surfaces) {
    if (s.adjacency.kind === "outside") {
      const glass = glassWall(model, s);
      if (glass) glazingW += glass.uSi * glass.areaM2 * deltaT;
      envelopeW += (glass ? glass.uSi * emptyAreaM2(s) : surfaceUValueSi(s) * (s.netAreaM2 + emptyAreaM2(s))) * deltaT;
      for (const { areaM2, uSi } of fenestrationOf(model, s)) glazingW += uSi * areaM2 * deltaT;
    } else if (s.adjacency.kind === "ground") {
      // Ground slab edge/floor winter loss (soil temperature damped relative to winter air)
      const tGround = Math.min(12.0, Math.max(-5.0, 10.0 + 0.35 * outdoorT));
      const gDelta = Math.max(0, indoorTempC - tGround);
      groundW += surfaceUValueSi(s) * s.netAreaM2 * gDelta * 0.55;
    }
  }

  // Infiltration enters the room; the design outdoor air is heated at the coil (zero solar/internal credit per ASHRAE)
  const infiltrationW = rho * CP_AIR_J_PER_KG_K * infilM3PerS * deltaT;
  const lossW = envelopeW + glazingW + groundW + infiltrationW;
  const ventilationW = rho * CP_AIR_J_PER_KG_K * loads.totalOutdoorAirM3PerS * deltaT;

  return {
    conditionId: cond.id,
    heatingW: Math.max(0, lossW + ventilationW),
    roomLossW: Math.max(0, lossW),
    components: {
      envelopeW: round2(envelopeW),
      glazingW: round2(glazingW),
      groundW: round2(groundW),
      infiltrationW: round2(infiltrationW),
      ventilationW: round2(ventilationW),
    },
  };
}

export interface EvaluateAnalyticalDesignDayOptions {
  readonly model: ModelState;
  readonly boundaries?: ModelAnalyticalBoundaries;
  /** Use signed moisture gains including drying, requiring explicit cooling humidity. */
  readonly signedMoistureBalance?: boolean;
  readonly designConditions?: readonly SiteDesignCondition[];
  readonly spaceToZoneName?: ReadonlyMap<ElementId, string>;
  readonly allowedSpaceIds?: ReadonlySet<string> | null;
  readonly indoorCoolingTempC?: number;
  readonly indoorHeatingTempC?: number;
  readonly indoorRelativeHumidity?: number;
  /** Room air less supply air in cooling, K (default 11.1 K / 20 °F). */
  readonly supplyAirDeltaTC?: number;
  /** Supply air less room air in heating, K (default 18.9 K / 34 °F). */
  readonly supplyAirHeatingDeltaTC?: number;
  /** Infiltration for every exposed room, ACH. Omit to keep each room's own rate. */
  readonly infiltrationAch?: number;
  /**
   * Optional override of a space's design outdoor air, m³/s. Without it the
   * governing ventilation result (Voz) from the registered outdoor-air reader
   * is used, else the space-use rates: the same figure the EnergyPlus export
   * writes (`resolveSpaceDesignOutdoorAir`).
   */
  readonly outdoorAirM3PerSForSpace?: (spaceId: ElementId) => number | undefined;
}

/** What makes up a room's heating load, W. The parts add up to `heatingTotalW`. */
export interface ThermalHeatingComponents {
  /** Walls, roofs and exposed floors, without their windows and doors. */
  readonly envelopeW: number;
  /** Windows, skylights and doors. */
  readonly glazingW: number;
  readonly groundW: number;
  readonly infiltrationW: number;
  /** Outdoor air heated at the coil. */
  readonly ventilationW: number;
}

/** A solved space that also says how its supply airflow was sized. */
export interface AnalyticalSpaceLoadResult extends SolvedThermalSpaceLoadResult {
  readonly airflowBasis: ThermalAirflowBasis;
  /** Every cooling design day and hour solved, so the rooms on one unit can be added at the same hour (`unitCoolingPeak`). */
  readonly coolingHours: readonly RoomCoolingHour[];
  readonly heatingComponents: ThermalHeatingComponents;
}

export interface EvaluatedAnalyticalDesignDay {
  readonly barometricPa: number;
  readonly boundaries: ModelAnalyticalBoundaries;
  readonly activeCooling: readonly SiteDesignCondition[];
  readonly activeHeating: readonly SiteDesignCondition[];
  /** Every value solved: coil-side loads with the design outdoor air in them. */
  readonly spaces: readonly AnalyticalSpaceLoadResult[];
}

/**
 * The one evaluator of the built-in quick estimate of design-day loads.
 * Shared by `AnalyticalDesignDaySolver` and `mech.thermal_design_day_loads` so the
 * devserver/editor solver, calc engine, and script helpers produce identical numbers.
 */
export function evaluateAnalyticalDesignDaySpaces(options: EvaluateAnalyticalDesignDayOptions): EvaluatedAnalyticalDesignDay {
  const site = siteOf(options.model);
  const barometricPa = siteBarometricPressurePa(site);
  const latDeg = site.location?.latitudeDeg ?? DEFAULT_SITE_COORDINATES.latitudeDeg;
  const indoorCoolC = options.indoorCoolingTempC ?? 23.9;
  const indoorHeatC = options.indoorHeatingTempC ?? 21.1;
  const indoorRh = options.indoorRelativeHumidity ?? 0.5;
  const infiltrationOverride = options.infiltrationAch !== undefined ? Math.max(0, options.infiltrationAch) : undefined;

  const boundaries = options.boundaries ?? plenumGeometry(options.model, extractModelAnalyticalBoundaries(options.model)).boundaries;
  const allConds = options.designConditions ?? (site.designConditions && site.designConditions.length > 0 ? site.designConditions : DEFAULT_DESIGN_CONDITIONS);
  const coolingConditions = allConds.filter((c) => !isWinter(c));
  const heatingConditions = allConds.filter((c) => isWinter(c));
  const activeCooling = coolingConditions.length > 0 ? coolingConditions : allConds;
  const activeHeating = heatingConditions.length > 0 ? heatingConditions : allConds;

  const humidityAt = (tempC: number) => humidityRatioFromPw(indoorRh * saturationVaporPressurePa(tempC), barometricPa);
  const indoorW = humidityAt(indoorCoolC);
  const rhoIndoor = moistAirDensityKgPerM3(indoorCoolC, indoorW, barometricPa);
  const rhoHeating = moistAirDensityKgPerM3(indoorHeatC, humidityAt(indoorHeatC), barometricPa);

  const roomGains = roomGainSchedulesByKind(options.model);
  const spacesOut: AnalyticalSpaceLoadResult[] = [];

  for (const sp of boundaries.spaces) {
    if (options.allowedSpaceIds && !options.allowedSpaceIds.has(sp.spaceId)) continue;
    // A return plenum is no room: its heat reaches the unit in the return air, not as a room load.
    if (sp.spaceRole === "plenum") continue;
    const zoneName = options.spaceToZoneName?.get(sp.spaceId) ?? `Zone_${sp.spaceId}`;
    if (options.spaceToZoneName && !options.spaceToZoneName.has(sp.spaceId)) continue;
    const spaceEl = options.model.elements[sp.spaceId];
    if (spaceEl?.kind !== "space") continue;

    const hasExteriorExposure = sp.surfaces.some((s) => s.adjacency.kind === "outside");
    const baseLoads = resolveSpaceInternalLoads(options.model, spaceEl, sp.floorAreaM2, { hasExteriorExposure });
    const oaOverride = options.outdoorAirM3PerSForSpace?.(sp.spaceId);
    const loads = {
      ...baseLoads,
      totalOutdoorAirM3PerS:
        oaOverride !== undefined && Number.isFinite(oaOverride) && oaOverride >= 0
          ? oaOverride
          : resolveSpaceDesignOutdoorAir(options.model, sp.spaceId, baseLoads).m3PerS,
    };

    const spaceInfiltrationAch = infiltrationOverride !== undefined ? infiltrationOverride : loads.infiltrationAch;
    const spaceCoolC = options.indoorCoolingTempC !== undefined ? indoorCoolC : (loads.coolingSetpointC ?? indoorCoolC);
    const spaceHeatC = options.indoorHeatingTempC !== undefined ? indoorHeatC : (loads.heatingSetpointC ?? indoorHeatC);
    const spaceIndoorW = spaceCoolC === indoorCoolC ? indoorW : humidityAt(spaceCoolC);

    let peakCool: CoolingEval | null = null;
    let roomCoolingSensibleW = 0;
    const coolingHours: RoomCoolingHour[] = [];
    for (const cond of activeCooling) {
      const evaluated = evaluateSpaceCooling(
        options.model,
        sp,
        loads,
        cond,
        latDeg,
        site.trueNorthDeg,
        barometricPa,
        spaceCoolC,
        spaceIndoorW,
        spaceInfiltrationAch,
        boundaries.shadingSurfaces,
        { people: roomGains.people.bySpace.get(sp.spaceId), lighting: roomGains.lighting.bySpace.get(sp.spaceId), equipment: roomGains.equipment.bySpace.get(sp.spaceId) },
        roomGains.anyScheduled,
        options.signedMoistureBalance,
      );
      roomCoolingSensibleW = Math.max(roomCoolingSensibleW, evaluated.roomSensibleW);
      coolingHours.push(...evaluated.hours);
      if (!peakCool || evaluated.coil.totalW > peakCool.totalW) {
        peakCool = evaluated.coil;
      }
    }

    let peakHeat: { readonly conditionId: string; readonly heatingW: number; readonly components: ThermalHeatingComponents } | null = null;
    let roomHeatingW = 0;
    for (const cond of activeHeating) {
      const evaluated = evaluateSpaceHeating(options.model, sp, loads, cond, barometricPa, spaceHeatC, spaceInfiltrationAch);
      roomHeatingW = Math.max(roomHeatingW, evaluated.roomLossW);
      if (!peakHeat || evaluated.heatingW > peakHeat.heatingW) {
        peakHeat = evaluated;
      }
    }

    const coolingSensibleW = round2(peakCool?.sensibleW ?? 0);
    const coolingLatentW = round2(peakCool?.latentW ?? 0);
    const coolingTotalW = round2(coolingSensibleW + coolingLatentW);
    const heatingTotalW = round2(peakHeat?.heatingW ?? 0);

    const airflow = roomSupplyAirflow({
      roomCoolingSensibleW: round2(roomCoolingSensibleW),
      roomHeatingW: round2(roomHeatingW),
      outdoorAirM3PerS: loads.totalOutdoorAirM3PerS,
      airDensityKgPerM3: spaceCoolC === indoorCoolC ? rhoIndoor : moistAirDensityKgPerM3(spaceCoolC, spaceIndoorW, barometricPa),
      heatingAirDensityKgPerM3: spaceHeatC === indoorHeatC ? rhoHeating : moistAirDensityKgPerM3(spaceHeatC, humidityAt(spaceHeatC), barometricPa),
      roomCoolingTempC: spaceCoolC,
      roomHeatingTempC: spaceHeatC,
      ...(options.supplyAirDeltaTC !== undefined ? { coolingSupplyDeltaTC: options.supplyAirDeltaTC } : {}),
      ...(options.supplyAirHeatingDeltaTC !== undefined ? { heatingSupplyDeltaTC: options.supplyAirHeatingDeltaTC } : {}),
    });

    spacesOut.push({
      spaceId: sp.spaceId,
      zoneName,
      coolingSensibleW,
      coolingLatentW,
      coolingTotalW,
      heatingTotalW,
      supplyAirflowM3PerS: round6(airflow.m3PerS),
      airflowBasis: airflow.basis,
      coolingHours,
      heatingComponents: peakHeat?.components ?? { envelopeW: 0, glazingW: 0, groundW: 0, infiltrationW: 0, ventilationW: 0 },
      outdoorAirM3PerS: round6(loads.totalOutdoorAirM3PerS),
      loadBasis: "coil_with_ventilation",
      peakCoolingConditionId: peakCool?.conditionId ?? activeCooling[0]?.id ?? "summer-design",
      peakHeatingConditionId: peakHeat?.conditionId ?? activeHeating[0]?.id ?? "winter-design",
      components: peakCool?.components ?? {
        envelopeW: 0,
        glazingSolarW: 0,
        glazingConductionW: 0,
        peopleSensibleW: 0,
        peopleLatentW: 0,
        lightingW: 0,
        equipmentW: 0,
        ventilationSensibleW: 0,
        ventilationLatentW: 0,
        infiltrationW: 0,
      },
    });
  }

  return {
    barometricPa,
    boundaries,
    activeCooling,
    activeHeating,
    spaces: spacesOut,
  };
}

/**
 * The built-in quick estimate as a thermal solver. EnergyPlus is the heat balance calculation.
 */
export class AnalyticalDesignDaySolver implements ThermalSolver {
  readonly id = "thermal.ashrae_design_day_reference";
  readonly engine = "ashrae_design_day_reference";
  readonly engineVersion = "1.3.0";

  async solve(request: ThermalSolveRequest): Promise<ThermalSolveResult> {
    const startMs = Date.now();
    // The quick estimate has no CO2 and no unit controls in it. It says so instead of leaving the question out.
    const { ventilation, stagedUnits, roomCapacitance, ...compileOptions } = solveCompileOptions(request);
    const compiled = compileModelToEpJson(request.model, compileOptions);
    const validation = preflightEpJson(compiled);
    const warnings = [
      ...(ventilation ? ["The quick estimate does not simulate CO2 or outdoor airflow control. Run EnergyPlus for them."] : []),
      ...(stagedUnits ? ["The quick estimate does not run units in stages. Run EnergyPlus for that."] : []),
      ...(roomCapacitance ? ["The quick estimate does not use roomCapacitance. Run EnergyPlus for that."] : []),
      ...validation.warnings,
    ];
    const inputFingerprint = computeThermalInputFingerprint(request.model, compiled.watchedElementIds, {
      engine: this.engine,
      engineVersion: this.engineVersion,
      epJsonDigest: compiled.digest,
      indoorCoolingTempC: request.indoorCoolingTempC ?? 23.9,
      indoorHeatingTempC: request.indoorHeatingTempC ?? 21.1,
      indoorRelativeHumidity: request.indoorRelativeHumidity ?? 0.5,
      supplyAirDeltaTC: request.supplyAirDeltaTC ?? DEFAULT_COOLING_SUPPLY_DELTA_T_C,
      supplyAirHeatingDeltaTC: request.supplyAirHeatingDeltaTC ?? DEFAULT_HEATING_SUPPLY_DELTA_T_C,
      infiltrationAch: compiled.infiltrationAch ?? "per_space",
    });
    const floorAreaBySpace = new Map<ElementId, number>(compiled.boundaries.spaces.map((s) => [s.spaceId, s.floorAreaM2]));

    if (!validation.ok) {
      const diagnostics: ThermalAnalysisDiagnostic[] = validation.errors.map((e) => ({
        code: e.code,
        severity: "error",
        message: `${e.path}: ${e.message}`,
        ...(e.elementIds ? { elementIds: e.elementIds } : {}),
      }));
      return {
        engine: this.engine,
        engineVersion: this.engineVersion,
        status: "failed",
        inputFingerprint,
        watchedElementIds: compiled.watchedElementIds,
        spaces: [],
        totals: sumThermalSpaceLoads([], floorAreaBySpace),
        warnings,
        diagnostics,
        durationMs: Math.max(0, Date.now() - startMs),
        error: `Compiled epJSON failed structural validation (${validation.errors.length} error(s)): ${validation.errors[0]?.message ?? "invalid document"}`,
      };
    }

    const evaluated = evaluateAnalyticalDesignDaySpaces({
      model: request.model,
      boundaries: compiled.boundaries,
      designConditions: compiled.designConditions,
      spaceToZoneName: compiled.spaceToZoneName,
      ...(request.indoorCoolingTempC !== undefined ? { indoorCoolingTempC: request.indoorCoolingTempC } : {}),
      ...(request.indoorHeatingTempC !== undefined ? { indoorHeatingTempC: request.indoorHeatingTempC } : {}),
      ...(request.indoorRelativeHumidity !== undefined ? { indoorRelativeHumidity: request.indoorRelativeHumidity } : {}),
      ...(request.supplyAirDeltaTC !== undefined ? { supplyAirDeltaTC: request.supplyAirDeltaTC } : {}),
      ...(request.supplyAirHeatingDeltaTC !== undefined ? { supplyAirHeatingDeltaTC: request.supplyAirHeatingDeltaTC } : {}),
      ...(compiled.infiltrationAch !== undefined ? { infiltrationAch: compiled.infiltrationAch } : {}),
    });

    const diagnostics: ThermalAnalysisDiagnostic[] = [
      {
        code: "design_day_summary",
        severity: "info",
        message: `Evaluated ${evaluated.spaces.length} space(s) across ${evaluated.activeCooling.length} cooling and ${evaluated.activeHeating.length} heating design condition(s) at ${Math.round(evaluated.barometricPa)} Pa.`,
      },
    ];

    return {
      engine: this.engine,
      engineVersion: this.engineVersion,
      status: "succeeded",
      inputFingerprint,
      watchedElementIds: compiled.watchedElementIds,
      // The hour-by-hour figures stay with the evaluator: a saved run keeps each room's peak.
      spaces: evaluated.spaces.map(({ coolingHours: _hours, ...space }) => space),
      totals: sumThermalSpaceLoads(evaluated.spaces, floorAreaBySpace),
      warnings,
      diagnostics,
      durationMs: Math.max(0, Date.now() - startMs),
    };
  }
}
