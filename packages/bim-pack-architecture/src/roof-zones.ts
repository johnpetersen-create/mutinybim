import { clipPolygonToPieces, decomposePolygonConvex, pointInPolygon, roundVec, selfIntersects, signedPolygonArea, type Vec2 } from "@permitzip/bim-kernel";

/**
 * A roof made of slope zones (idea #258 in Mike's idea bank): each zone is a
 * plan area with its own plane, so a low-slope roof can fall to its drains
 * in several directions at once (four facets round an apex drain, a cricket
 * between two).
 *
 * A zone's underside is the roof's base offset above its level at the zone's
 * own low corner (the corner furthest down its slope) and rises `rise` per
 * unit run toward `directionDeg`, the same rule as a single-slope roof. The
 * zones tile the roof's outline: each lies inside it, none overlaps another,
 * and together they cover it. A zone can start higher than the roof's base
 * (`aboveMm`: the upper pitch of a gambrel or mansard), and can stop under an
 * upright face (`step`: the end plane of a Dutch hip under its gablet).
 *
 * Zones are given when the roof is made, one value per zone:
 * `architecture.slope_zone_1`, `architecture.slope_zone_2` and on, each the
 * zone as JSON text (`{"outline":[[x,y],...],"rise":0.02,"directionDeg":270}`,
 * mm), because a value holds a number, a text or a flag of at most 400
 * characters. The roof stores them on its record as `zones`.
 */

/** The value one zone is given in: `${SLOPE_ZONE_KEY_PREFIX}1`, `${SLOPE_ZONE_KEY_PREFIX}2`, ... */
export const SLOPE_ZONE_KEY_PREFIX = "architecture.slope_zone_";
const ZONE_KEY = /^architecture\.slope_zone_(\d+)$/;

/** True for a key that gives a slope zone. */
export const isSlopeZoneKey = (key: string): boolean => ZONE_KEY.test(key);

/** Most zones one roof takes (a value each, of the 80 a new element can have). */
export const MAX_SLOPE_ZONES = 60;
/** Steepest slope of a zone that says nothing about its height, rise per unit run (a 45-degree pitch). */
const MAX_ZONE_RISE = 1;
/** Steepest slope of a roof made of planes at stated heights (a mansard's lower pitch), about 80 degrees. */
const MAX_PLANE_RISE = 6;
/** Area slack when checking that zones tile the outline, mm², per zone (rounding of the drawn corners). */
const AREA_SLACK_MM2 = 1;

export interface RoofSlopeZone {
  readonly outline: readonly Vec2[];
  /** The way the zone rises, degrees counter-clockwise from east. */
  readonly directionDeg: number;
  /** Rise per unit run (0.02 is a 2 percent fall). */
  readonly rise: number;
  /** Its low corner above the roof's base, mm. Absent: 0. */
  readonly aboveMm?: number;
  /** Its high edge stops under an upright face, so it may meet the planes there at another height. */
  readonly step?: boolean;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isVec = (v: unknown): v is Vec2 => typeof v === "object" && v !== null && isNum((v as { x?: unknown }).x) && isNum((v as { y?: unknown }).y);

/** One stored zone, or null when it isn't one. */
function asZone(v: unknown): RoofSlopeZone | null {
  if (typeof v !== "object" || v === null) return null;
  const z = v as { outline?: unknown; directionDeg?: unknown; rise?: unknown; aboveMm?: unknown; step?: unknown };
  if (!Array.isArray(z.outline) || z.outline.length < 3 || !z.outline.every(isVec) || !isNum(z.directionDeg) || !isNum(z.rise)) return null;
  if ((z.aboveMm !== undefined && !(isNum(z.aboveMm) && z.aboveMm >= 0)) || (z.step !== undefined && typeof z.step !== "boolean")) return null;
  return { outline: z.outline, directionDeg: z.directionDeg, rise: z.rise, ...(z.aboveMm !== undefined ? { aboveMm: z.aboveMm } : {}), ...(z.step ? { step: true } : {}) };
}

/** A record's stored zones, or undefined when it has none in this shape (a roof stored before zones, or a hand-edited one). */
export function storedZones(raw: unknown): readonly RoofSlopeZone[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const zones = raw.map(asZone);
  return zones.every((z): z is RoofSlopeZone => z !== null) ? zones : undefined;
}

const areaOf = (poly: readonly Vec2[]): number => Math.abs(signedPolygonArea(poly));
const overlapArea = (a: readonly Vec2[], b: readonly Vec2[]): number => clipPolygonToPieces(a, decomposePolygonConvex(b)).reduce((s, p) => s + areaOf(p), 0);

/** The zone values among `values`, in order, or null when there are none. */
export function slopeZoneValues(values: Readonly<Record<string, unknown>> | undefined): { readonly key: string; readonly n: number; readonly text: unknown }[] | null {
  const out: { key: string; n: number; text: unknown }[] = [];
  for (const [key, text] of Object.entries(values ?? {})) {
    const m = ZONE_KEY.exec(key);
    if (m) out.push({ key, n: Number(m[1]), text });
  }
  return out.length > 0 ? out.sort((a, b) => a.n - b.n) : null;
}

/** One zone's JSON text read, or a refusal. Outline corners are [x, y] pairs or {x, y} objects, mm. */
function readZone(text: unknown, name: string): RoofSlopeZone | { readonly refused: string } {
  const shape = `${name} is JSON text: {"outline":[[x,y],[x,y],[x,y]],"rise":0.02,"directionDeg":270}, corners in mm`;
  if (typeof text !== "string") return { refused: shape };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { refused: `${name} isn't readable JSON. ${shape}` };
  }
  if (typeof raw !== "object" || raw === null) return { refused: shape };
  const r = raw as { outline?: unknown; rise?: unknown; directionDeg?: unknown; aboveMm?: unknown; step?: unknown };
  const corners = Array.isArray(r.outline) ? r.outline.map((p: unknown) => {
    if (!Array.isArray(p) || p.length !== 2) return p;
    const pair: readonly unknown[] = p;
    return { x: pair[0], y: pair[1] };
  }) : null;
  const zone = asZone({ outline: corners, rise: r.rise, directionDeg: r.directionDeg, aboveMm: r.aboveMm, step: r.step });
  return zone ?? { refused: `${name} needs an outline of at least three corners, a rise and a directionDeg, all numbers. ${shape}` };
}

/**
 * The zones given as `architecture.slope_zone_<n>` values, checked against
 * the roof's outline, or a refusal in words. Use the same precision as the placed roof outline.
 */
export function parseSlopeZones(given: readonly { readonly key: string; readonly n: number; readonly text: unknown }[], outline: readonly Vec2[]): readonly RoofSlopeZone[] | { readonly refused: string } {
  if (given.length > MAX_SLOPE_ZONES) return { refused: `A roof takes at most ${MAX_SLOPE_ZONES} slope zones; this one has ${given.length}. Split it into more than one roof` };
  const missing = given.findIndex((g, i) => g.n !== i + 1);
  if (missing >= 0) return { refused: `Slope zones are numbered from 1 with none left out: ${SLOPE_ZONE_KEY_PREFIX}${missing + 1} is missing` };
  const zones: RoofSlopeZone[] = [];
  const maxRise = given.some((g) => typeof g.text === "string" && g.text.includes('"aboveMm"')) ? MAX_PLANE_RISE : MAX_ZONE_RISE;
  for (const g of given) {
    const name = `Slope zone ${g.n}`;
    const zone = readZone(g.text, name);
    if ("refused" in zone) return zone;
    if (zone.rise < 0 || zone.rise > maxRise) return { refused: `${name}'s rise is ${zone.rise}; give a rise from 0 to ${maxRise} per unit run (0.02 is a 2 percent fall), and point directionDeg the way it rises` };
    const outlineMm = zone.outline.map(roundVec);
    if (selfIntersects(outlineMm)) return { refused: `${name} crosses itself. Draw a simple outline` };
    if (areaOf(outlineMm) <= 0) return { refused: `${name} has no area; give at least three corners that enclose something` };
    zones.push({ ...zone, outline: outlineMm });
  }
  const roofArea = areaOf(outline);
  const roofPieces = decomposePolygonConvex(outline);
  const planes = zones.map(zonePlane);
  const height = (i: number, p: Vec2) => {
    const { low, rise } = planes[i] as { readonly low: Vec2; readonly rise: Vec2 };
    return ((zones[i] as RoofSlopeZone).aboveMm ?? 0) + (p.x - low.x) * rise.x + (p.y - low.y) * rise.y;
  };
  let total = 0;
  for (let i = 0; i < zones.length; i++) {
    const zone = zones[i] as RoofSlopeZone;
    const a = areaOf(zone.outline);
    const inside = clipPolygonToPieces(zone.outline, roofPieces).reduce((s, p) => s + areaOf(p), 0);
    if (a - inside > AREA_SLACK_MM2) return { refused: `Slope zone ${i + 1} runs outside the roof's outline; keep every zone inside the roof` };
    for (let j = 0; j < i; j++) {
      if (overlapArea(zone.outline, (zones[j] as RoofSlopeZone).outline) > AREA_SLACK_MM2) return { refused: `Slope zones ${j + 1} and ${i + 1} overlap; a point of the roof is in one zone only` };
      // A plane is linear along a seam. Check both sets of vertices to include T junctions.
      const other = zones[j] as RoofSlopeZone;
      const mismatch = (p: Vec2) => Math.abs(height(i, p) - height(j, p)) > 0.1;
      if (zone.step || other.step) continue;
      if (zone.outline.some(p => distanceToOutline(p, other.outline) < 1e-6 && mismatch(p)) ||
          other.outline.some(p => distanceToOutline(p, zone.outline) < 1e-6 && mismatch(p))) {
        return { refused: `Slope zones ${j + 1} and ${i + 1} meet at different heights. Adjust their rise or direction so the planes join` };
      }
    }
    total += a;
  }
  const gap = roofArea - total;
  if (gap > AREA_SLACK_MM2 * zones.length) return { refused: `The slope zones leave ${(gap / 1e6).toFixed(3)} m² of the roof in no zone; draw zones that cover the whole outline` };
  return zones;
}

/** A zone's plane: its low corner and its rise per mm along x and y. */
export function zonePlane(zone: RoofSlopeZone): { readonly low: Vec2; readonly rise: Vec2 } {
  const a = (zone.directionDeg * Math.PI) / 180;
  const u = { x: Math.cos(a), y: Math.sin(a) };
  let low = zone.outline[0] as Vec2;
  for (const p of zone.outline) if (p.x * u.x + p.y * u.y < low.x * u.x + low.y * u.y) low = p;
  return { low, rise: { x: u.x * zone.rise, y: u.y * zone.rise } };
}

function distanceToOutline(p: Vec2, poly: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as Vec2;
    const b = poly[(i + 1) % poly.length] as Vec2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
}

/**
 * Underside above the roof's base at `p`: on the plane of the zone it falls in (the first one, on a shared edge).
 * A point outside every zone (a wall's end just past the roof's edge) reads the nearest zone's plane carried on.
 */
export function zonedRiseAt(zones: readonly RoofSlopeZone[], p: Vec2): number {
  let zone = zones.find((z) => pointInPolygon(p, z.outline)) ?? null;
  if (!zone) {
    let best = Infinity;
    for (const z of zones) {
      const d = distanceToOutline(p, z.outline);
      if (d < best) [best, zone] = [d, z];
    }
  }
  if (!zone) return 0;
  const plane = zonePlane(zone);
  return (zone.aboveMm ?? 0) + plane.rise.x * (p.x - plane.low.x) + plane.rise.y * (p.y - plane.low.y);
}

/** Each zone as convex pieces with its plane, for the roof's body. */
export function zoneBlocks(zones: readonly RoofSlopeZone[]): { readonly outline: Vec2[]; readonly low: Vec2; readonly rise: Vec2; readonly aboveMm: number }[] {
  const out: { outline: Vec2[]; low: Vec2; rise: Vec2; aboveMm: number }[] = [];
  for (const zone of zones) {
    const plane = zonePlane(zone);
    for (const piece of decomposePolygonConvex(zone.outline)) out.push({ outline: [...piece.vertices], low: plane.low, rise: plane.rise, aboveMm: zone.aboveMm ?? 0 });
  }
  return out;
}

/**
 * The zones carried with a roof whose outline slid from `before` to `after`
 * without changing shape, or null when the new outline is not the old one
 * moved (a reshape the zones would no longer tile).
 */
export function translatedZones(before: readonly Vec2[], after: readonly Vec2[], zones: readonly RoofSlopeZone[]): readonly RoofSlopeZone[] | null {
  const a0 = before[0];
  const b0 = after[0];
  if (!a0 || !b0 || before.length !== after.length) return null;
  const dx = b0.x - a0.x;
  const dy = b0.y - a0.y;
  const TOL_MM = 0.5;
  for (let i = 0; i < before.length; i++) {
    const a = before[i] as Vec2;
    const b = after[i] as Vec2;
    if (Math.abs(b.x - a.x - dx) > TOL_MM || Math.abs(b.y - a.y - dy) > TOL_MM) return null;
  }
  if (dx === 0 && dy === 0) return zones;
  return zones.map((z) => ({ ...z, outline: z.outline.map((p) => ({ x: p.x + dx, y: p.y + dy })) }));
}
