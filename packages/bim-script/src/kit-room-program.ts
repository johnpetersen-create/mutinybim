// SPDX-License-Identifier: Apache-2.0
import {
  asElementId, extractSpaceAnalyticalBoundaries, isUnfilledOpening, outlineProblem, spaceAreaM2,
  sharedSpaceBoundaries, type BimElement, type ModelState, type SpaceAnalyticalBoundaries,
} from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { jsonBytes, MAX_SCRIPT_REPORT_BYTES } from "./output";
import { sliceHoldsAll } from "./slice";
import { onWorking, sliceOf } from "./working";

/**
 * `building.spaceAdjacency` and `building.roomProgramComparison` (#2319): read a set of rooms against a
 * brief. Both are read-only. Adjacency reuses the analytical space boundaries (`spaceBoundaries`), so it
 * adds no geometry of its own; the program read measures each space's own outline as schedules do.
 */

export type SpaceAdjacencyRelation = "required" | "preferred" | "prohibited";

/** One named pair of spaces and how they should relate. */
export interface SpaceAdjacencyPair { readonly a: string; readonly b: string; readonly relation: SpaceAdjacencyRelation }

/** A door, or an empty opening from the floor up, in the wall the two spaces share. */
export interface SpaceAdjacencyAccess { readonly elementId: string; readonly openingType: string; readonly width: Measure }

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
  /** A direct modeled connection: a door or open opening in a shared wall, or a room separator. Not a passability or egress finding. */
  readonly connected: boolean;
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
const PAIR_OPTIONS = knownOptionKeys<SpaceAdjacencyPair>({ a: true, b: true, relation: true });
const ADJACENCY_RELATIONS: readonly string[] = ["required", "preferred", "prohibited"];
/** Everything the boundaries read: rooms, the walls and lines between them, what is in the walls, and what closes them above and below. */
const ADJACENCY_KINDS = ["level", "space", "wall", "opening", "space_separator", "ceiling", "slab", "roof"] as const;
/** An empty opening is a way through only when it starts at the floor and is tall enough to walk through. */
const WALK_THROUGH_MAX_SILL_MM = 25;
const WALK_THROUGH_MIN_HEIGHT_MM = 1_800;

function adjacencyOf(pair: SpaceAdjacencyPair, a: SpaceAnalyticalBoundaries, b: SpaceAnalyticalBoundaries, model: ModelState): SpaceAdjacencyResult {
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
  const boundary: SpaceAdjacencyResult["boundary"] = separator ? "separator" : walls.length ? "wall" : "none";
  const connected = separator || doors.length > 0;
  const sharedWallArea = measure("area", walls.reduce((sum, f) => sum + f.areaM2, 0), "m2");
  const names = `${pair.a} and ${pair.b}`;
  let outcome: SpaceAdjacencyResult["outcome"];
  let blocker: string | undefined;
  if (pair.relation === "prohibited") {
    outcome = connected ? "violated" : "met";
    if (connected) {
      const through = doors.length ? doors.map((o) => `${o.openingType} ${o.elementId}`).join(", ") : "a room separator";
      blocker = `${names} connect through ${through}. Remove the connection, or move one of them.`;
    }
  } else {
    outcome = connected ? "met" : "not_met";
    if (!connected) {
      blocker = boundary === "wall"
        ? `${names} share wall ${wallIds.join(", ") || "(unnamed)"}, but no door or opening crosses it. Add a door or opening in that wall.`
        : `${names} do not share a wall or room separator on plan. Move them next to each other.`;
    }
  }
  return {
    a: pair.a, b: pair.b, relation: pair.relation, boundary, wallIds, sharedWallArea, access: doors,
    otherOpenings: [...other].sort(), connected, outcome, ...(blocker ? { blocker } : {}),
  };
}

/**
 * Read only. For named pairs of spaces, what lies between them on plan and whether a door or open opening
 * crosses it. Checks each pair as required, preferred or prohibited and names what blocks it.
 */
export function spaceAdjacency(ctx: ScriptContext, pairs: readonly SpaceAdjacencyPair[]): SpaceAdjacencyReport {
  const fail = (why: string): never => { throw new ScriptRunError(`building.spaceAdjacency: ${why}`); };
  if (!Array.isArray(pairs) || pairs.length === 0 || pairs.length > MAX_ADJACENCY_PAIRS) fail(`give 1 to ${MAX_ADJACENCY_PAIRS} pairs of { a, b, relation }.`);
  for (const p of pairs) {
    if (typeof p?.a !== "string" || typeof p.b !== "string" || !p.a || !p.b) fail("each pair needs the space IDs `a` and `b`.");
    assertKnownOptions(p, PAIR_OPTIONS, "spaceAdjacency.pairs");
    if (p.a === p.b) fail(`${p.a} is paired with itself. Name two different spaces.`);
    if (!ADJACENCY_RELATIONS.includes(p.relation)) fail(`the relation for ${p.a} and ${p.b} must be "required", "preferred" or "prohibited".`);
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
    const missing: string[] = [];
    for (const id of [...new Set(pairs.flatMap((p) => [p.a, p.b]))].sort()) {
      const space = model.elements[id];
      const b = space?.kind === "space" && unmeasurable(space) === null
        ? extractSpaceAnalyticalBoundaries(model, asElementId(id)) : null;
      if (b) bounds.set(id, b);
      else missing.push(id);
    }
    if (missing.length) return { status: "not_checked", reason: `No space with a closed plan outline for ${missing.join(", ")}. Check the IDs and that each space is closed.`, missing };
    const results = pairs.map((p) => {
      const a = bounds.get(p.a), b = bounds.get(p.b);
      if (!a || !b) throw new ScriptRunError(`building.spaceAdjacency: no boundaries for ${p.a} or ${p.b}.`);
      return adjacencyOf(p, a, b, model);
    });
    const count = (relation: SpaceAdjacencyRelation, outcome: SpaceAdjacencyResult["outcome"]) =>
      results.filter((r) => r.relation === relation && r.outcome === outcome).length;
    return { status: "checked", pairs: results, requiredNotMet: count("required", "not_met"), preferredNotMet: count("preferred", "not_met"), prohibitedViolated: count("prohibited", "violated") };
  });
}

/** A space use, by library and id, as a space stores it. */
export interface RoomProgramUse { readonly libraryId: string; readonly useId: string }

export interface RoomProgramTarget {
  readonly use: RoomProgramUse;
  readonly requiredCount?: number;
  readonly targetAreaPerSpace?: Measure;
}

export interface RoomProgramSpec {
  /** The brief's name, such as "Clinic brief rev C". */
  readonly name: string;
  readonly targets: readonly RoomProgramTarget[];
  /** The spaces to compare. Only these are counted, not the rest of the model. */
  readonly actualSpaceIds: readonly string[];
}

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
}

const MAX_TARGETS = 16;
const MAX_SPACES = 64;
const MAX_DETAILS = 30;
const DETAIL_BUDGET = MAX_SCRIPT_REPORT_BYTES - 1_024;
const EMPTY: Readonly<Record<string, BimElement>> = {};
const useKey = ({ libraryId, useId }: RoomProgramUse): string => JSON.stringify([libraryId, useId]);
const area = (m2: number): Measure => measure("area", m2, "m2");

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

/** The brief's targets are this read's input, not a second store of requirements in the model. */
export function compareRoomProgram(spec: RoomProgramSpec, find: (id: string) => BimElement | undefined): RoomProgramComparison {
  const name = requireText(spec?.name, "the program name", 120);
  const targets: readonly RoomProgramTarget[] = spec.targets;
  if (!Array.isArray(spec.targets) || spec.targets.length < 1 || spec.targets.length > MAX_TARGETS) {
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
  const status = rows.some((r) => r.actualCount === null || r.requiredCount === null || r.targetAreaPerSpace === null) ? "partial" : "compared";
  const summary = { name, scope: "supplied_spaces_only", status, suppliedCount: ids.length, unclassifiedCount, outsideProgramCount, rows } as const;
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

const PROGRAM_OPTIONS = knownOptionKeys<RoomProgramSpec>({ name: true, targets: true, actualSpaceIds: true });
const TARGET_OPTIONS = knownOptionKeys<RoomProgramTarget>({ use: true, requiredCount: true, targetAreaPerSpace: true });

/** Read only. Compares the supplied spaces with a brief's counts and areas per space use. */
export function roomProgramComparison(ctx: ScriptContext, spec: RoomProgramSpec): RoomProgramComparison {
  assertKnownOptions(spec, PROGRAM_OPTIONS, "roomProgramComparison");
  if (Array.isArray(spec?.targets)) for (const t of spec.targets) assertKnownOptions(t, TARGET_OPTIONS, "roomProgramComparison.targets");
  return compareRoomProgram(spec, (id) => ctx.model.find(id));
}
