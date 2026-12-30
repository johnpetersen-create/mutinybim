// SPDX-License-Identifier: Apache-2.0
import {
  asElementId, extractSpaceAnalyticalBoundaries, isReadonlyArray, isUnfilledOpening, outlineProblem, spaceAreaM2,
  sharedSpaceBoundaries, utf8Bytes, type BimElement, type ModelState, type SpaceAnalyticalBoundaries, type Vec2,
} from "@permitzip/bim-kernel";
import { csvRunsAsFormula, parseScheduleCsv, ScheduleCsvError } from "@permitzip/bim-kernel/schedules";
import { spaceUseCatalog } from "@permitzip/bim-library";
import { findUnit, isBareMeasure, measure, parseMeasure, toSI, UnitError, type Measure, type UnitCode } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { readScheduleTable } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { jsonBytes, MAX_SCRIPT_REPORT_BYTES } from "./output";
import { sliceHoldsAll } from "./slice";
import { onWorking, sliceOf } from "./working";

/**
 * `building.spaceAdjacency` and `building.roomProgramComparison` (#2319): read a set of rooms against a
 * brief. Both are read-only. Adjacency reuses the analytical space boundaries (`spaceBoundaries`), so it
 * adds no geometry of its own; the program read measures each space's own outline as schedules do, and
 * can read the brief from literals, a pasted CSV/TSV/Markdown table, or a model schedule view.
 */

export type SpaceAdjacencyRelation =
  | "required"
  | "preferred"
  | "prohibited"
  | "required_via_one"
  | "preferred_via_one"
  | "prohibited_via_one";

/** One named pair of spaces and how they should relate. */
export interface SpaceAdjacencyPair {
  readonly a: string;
  readonly b: string;
  readonly relation: SpaceAdjacencyRelation;
  /**
   * Optional for `*_via_one` relations: restrict which spaces may act as the single intermediate space
   * (such as corridors or vestibules). Omit to allow any closed space on the same level as `a` or `b`.
   */
  readonly viaSpaceIds?: readonly string[];
}

/** Options for `building.spaceAdjacency`. */
export interface SpaceAdjacencyOptions {
  /**
   * Whether a room separator line (open plan, no physical wall) counts as a modeled connection.
   * Defaults to `true`. Set `false` to require a physical door or walk-through opening in a shared wall.
   */
  readonly roomSeparatorCountsAsConnection?: boolean;
}

/** A door, or an empty opening from the floor up, in the wall the two spaces share. */
export interface SpaceAdjacencyAccess { readonly elementId: string; readonly openingType: string; readonly width: Measure }

/** One hop of a connection between two spaces: a shared wall with doors/openings, or a room separator. */
export interface SpaceAdjacencyHop {
  readonly from: string;
  readonly to: string;
  readonly boundary: "wall" | "separator";
  readonly wallIds: readonly string[];
  readonly access: readonly SpaceAdjacencyAccess[];
}

/** A connection from `a` to `b` passing through one intermediate space (such as a corridor or vestibule). */
export interface SpaceAdjacencyVia {
  readonly spaceId: string;
  readonly firstHop: SpaceAdjacencyHop;
  readonly secondHop: SpaceAdjacencyHop;
}

export interface SpaceAdjacencyResult {
  readonly a: string;
  readonly b: string;
  readonly relation: SpaceAdjacencyRelation;
  /** What lies between them on plan: nothing, a wall, or a room separator line (open, no wall). */
  readonly boundary: "none" | "wall" | "separator";
  readonly wallIds: readonly string[];
  /** The area of the shared wall, measured on a's side. */
  readonly sharedWallArea: Measure;
  /** Doors and empty openings from the floor up in a shared wall. Windows and small or high openings do not count. */
  readonly access: readonly SpaceAdjacencyAccess[];
  /** Windows and other openings in the shared wall that are no way through: too high, too small or glazed. */
  readonly otherOpenings: readonly string[];
  /**
   * A modeled connection matching this pair's relation: a direct door or open opening in a shared wall,
   * a room separator (when `roomSeparatorCountsAsConnection` is true), or — for `*_via_one` relations —
   * a two-hop path through one intermediate space listed in `via`. Not a passability or egress finding.
   */
  readonly connected: boolean;
  /** Present for `*_via_one` relations: intermediate spaces that connect `a` and `b`, with both hops' boundaries and doors/openings. */
  readonly via?: readonly SpaceAdjacencyVia[];
  readonly outcome: "met" | "not_met" | "violated";
  /** What to change, in words. Absent when the pair is as the brief asks. */
  readonly blocker?: string;
}

export type SpaceAdjacencyReport =
  | { readonly status: "not_checked"; readonly reason: string; readonly missing: readonly string[] }
  | {
      readonly status: "checked";
      readonly pairs: readonly SpaceAdjacencyResult[];
      readonly requiredNotMet: number;
      readonly preferredNotMet: number;
      readonly prohibitedViolated: number;
    };

const MAX_ADJACENCY_PAIRS = 64;
const MAX_VIA_SPACE_IDS = 64;
const PAIR_OPTIONS = knownOptionKeys<SpaceAdjacencyPair>({ a: true, b: true, relation: true, viaSpaceIds: true });
const ADJACENCY_OPTIONS = knownOptionKeys<SpaceAdjacencyOptions>({ roomSeparatorCountsAsConnection: true });
const ADJACENCY_RELATIONS: readonly string[] = [
  "required", "preferred", "prohibited",
  "required_via_one", "preferred_via_one", "prohibited_via_one",
];
const isViaOneRelation = (r: SpaceAdjacencyRelation): boolean =>
  r === "required_via_one" || r === "preferred_via_one" || r === "prohibited_via_one";

/** Everything the boundaries read: rooms, the walls and lines between them, what is in the walls, and what closes them above and below. */
const ADJACENCY_KINDS = ["level", "space", "wall", "opening", "space_separator", "ceiling", "slab", "roof"] as const;
/** An empty opening is a way through only when it starts at the floor and is tall enough to walk through. */
const WALK_THROUGH_MAX_SILL_MM = 25;
const WALK_THROUGH_MIN_HEIGHT_MM = 1_800;

interface DirectLink {
  readonly boundary: "none" | "wall" | "separator";
  readonly wallIds: readonly string[];
  readonly sharedWallArea: Measure;
  readonly access: readonly SpaceAdjacencyAccess[];
  readonly otherOpenings: readonly string[];
  readonly connected: boolean;
  readonly separator: boolean;
}

function directLinkOf(
  a: SpaceAnalyticalBoundaries,
  b: SpaceAnalyticalBoundaries,
  model: ModelState,
  separatorCounts: boolean,
): DirectLink {
  const faces = sharedSpaceBoundaries(model.elements, a, b);
  const walls = faces.filter((f) => f.kind === "wall");
  const wallIds = [...new Set(walls.map((f) => String(f.hostId)))].sort();
  const separator = faces.some((f) => f.kind === "space_separator");
  const shared = walls.flatMap((f) => f.openings);
  const access = new Map<string, SpaceAdjacencyAccess>();
  const other = new Set<string>();
  for (const sub of shared) {
    const id = String(sub.elementId);
    const walkThrough = sub.openingType === "door"
      || (isUnfilledOpening(sub) && sub.sillMm <= WALK_THROUGH_MAX_SILL_MM && sub.heightMm >= WALK_THROUGH_MIN_HEIGHT_MM);
    if (walkThrough) access.set(id, { elementId: id, openingType: sub.openingType, width: measure("length", sub.openingWidthMm ?? sub.widthMm, "mm") });
    else other.add(id);
  }
  for (const id of access.keys()) other.delete(id);
  const doors = [...access.values()].sort((x, y) => x.elementId.localeCompare(y.elementId));
  const boundary: DirectLink["boundary"] = separator ? "separator" : walls.length ? "wall" : "none";
  const connected = (separator && separatorCounts) || doors.length > 0;
  const sharedWallArea = measure("area", walls.reduce((sum, f) => sum + f.areaM2, 0), "m2");
  return { boundary, wallIds, sharedWallArea, access: doors, otherOpenings: [...other].sort(), connected, separator };
}

function toHop(from: string, to: string, link: DirectLink): SpaceAdjacencyHop {
  if (link.access.length > 0) {
    return { from, to, boundary: "wall", wallIds: link.wallIds, access: link.access };
  }
  return { from, to, boundary: "separator", wallIds: [], access: [] };
}

function describeDirectThrough(link: DirectLink): string {
  return link.access.length
    ? link.access.map((o) => `${o.openingType} ${o.elementId}`).join(", ")
    : "a room separator";
}

function describeHopThrough(hop: SpaceAdjacencyHop): string {
  return hop.access.length
    ? hop.access.map((o) => `${o.openingType} ${o.elementId}`).join(", ")
    : "a room separator";
}

interface BBox2D { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number }

function spaceOutline(space: Extract<BimElement, { kind: "space" }>): readonly Vec2[] | null {
  if (space.bounds.kind === "outline" || space.bounds.kind === "bounded") return space.bounds.outline;
  return null;
}

function bboxOfOutline(pts: readonly Vec2[]): BBox2D | null {
  if (pts.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function bboxesOverlap(a: BBox2D, b: BBox2D, padMm: number): boolean {
  return a.minX - padMm <= b.maxX && a.maxX + padMm >= b.minX
    && a.minY - padMm <= b.maxY && a.maxY + padMm >= b.minY;
}

const isLiveElement = (el: BimElement | undefined): el is BimElement =>
  !!el && !("deleted" in el && el.deleted === true);

function adjacencyOf(
  pair: SpaceAdjacencyPair,
  a: SpaceAnalyticalBoundaries,
  b: SpaceAnalyticalBoundaries,
  model: ModelState,
  separatorCounts: boolean,
  via: readonly SpaceAdjacencyVia[] | undefined,
): SpaceAdjacencyResult {
  const direct = directLinkOf(a, b, model, separatorCounts);
  const viaOne = isViaOneRelation(pair.relation);
  const connected = viaOne ? direct.connected || (via !== undefined && via.length > 0) : direct.connected;
  const names = `${pair.a} and ${pair.b}`;
  let outcome: SpaceAdjacencyResult["outcome"];
  let blocker: string | undefined;

  if (pair.relation === "prohibited") {
    outcome = connected ? "violated" : "met";
    if (connected) {
      blocker = `${names} connect through ${describeDirectThrough(direct)}. Remove the connection, or move one of them.`;
    }
  } else if (pair.relation === "prohibited_via_one") {
    outcome = connected ? "violated" : "met";
    if (connected) {
      const reasons: string[] = [];
      if (direct.connected) reasons.push(`directly through ${describeDirectThrough(direct)}`);
      if (via && via.length > 0) {
        const paths = via.map((v) => `${v.spaceId} (${describeHopThrough(v.firstHop)} -> ${describeHopThrough(v.secondHop)})`).join("; ");
        reasons.push(`through intermediate space ${paths}`);
      }
      blocker = `${names} connect ${reasons.join(" and ")}. Remove a connection on that path, or separate them.`;
    }
  } else if (viaOne) {
    outcome = connected ? "met" : "not_met";
    if (!connected) {
      const scope = pair.viaSpaceIds ? ` through any of ${pair.viaSpaceIds.join(", ")}` : " through any single intermediate space";
      if (direct.boundary === "wall") {
        blocker = `${names} share wall ${direct.wallIds.join(", ") || "(unnamed)"}, but no door or opening crosses it, and they do not connect${scope}. Add a door or opening in that wall, or connect both to a shared intermediate space.`;
      } else if (direct.boundary === "separator") {
        blocker = `${names} meet at a room separator line (not counted as a connection under this check), and they do not connect${scope}. Add a door or opening, allow room separators, or connect both to a shared intermediate space.`;
      } else {
        blocker = `${names} do not connect directly or${scope} on plan. Connect both to a shared corridor or vestibule, or place them adjacent with a door.`;
      }
    }
  } else {
    outcome = connected ? "met" : "not_met";
    if (!connected) {
      if (direct.boundary === "wall") {
        blocker = `${names} share wall ${direct.wallIds.join(", ") || "(unnamed)"}, but no door or opening crosses it. Add a door or opening in that wall.`;
      } else if (direct.boundary === "separator") {
        blocker = `${names} meet at a room separator line, which does not count as a connection under this check. Add a door or opening, or allow room separators.`;
      } else {
        blocker = `${names} do not share a wall or room separator on plan. Move them next to each other.`;
      }
    }
  }

  return {
    a: pair.a,
    b: pair.b,
    relation: pair.relation,
    boundary: direct.boundary,
    wallIds: direct.wallIds,
    sharedWallArea: direct.sharedWallArea,
    access: direct.access,
    otherOpenings: direct.otherOpenings,
    connected,
    ...(viaOne ? { via: via ?? [] } : {}),
    outcome,
    ...(blocker ? { blocker } : {}),
  };
}

/**
 * Read only. For named pairs of spaces, what lies between them on plan and whether a door or open opening
 * crosses it — directly or, for `*_via_one` relations, through one intermediate space such as a corridor.
 * Checks each pair as required, preferred or prohibited and names what blocks it.
 */
export function spaceAdjacency(
  ctx: ScriptContext,
  pairs: readonly SpaceAdjacencyPair[],
  options: SpaceAdjacencyOptions = {},
): SpaceAdjacencyReport {
  const fail = (why: string): never => { throw new ScriptRunError(`building.spaceAdjacency: ${why}`); };
  if (typeof options !== "object" || options === null || Array.isArray(options)) fail("options must be an object, such as { roomSeparatorCountsAsConnection: false }.");
  assertKnownOptions(options, ADJACENCY_OPTIONS, "spaceAdjacency.options");
  if (options.roomSeparatorCountsAsConnection !== undefined && typeof options.roomSeparatorCountsAsConnection !== "boolean") {
    fail("roomSeparatorCountsAsConnection must be true or false.");
  }
  const separatorCounts = options.roomSeparatorCountsAsConnection ?? true;
  if (!Array.isArray(pairs) || pairs.length === 0 || pairs.length > MAX_ADJACENCY_PAIRS) fail(`give 1 to ${MAX_ADJACENCY_PAIRS} pairs of { a, b, relation }.`);
  for (const p of pairs) {
    if (typeof p?.a !== "string" || typeof p.b !== "string" || !p.a || !p.b) fail("each pair needs the space IDs `a` and `b`.");
    assertKnownOptions(p, PAIR_OPTIONS, "spaceAdjacency.pairs");
    if (p.a === p.b) fail(`${p.a} is paired with itself. Name two different spaces.`);
    if (!ADJACENCY_RELATIONS.includes(p.relation)) {
      fail(`the relation for ${p.a} and ${p.b} must be "required", "preferred", "prohibited", "required_via_one", "preferred_via_one" or "prohibited_via_one".`);
    }
    if (p.viaSpaceIds !== undefined) {
      if (!isViaOneRelation(p.relation)) fail(`viaSpaceIds on ${p.a} and ${p.b} only applies to "required_via_one", "preferred_via_one" or "prohibited_via_one".`);
      if (!Array.isArray(p.viaSpaceIds) || p.viaSpaceIds.length === 0 || p.viaSpaceIds.length > MAX_VIA_SPACE_IDS) {
        fail(`viaSpaceIds for ${p.a} and ${p.b} needs 1 to ${MAX_VIA_SPACE_IDS} space IDs.`);
      }
      for (const vid of p.viaSpaceIds) {
        if (typeof vid !== "string" || !vid.trim()) fail(`each entry in viaSpaceIds for ${p.a} and ${p.b} must be a non-empty space ID.`);
        if (vid === p.a || vid === p.b) fail(`viaSpaceIds for ${p.a} and ${p.b} cannot include endpoint space ${vid}.`);
      }
    }
  }
  const slice = sliceOf(ctx);
  const unread = slice ? ADJACENCY_KINDS.filter((k) => !sliceHoldsAll(slice, k)) : [];
  if (unread.length) {
    const kinds = unread.filter((k) => k !== "level");
    const parts = [...(unread.includes("level") ? ["set reads.levels"] : []), ...(kinds.length ? [`add ${kinds.map((k) => `"${k}"`).join(", ")} to reads.kinds`] : [])];
    return { status: "not_checked", reason: `This script did not read every record the check needs: ${parts.join(" and ")} (or set reads.all).`, missing: [] };
  }
  return onWorking(ctx, "building.spaceAdjacency", (model: ModelState): SpaceAdjacencyReport => {
    const bounds = new Map<string, SpaceAnalyticalBoundaries>();
    const missing = new Set<string>();
    const ensureBounds = (id: string): SpaceAnalyticalBoundaries | null => {
      const cached = bounds.get(id);
      if (cached) return cached;
      const space = model.elements[id];
      const b = isLiveElement(space) && space.kind === "space" && unmeasurable(space) === null
        ? extractSpaceAnalyticalBoundaries(model, asElementId(id)) : null;
      if (b) bounds.set(id, b);
      return b;
    };

    const endpointIds = [...new Set(pairs.flatMap((p) => [p.a, p.b]))].sort();
    for (const id of endpointIds) {
      if (!ensureBounds(id)) missing.add(id);
    }
    if (missing.size > 0) {
      const list = [...missing].sort();
      return { status: "not_checked", reason: `No space with a closed plan outline for ${list.join(", ")}. Check the IDs and that each space is closed.`, missing: list };
    }

    const anyViaOne = pairs.some((p) => isViaOneRelation(p.relation));
    let maxWallPadMm = 1_000;
    const allLiveSpaces: Extract<BimElement, { kind: "space" }>[] = [];
    const bboxCache = new Map<string, BBox2D | null>();
    const getBbox = (space: Extract<BimElement, { kind: "space" }>): BBox2D | null => {
      if (bboxCache.has(space.id)) return bboxCache.get(space.id) ?? null;
      const pts = spaceOutline(space);
      const box = pts ? bboxOfOutline(pts) : null;
      bboxCache.set(space.id, box);
      return box;
    };

    if (anyViaOne) {
      for (const el of Object.values(model.elements)) {
        if (!isLiveElement(el)) continue;
        if (el.kind === "space") allLiveSpaces.push(el);
        else if (el.kind === "wall" && typeof el.thickness === "number" && Number.isFinite(el.thickness)) {
          maxWallPadMm = Math.max(maxWallPadMm, el.thickness + 200);
        }
      }
      // Verify honesty for every candidate intermediate space before evaluating 1-hop pairs.
      const unclosedCandidates = new Set<string>();
      for (const p of pairs) {
        if (!isViaOneRelation(p.relation)) continue;
        if (p.viaSpaceIds) {
          for (const vid of new Set(p.viaSpaceIds)) {
            if (!ensureBounds(vid)) unclosedCandidates.add(vid);
          }
        } else {
          const spA = model.elements[p.a];
          const spB = model.elements[p.b];
          const levelA = spA?.kind === "space" ? spA.levelId : undefined;
          const levelB = spB?.kind === "space" ? spB.levelId : undefined;
          for (const sp of allLiveSpaces) {
            if (sp.id === p.a || sp.id === p.b) continue;
            if (sp.levelId && sp.levelId !== levelA && sp.levelId !== levelB) continue;
            if (unmeasurable(sp) !== null) unclosedCandidates.add(sp.id);
          }
        }
      }
      if (unclosedCandidates.size > 0) {
        const list = [...unclosedCandidates].sort();
        return {
          status: "not_checked",
          reason: `No closed plan outline for intermediate candidate space(s) ${list.join(", ")}. Close each space on the level, or pass viaSpaceIds to name specific intermediate spaces.`,
          missing: list,
        };
      }
    }

    const linkCache = new Map<string, DirectLink>();
    const cachedDirectLink = (id1: string, id2: string): DirectLink => {
      const key = `${id1}\0${id2}`;
      const hit = linkCache.get(key);
      if (hit) return hit;
      const b1 = ensureBounds(id1), b2 = ensureBounds(id2);
      if (!b1 || !b2) throw new ScriptRunError(`building.spaceAdjacency: no boundaries for ${id1} or ${id2}.`);
      const link = directLinkOf(b1, b2, model, separatorCounts);
      linkCache.set(key, link);
      return link;
    };

    const results = pairs.map((p) => {
      const a = bounds.get(p.a), b = bounds.get(p.b);
      if (!a || !b) throw new ScriptRunError(`building.spaceAdjacency: no boundaries for ${p.a} or ${p.b}.`);
      let via: SpaceAdjacencyVia[] | undefined;
      if (isViaOneRelation(p.relation)) {
        via = [];
        const spA = model.elements[p.a] as Extract<BimElement, { kind: "space" }>;
        const spB = model.elements[p.b] as Extract<BimElement, { kind: "space" }>;
        const boxA = getBbox(spA);
        const boxB = getBbox(spB);
        const candidates: Extract<BimElement, { kind: "space" }>[] = p.viaSpaceIds
          ? [...new Set(p.viaSpaceIds)].sort().map((id) => model.elements[id] as Extract<BimElement, { kind: "space" }>)
          : allLiveSpaces
              .filter((sp) => sp.id !== p.a && sp.id !== p.b && (sp.levelId === spA.levelId || sp.levelId === spB.levelId))
              .sort((x, y) => x.id.localeCompare(y.id));
        for (const mid of candidates) {
          const boxM = getBbox(mid);
          if (boxA && boxB && boxM && (!bboxesOverlap(boxM, boxA, maxWallPadMm) || !bboxesOverlap(boxM, boxB, maxWallPadMm))) {
            continue;
          }
          if (!ensureBounds(mid.id)) continue;
          const first = cachedDirectLink(p.a, mid.id);
          if (!first.connected) continue;
          const second = cachedDirectLink(mid.id, p.b);
          if (!second.connected) continue;
          via.push({
            spaceId: mid.id,
            firstHop: toHop(p.a, mid.id, first),
            secondHop: toHop(mid.id, p.b, second),
          });
        }
      }
      return adjacencyOf(p, a, b, model, separatorCounts, via);
    });

    const isReq = (r: SpaceAdjacencyRelation) => r === "required" || r === "required_via_one";
    const isPref = (r: SpaceAdjacencyRelation) => r === "preferred" || r === "preferred_via_one";
    const isProh = (r: SpaceAdjacencyRelation) => r === "prohibited" || r === "prohibited_via_one";
    return {
      status: "checked",
      pairs: results,
      requiredNotMet: results.filter((r) => isReq(r.relation) && r.outcome === "not_met").length,
      preferredNotMet: results.filter((r) => isPref(r.relation) && r.outcome === "not_met").length,
      prohibitedViolated: results.filter((r) => isProh(r.relation) && r.outcome === "violated").length,
    };
  });
}

/** A space use, by library and id, as a space stores it. */
export interface RoomProgramUse { readonly libraryId: string; readonly useId: string }

export interface RoomProgramTarget {
  readonly use: RoomProgramUse;
  readonly requiredCount?: number;
  readonly targetAreaPerSpace?: Measure;
}

/** Explicit column mapping when reading a room program brief from a pasted table or model schedule. */
export interface RoomProgramBriefColumns {
  /** Column heading or schedule column ID holding the space use ID (e.g. "office_space"). */
  readonly use?: string;
  /** Optional column heading or schedule column ID holding the space-use library ID. */
  readonly library?: string;
  /** Optional column heading or schedule column ID holding the required room count. */
  readonly count?: string;
  /** Optional column heading or schedule column ID holding the target area per space. */
  readonly area?: string;
}

/** Pasted CSV, TSV, or Markdown table containing a room program brief. */
export interface RoomProgramTableSpec {
  /** Pasted CSV, TSV, or Markdown table text with a header line and one row per target space use. */
  readonly text: string;
  /** Default space-use library ID when no library column or cell is given. Defaults to "builtin:space-uses". */
  readonly defaultLibraryId?: string;
  /** Optional default area unit for bare numeric area values (e.g. "m2" or "ft2"). Omit to require explicit units in the heading or cells. */
  readonly areaUnit?: string;
  /** Optional explicit column mapping by heading name. */
  readonly columns?: RoomProgramBriefColumns;
}

/** A model schedule view (static table or list schedule) containing a room program brief. */
export interface RoomProgramScheduleSpec {
  /** Schedule view ID or name in the model. */
  readonly view: string;
  /** Default space-use library ID when no library column or cell is given. Defaults to "builtin:space-uses". */
  readonly defaultLibraryId?: string;
  /** Optional default area unit for bare numeric area values (e.g. "m2" or "ft2"). Omit to use the schedule column's unit or require explicit units. */
  readonly areaUnit?: string;
  /** Optional explicit column mapping by schedule column ID or heading. */
  readonly columns?: RoomProgramBriefColumns;
}

export interface RoomProgramSpec {
  /** The brief's name, such as "Clinic brief rev C". Optional when reading from `schedule` (defaults to the schedule's name). */
  readonly name?: string;
  /** Target space uses as literals. Give exactly one of `targets`, `table`, or `schedule`. */
  readonly targets?: readonly RoomProgramTarget[];
  /** Target space uses as pasted CSV, TSV, or Markdown table text (or `{ text, defaultLibraryId?, areaUnit?, columns? }`). */
  readonly table?: string | RoomProgramTableSpec;
  /** Target space uses read from a model schedule view by ID or name (or `{ view, defaultLibraryId?, areaUnit?, columns? }`). */
  readonly schedule?: string | RoomProgramScheduleSpec;
  /** The spaces to compare. Only these are counted, not the rest of the model. */
  readonly actualSpaceIds: readonly string[];
}

export type RoomProgramBriefRowStatus =
  | "ok"
  | "missing_use"
  | "unknown_use"
  | "duplicate_use"
  | "invalid_count"
  | "invalid_area"
  | "missing_area_unit"
  | "formula_rejected"
  | "too_many_targets";

export interface RoomProgramBriefRow {
  /** 1-based line number in pasted table text, or 1-based data row index in a schedule. */
  readonly row: number;
  readonly status: RoomProgramBriefRowStatus;
  readonly use?: RoomProgramUse;
  readonly rawUse?: string;
  readonly message?: string;
}

export type RoomProgramBriefSource =
  | { readonly kind: "table"; readonly format: "csv" | "tsv" | "markdown" }
  | { readonly kind: "schedule"; readonly viewId: string; readonly viewName: string };

export type RoomProgramNotCheckedReason =
  | "unread" | "not_a_space" | "no_use" | "unplaced" | "unreviewed_detection" | "open_boundary" | "unsupported_bounds" | "invalid_outline";

export type RoomProgramSpaceEvidence =
  | { readonly spaceId: string; readonly status: "measured"; readonly use: RoomProgramUse; readonly planArea: Measure; readonly differenceFromTarget: Measure | null }
  | { readonly spaceId: string; readonly status: "outside_program"; readonly use: RoomProgramUse }
  | { readonly spaceId: string; readonly status: "not_checked"; readonly use?: RoomProgramUse; readonly reason: RoomProgramNotCheckedReason };

export interface RoomProgramRow {
  readonly use: RoomProgramUse;
  readonly requiredCount: number | null;
  readonly targetAreaPerSpace: Measure | null;
  /** Supplied spaces of this use with a measured plan area. */
  readonly measuredCount: number;
  readonly measuredPlanArea: Measure | null;
  /** Null when a space not checked could change this row's count. */
  readonly actualCount: number | null;
  readonly countDifference: number | null;
  readonly uncheckedForUse: number;
}

export interface RoomProgramComparison {
  readonly name: string;
  readonly scope: "supplied_spaces_only";
  readonly status: "compared" | "partial";
  readonly suppliedCount: number;
  readonly unclassifiedCount: number;
  readonly outsideProgramCount: number;
  readonly rows: readonly RoomProgramRow[];
  /** Per-space evidence, spaces not checked first, as many as fit in one report. */
  readonly spaces: readonly RoomProgramSpaceEvidence[];
  readonly omittedSpaceDetails: number;
  /** Present when the brief was read from `table` or `schedule`. */
  readonly briefSource?: RoomProgramBriefSource;
  /** Present when the brief was read from `table` or `schedule`: per-row status/errors (any error row keeps `status: "partial"`). */
  readonly briefRows?: readonly RoomProgramBriefRow[];
}

const MAX_TARGETS = 16;
const MAX_SPACES = 64;
const MAX_DETAILS = 30;
const DETAIL_BUDGET = MAX_SCRIPT_REPORT_BYTES - 1_024;
const MAX_TABLE_BYTES = 256 * 1024;
const MAX_TABLE_ROWS = 200;
const EMPTY: Readonly<Record<string, BimElement>> = {};
const useKey = ({ libraryId, useId }: RoomProgramUse): string => JSON.stringify([libraryId, useId]);
const area = (m2: number): Measure => measure("area", m2, "m2");
const SCHEDULE_VARIES_TEXT = "<varies>";

function requireText(raw: unknown, what: string, limit: number): string {
  if (typeof raw !== "string" || !raw.trim() || raw.length > limit) throw new ScriptRunError(`building.roomProgramComparison: ${what} needs 1 to ${limit} characters.`);
  return raw.trim();
}

interface ProgramRowDraft {
  readonly use: RoomProgramUse;
  readonly requiredCount: number | null;
  readonly targetArea: Measure | null;
  measured: number;
  observedM2: number;
  unchecked: number;
}

/** Why a space of a program use can't be measured, or null when its own outline gives its area. */
function unmeasurable(space: Extract<BimElement, { kind: "space" }>): RoomProgramNotCheckedReason | null {
  if (space.origin.kind === "detected" && !space.origin.accepted) return "unreviewed_detection";
  const b = space.bounds;
  if (!space.levelId || b.kind === "none" || (b.kind === "bounded" && space.levelId !== b.levelId)) return "unplaced";
  if (b.kind === "rooms") return "unsupported_bounds";
  if (b.kind === "bounded" && b.open) return "open_boundary";
  return outlineProblem(b.outline) === null ? null : "invalid_outline";
}

interface RawBriefColumn {
  readonly index: number;
  readonly id?: string;
  readonly heading: string;
  readonly quantityKind?: string;
  readonly scheduleUnit?: string;
}

interface RawBriefRow {
  readonly row: number;
  readonly values: readonly (string | number | boolean | null | undefined)[];
}

const HEADING_UNIT_RE = /^(.*?)\s*(?:\(([^)]+)\)|\[([^\]]+)\])\s*$/;
const PLAIN_INT_RE = /^[+-]?\d+$/;

function normalizeHeader(raw: string): { readonly base: string; readonly unitText: string | null } {
  const trimmed = raw.trim();
  const m = HEADING_UNIT_RE.exec(trimmed);
  const baseRaw = m ? (m[1] ?? "") : trimmed;
  const unitText = m ? ((m[2] ?? m[3] ?? "").trim() || null) : null;
  const base = baseRaw.trim().toLowerCase().replace(/[\s_-]+/g, " ");
  return { base, unitText };
}

const ALIAS_USE = new Set(["use", "use id", "space use", "space use id", "useid"]);
const ALIAS_LIBRARY = new Set(["library", "library id", "space use library", "use library", "libraryid"]);
const ALIAS_COUNT = new Set(["count", "required count", "target count", "qty", "quantity", "rooms", "spaces"]);
const ALIAS_AREA = new Set(["area", "target area", "target area per space", "area per space", "area each", "area per room", "target area per room"]);

function resolveColumn(
  cols: readonly RawBriefColumn[],
  role: keyof RoomProgramBriefColumns,
  explicit: string | undefined,
  aliases: ReadonlySet<string>,
  required: boolean,
): RawBriefColumn | null {
  const available = cols.map((c) => (c.id && c.id !== c.heading ? `"${c.heading}" (${c.id})` : `"${c.heading}"`)).join(", ");
  if (explicit !== undefined) {
    const key = requireText(explicit, `columns.${role}`, 200);
    const keyLower = key.toLowerCase();
    const keyNorm = normalizeHeader(key).base;
    const exact = cols.filter((c) => c.id?.toLowerCase() === keyLower || c.heading.trim().toLowerCase() === keyLower);
    const hits = exact.length ? exact : cols.filter((c) => normalizeHeader(c.heading).base === keyNorm);
    if (hits.length === 1 && hits[0]) return hits[0];
    if (hits.length > 1) {
      throw new ScriptRunError(`building.roomProgramComparison: columns.${role} ("${key}") matches more than one column (${hits.map((h) => `"${h.heading}"`).join(", ")}).`);
    }
    throw new ScriptRunError(`building.roomProgramComparison: columns.${role} ("${key}") was not found. Columns present: ${available || "(none)"}.`);
  }
  const hits = cols.filter((c) => {
    const byHeading = aliases.has(normalizeHeader(c.heading).base);
    const byId = c.id !== undefined && aliases.has(normalizeHeader(c.id).base);
    return byHeading || byId;
  });
  if (hits.length === 1 && hits[0]) return hits[0];
  if (hits.length > 1) {
    throw new ScriptRunError(`building.roomProgramComparison: multiple columns match ${role} (${hits.map((h) => `"${h.heading}"`).join(", ")}). Pass columns.${role} to choose one.`);
  }
  if (required) {
    throw new ScriptRunError(`building.roomProgramComparison: no "${role}" column found. Columns present: ${available || "(none)"}. Pass columns: { ${role}: "<column name>" }.`);
  }
  return null;
}

function checkPlainTextTable(text: string): string {
  if (typeof text !== "string" || !text.trim()) throw new ScriptRunError("building.roomProgramComparison: give non-empty CSV, TSV, or Markdown table text.");
  if (text.length > MAX_TABLE_BYTES || utf8Bytes(text).length > MAX_TABLE_BYTES) throw new ScriptRunError(`building.roomProgramComparison: the table text is larger than ${MAX_TABLE_BYTES / 1024} KB.`);
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    const code = ch.charCodeAt(0);
    if ((code < 0x20 && ch !== "\t" && ch !== "\n" && ch !== "\r") || (code >= 0x7f && code <= 0x9f)) {
      throw new ScriptRunError(`building.roomProgramComparison: the table contains a control character (code ${code}). Use plain text.`);
    }
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function splitMarkdownCells(line: string): readonly string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((c) => c.trim());
}

function isMarkdownDivider(line: string): boolean {
  if (!line.includes("|") && !line.includes("-")) return false;
  const cells = splitMarkdownCells(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseTsvLine(line: string, lineNo: number): readonly string[] {
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  let closed = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i);
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { field += '"'; i++; continue; }
        quoted = false;
        closed = true;
        continue;
      }
      field += ch;
      continue;
    }
    if (ch === "\t") { fields.push(field); field = ""; closed = false; continue; }
    if (closed) throw new ScriptRunError(`building.roomProgramComparison: TSV line ${lineNo} has text after a closing quote.`);
    if (ch === '"') {
      if (field !== "") throw new ScriptRunError(`building.roomProgramComparison: TSV line ${lineNo} has a quote inside an unquoted value.`);
      quoted = true;
      continue;
    }
    field += ch;
  }
  if (quoted) throw new ScriptRunError(`building.roomProgramComparison: TSV line ${lineNo} has an unclosed quote.`);
  fields.push(field);
  return fields;
}

function parseBriefTableText(rawText: string): {
  readonly format: "csv" | "tsv" | "markdown";
  readonly columns: readonly RawBriefColumn[];
  readonly rows: readonly RawBriefRow[];
} {
  const text = checkPlainTextTable(rawText);
  const rawLines = text.split(/\r\n|\n|\r/).map((line, i) => ({ line, lineNo: i + 1 })).filter((x) => x.line.trim() !== "");
  const [first, second] = rawLines;
  if (!first || !second) throw new ScriptRunError("building.roomProgramComparison: the table needs a header line and at least one data row.");

  if (first.line.includes("|") && isMarkdownDivider(second.line)) {
    const headers = splitMarkdownCells(first.line);
    if (splitMarkdownCells(second.line).length !== headers.length) {
      throw new ScriptRunError("building.roomProgramComparison: the Markdown divider must have one cell per column.");
    }
    const dataLines = rawLines.slice(2);
    if (dataLines.length === 0) throw new ScriptRunError("building.roomProgramComparison: the Markdown table has a header but no data rows.");
    if (dataLines.length > MAX_TABLE_ROWS) throw new ScriptRunError(`building.roomProgramComparison: the table has more than ${MAX_TABLE_ROWS} rows. Split the brief into smaller tables.`);
    return {
      format: "markdown",
      columns: headers.map((heading, index) => ({ index, heading })),
      rows: dataLines.map(({ line, lineNo }) => ({ row: lineNo, values: splitMarkdownCells(line) })),
    };
  }

  if (first.line.includes("\t")) {
    const headers = parseTsvLine(first.line, first.lineNo);
    const dataLines = rawLines.slice(1);
    if (dataLines.length > MAX_TABLE_ROWS) throw new ScriptRunError(`building.roomProgramComparison: the table has more than ${MAX_TABLE_ROWS} rows. Split the brief into smaller tables.`);
    return {
      format: "tsv",
      columns: headers.map((heading, index) => ({ index, heading })),
      rows: dataLines.map(({ line, lineNo }) => ({ row: lineNo, values: parseTsvLine(line, lineNo) })),
    };
  }

  let parsed;
  try {
    parsed = parseScheduleCsv(text);
  } catch (err) {
    if (err instanceof ScheduleCsvError) throw new ScriptRunError(`building.roomProgramComparison: ${err.message}`);
    throw err;
  }
  const [headerRow, ...dataRows] = parsed;
  if (!headerRow || dataRows.length === 0) throw new ScriptRunError("building.roomProgramComparison: the CSV needs a header line and at least one data row.");
  if (dataRows.length > MAX_TABLE_ROWS) throw new ScriptRunError(`building.roomProgramComparison: the CSV has more than ${MAX_TABLE_ROWS} rows. Split the brief into smaller tables.`);
  return {
    format: "csv",
    columns: headerRow.fields.map((heading, index) => ({ index, heading })),
    rows: dataRows.map((r) => ({ row: r.line, values: r.fields })),
  };
}

function parseBriefRows(
  columns: readonly RawBriefColumn[],
  rows: readonly RawBriefRow[],
  opts: {
    readonly defaultLibraryId?: string;
    readonly areaUnit?: string;
    readonly columns?: RoomProgramBriefColumns;
  },
): { readonly targets: readonly RoomProgramTarget[]; readonly briefRows: readonly RoomProgramBriefRow[] } {
  const catalog = spaceUseCatalog().catalog;
  const builtinIds = new Set(catalog.rows.map((r) => r.id));
  const defaultLibraryId = opts.defaultLibraryId !== undefined
    ? requireText(opts.defaultLibraryId, "defaultLibraryId", 200)
    : catalog.libraryId;

  let explicitAreaUnit: UnitCode | null = null;
  if (opts.areaUnit !== undefined) {
    const u = findUnit(requireText(opts.areaUnit, "areaUnit", 40), "area");
    if (!u) throw new ScriptRunError(`building.roomProgramComparison: "${opts.areaUnit}" is not a recognized area unit, such as "m2" or "ft2".`);
    explicitAreaUnit = u;
  }

  const useCol = resolveColumn(columns, "use", opts.columns?.use, ALIAS_USE, true);
  if (!useCol) throw new ScriptRunError("building.roomProgramComparison: no \"use\" column found.");
  const libCol = resolveColumn(columns, "library", opts.columns?.library, ALIAS_LIBRARY, false);
  const countCol = resolveColumn(columns, "count", opts.columns?.count, ALIAS_COUNT, false);
  const areaCol = resolveColumn(columns, "area", opts.columns?.area, ALIAS_AREA, false);

  const mapped = [useCol, libCol, countCol, areaCol].flatMap((col) => col ? [col.index] : []);
  if (new Set(mapped).size !== mapped.length) {
    throw new ScriptRunError("building.roomProgramComparison: choose different columns for use, library, count and area.");
  }
  if (!countCol && !areaCol) {
    const available = columns.map((c) => `"${c.heading}"`).join(", ");
    throw new ScriptRunError(`building.roomProgramComparison: no count or area column found. Columns present: ${available || "(none)"}. Pass columns: { count, area }.`);
  }

  let headingAreaUnit: UnitCode | null = null;
  if (areaCol) {
    const { unitText } = normalizeHeader(areaCol.heading);
    if (unitText !== null) {
      const u = findUnit(unitText, "area");
      if (!u) {
        throw new ScriptRunError(`building.roomProgramComparison: area column "${areaCol.heading}" states unit "${unitText}", which is not a recognized area unit (such as "m2" or "ft2").`);
      }
      headingAreaUnit = u;
    }
    if (explicitAreaUnit && headingAreaUnit && explicitAreaUnit !== headingAreaUnit) {
      throw new ScriptRunError(`building.roomProgramComparison: areaUnit ("${explicitAreaUnit}") conflicts with column heading "${areaCol.heading}" ("${headingAreaUnit}").`);
    }
  }
  const defaultAreaUnit: UnitCode | null = explicitAreaUnit ?? headingAreaUnit;
  const areaColIsScheduleSI = areaCol?.quantityKind === "area";

  const targets: RoomProgramTarget[] = [];
  const briefRows: RoomProgramBriefRow[] = [];
  const seenUses = new Set<string>();

  const cellOf = (row: RawBriefRow, col: RawBriefColumn | null): string | number | boolean | null | undefined =>
    col ? row.values[col.index] : undefined;

  const isBlank = (v: string | number | boolean | null | undefined): boolean =>
    v === undefined || v === null || (typeof v === "string" && v.trim() === "");

  for (const r of rows) {
    if (r.values.length !== columns.length) {
      throw new ScriptRunError(`building.roomProgramComparison: row ${r.row} has ${r.values.length} cells for ${columns.length} columns. Quote a value containing the delimiter.`);
    }
    const rawUseVal = cellOf(r, useCol);
    const rawLibVal = cellOf(r, libCol);
    const rawCountVal = cellOf(r, countCol);
    const rawAreaVal = cellOf(r, areaCol);

    if (isBlank(rawUseVal) && isBlank(rawLibVal) && isBlank(rawCountVal) && isBlank(rawAreaVal)) continue;

    const relevantStrings = [rawUseVal, rawLibVal, rawCountVal, rawAreaVal].filter((v): v is string => typeof v === "string");
    if (relevantStrings.some((s) => csvRunsAsFormula(s))) {
      const rawUse = typeof rawUseVal === "string" ? rawUseVal.trim() : undefined;
      briefRows.push({ row: r.row, status: "formula_rejected", ...(rawUse ? { rawUse } : {}), message: "Cell starts like a spreadsheet formula, which is refused." });
      continue;
    }

    const rawUseText = isBlank(rawUseVal) ? "" : String(rawUseVal).trim();
    if (!rawUseText || rawUseText === SCHEDULE_VARIES_TEXT) {
      briefRows.push({ row: r.row, status: "missing_use", message: "Row is missing a space-use ID." });
      continue;
    }
    if (rawUseText.length > 200) {
      briefRows.push({ row: r.row, status: "unknown_use", rawUse: rawUseText.slice(0, 60), message: "Space-use ID exceeds 200 characters." });
      continue;
    }

    const rawLibText = isBlank(rawLibVal) ? defaultLibraryId : String(rawLibVal).trim();
    if (!rawLibText || rawLibText === SCHEDULE_VARIES_TEXT || rawLibText.length > 200) {
      briefRows.push({ row: r.row, status: "unknown_use", rawUse: rawUseText, message: `Invalid space-use library "${rawLibText}".` });
      continue;
    }

    const use: RoomProgramUse = { libraryId: rawLibText, useId: rawUseText };
    if (use.libraryId === catalog.libraryId && !builtinIds.has(use.useId)) {
      briefRows.push({
        row: r.row,
        status: "unknown_use",
        rawUse: rawUseText,
        message: `Unknown space use "${rawUseText}" in library "${use.libraryId}". Use an ID from building.spaceUses(ctx), or pass a custom library.`,
      });
      continue;
    }

    const key = useKey(use);
    if (seenUses.has(key)) {
      briefRows.push({ row: r.row, status: "duplicate_use", use, rawUse: rawUseText, message: `Space use "${use.useId}" appears more than once in library "${use.libraryId}".` });
      continue;
    }

    let requiredCount: number | undefined;
    if (countCol && !isBlank(rawCountVal)) {
      if (typeof rawCountVal === "number") {
        if (!Number.isSafeInteger(rawCountVal) || rawCountVal < 0) {
          briefRows.push({ row: r.row, status: "invalid_count", use, rawUse: rawUseText, message: `Required count "${rawCountVal}" must be a whole number, 0 or more.` });
          continue;
        }
        requiredCount = rawCountVal;
      } else {
        const txt = String(rawCountVal).trim();
        if (!PLAIN_INT_RE.test(txt)) {
          briefRows.push({ row: r.row, status: "invalid_count", use, rawUse: rawUseText, message: `Required count "${txt}" must be a whole number, 0 or more.` });
          continue;
        }
        const n = Number(txt);
        if (!Number.isSafeInteger(n) || n < 0) {
          briefRows.push({ row: r.row, status: "invalid_count", use, rawUse: rawUseText, message: `Required count "${txt}" must be a whole number, 0 or more.` });
          continue;
        }
        requiredCount = n;
      }
    }

    let targetAreaPerSpace: Measure | undefined;
    if (areaCol && !isBlank(rawAreaVal)) {
      if (typeof rawAreaVal === "number") {
        if (!Number.isFinite(rawAreaVal) || rawAreaVal <= 0) {
          briefRows.push({ row: r.row, status: "invalid_area", use, rawUse: rawUseText, message: `Target area "${rawAreaVal}" must be a positive area.` });
          continue;
        }
        if (areaColIsScheduleSI) {
          targetAreaPerSpace = area(rawAreaVal);
        } else if (defaultAreaUnit) {
          targetAreaPerSpace = area(toSI(rawAreaVal, defaultAreaUnit));
        } else {
          briefRows.push({
            row: r.row,
            status: "missing_area_unit",
            use,
            rawUse: rawUseText,
            message: `Bare area "${rawAreaVal}" has no unit. Write a unit in the cell (such as "18 m2" or "200 ft2"), put the unit in the column heading, or pass areaUnit.`,
          });
          continue;
        }
      } else {
        const txt = String(rawAreaVal).trim();
        if (txt === SCHEDULE_VARIES_TEXT) {
          briefRows.push({ row: r.row, status: "invalid_area", use, rawUse: rawUseText, message: "Target area varies across grouped rows." });
          continue;
        }
        try {
          const bare = isBareMeasure(txt, "area");
          const parsed = parseMeasure(bare ? txt + " m2" : txt, "area");
          if (!Number.isFinite(parsed.value) || parsed.value <= 0) {
            briefRows.push({ row: r.row, status: "invalid_area", use, rawUse: rawUseText, message: `Target area "${txt}" must be a positive area.` });
            continue;
          }
          if (bare && !defaultAreaUnit) {
            briefRows.push({
              row: r.row,
              status: "missing_area_unit",
              use,
              rawUse: rawUseText,
              message: `Bare area "${txt}" has no unit. Write a unit in the cell (such as "18 m2" or "200 ft2"), put the unit in the column heading, or pass areaUnit.`,
            });
            continue;
          }
          targetAreaPerSpace = area(bare && defaultAreaUnit ? toSI(parsed.value, defaultAreaUnit) : parsed.value);
        } catch (err) {
          const detail = err instanceof UnitError ? err.message : `not a valid area (such as "18 m2" or "200 ft2")`;
          briefRows.push({ row: r.row, status: "invalid_area", use, rawUse: rawUseText, message: `Target area "${txt}": ${detail}` });
          continue;
        }
      }
    }

    if (targets.length >= MAX_TARGETS) {
      briefRows.push({ row: r.row, status: "too_many_targets", use, rawUse: rawUseText, message: `At most ${MAX_TARGETS} target space uses fit in one brief comparison.` });
      continue;
    }

    seenUses.add(key);
    targets.push({
      use,
      ...(requiredCount !== undefined ? { requiredCount } : {}),
      ...(targetAreaPerSpace !== undefined ? { targetAreaPerSpace } : {}),
    });
    briefRows.push({ row: r.row, status: "ok", use });
  }

  return { targets, briefRows };
}

interface CompareMeta {
  readonly briefSource?: RoomProgramBriefSource;
  readonly briefRows?: readonly RoomProgramBriefRow[];
}

/** The brief's targets are this read's input, not a second store of requirements in the model. */
export function compareRoomProgram(
  spec: Pick<RoomProgramSpec, "name" | "targets" | "actualSpaceIds">,
  find: (id: string) => BimElement | undefined,
  meta?: CompareMeta,
): RoomProgramComparison {
  const name = requireText(spec?.name, "the program name", 120);
  const targets = spec.targets;
  const hasBriefMeta = meta?.briefRows !== undefined;
  const hasBriefErrors = meta?.briefRows?.some((r) => r.status !== "ok") ?? false;
  if (!isReadonlyArray(targets) || (!hasBriefMeta && targets.length < 1) || targets.length > MAX_TARGETS) {
    throw new ScriptRunError(`building.roomProgramComparison: give 1 to ${MAX_TARGETS} use targets at a time.`);
  }
  if (!Array.isArray(spec.actualSpaceIds) || spec.actualSpaceIds.length > MAX_SPACES) {
    throw new ScriptRunError(`building.roomProgramComparison: give up to ${MAX_SPACES} space IDs to compare.`);
  }
  const byUse = new Map<string, ProgramRowDraft>();
  for (const target of targets) {
    const use = {
      libraryId: requireText(target?.use?.libraryId, "a target's space-use library ID", 200),
      useId: requireText(target?.use?.useId, "a target's space-use ID", 200),
    };
    const requiredCount = target.requiredCount ?? null;
    if (requiredCount !== null && (!Number.isSafeInteger(requiredCount) || requiredCount < 0)) {
      throw new ScriptRunError(`building.roomProgramComparison: ${use.useId}: the required count needs to be a whole number, 0 or more.`);
    }
    const targetArea = target.targetAreaPerSpace ?? null;
    if (targetArea !== null && (targetArea.kind !== "area" || !Number.isFinite(targetArea.value) || targetArea.value <= 0)) {
      throw new ScriptRunError(`building.roomProgramComparison: ${use.useId}: give a positive area per space, such as units.of("area", 18, "m2").`);
    }
    const key = useKey(use);
    if (byUse.has(key)) throw new ScriptRunError(`building.roomProgramComparison: ${use.useId} appears twice for library ${use.libraryId}. Give one target for each use.`);
    byUse.set(key, { use, requiredCount, targetArea: targetArea ? area(targetArea.value) : null, measured: 0, observedM2: 0, unchecked: 0 });
  }

  const ids = [...new Set(spec.actualSpaceIds.map((id) => requireText(id, "a space ID", 200)))];
  const evidence: RoomProgramSpaceEvidence[] = [];
  let unclassifiedCount = 0, outsideProgramCount = 0;
  for (const spaceId of ids) {
    const actual = find(spaceId);
    if (actual?.kind !== "space" || !actual.use?.libraryId || !actual.use.useId) {
      unclassifiedCount++;
      evidence.push({ spaceId, status: "not_checked", reason: !actual ? "unread" : actual.kind !== "space" ? "not_a_space" : "no_use" });
      continue;
    }
    const use = { libraryId: actual.use.libraryId, useId: actual.use.useId };
    const row = byUse.get(useKey(use));
    if (!row) {
      outsideProgramCount++;
      evidence.push({ spaceId, status: "outside_program", use });
      continue;
    }
    const why = unmeasurable(actual);
    // The schedule's area helper reads this space's own outline. A space with an open or aggregate
    // boundary is refused above, so a stale outline or a sum of rooms is never counted.
    const m2 = why === null ? spaceAreaM2(EMPTY, actual) : null;
    if (why !== null || m2 === null || !Number.isFinite(m2) || m2 <= 0) {
      row.unchecked++;
      evidence.push({ spaceId, status: "not_checked", use, reason: why ?? "invalid_outline" });
      continue;
    }
    row.measured++;
    row.observedM2 += m2;
    evidence.push({ spaceId, status: "measured", use, planArea: area(m2), differenceFromTarget: row.targetArea ? area(m2 - row.targetArea.value) : null });
  }
  const rows = [...byUse.values()].map((row): RoomProgramRow => {
    const actualCount = ids.length > 0 && unclassifiedCount === 0 && row.unchecked === 0 ? row.measured : null;
    return {
      use: row.use, requiredCount: row.requiredCount, targetAreaPerSpace: row.targetArea,
      measuredCount: row.measured, measuredPlanArea: row.measured > 0 && Number.isFinite(row.observedM2) ? area(row.observedM2) : null,
      actualCount, countDifference: actualCount !== null && row.requiredCount !== null ? actualCount - row.requiredCount : null,
      uncheckedForUse: row.unchecked,
    };
  });
  const status = hasBriefErrors || rows.length === 0 || rows.some((r) => r.actualCount === null || r.requiredCount === null || r.targetAreaPerSpace === null)
    ? "partial"
    : "compared";
  const summary = {
    name,
    scope: "supplied_spaces_only",
    status,
    suppliedCount: ids.length,
    unclassifiedCount,
    outsideProgramCount,
    rows,
    ...(meta?.briefSource ? { briefSource: meta.briefSource } : {}),
    ...(meta?.briefRows ? { briefRows: meta.briefRows } : {}),
  } as const;
  const spaces: RoomProgramSpaceEvidence[] = [];
  let bytes = jsonBytes({ ...summary, spaces, omittedSpaceDetails: evidence.length });
  if (bytes > DETAIL_BUDGET) throw new ScriptRunError("building.roomProgramComparison: this program is too large for one script report. Compare fewer uses at a time.");
  for (const entry of [...evidence.filter((e) => e.status === "not_checked"), ...evidence.filter((e) => e.status !== "not_checked")]) {
    if (spaces.length >= MAX_DETAILS) break;
    const rowBytes = jsonBytes(entry) + (spaces.length ? 1 : 0);
    if (bytes + rowBytes > DETAIL_BUDGET) continue;
    spaces.push(entry);
    bytes += rowBytes;
  }
  return { ...summary, spaces, omittedSpaceDetails: evidence.length - spaces.length };
}

const PROGRAM_OPTIONS = knownOptionKeys<RoomProgramSpec>({ name: true, targets: true, table: true, schedule: true, actualSpaceIds: true });
const TARGET_OPTIONS = knownOptionKeys<RoomProgramTarget>({ use: true, requiredCount: true, targetAreaPerSpace: true });
const TABLE_OPTIONS = knownOptionKeys<RoomProgramTableSpec>({ text: true, defaultLibraryId: true, areaUnit: true, columns: true });
const SCHEDULE_OPTIONS = knownOptionKeys<RoomProgramScheduleSpec>({ view: true, defaultLibraryId: true, areaUnit: true, columns: true });
const COLUMN_OPTIONS = knownOptionKeys<RoomProgramBriefColumns>({ use: true, library: true, count: true, area: true });

/** Read only. Compares the supplied spaces with a brief's counts and areas per space use, from literals, a pasted table, or a model schedule. */
export function roomProgramComparison(ctx: ScriptContext, spec: RoomProgramSpec): RoomProgramComparison {
  assertKnownOptions(spec, PROGRAM_OPTIONS, "roomProgramComparison");
  const sources = [spec?.targets !== undefined, spec?.table !== undefined, spec?.schedule !== undefined].filter(Boolean).length;
  if (sources !== 1) {
    throw new ScriptRunError("building.roomProgramComparison: give exactly one of `targets`, `table`, or `schedule`.");
  }

  if (spec.targets !== undefined) {
    if (Array.isArray(spec.targets)) for (const t of spec.targets) assertKnownOptions(t, TARGET_OPTIONS, "roomProgramComparison.targets");
    return compareRoomProgram(
      { name: spec.name as string, targets: spec.targets, actualSpaceIds: spec.actualSpaceIds },
      (id) => ctx.model.find(id),
    );
  }

  if (spec.table !== undefined) {
    const tableSpec: RoomProgramTableSpec = typeof spec.table === "string" ? { text: spec.table } : spec.table;
    if (!tableSpec || typeof tableSpec !== "object" || Array.isArray(tableSpec)) {
      throw new ScriptRunError("building.roomProgramComparison: table must be CSV/TSV/Markdown text or { text, defaultLibraryId?, areaUnit?, columns? }.");
    }
    assertKnownOptions(tableSpec, TABLE_OPTIONS, "roomProgramComparison.table");
    if (tableSpec.columns !== undefined) assertKnownOptions(tableSpec.columns, COLUMN_OPTIONS, "roomProgramComparison.table.columns");
    const parsed = parseBriefTableText(tableSpec.text);
    const { targets, briefRows } = parseBriefRows(parsed.columns, parsed.rows, tableSpec);
    return compareRoomProgram(
      { name: spec.name as string, targets, actualSpaceIds: spec.actualSpaceIds },
      (id) => ctx.model.find(id),
      { briefSource: { kind: "table", format: parsed.format }, briefRows },
    );
  }

  const rawSchedule = spec.schedule;
  if (rawSchedule === undefined) throw new ScriptRunError("building.roomProgramComparison: give exactly one of `targets`, `table`, or `schedule`.");
  const schedSpec: RoomProgramScheduleSpec = typeof rawSchedule === "string" ? { view: rawSchedule } : rawSchedule;
  if (!schedSpec || typeof schedSpec !== "object" || Array.isArray(schedSpec)) {
    throw new ScriptRunError("building.roomProgramComparison: schedule must be a schedule view ID or name, or { view, defaultLibraryId?, areaUnit?, columns? }.");
  }
  assertKnownOptions(schedSpec, SCHEDULE_OPTIONS, "roomProgramComparison.schedule");
  if (schedSpec.columns !== undefined) assertKnownOptions(schedSpec.columns, COLUMN_OPTIONS, "roomProgramComparison.schedule.columns");
  const viewRef = requireText(schedSpec.view, "schedule view", 200);
  const table = readScheduleTable(ctx, viewRef, "building.roomProgramComparison");
  const rawCols: RawBriefColumn[] = table.columns.map((c, index) => ({
    index,
    id: c.id,
    heading: c.heading,
    ...(c.quantityKind ? { quantityKind: c.quantityKind } : {}),
    ...(c.unit ? { scheduleUnit: c.unit } : {}),
  }));
  const rawRows: RawBriefRow[] = table.rows.map((r, i) => ({
    row: i + 1,
    values: table.columns.map((c) => r.cells[c.id]),
  }));
  const { targets, briefRows } = parseBriefRows(rawCols, rawRows, schedSpec);
  return compareRoomProgram(
    { name: spec.name ?? table.viewName, targets, actualSpaceIds: spec.actualSpaceIds },
    (id) => ctx.model.find(id),
    { briefSource: { kind: "schedule", viewId: table.viewId, viewName: table.viewName }, briefRows },
  );
}
