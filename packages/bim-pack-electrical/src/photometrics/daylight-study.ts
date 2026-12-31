// SPDX-License-Identifier: Apache-2.0
import {
  computeSolarPosition,
  convexPiecesOf,
  elementsOfKind,
  normalizeLevelName,
  notClosedWords,
  pointInPolygon2D,
  polygonAreaAndCentroid,
  sharedPieces,
  siteOf,
  spaceRoleOf,
  type Level,
  type ModelState,
  type Vec2,
} from "@permitzip/bim-kernel";
import { collectModelSpaces, evaluateNormalPhotometrics, photometricRoomSources, type SpacePhotometricSummary } from "./calc";
import {
  discoverInteriorPortals,
  extractRoofGlazingApertures,
  type InteriorLightPortal,
  type RoofGlazingAperture,
  type RoomEnvelopeInfo,
} from "./daylight";
import { occlusionIndexOf, type OcclusionIndex } from "./occlusion";

/**
 * A daylight study of rooms as a typed read: the CIE sky dome, direct sun,
 * sloped roof glazing and borrowed-light solver (`daylight.ts`) run through the
 * normal photometrics engine with electric light off, then summed per room as
 * daylight factor and illuminance on a workplane grid. The sun comes from the
 * site's location and a local date and time, never a default. A room the solver
 * cannot speak for (no glazing, missing glazing transmittance, unreadable roof
 * geometry, no workplane, open to the sky, not found) is listed as not checked
 * with the reason, never dropped. No threshold is built in: the caller supplies one.
 *
 * Plain JSON (lux, mm, degrees, fractions), so it crosses the script runner;
 * `building.daylight` turns it into measures.
 */

const MM_PER_FT = 304.8;
const MM_PER_IN = 25.4;
/** The solver's numbers are footcandles; a footcandle is one lumen per square foot. */
export const LUX_PER_FC = 10.763910416709722;
/** The solver's default unobstructed sky, 1,000 fc. */
export const DEFAULT_OUTDOOR_LUX = 1000 * LUX_PER_FC;
export const DEFAULT_WORKPLANE_MM = 30 * MM_PER_IN;
export const DEFAULT_GRID_MM = 2 * MM_PER_FT;
/** The solver works between these sky illuminances (fc) and sun altitudes (degrees). */
const OUTDOOR_FC_RANGE = [50, 20_000] as const;
const MIN_SUN_ALTITUDE_DEG = 1;
const SKY_RAY_MM = 120_000;
/** How far either side of a wall's centreline a window is looked for inside a room. */
const WALL_PROBES_MM = [100, 200, 350, 500] as const;
const CURTAIN_STEP_MM = 300;

export type DaylightSkyRequest = { readonly kind: "overcast" } | { readonly kind: "sunny"; readonly at: string };

export interface DaylightStudyOptions {
  /** Room or space ids or numbers. Omitted: every room on `level` (or the model). Empty: none. */
  readonly rooms?: readonly string[];
  /** A level id or name. */
  readonly level?: string;
  readonly sky?: DaylightSkyRequest;
  /** Workplane height above each room's floor, mm (default 762, 30 in.). */
  readonly workplaneMm?: number;
  /** Grid spacing, mm (default 609.6, 2 ft). */
  readonly gridMm?: number;
  /** Unobstructed outdoor horizontal sky illuminance, lux (default 10,764, 1,000 fc). */
  readonly outdoorLux?: number;
  /** What `shareAboveThreshold` counts: a daylight factor (a fraction, overcast only) or an illuminance in lux. */
  readonly threshold?: { readonly daylightFactor: number } | { readonly lux: number };
}

export type DaylightStudyNoteCode = "no_site_location" | "sun_below_horizon" | "time_zone_assumed";
export type DaylightRoomReasonCode =
  | "not_found"
  | "ambiguous"
  | "not_a_room"
  | "other_level"
  | "plenum"
  | "no_outline"
  | "covered_by_space"
  | "no_workplane"
  | "no_glazing"
  | "open_to_sky"
  | "missing_glazing_transmittance"
  | "unreadable_roof_geometry";

export type DaylightSourceKind = "exterior_wall" | "roof_glazing" | "borrowed_light";

export interface DaylightStudyPoint {
  readonly x: number;
  readonly y: number;
  readonly lux: number;
  /** Overcast sky only; null under a sunny sky. */
  readonly daylightFactor: number | null;
}

export interface DaylightStudyRoom {
  /** The id asked for, else the room's id. */
  readonly ask: string;
  /** The space or room studied; null when nothing matched. */
  readonly roomId: string | null;
  readonly kind: "space" | "room" | null;
  readonly number: string;
  readonly name: string;
  readonly levelId: string | null;
  readonly levelName: string | null;
  readonly state: "checked" | "not_checked";
  readonly reasons: readonly { readonly code: DaylightRoomReasonCode; readonly message: string }[];
  readonly areaMm2: number | null;
  readonly workplaneElevationMm: number | null;
  /** Exterior walls with a window or glazing that opens into the room. */
  readonly glazedWallIds: readonly string[];
  /** Sky is visible through an overhead opening, skylight, or glazed roof in an otherwise covered room. */
  readonly roofLight: boolean;
  /** Number of skylights, glazed roof panels, or overhead roof-light openings reaching the room. */
  readonly roofApertureCount: number;
  /** Number of open doorways or glazed interior doors/partitions borrowing daylight from an adjacent daylit room. */
  readonly borrowedApertureCount: number;
  /** Distinct daylight source categories reaching the room. */
  readonly sources: readonly DaylightSourceKind[];
  readonly meanLux: number | null;
  readonly minLux: number | null;
  readonly maxLux: number | null;
  /** Mean and minimum daylight factor (fractions, 0.02 = 2 %), overcast sky only. */
  readonly meanDaylightFactor: number | null;
  readonly minDaylightFactor: number | null;
  /** Share of grid points at or above the threshold; null with no threshold. */
  readonly shareAboveThreshold: number | null;
  readonly points: readonly DaylightStudyPoint[];
}

export interface DaylightStudyResult {
  readonly sky: {
    readonly requested: "overcast" | "sunny";
    readonly used: "overcast" | "sunny";
    /** The local standard date and time asked for. */
    readonly at: string | null;
    /** The sun at that time from the site: present whenever the site has a location and a time was asked. */
    readonly sun: { readonly altitudeDeg: number; readonly azimuthTrueDeg: number; readonly azimuthModelDeg: number } | null;
    readonly outdoorLux: number;
  };
  readonly notes: readonly { readonly code: DaylightStudyNoteCode; readonly message: string }[];
  readonly workplaneMm: number;
  readonly gridMm: number;
  readonly threshold: { readonly daylightFactor: number } | { readonly lux: number } | null;
  readonly rooms: readonly DaylightStudyRoom[];
  readonly summary: { readonly checked: number; readonly notChecked: number };
}

export class DaylightStudyError extends Error {}

const AT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** Day of year and local clock hours from "YYYY-MM-DDTHH:MM" (local standard time at the site). */
export function parseStudyTime(at: string): { dayOfYear: number; hours: number } {
  const m = AT_RE.exec(at);
  if (!m) throw new DaylightStudyError(`sky.at "${at}" must be a local date and time like "2027-03-21T12:00".`);
  const [year, month, day, hour, minute] = m.slice(1).map(Number) as [number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || hour > 23 || minute > 59) {
    throw new DaylightStudyError(`sky.at "${at}" is not a real date and time.`);
  }
  const dayOfYear = Math.round((date.getTime() - Date.UTC(year, 0, 1)) / 86_400_000) + 1;
  return { dayOfYear, hours: hour + minute / 60 };
}

function levelMatches(level: Level | undefined, filter: string): boolean {
  return !!level && (level.id === filter || normalizeLevelName(level.name) === normalizeLevelName(filter));
}

interface Candidate {
  readonly ask: string;
  readonly id: string | null;
  readonly reason?: { code: DaylightRoomReasonCode; message: string };
}

/** Each asked id or number resolved to the space or room the photometrics engine studies, or the reason it can't be. */
type Sources = ReturnType<typeof photometricRoomSources>;
function resolveAsks(model: ModelState, asks: readonly string[], sources: Sources, level?: string): Candidate[] {
  const numbers = new Map<string, string[]>();
  for (const src of [...sources.spaces, ...sources.rooms]) {
    if (level !== undefined && !levelMatches(src.level, level)) continue;
    const el = src.element;
    const number = el.number.trim().toLowerCase();
    if (!number) continue;
    const hits = numbers.get(number) ?? [];
    // A wrapping space takes precedence only when it has the same number.
    const wrapper = sources.covered.get(el.id);
    if (wrapper && hits.includes(wrapper.id)) continue;
    hits.push(el.id);
    numbers.set(number, hits);
  }
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const ask of asks) {
    const key = ask.trim();
    let id: string | null = null;
    const direct = model.elements[key];
    if (direct) {
      if (direct.kind !== "space" && direct.kind !== "room") {
        out.push({ ask, id: null, reason: { code: "not_a_room", message: `${key} is a ${direct.kind}, not a room or space.` } });
        continue;
      }
      id = direct.id;
    } else {
      const n = key.toLowerCase();
      const hits = numbers.get(n) ?? [];
      if (hits.length === 0) {
        out.push({ ask, id: null, reason: { code: "not_found", message: `No room or space with id or number "${key}".` } });
        continue;
      }
      if (hits.length > 1) {
        out.push({ ask, id: null, reason: { code: "ambiguous", message: `"${key}" is the number of ${hits.join(", ")}; ask by id.` } });
        continue;
      }
      const [only] = hits;
      if (!only) continue;
      id = only;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ ask, id });
  }
  return out;
}

/** Why the photometrics engine leaves out a space or room it was given. */
function dropReason(model: ModelState, id: string, sources: Sources, assigned: Level | undefined, level: string | undefined): { code: DaylightRoomReasonCode; message: string } {
  const el = model.elements[id];
  if (level !== undefined && assigned && !levelMatches(assigned, level)) return { code: "other_level", message: `On ${assigned.name}, not ${level}.` };
  const space = sources.covered.get(id);
  if (space) return { code: "covered_by_space", message: `Space ${space.number || space.id} (${space.id}) wraps this room; it is studied as that space.` };
  if (el?.kind === "space" && spaceRoleOf(el) === "plenum") return { code: "plenum", message: "A ceiling plenum is not a room to light." };
  const open = el?.kind === "space" ? notClosedWords(model.elements, el) : null;
  if (open) return { code: "no_outline", message: open + ". Restore the boundary to recalculate daylight." };
  return { code: "no_outline", message: "It has no closed outline of at least 0.01 m² to put a workplane in." };
}

/** True when point `(px, py)` falls inside any other room envelope overlapping `[zLo, zHi]`. */
function inOtherRoom(
  otherRooms: readonly RoomEnvelopeInfo[],
  selfIds: ReadonlySet<string>,
  px: number,
  py: number,
  zLo: number,
  zHi: number,
): boolean {
  for (const r of otherRooms) {
    if (selfIds.has(r.id)) continue;
    if (r.topZMm <= zLo + 50 || r.floorZMm >= zHi - 50) continue;
    if (pointInPolygon2D(px, py, r.outline)) return true;
  }
  return false;
}

/** Exterior walls whose window or glazing opens into a room (opposite side outside all other rooms), between its floor and ceiling. */
function exteriorGlazedWallsInto(
  occlusion: OcclusionIndex,
  outline: readonly Vec2[],
  selfIds: ReadonlySet<string>,
  allRooms: readonly RoomEnvelopeInfo[],
  floorZ: number,
  topZ: number,
): string[] {
  const out: string[] = [];
  for (const w of occlusion.walls) {
    if (w.zMax <= floorZ || w.zMin >= topZ) continue;
    const ux = w.dx / w.lengthMm;
    const uy = w.dy / w.lengthMm;
    const nx = -uy;
    const ny = ux;
    const opensToExterior = (s: number, zLo: number, zHi: number): boolean => {
      const px = w.x0 + ux * s;
      const py = w.y0 + uy * s;
      const posInSelf = WALL_PROBES_MM.some((d) => pointInPolygon2D(px + nx * d, py + ny * d, outline));
      const negInSelf = WALL_PROBES_MM.some((d) => pointInPolygon2D(px - nx * d, py - ny * d, outline));
      if (posInSelf && !negInSelf) {
        return !WALL_PROBES_MM.some((d) => inOtherRoom(allRooms, selfIds, px - nx * d, py - ny * d, zLo, zHi));
      }
      if (negInSelf && !posInSelf) {
        return !WALL_PROBES_MM.some((d) => inOtherRoom(allRooms, selfIds, px + nx * d, py + ny * d, zLo, zHi));
      }
      return false;
    };
    let hit = false;
    // Exterior windows and glazed openings (plain openings with transmittance 1 are open doorways, not glazing).
    for (const op of w.openings) {
      if (op.transmittance >= 0.999 || op.z1 <= floorZ || op.z0 >= topZ) continue;
      if (opensToExterior((op.s0 + op.s1) / 2, op.z0, op.z1)) {
        hit = true;
        break;
      }
    }
    if (!hit && w.transmittance > 0.01) {
      for (let s = CURTAIN_STEP_MM / 2; s < w.lengthMm; s += CURTAIN_STEP_MM) {
        if (opensToExterior(s, Math.max(w.zMin, floorZ), Math.min(w.zMax, topZ))) {
          hit = true;
          break;
        }
      }
    }
    if (hit) out.push(w.id);
  }
  return out.sort();
}

/** Roof apertures overlapping a room outline above its workplane and unobstructed by ceilings or upper roofs. */
function roofAperturesForRoom(
  occlusion: OcclusionIndex,
  allApertures: readonly RoofGlazingAperture[],
  outlines: readonly (readonly Vec2[])[],
  workplaneZ: number,
): {
  readonly valid: readonly RoofGlazingAperture[];
  readonly issues: readonly { readonly code: DaylightRoomReasonCode; readonly message: string }[];
} {
  if (allApertures.length === 0) return { valid: [], issues: [] };
  const roomPieces = outlines.flatMap((o) => convexPiecesOf(o));
  const valid: RoofGlazingAperture[] = [];
  const issues: { code: DaylightRoomReasonCode; message: string }[] = [];
  const seenIssue = new Set<string>();

  for (const ap of allApertures) {
    if (ap.issue === "unreadable_geometry") {
      const overlaps =
        ap.planOutline.length < 3 ||
        outlines.some((o) => pointInPolygon2D(ap.centerMm[0], ap.centerMm[1], o)) ||
        sharedPieces(convexPiecesOf(ap.planOutline), roomPieces).length > 0;
      if (overlaps) {
        const msg = ap.issueMessage ?? `Roof ${ap.hostRoofId} has unreadable geometry.`;
        if (!seenIssue.has(msg)) {
          seenIssue.add(msg);
          issues.push({ code: "unreadable_roof_geometry", message: msg });
        }
      }
      continue;
    }

    const [cx, cy, cz] = ap.centerMm;
    if (cz <= workplaneZ + 20) continue;
    const centerIn = outlines.some((o) => pointInPolygon2D(cx, cy, o));
    const overlapping = centerIn ? [ap.planOutline] : sharedPieces(convexPiecesOf(ap.planOutline), roomPieces);
    if (!centerIn && overlapping.length === 0) continue;

    // Pick a probe point strictly inside both the aperture and the room.
    const firstOverlap = overlapping[0];
    const probe = centerIn
      ? { x: cx, y: cy }
      : (firstOverlap ? polygonAreaAndCentroid(firstOverlap).centroid : null) ?? { x: cx, y: cy };
    const [anx, any, anz] = ap.normal;
    const gx = anz > 1e-4 ? -anx / anz : 0;
    const gy = anz > 1e-4 ? -any / anz : 0;
    const probeZ = cz + gx * (probe.x - cx) + gy * (probe.y - cy);
    if (probeZ <= workplaneZ + 20) continue;

    // Blocked from below by a solid ceiling or intermediate floor slab: not serving this room.
    const clearBelow =
      probeZ - workplaneZ > 80
        ? occlusion.rayTransmittance(probe.x, probe.y, workplaneZ, probe.x, probe.y, probeZ - 60, {
            includeCeilings: true,
            includeStairs: true,
            includeFurniture: false,
            opaqueRoofHoles: false,
          })
        : 1;
    if (clearBelow <= 0.01) continue;

    if (ap.issue === "missing_transmittance") {
      const msg = ap.issueMessage ?? `Roof glazing ${ap.id} is missing visible light transmittance.`;
      if (!seenIssue.has(msg)) {
        seenIssue.add(msg);
        issues.push({ code: "missing_glazing_transmittance", message: msg });
      }
      continue;
    }

    // Blocked from above by a higher opaque roof or slab: no sky reaches this opening.
    const clearAbove = occlusion.rayTransmittance(probe.x, probe.y, probeZ + 60, probe.x, probe.y, probeZ + SKY_RAY_MM, {
      includeCeilings: true,
      includeStairs: true,
      includeFurniture: false,
      opaqueRoofHoles: false,
    });
    if (clearAbove <= 0.01) continue;

    valid.push(ap);
  }

  return { valid, issues };
}

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/**
 * Runs the daylight study. Throws `DaylightStudyError` for an input it cannot
 * study at all (an unknown level, a bad time, a daylight factor threshold under
 * a sunny sky); a room it cannot study is reported, not thrown.
 */
export function evaluateDaylightStudy(model: ModelState, options: DaylightStudyOptions = {}): DaylightStudyResult {
  const workplaneMm = options.workplaneMm ?? DEFAULT_WORKPLANE_MM;
  const gridMm = options.gridMm ?? DEFAULT_GRID_MM;
  const outdoorLux = options.outdoorLux ?? DEFAULT_OUTDOOR_LUX;
  if (!(workplaneMm >= 0 && workplaneMm <= 120 * MM_PER_IN)) throw new DaylightStudyError("workplane must be between 0 and 120 in. (3,048 mm).");
  if (!(gridMm >= 0.5 * MM_PER_FT && gridMm <= 20 * MM_PER_FT)) throw new DaylightStudyError("grid must be between 0.5 ft and 20 ft (152.4 mm to 6,096 mm).");
  const outdoorFc = outdoorLux / LUX_PER_FC;
  if (!(outdoorFc >= OUTDOOR_FC_RANGE[0] && outdoorFc <= OUTDOOR_FC_RANGE[1])) {
    throw new DaylightStudyError(`outdoorIlluminance must be between ${Math.ceil(OUTDOOR_FC_RANGE[0] * LUX_PER_FC)} lx and ${Math.floor(OUTDOOR_FC_RANGE[1] * LUX_PER_FC)} lx.`);
  }
  const requested = options.sky?.kind ?? "overcast";
  const threshold = options.threshold ?? null;
  if (threshold && "daylightFactor" in threshold && requested === "sunny") {
    throw new DaylightStudyError("A daylight factor is a ratio under an overcast sky; under a sunny sky give threshold.illuminance instead.");
  }
  const levels = new Map<string, Level>(elementsOfKind(model.elements, "level").map((l) => [l.id, l] as const));
  const levelAsk = options.level;
  if (levelAsk !== undefined && ![...levels.values()].some((l) => levelMatches(l, levelAsk))) {
    throw new DaylightStudyError(`No level "${options.level}". Levels: ${[...levels.values()].map((l) => l.name).join(", ") || "none"}.`);
  }

  // The sky: sunny only with a site location and the sun up.
  const notes: { code: DaylightStudyNoteCode; message: string }[] = [];
  let used: "overcast" | "sunny" = "overcast";
  let sun: DaylightStudyResult["sky"]["sun"] = null;
  let at: string | null = null;
  if (options.sky?.kind === "sunny") {
    at = options.sky.at;
    const time = parseStudyTime(at);
    const site = siteOf(model);
    const loc = site.location;
    if (!loc) {
      notes.push({ code: "no_site_location", message: "The site has no location, so the sun can't be placed: studied under an overcast sky only. Set the site's latitude and longitude for a sunny sky." });
    } else {
      const tzAssumed = loc.timeZoneOffsetHours === undefined;
      const tz = loc.timeZoneOffsetHours ?? Math.round(loc.longitudeDeg / 15);
      if (tzAssumed) notes.push({ code: "time_zone_assumed", message: `The site has no time zone: UTC${tz >= 0 ? "+" : ""}${tz} taken from its longitude.` });
      const pos = computeSolarPosition({ latitudeDeg: loc.latitudeDeg, longitudeDeg: loc.longitudeDeg, timeZoneOffsetHours: tz, dayOfYear: time.dayOfYear, localTimeHours: time.hours, trueNorthDeg: site.trueNorthDeg });
      sun = { altitudeDeg: pos.altitudeDeg, azimuthTrueDeg: pos.azimuthTrueDeg, azimuthModelDeg: pos.azimuthModelDeg };
      if (pos.altitudeDeg < MIN_SUN_ALTITUDE_DEG) {
        notes.push({ code: "sun_below_horizon", message: `At ${at} the sun is ${pos.altitudeDeg}° above the horizon (under ${MIN_SUN_ALTITUDE_DEG}°): studied under an overcast sky only.` });
      } else {
        used = "sunny";
      }
    }
  }

  const sources = photometricRoomSources(model);
  const records = [...sources.spaces, ...sources.rooms];
  const assigned = new Map<string, Level | undefined>(records.map((r) => [r.element.id, r.level]));
  const all = collectModelSpaces(model, levelAsk, undefined, sources);
  const allModelSpaces = levelAsk === undefined ? all : collectModelSpaces(model, undefined, undefined, sources);
  const allRoomEnvelopes: RoomEnvelopeInfo[] = allModelSpaces.map((p) => ({
    id: p.id,
    outline: p.outline,
    floorZMm: p.levelElevationMm,
    topZMm: p.levelElevationMm + p.ceilingHeightMm,
  }));
  const envById = new Map<string, RoomEnvelopeInfo>(allRoomEnvelopes.map((e) => [e.id, e]));

  const byId = new Map<string, typeof all>();
  for (const poly of all) {
    const id = poly.parentSpaceId ?? poly.id;
    const group = byId.get(id);
    if (group) group.push(poly);
    else byId.set(id, [poly]);
  }
  // Keep the solver's order, then report any rooms that could not be gridded.
  const candidates: Candidate[] = options.rooms !== undefined ? resolveAsks(model, options.rooms, sources, levelAsk) : [
    ...[...byId.keys()].map((id) => ({ ask: id, id })),
    ...records.filter(({ element, level }) =>
      !byId.has(element.id) && !sources.covered.has(element.id) &&
      (element.kind !== "space" || spaceRoleOf(element) !== "plenum") &&
      (levelAsk === undefined || levelMatches(level, levelAsk))
    ).map(({ element }) => ({ ask: element.id, id: element.id })),
  ];
  const studied = candidates.flatMap((c) => (c.id !== null && byId.has(c.id) ? [c.id] : []));

  const summaries = new Map<string, SpacePhotometricSummary>();
  if (studied.length > 0) {
    const run = evaluateNormalPhotometrics(model, {
      spaceIds: studied,
      gridSpacingFt: gridMm / MM_PER_FT,
      workplaneHeightIn: workplaneMm / MM_PER_IN,
      daylight: {
        enabled: true,
        includeElectric: false,
        skyModel: used === "sunny" ? "cie_clear" : "cie_overcast",
        outdoorHorizontalFc: outdoorFc,
        ...(used === "sunny" && sun ? { sunAzimuthDeg: sun.azimuthModelDeg, sunElevationDeg: sun.altitudeDeg } : {}),
      },
    });
    for (const s of run.spaces) summaries.set(s.spaceId, s);
  }

  const occlusion = studied.length > 0 ? occlusionIndexOf(model) : null;
  const roofApertures = studied.length > 0 ? extractRoofGlazingApertures(model) : [];
  const interiorPortals: readonly InteriorLightPortal[] =
    occlusion !== null ? discoverInteriorPortals(occlusion, allRoomEnvelopes) : [];

  // Map each room id to its connecting interior portals.
  const portalsByRoom = new Map<string, { readonly portal: InteriorLightPortal; readonly otherRoomId: string }[]>();
  for (const portal of interiorPortals) {
    const listA = portalsByRoom.get(portal.roomAId) ?? [];
    listA.push({ portal, otherRoomId: portal.roomBId });
    portalsByRoom.set(portal.roomAId, listA);
    const listB = portalsByRoom.get(portal.roomBId) ?? [];
    listB.push({ portal, otherRoomId: portal.roomAId });
    portalsByRoom.set(portal.roomBId, listB);
  }

  // Memoize whether an adjacent donor room has direct exterior or roof daylight (no blocking roof issue).
  const donorDaylitCache = new Map<string, boolean>();
  const isDonorDirectlyDaylit = (roomId: string): boolean => {
    const cached = donorDaylitCache.get(roomId);
    if (cached !== undefined) return cached;
    if (!occlusion) return false;
    const env = envById.get(roomId);
    if (!env) {
      donorDaylitCache.set(roomId, false);
      return false;
    }
    const selfSet = new Set([roomId]);
    const extWalls = exteriorGlazedWallsInto(occlusion, env.outline, selfSet, allRoomEnvelopes, env.floorZMm, env.topZMm);
    const roofCheck = roofAperturesForRoom(occlusion, roofApertures, [env.outline], env.floorZMm + workplaneMm);
    if (roofCheck.issues.length > 0) {
      donorDaylitCache.set(roomId, false);
      return false;
    }
    let hasDirect = extWalls.length > 0 || roofCheck.valid.length > 0;
    if (!hasDirect) {
      // Also check if the donor room is open to the sky (a courtyard opening directly into a room).
      const center = polygonAreaAndCentroid(env.outline).centroid;
      if (center && pointInPolygon2D(center.x, center.y, env.outline)) {
        const up = occlusion.rayTransmittance(
          center.x,
          center.y,
          env.floorZMm + workplaneMm,
          center.x,
          center.y,
          env.floorZMm + workplaneMm + SKY_RAY_MM,
          { includeCeilings: true, includeStairs: true, includeFurniture: false },
        );
        if (up > 0.01) hasDirect = true;
      }
    }
    donorDaylitCache.set(roomId, hasDirect);
    return hasDirect;
  };

  const overcast = used === "overcast";
  const rooms: DaylightStudyRoom[] = candidates.map((c): DaylightStudyRoom => {
    const group = (c.id && byId.get(c.id)) || [];
    const [poly] = group;
    const el = c.id ? model.elements[c.id] : undefined;
    const assignedLevel = c.id ? assigned.get(c.id) : undefined;
    const base = {
      ask: c.ask,
      roomId: c.id,
      kind: el?.kind === "space" ? ("space" as const) : el?.kind === "room" ? ("room" as const) : null,
      number: el && (el.kind === "space" || el.kind === "room") ? el.number : "",
      name: el && (el.kind === "space" || el.kind === "room") ? el.name || el.number || el.id : "",
      levelId: poly?.levelId ?? assignedLevel?.id ?? null,
      levelName: poly?.levelName ?? assignedLevel?.name ?? null,
      areaMm2: poly ? round(group.reduce((sum, p) => sum + p.areaSqFt, 0) * MM_PER_FT * MM_PER_FT, 0) : null,
      workplaneElevationMm: poly ? round(poly.levelElevationMm + workplaneMm, 1) : null,
      meanLux: null, minLux: null, maxLux: null, meanDaylightFactor: null, minDaylightFactor: null, shareAboveThreshold: null,
      glazedWallIds: [] as string[], roofLight: false, roofApertureCount: 0, borrowedApertureCount: 0, sources: [] as DaylightSourceKind[],
      points: [] as DaylightStudyPoint[],
    };
    const notChecked = (reasons: { code: DaylightRoomReasonCode; message: string }[], extra: Partial<DaylightStudyRoom> = {}): DaylightStudyRoom =>
      ({ ...base, ...extra, state: "not_checked", reasons });
    if (c.reason) return notChecked([c.reason]);
    if (!poly || !c.id || !occlusion) return notChecked([dropReason(model, c.id ?? c.ask, sources, assignedLevel, options.level)]);
    if (el?.kind === "space" && el.bounds.kind === "rooms" && new Set(el.bounds.roomIds).size !== group.length) {
      return notChecked([{ code: "no_outline", message: "At least one room in this space is missing or lacks a usable outline." }], { areaMm2: null });
    }
    const results = group.flatMap((p) => summaries.get(p.id) ?? []);
    if (results.length !== group.length || results.some((r) => !r.gridPoints.length)) {
      return notChecked([{ code: "no_workplane", message: "The grid does not sample every room in this space." }]);
    }
    const floorZ = poly.levelElevationMm;
    const topZ = floorZ + poly.ceilingHeightMm;
    const workplaneZ = floorZ + workplaneMm;
    const groupIds = new Set(group.map((p) => p.id));
    const glazedWallIds = [...new Set(group.flatMap((p) => exteriorGlazedWallsInto(occlusion, p.outline, groupIds, allRoomEnvelopes, floorZ, topZ)))];
    const pts = results.flatMap((r) => r.gridPoints);
    // Use every workplane sample, so a small room cannot outweigh a large one.
    const avgFc = results.reduce((sum, r) => sum + r.avgFc * r.gridPoints.length, 0) / pts.length;
    const minFc = results.reduce((low, r) => Math.min(low, r.minFc), Infinity);
    const maxFc = results.reduce((high, r) => Math.max(high, r.maxFc), -Infinity);
    const skyAbove = (x: number, y: number, z: number) =>
      occlusion.rayTransmittance(x, y, z, x, y, z + SKY_RAY_MM, { includeCeilings: true, includeStairs: true, includeFurniture: false });
    let openRoom = false;
    let anyUp = false;
    for (const result of results) {
      let clearUp = 0;
      for (const p of result.gridPoints) {
        const t = skyAbove(p.xMm, p.yMm, p.zMm);
        if (t > 0.01) anyUp = true;
        if (t >= 0.999) clearUp++;
      }
      if (clearUp === result.gridPoints.length) openRoom = true;
    }

    const roofCheck = roofAperturesForRoom(occlusion, roofApertures, group.map((p) => p.outline), workplaneZ);
    const roofApertureCount = openRoom ? 0 : roofCheck.valid.length;
    const roofLight = !openRoom && (anyUp || roofApertureCount > 0);

    // Count active borrowed-light apertures from adjacent daylit rooms outside this space group.
    const activeBorrowedPortalIds = new Set<string>();
    for (const part of group) {
      for (const { portal, otherRoomId } of portalsByRoom.get(part.id) ?? []) {
        if (groupIds.has(otherRoomId)) continue;
        if (isDonorDirectlyDaylit(otherRoomId)) activeBorrowedPortalIds.add(portal.id);
      }
    }
    const borrowedApertureCount = activeBorrowedPortalIds.size;

    const roomSources: DaylightSourceKind[] = [];
    if (glazedWallIds.length > 0) roomSources.push("exterior_wall");
    if (roofLight) roomSources.push("roof_glazing");
    if (borrowedApertureCount > 0) roomSources.push("borrowed_light");

    const found = { glazedWallIds, roofLight, roofApertureCount, borrowedApertureCount, sources: roomSources };
    const reasons: { code: DaylightRoomReasonCode; message: string }[] = [];
    if (workplaneMm >= poly.ceilingHeightMm || pts.length === 0) {
      reasons.push({ code: "no_workplane", message: workplaneMm >= poly.ceilingHeightMm ? "The workplane is at or above the ceiling." : "The grid has no point inside the outline at this spacing." });
    } else if (roofCheck.issues.length > 0) {
      reasons.push(...roofCheck.issues);
    } else if (openRoom) {
      reasons.push({ code: "open_to_sky", message: group.length > 1 ? "At least one room has no roof or ceiling above its workplane and reads as outdoors." : "Nothing covers it: no roof or ceiling above any grid point, so it reads as outdoors." });
    } else if (glazedWallIds.length === 0 && !roofLight && borrowedApertureCount === 0) {
      reasons.push({ code: "no_glazing", message: "No window, glazed wall, roof light or open/glazed doorway to a daylit room opens into it." });
    }
    if (reasons.length > 0) return notChecked(reasons, found);

    const points = pts.map((p) => {
      const lux = round(p.fc * LUX_PER_FC, 1);
      return { x: round(p.xMm, 1), y: round(p.yMm, 1), lux, daylightFactor: overcast ? round(p.fc / outdoorFc, 5) : null };
    });
    let above: number | null = null;
    if (threshold) {
      const ok = "daylightFactor" in threshold
        ? pts.filter((p) => p.fc / outdoorFc >= threshold.daylightFactor - 1e-12).length
        : pts.filter((p) => p.fc * LUX_PER_FC >= threshold.lux - 1e-9).length;
      above = round(ok / pts.length, 4);
    }
    return {
      ...base,
      ...found,
      state: "checked",
      reasons: [],
      meanLux: round(avgFc * LUX_PER_FC, 1),
      minLux: round(minFc * LUX_PER_FC, 1),
      maxLux: round(maxFc * LUX_PER_FC, 1),
      meanDaylightFactor: overcast ? round(avgFc / outdoorFc, 5) : null,
      minDaylightFactor: overcast ? round(minFc / outdoorFc, 5) : null,
      shareAboveThreshold: above,
      points,
    };
  });

  const checked = rooms.filter((r) => r.state === "checked").length;
  return {
    sky: { requested, used, at, sun, outdoorLux: round(outdoorLux, 1) },
    notes,
    workplaneMm,
    gridMm,
    threshold,
    rooms,
    summary: { checked, notChecked: rooms.length - checked },
  };
}
