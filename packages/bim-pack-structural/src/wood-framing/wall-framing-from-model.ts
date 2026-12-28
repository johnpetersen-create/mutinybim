// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, derivedId, elementsOfKind, elementTypeValue, lineMeetingsOf, OPENING_SILL_KEY, openingSillMm, sha384Digest, wallBodyProfile, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { rakeWall } from "./wall-framing-rake";
import { frameWall, isComplete, type FramingEnd, type FramingFinding, type FramingMember, type FramingOpeningInput, type FramingResult, type FramingTee, type MeetingSides } from "./wall-framing-members";
import { isWallFraming, readFramingSettings, type ReadFramingSettings } from "./wall-framing-settings";
import { cfsWallFramingIndex } from "../cfs/cfs-wall-settings";
import { framingSetsByWall, otherWallMaterial } from "../wall-material";

/**
 * A framing set read against the model it sits in: its wall, the wall's
 * openings, what the wall meets at each end and on its faces, and the
 * members `frameWall` works out from them, each with a stable id and its
 * corners in plan. Every reader (3D, plan, cut list, checks, save) goes
 * through `wallFramingOf`, so they all see the same members.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** A member placed in the model: its stable id, its four plan corners and its height range above the level's floor. */
export interface PlacedMember extends FramingMember {
  readonly id: string;
  readonly outline: readonly Vec2[];
  /** Above the level's floor (add the floor elevation for world z). */
  readonly zBottom: number;
  readonly zTop: number;
  /** A sloped top: its plane, with z above the level's floor at `at`. */
  readonly slope?: { readonly at: Vec2; readonly z: number; readonly rise: Vec2 };
}

export interface WallFramingRead {
  readonly framingId: string;
  readonly wallId: string | null;
  readonly settings: ReadFramingSettings;
  /**
   * The members this set describes. Empty for a set that is a duplicate of another on the same wall (the first by id
   * frames it), so a wall framed twice is never counted, drawn or saved twice.
   */
  readonly members: readonly PlacedMember[];
  readonly findings: readonly FramingFinding[];
  /** No finding left framing out (an opening, a corner, a backing) and nothing is in error. Only complete framing can be saved. */
  readonly complete: boolean;
  /** A duplicate set: another framing set on the same wall sorts first and frames it. */
  readonly duplicateOf: string | null;
  /** Saved as parts: the parts are then the framing, and this set draws nothing of its own. */
  readonly saved: boolean;
  /** Saved, and the wall, its openings, its joins or the settings have changed since: the saved parts no longer match. */
  readonly stale: boolean;
  /** Every element the members were worked out from (wall, openings, walls it meets and their framing sets): a change to one can change them. */
  readonly dependsOn: readonly string[];
  readonly assumptions: readonly string[];
  /** A digest (`sha384:<hex>`) of everything the members were worked out from: changes whenever the members could. */
  readonly signature: string;
}

const PERPENDICULAR_COS = Math.sin((1 * Math.PI) / 180);

/** The id a derived member keeps: the framing set's id and the member's key. */
export function framingMemberId(framingId: string, key: string): string {
  return derivedId(`${framingId}~${key}`);
}

/** The framing sets of one wall. Worked out once for a model, so asking about every wall is no scan each. */
export const framingSetsOfWall = (elements: Elements, wallId: string): readonly BimElement[] => indexOf(elements).setsByWall.get(wallId) ?? [];

interface ModelIndex {
  readonly setsByWall: Map<string, BimElement[]>;
  readonly openingsByHost: Map<string, BimElement[]>;
}
const index = new WeakMap<Elements, ModelIndex>();
function indexOf(elements: Elements): ModelIndex {
  let hit = index.get(elements);
  if (!hit) {
    const openingsByHost = new Map<string, BimElement[]>();
    for (const el of elementsOfKind(elements, "opening")) {
      if (!el.hostId) continue;
      const list = openingsByHost.get(el.hostId);
      if (list) list.push(el);
      else openingsByHost.set(el.hostId, [el]);
    }
    hit = { setsByWall: framingSetsByWall(elements), openingsByHost };
    index.set(elements, hit);
  }
  return hit;
}
const setsByWall = (elements: Elements) => indexOf(elements).setsByWall;

/** The depth another wall is framed to, in wood or in cold-formed steel, or null when it has no framing set that states one. */
function framedDepth(elements: Elements, wallId: string): number | null {
  const set = setsByWall(elements).get(wallId)?.[0];
  if (!set) return cfsWallFramingIndex(elements).get(wallId)?.depthMm ?? null;
  return readFramingSettings(set).settings.studSize?.depthMm ?? null;
}

/** Top plates lap only between two walls framed in wood: steel track is never lapped. */
const isSteel = (elements: Elements, wallId: string): boolean => !setsByWall(elements).has(wallId) && cfsWallFramingIndex(elements).has(wallId);

const dirOf = (w: BimElement & { kind: "wall" }) => {
  const dx = w.end.x - w.start.x;
  const dy = w.end.y - w.start.y;
  const l = Math.hypot(dx, dy);
  return l > 0 ? { x: dx / l, y: dy / l, l } : null;
};

function wallOf(elements: Elements, id: string | null): (BimElement & { kind: "wall" }) | null {
  const w = id ? elements[id] : undefined;
  return w?.kind === "wall" ? (w as BimElement & { kind: "wall" }) : null;
}

/** What each end of `wall` meets, and the tees on its faces, from the kernel's join solve. Steel wall framing reads the same joins. */
export function joinsOf(elements: Elements, wall: BimElement & { kind: "wall" }): { start: FramingEnd; end: FramingEnd; tees: FramingTee[]; met: string[] } {
  const meetings = lineMeetingsOf(elements, wall.id);
  const met = [...(meetings?.atEnds ?? []), ...(meetings?.onFace ?? [])].map((m) => m.otherId);
  const ends: Record<"start" | "end", FramingEnd> = { start: { kind: "free" }, end: { kind: "free" } };
  const me = dirOf(wall);
  if (!me) return { ...ends, tees: [], met };
  for (const which of ["start", "end"] as const) {
    const at = (meetings?.atEnds ?? []).filter((m) => m.end === which);
    if (at.length === 0) continue;
    if (at.length > 1) {
      ends[which] = { kind: "unsupported", reason: `${at.length} walls meet there (${at.map((m) => m.otherId).join(", ")})` };
      continue;
    }
    const [m] = at;
    if (!m) continue;
    const other = wallOf(elements, m.otherId);
    const od = other ? dirOf(other) : null;
    if (!other || !od) {
      ends[which] = { kind: "unsupported", reason: `it meets ${m.otherId}, which is not a straight wall` };
      continue;
    }
    if (Math.abs(me.x * od.x + me.y * od.y) > PERPENDICULAR_COS) {
      ends[which] = { kind: "unsupported", reason: `it meets ${m.otherId} at an angle other than 90°` };
      continue;
    }
    const otherDepth = framedDepth(elements, other.id);
    if (m.otherEnd === null) {
      // This end stops on the other wall's face (a tee): butt into it.
      ends[which] = { kind: "butt", otherId: other.id, trimMm: (otherDepth ?? other.thickness) / 2, lapMm: otherDepth ?? 0, otherFramed: otherDepth !== null };
      continue;
    }
    if (otherDepth === null) {
      ends[which] = { kind: "butt", otherId: other.id, trimMm: other.thickness / 2, lapMm: 0, otherFramed: false };
      continue;
    }
    // Two framed walls at a corner: the one whose id sorts first runs through. Both sides read the same rule, each
    // with the other wall's depth: the through wall runs on by half the butting wall's depth and leaves a gap that wide
    // in its upper plate; the butting wall stops at the through wall's inner face (half the through wall's depth short
    // of the corner point) and its upper plate laps across the whole through wall to its outer face.
    if (wall.id < other.id) ends[which] = { kind: "through", otherId: other.id, extendMm: otherDepth / 2, lapGapMm: otherDepth };
    else ends[which] = { kind: "butt", otherId: other.id, trimMm: otherDepth / 2, lapMm: otherDepth, otherFramed: true };
  }
  // A butt end's upper top plate laps over the through wall: trimmed by half the through wall's depth, it runs on by the whole depth.
  for (const which of ["start", "end"] as const) {
    const e = ends[which];
    if (e.kind === "butt" && e.otherFramed) ends[which] = { ...e, lapMm: isSteel(elements, e.otherId) ? 0 : e.trimMm * 2 };
    else if (e.kind === "through" && isSteel(elements, e.otherId)) ends[which] = { ...e, lapGapMm: 0 };
  }
  const tees: FramingTee[] = [];
  for (const f of meetings?.onFace ?? []) {
    const other = wallOf(elements, f.otherId);
    if (!other) continue;
    const p = f.otherEnd === "start" ? other.start : other.end;
    const atMm = (p.x - wall.start.x) * me.x + (p.y - wall.start.y) * me.y;
    const otherDepth = framedDepth(elements, other.id);
    const od = dirOf(other);
    const square = od !== null && Math.abs(me.x * od.x + me.y * od.y) <= PERPENDICULAR_COS;
    tees.push({ otherId: other.id, atMm, otherDepthMm: otherDepth ?? other.thickness, otherFramed: otherDepth !== null, ...(isSteel(elements, other.id) ? { noLap: true as const } : {}), ...(square ? {} : { unsupported: "at an angle other than 90°" }) });
  }
  tees.sort((a, b) => a.atMm - b.atMm);
  return { start: ends.start, end: ends.end, tees, met };
}

/** Which side of `wall` each wall it meets runs off to, for a detail that lies against one face. */
export function sidesOf(elements: Elements, wall: BimElement & { kind: "wall" }): MeetingSides {
  const met = lineMeetingsOf(elements, wall.id);
  const side = (otherId: string, otherEnd: "start" | "end" | null): 1 | -1 => {
    const o = wallOf(elements, otherId);
    if (!o) return 1;
    const far = otherEnd === "end" ? o.start : o.end;
    return (wall.end.x - wall.start.x) * (far.y - wall.start.y) - (wall.end.y - wall.start.y) * (far.x - wall.start.x) < 0 ? -1 : 1;
  };
  const ends = Object.fromEntries((met?.atEnds ?? []).map((m) => [m.end, side(m.otherId, m.otherEnd)])) as { start?: 1 | -1; end?: 1 | -1 };
  return { ...ends, tees: Object.fromEntries((met?.onFace ?? []).map((m) => [m.otherId, side(m.otherId, m.otherEnd)])) };
}

/** The openings in a wall, from its start, as the framing reads them. */
export function openingsOf(elements: Elements, wall: BimElement & { kind: "wall" }): FramingOpeningInput[] {
  const out: FramingOpeningInput[] = [];
  for (const el of indexOf(elements).openingsByHost.get(wall.id) ?? []) {
    if (el.kind !== "opening") continue;
    const stated = elementTypeValue(elements, el, OPENING_SILL_KEY);
    out.push({
      id: el.id,
      type: String(el.openingType),
      mark: el.mark ?? "",
      centerMm: el.offset,
      widthMm: el.width,
      heightMm: el.height,
      sillMm: openingSillMm(el, elements),
      sillDefaulted: !(typeof stated === "number" && Number.isFinite(stated)),
    });
  }
  return out.sort((a, b) => a.centerMm - b.centerMm || a.id.localeCompare(b.id));
}

/** The version of what `digest` covers: a change to the inputs it reads moves it, so older saves read as stale. */
const SIGNATURE_VERSION = 1;

/**
 * The digest of what the members were worked out from: `sha384:<hex>` of its canonical JSON (RFC 8785), as the
 * kernel pins other records. The value goes through JSON first, so what JSON can't hold (an undefined in a list, a
 * NaN) reads as null, as it always has, rather than throwing.
 */
function digest(value: unknown): string {
  return sha384Digest(canonicalBytes({ framing: SIGNATURE_VERSION, of: JSON.parse(JSON.stringify(value)) as unknown }));
}

const memo = new WeakMap<BimElement, { readonly elements: Elements; readonly units: UnitSystem | undefined; readonly read: WallFramingRead }>();

/** The framing a framing set describes in this model, or null when `el` is not a framing set. Never throws. */
export function wallFramingOf(elements: Elements, el: BimElement, units?: UnitSystem): WallFramingRead | null {
  if (!isWallFraming(el)) return null;
  const hit = memo.get(el);
  if (hit && hit.elements === elements && hit.units === units) return hit.read;
  const read = computeWallFraming(elements, el, units);
  memo.set(el, { elements, units, read });
  return read;
}

function computeWallFraming(elements: Elements, el: BimElement, units: UnitSystem | undefined): WallFramingRead {
  const settings = readFramingSettings(el);
  const base = { framingId: el.id, wallId: settings.wallId, settings, assumptions: [] as string[], saved: settings.saved !== null };
  const fail = (code: string, message: string, dependsOn: readonly string[] = settings.wallId ? [settings.wallId] : []): WallFramingRead => {
    const signature = digest({ code, message });
    return { ...base, members: [], findings: [{ code, severity: "error", message }], complete: false, duplicateOf: code === "duplicate-set" ? (dependsOn[1] ?? null) : null, stale: settings.saved !== null && settings.saved.signature !== signature, dependsOn, signature };
  };
  if (!settings.wallId) return fail("no-wall", "This wall framing names no wall (struct.framing_wall_id).");
  const wall = wallOf(elements, settings.wallId);
  if (!wall) return fail("wall-missing", `The wall ${settings.wallId} this framing frames is not in the model. Delete the framing or point it at a wall.`);
  const dir = dirOf(wall);
  if (!dir) return fail("no-geometry", `Wall ${wall.id} has no length.`);
  const placement = wall.placement;
  if (placement && placement.kind !== "line") return fail("unsupported-wall", `Wall ${wall.id} is not a straight wall placed on a line: not framed.`);
  const profile = wallBodyProfile(wall);
  const p0 = profile?.[0];
  if (profile && p0 && profile.some((p) => Math.abs(p.baseMm - p0.baseMm) > 0.5)) {
    return fail("unsupported-profile", `Wall ${wall.id} has a sloped or stepped base: not framed. Draw it as walls with level bases, or frame it by hand.`);
  }
  const baseMm = p0 ? p0.baseMm : 0;
  // A sloped top is cut to its slope; a step in it is two walls.
  const raked = profile && p0 && profile.some((p) => Math.abs(p.topMm - p0.topMm) > 0.5) ? profile.map((p) => ({ u: p.atMm, z: p.topMm - baseMm })) : null;
  if (raked?.some((p, i) => i > 0 && p.u - (raked[i - 1] as { u: number }).u < 1)) {
    return fail("unsupported-profile", `Wall ${wall.id} has a stepped top: not framed. Draw it as one wall for each height, or frame it by hand.`);
  }
  const heightMm = raked ? Math.max(...raked.map((p) => p.z)) : p0 ? p0.topMm - p0.baseMm : wall.height;
  const findings: FramingFinding[] = settings.problemDetails.map(({ subject, message }) => ({ code: "bad-setting", subject, severity: "error" as const, message: `A stored framing setting can't be read: ${message}.` }));
  const twins = setsByWall(elements).get(wall.id) ?? [];
  const first = twins[0];
  if (first && first.id !== el.id) {
    // The first set by id frames the wall; this one draws, counts and saves nothing, so nothing is doubled.
    return fail("duplicate-set", `Wall ${wall.id} is already framed by ${first.id}. This framing set (${el.id}) is a duplicate and frames nothing: delete it, or move its settings onto ${first.id}.`, [wall.id, first.id]);
  }
  const conflict = otherWallMaterial(elements, wall.id, "wood");
  if (conflict) return fail(`framed-in-${conflict.material}`, `Not framed: ${conflict.words}.`, [wall.id, ...conflict.setIds]);
  if (twins.length > 1) findings.push({ code: "framed-twice", severity: "warning", message: `Wall ${wall.id} also has framing set(s) ${twins.slice(1).map((t) => t.id).join(", ")}, which frame nothing. Delete them.` });
  const openings = openingsOf(elements, wall);
  const known = new Set(openings.map((o) => o.id));
  for (const id of Object.keys(settings.settings.openings)) {
    if (!known.has(id)) findings.push({ code: "orphan-override", severity: "warning", openingId: id, message: `The override for opening ${id} names an opening that is no longer in wall ${wall.id}. Remove it or point it at the opening that replaced it.` });
  }
  const joins = joinsOf(elements, wall);
  // Only when a stated detail reads them, so framing saved before details existed still matches its signature.
  const sides = settings.settings.details ? sidesOf(elements, wall) : null;
  const input = { ...(sides ? { sides } : {}), lengthMm: dir.l, heightMm, thicknessMm: wall.thickness, openings, start: joins.start, end: joins.end, tees: joins.tees, settings: settings.settings, ...(units ? { unitSystem: units } : {}) };
  const level: FramingResult = frameWall(input);
  const result = raked ? rakeWall(level, input, raked) : level;
  const n = { x: -dir.y, y: dir.x };
  const at = (u: number, v: number): Vec2 => ({ x: wall.start.x + dir.x * u + n.x * v, y: wall.start.y + dir.y * u + n.y * v });
  const members: PlacedMember[] = result.members.map((m) => ({
    ...m,
    id: framingMemberId(el.id, m.key),
    outline: [at(m.u0, m.v0), at(m.u1, m.v0), at(m.u1, m.v1), at(m.u0, m.v1)],
    zBottom: baseMm + m.z0,
    zTop: baseMm + m.z1,
    ...(m.tops ? { slope: { at: at(m.u0, 0), z: baseMm + m.tops[0], rise: { x: (dir.x * (m.tops[1] - m.tops[0])) / (m.u1 - m.u0), y: (dir.y * (m.tops[1] - m.tops[0])) / (m.u1 - m.u0) } } } : {}),
  }));
  const signature = digest([wall.start, wall.end, wall.thickness, heightMm, baseMm, openings, joins.start, joins.end, joins.tees, settings.settings, settings.problems, ...(sides ? [sides] : []), ...(raked ? [raked] : [])]);
  const all = [...findings, ...result.findings];
  const stale = settings.saved !== null && settings.saved.signature !== signature;
  if (settings.saved?.legacy) all.push({ code: "saved-legacy", severity: "warning", message: "The framing was saved as parts with an older record that can't be checked against the wall. Save the framing again to replace its parts and record it as current." });
  else if (settings.savedDamaged) all.push({ code: "saved-damaged", severity: "warning", message: "The framing's saved-as-parts record can't be read. Save the framing again to replace its parts." });
  else if (stale) all.push({ code: "saved-stale", severity: "warning", message: `The framing was saved as parts, and the wall, its openings, its joins or the framing settings have changed since. The saved parts no longer match: save the framing again to replace them.` });
  const neighbours = joins.met;
  const neighbourSets = neighbours.flatMap((id) => [...(setsByWall(elements).get(id) ?? []).map((s) => s.id), ...(cfsWallFramingIndex(elements).get(id)?.setIds ?? [])]);
  const dependsOn = [...new Set([wall.id, ...openings.map((o) => o.id), ...neighbours, ...neighbourSets, ...twins.map((t) => t.id)])].filter((id) => id !== el.id);
  return { ...base, members, findings: all, complete: isComplete(all), duplicateOf: null, stale, dependsOn, signature };
}
