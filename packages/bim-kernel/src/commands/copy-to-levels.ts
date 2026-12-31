// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { withInstallRecord } from "../construction/install-status";
import { withCommissioningResults } from "../commissioning/results";
import { finish, guard, refuse, type ExecuteResult, type IntentPredicate } from "../command-core";
import { CEILINGS_NOT_YET, ceilingsWritable } from "../ceilings/feature";
import type { Ceiling } from "../ceilings/types";
import { lengthText, unitSystemOf, type UnitSystem } from "../display-units";
import { elementPlacementOf, knownOpenValue } from "../elements/read";
import { packParameterByKey } from "../fields/pack-parameters";
import { pathPieces } from "../placement/geometric-math";
import { peerReads } from "../elements/feature";
import { TrackedReader, type KernelErrorCode } from "../model";
import { integrityPortsOf, jointIntegrityIssues, openPortIndex } from "../connections/integrity";
import { dist3, dot3, withLink } from "../routing/geometry";
import { JOIN_PARTS_FEATURE } from "../routing/join-parts";
import { leavesStorey, levelsByHeight, portInfoIn } from "../routing/levels-across";
import type { PortRef, RunFitting, RunSegment } from "../routing/types";
import { linkProblem } from "../routing/validate";
import { unlinkedCopyValues } from "../part-commands";
import { DEFAULT_GROUP_ID, organizationOf } from "../organization/model";
import { carryRevision } from "../revision-carry";
import { draftElements, elementsOfKind } from "../store";
import { MARK_MAX_LENGTH, asElementId, type BimElement, type ElementId, type Level, type ModelState, type PartInstance } from "../types";
import type { LinePlacement } from "../placement/geometric";
import { ELEMENT_ID_MAX_LENGTH } from "../ids";
import { OPENING_SILL_KEY, openingSillMm } from "../hosting/rows";
import { hostedIds } from "../qto/hosted";
import type { Opening, Wall } from "../types";
import { documentIndex } from "./views";
import { lineJoinsOf, lineMeetingsOf } from "../joins/solve";
import type { WallFaceSide } from "../spatial";
import type { EndCleanup } from "../joins/contract";

/**
 * Copy to levels (#1275): copy placed parts, run segments, fittings (taps
 * hosted on copied trunks included) and ceilings or soffits from one level to
 * one or more others, the way a typical floor is repeated up a building.
 *
 * - Heights stay level-relative: a part's `offsetMm`, a run's `z` and a
 *   ceiling's `heightMm` are already measured from their own level's floor, so
 *   a copy keeps them and takes the target level.
 * - Links inside the copied set are rewired to the copies. A link that leaves
 *   the set is dropped on the copy and reported as an open end, unless it is
 *   rejoined (#1372): a target's `linkTo` names the element on that level
 *   that takes it (the source's equipment 1B-AH → that floor's 2B-AH, same-named
 *   connector), or `rejoin: "coincident"` joins it to the one compatible part
 *   connector at the same place on that level. A `linkTo` join that isn't
 *   coincident, facing the same way or compatible is refused in words; a
 *   coincident search that finds none or several leaves the end open and says
 *   why. Run compatibility uses routing validation (`linkProblem`); direct
 *   part connections also require matching joint profiles and services.
 * - New ids are deterministic: the caller's `idMap`, or the source id with its
 *   level token replaced (`sa-1b-main` → `sa-2b-main`).
 * - Walls and the doors and windows chosen in them (#2325): a straight wall of
 *   one height keeps its plan line, type and height above its own level; each
 *   chosen opening keeps its station along the wall and its sill. What stays
 *   behind (openings not chosen, parts mounted on the wall, drawing tags,
 *   groups, walls joined to a copied wall that aren't copied) is listed in
 *   `leftBehind`. Several walls copy together: the corners and tees among
 *   them join again on each target, end attachments inside the set point at
 *   the copies, and `wallEnds` reports each copied end's joins there (#2325).
 *   A part mounted on a copied wall (on a finish face or on its line) and
 *   chosen with it is mounted on the wall's copy, at the same station, face
 *   and height; `mountedParts` lists them (#2325).
 * - Refused, in words: an id that already exists, a target that is the source
 *   level, a kind it can't copy, a tap whose host isn't copied, and a run piece
 *   that leaves its storey on the source or a target level (a riser is one
 *   object through the floors; copying it would stack duplicates). For walls:
 *   a wall that isn't straight or has a sloped or attached top or base, a wall
 *   or opening with a phase or construction stage, a linked copy, an opening
 *   whose wall isn't copied, and a wall already on the same line on a target.
 *
 * Every rule lives here, once: the script kit plans with `planCopyToLevels`
 * and applies the same command, so a preview and an apply can't disagree.
 */

const id = z.string().trim().min(1).max(ELEMENT_ID_MAX_LENGTH);
/** A level token as it appears in ids and marks (`1b`, `L1`, `01`). */
const token = z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9]+$/, "a level token of letters and digits (1b, L2, 03)");

export const COPY_TO_LEVELS_MAX_IDS = 5000;
export const COPY_TO_LEVELS_MAX_TARGETS = 100;

export const copyToLevelsSchema = z
  .object({
    type: z.literal("copy_to_levels"),
    /** Parts, run segments, run fittings, ceilings, walls and the doors and windows in them, all on one level. */
    ids: z.array(id).min(1).max(COPY_TO_LEVELS_MAX_IDS),
    targets: z
      .array(
        z
          .object({
            levelId: id,
            /** This level's token; with `fromToken`, a copy's id is the source id with the token replaced. */
            token: token.optional(),
            /** New ids by source id; wins over the token. */
            idMap: z.record(id, id).optional(),
            /** Outside links to rejoin on this level: the element the source links to → the element on this level whose same-named connector takes the copy's port (#1372). */
            linkTo: z.record(id, id).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(COPY_TO_LEVELS_MAX_TARGETS),
    /** The source level's token in ids and marks (`1b`). */
    fromToken: token.optional(),
    /** `clear` (default): copies start without a mark. `renumber`: the level token in the mark is replaced too (`1B-S1-1` → `2B-S1-1`). */
    marks: z.enum(["clear", "renumber"]).optional(),
    /** `coincident`: join each open copied port to the one compatible, unjoined part connector at the same place on its target level (#1372). */
    rejoin: z.enum(["coincident"]).optional(),
  })
  .strict();

export type CopyToLevels = z.infer<typeof copyToLevelsSchema>;
export const copyToLevelsCommandSchemas = [copyToLevelsSchema] as const;

export function isCopyToLevelsCommand(command: { readonly type: string }): command is CopyToLevels {
  return command.type === "copy_to_levels";
}

/** A link the source had to something outside the copied set; the copy's port is left open. */
export interface CopyOpenEnd {
  readonly copyId: string;
  readonly port: string;
  readonly sourceId: string;
  readonly wasLinkedTo: PortRef;
  /** Why `rejoin: "coincident"` left it open: what sits there and doesn't fit, or several that do. */
  readonly note?: string;
}

/** An outside link rejoined on a target level: the copy's port now meets `to`, which links back. */
export interface CopyRejoined {
  readonly copyId: string;
  readonly port: string;
  readonly sourceId: string;
  readonly wasLinkedTo: PortRef;
  readonly to: PortRef;
  /** `linkTo`: named by the target's map. `coincident`: found at the same place. */
  readonly by: "linkTo" | "coincident";
}

/** A reference a copy drops because it names something on the source level. */
export interface CopyDetached {
  readonly copyId: string;
  readonly field: "host" | "planeId" | "spaceId" | "supportedRunId" | "castInId" | "straightSlider" | "savedOperations" | "endAttachment";
  readonly was: string;
}

/** Something tied to a copied wall or opening that the copy doesn't take, and why (#2325). */
export interface CopyLeftBehind {
  readonly id: string;
  readonly kind: "unselected_opening" | "wall_mounted_part" | "drawing_tag" | "group" | "joined_wall";
  /** The copied wall or opening it belongs to. */
  readonly sourceId: string;
  readonly reason: string;
}

/** A door or window copied with its wall: the station along the wall and the sill it keeps, mm. */
export interface CopiedOpening {
  readonly sourceId: string;
  readonly copyId: string;
  readonly hostId: string;
  readonly openingType: string;
  readonly stationMm: number;
  readonly sillMm: number;
}

/**
 * A part mounted on a copied wall that goes with it (#2325): chosen with the
 * wall, its copy is mounted on the wall's copy at the same station, face and
 * height above its level.
 */
export interface CopiedMountedPart {
  readonly sourceId: string;
  readonly copyId: string;
  /** The copied wall it is mounted on. */
  readonly hostId: string;
  /** `wall_face`: flush on one finish face. `element`: standing on the wall's line. */
  readonly mount: "wall_face" | "element";
  readonly stationMm: number;
  /** The face it is on, for a `wall_face` mount: 1 the left face, -1 the right, or `"start"` / `"end"`. */
  readonly side?: WallFaceSide;
  /** Its height above its own level, mm. */
  readonly offsetMm: number;
}

/**
 * One end of a copied wall on a target level (#2325): how it is joined there,
 * as the join solve derives it from the copies' plan lines, against how the
 * source's end was joined on its own level.
 */
export interface CopiedWallEnd {
  readonly copyId: string;
  readonly sourceId: string;
  readonly end: "start" | "end";
  /** How the copy's end is cleaned up on this level. */
  readonly style: EndCleanup["style"];
  /** How the source's end is cleaned up on its own level. */
  readonly sourceStyle: EndCleanup["style"];
  /** Copies the end meets on this level in place of the source's partners at that end (their copy ids). */
  readonly rewired: readonly string[];
  /** The source's partners at that end that weren't copied: the copy's end doesn't meet them. */
  readonly lost: readonly string[];
  /** Walls already on this level that the copy's end now meets. */
  readonly met: readonly string[];
}

export interface LevelCopy {
  readonly levelId: string;
  readonly levelName: string;
  /** New id by source id, in the order the ids were given. */
  readonly ids: Readonly<Record<string, string>>;
  /** Outside links still open on this level. */
  readonly openEnds: readonly CopyOpenEnd[];
  /** Outside links joined to an element already on this level. */
  readonly rejoined: readonly CopyRejoined[];
  readonly detached: readonly CopyDetached[];
  /** Doors and windows copied with their walls on this level. */
  readonly openings: readonly CopiedOpening[];
  /** Parts mounted on a copied wall, chosen with it: each copy is mounted on the wall's copy (#2325). */
  readonly mountedParts: readonly CopiedMountedPart[];
  /** The ends of the copied walls that meet anything, here or at the source: joins inside the copied set rewired to the copies, the ones lost and the ones newly met. */
  readonly wallEnds: readonly CopiedWallEnd[];
}

export interface CopyToLevelsPlan {
  readonly sourceLevelId: string;
  readonly sourceLevelName: string;
  readonly copies: readonly LevelCopy[];
  /** What the copied walls and openings leave behind on every target, the same for each. */
  readonly leftBehind: readonly CopyLeftBehind[];
  /** Every new record, ready to store (version 0, no authored revisions). */
  readonly records: readonly BimElement[];
  /** Elements already on the target levels whose connectors now take a copied port (the rejoined ones), as they will be stored. */
  readonly joined: readonly BimElement[];
}

type Copyable = PartInstance | RunSegment | RunFitting | Ceiling | Wall | Opening;

const TOKEN_EDGE = "[^A-Za-z0-9]";

/**
 * `text` with the level token `from` replaced by `to`, where `from` stands on
 * its own between separators (so `1b` matches in `sa-1b-main` and not in
 * `sa-11b`). The replacement takes the match's case (`1B` → `2B`, `1b` → `2b`).
 * Null when `from` isn't in `text`.
 */
export function replaceLevelToken(text: string, from: string, to: string): string | null {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|${TOKEN_EDGE})(${escaped})(?=$|${TOKEN_EDGE})`, "gi");
  let hit = false;
  const out = text.replace(re, (_m, edge: string, found: string) => {
    hit = true;
    const upper = found === found.toUpperCase() && found !== found.toLowerCase();
    const lower = found === found.toLowerCase() && found !== found.toUpperCase();
    return edge + (upper ? to.toUpperCase() : lower ? to.toLowerCase() : to);
  });
  return hit ? out : null;
}

function labelOf(el: BimElement): string {
  if (el.kind === "part" && el.mark) return `${el.mark} (${el.id})`;
  if (el.kind === "opening") return `${el.openingType.replace(/_/g, " ")} ${el.mark ? `${el.mark} (${el.id})` : el.id}`;
  if (el.kind === "wall") return `wall ${el.id}`;
  if (el.kind === "run_fitting") return `${el.label || el.fittingType} ${el.id}`;
  return el.id;
}

function copyable(el: BimElement): Copyable {
  switch (el.kind) {
    case "part":
      if (el.planned) refuse("invalid_value", `${labelOf(el)} isn't placed yet; place it before copying it to other levels`, [el.id]);
      return el;
    case "run_segment":
    case "run_fitting":
      return el;
    case "ceiling":
      return el;
    case "wall":
    case "opening":
      notStaged(el);
      if (el.kind === "wall") straightWall(el);
      else if (!knownOpenValue(el)) refuse("wrong_kind", `${labelOf(el)} isn't a supported opening for copy to levels; choose only doors and windows in the copied walls`, [el.id]);
      return el;
    default:
      return refuse("wrong_kind", `${el.id} is a ${el.kind}; copy to levels takes placed parts, run segments, run fittings, ceilings or soffits, walls and the doors and windows in them`, [el.id]);
  }
}

/** A wall or opening that belongs to a phase, a construction stage or a linked model stays where it is (#2325). */
function notStaged(el: Wall | Opening): void {
  if (el.phaseCreated !== undefined || el.phaseDemolished !== undefined) refuse("invalid_value", `${labelOf(el)} has a phase; a typical floor repeats new work only. Clear its phase or draw it on the other level`, [el.id]);
  if (el.constructionStageId !== undefined) refuse("invalid_value", `${labelOf(el)} is in construction stage ${el.constructionStageId}; clear its stage before copying it to other levels`, [el.id]);
  if (el.provenance?.linkedCopy) refuse("invalid_value", `${labelOf(el)} is a linked copy kept in step with another model; copy the original in that model instead`, [el.id]);
}

/** Only a straight wall of one height copies: its line and height are all it needs on another level. */
function straightWall(el: Wall): LinePlacement {
  const p = el.placement;
  if (p?.kind !== "line") return refuse("unsupported_geometry", `${labelOf(el)} has no straight line saved; only a straight wall copies to other levels`, [el.id]);
  if (el.bodyProfile || p.startOffsetMm !== p.endOffsetMm || (p.rollDeg ?? 0) !== 0) refuse("unsupported_geometry", `${labelOf(el)} has a sloped or stepped base or top; only a straight wall of one height copies to other levels`, [el.id]);
  if (p.topLevelId !== undefined || p.topOffsetMm !== undefined || p.topSurface || p.baseSurface) refuse("unsupported_geometry", `${labelOf(el)} has its top or base attached to a level or surface; detach it, or draw it on the other level`, [el.id]);
  // A fixed support can be recorded only in a pack value, without a bound base.
  // A storey copy cannot infer a new support. Ordinary text is never a reference.
  const parameters = packParameterByKey();
  for (const [key, value] of Object.entries(el.values ?? {})) {
    const parameter = parameters.get(key);
    if (parameter?.copyReference && typeof value === "string" && value.trim()) {
      refuse("invalid_value", `${labelOf(el)} has a ${parameter.label} relationship (${value}); clear it before copying the wall to another level`, [el.id]);
    }
  }
  return p;
}

/** The level a copyable element is on: its own, a wall's line placement, or an opening's wall. */
export function copySourceLevelId(elements: Readonly<Record<string, BimElement>>, el: BimElement): string | null {
  if (el.kind === "wall") return el.placement && "levelId" in el.placement ? el.placement.levelId : null;
  if (el.kind === "opening") {
    const host = elements[el.hostId];
    return host?.kind === "wall" ? copySourceLevelId(elements, host) : null;
  }
  return "levelId" in el && typeof el.levelId === "string" ? el.levelId : null;
}

/** Tolerance for two wall lines being the same line, mm. */
const SAME_LINE_MM = 1;

/** Whether the straight segment lies on `wall`'s plan line and overlaps it by more than the tolerance. */
function sharesLine(wall: Wall, start: Wall["start"], end: Wall["end"]): boolean {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const len = Math.hypot(dx, dy);
  if (len <= SAME_LINE_MM) return false;
  const along = (p: { x: number; y: number }) => ((p.x - wall.start.x) * dx + (p.y - wall.start.y) * dy) / len;
  const across = (p: { x: number; y: number }) => Math.abs(((p.x - wall.start.x) * dy - (p.y - wall.start.y) * dx) / len);
  if (across(start) > SAME_LINE_MM || across(end) > SAME_LINE_MM) return false;
  const a = along(start);
  const b = along(end);
  return Math.min(len, Math.max(a, b)) - Math.max(0, Math.min(a, b)) > SAME_LINE_MM;
}

/** What the copied walls and openings leave behind (#2325): the same for every target. */
function leftBehindOf(model: ModelState, sources: readonly Copyable[], inSet: ReadonlySet<string>): CopyLeftBehind[] {
  const out: CopyLeftBehind[] = [];
  const walls = sources.filter((el): el is Wall => el.kind === "wall");
  if (walls.length === 0) return out;
  const wallIds = new Set<string>(walls.map((w) => w.id));
  for (const wall of walls) {
    for (const id of hostedIds(model.elements, wall.id)) {
      const el = model.elements[id];
      if (el?.kind === "opening" && !inSet.has(id)) out.push({ id, kind: "unselected_opening", sourceId: wall.id, reason: `${labelOf(el)} wasn't chosen; it stays in ${wall.id} only` });
    }
  }
  for (const part of elementsOfKind(model.elements, "part")) {
    const host = part.host && "elementId" in part.host ? part.host.elementId : undefined;
    if (host && wallIds.has(host) && !inSet.has(part.id)) out.push({ id: part.id, kind: "wall_mounted_part", sourceId: host, reason: `${labelOf(part)} is mounted on ${host} and wasn't chosen; list it with the wall to copy it on the wall's copy` });
  }
  // A wall that meets a copied wall and isn't copied: the copy doesn't meet it on any target.
  for (const wall of walls) {
    const meets = lineMeetingsOf(model.elements, wall.id);
    if (!meets) continue;
    const where = new Map<string, string>();
    for (const m of meets.atEnds) if (!where.has(m.otherId)) where.set(m.otherId, `${wall.id}'s ${m.end}`);
    for (const m of meets.onFace) if (!where.has(m.otherId)) where.set(m.otherId, `${wall.id}'s face`);
    for (const [otherId, at] of where) {
      if (inSet.has(otherId)) continue;
      const other = model.elements[otherId];
      out.push({ id: otherId, kind: "joined_wall", sourceId: wall.id, reason: `${other ? labelOf(other) : otherId} meets ${at} and isn't copied; add it to the copy to keep that join` });
    }
  }
  const docs = documentIndex(model);
  for (const el of sources) {
    if (el.kind !== "wall" && el.kind !== "opening") continue;
    for (const tag of docs.tagsByElement.get(el.id) ?? []) out.push({ id: tag.id, kind: "drawing_tag", sourceId: el.id, reason: `Tag ${tag.id} labels ${el.id} in a drawing; tag the copy in that level's views` });
    if (el.groupId && el.groupId !== DEFAULT_GROUP_ID) out.push({ id: el.groupId, kind: "group", sourceId: el.id, reason: `${el.id} is in group ${el.groupId}; the copy starts in General` });
  }
  return out;
}

/** A run piece whose height leaves its storey on `level`: a riser or drop between floors. */
function storyCrossing(levels: readonly Level[], level: Level, el: RunSegment | RunFitting, units: UnitSystem): string | null {
  const zs: number[] = el.kind === "run_segment" ? [el.start.z, el.end.z] : [el.position.z];
  const out = zs.find((z) => leavesStorey(levels, level, z));
  return out === undefined ? null : `${labelOf(el)} reaches ${lengthText(out, units)} above ${level.name}, outside that storey`;
}

/**
 * Plans a copy to levels without changing the model: the new records, the
 * new ids per target, open ends and detached hosts. Throws `KernelError`
 * (refuse) on anything the command would refuse.
 */
export function planCopyToLevels(model: ModelState, command: CopyToLevels, reader: TrackedReader = new TrackedReader(model)): CopyToLevelsPlan {
  const ids = command.ids.map((raw) => asElementId(raw));
  const seen = new Set<string>();
  for (const i of ids) {
    if (seen.has(i)) refuse("invalid_value", `${i} is listed twice; list each element once`, [i]);
    seen.add(i);
  }
  const sources = ids.map((i) => copyable(reader.get(i)));
  const inSet = new Set<string>(ids);
  // An opening goes with its wall; one copied without it has nothing to sit in.
  for (const el of sources) {
    if (el.kind !== "opening") continue;
    // The preview and applied report both resolve an inherited sill from the live type.
    if (el.typeId && el.values?.[OPENING_SILL_KEY] === undefined) reader.find(el.typeId);
    const host = reader.find(el.hostId);
    if (host?.kind !== "wall") refuse("wrong_kind", `${labelOf(el)} sits in ${el.hostId}, which isn't a wall; copy to levels takes doors and windows in walls`, [el.id]);
    if (!inSet.has(el.hostId)) refuse("invalid_value", `${labelOf(el)} sits in ${el.hostId}, which isn't being copied; add its wall to the copy`, [el.id, el.hostId]);
  }
  const levelIdOf = (el: Copyable): string => copySourceLevelId(model.elements, el) ?? refuse("invalid_value", `${labelOf(el)} has no level saved; copy to levels needs to know which level it is on`, [el.id]);
  const sourceLevelId = sources[0] ? levelIdOf(sources[0]) : refuse("invalid_value", "Name at least one element to copy");
  const off = sources.find((el) => levelIdOf(el) !== sourceLevelId);
  if (off) refuse("invalid_value", `${labelOf(off)} is on ${levelIdOf(off)} and ${labelOf(sources[0] as BimElement)} is on ${sourceLevelId}; copy one level's elements at a time`, [off.id]);
  const levelOfId = (lid: string, what: string): Level => {
    const el = reader.find(asElementId(lid));
    if (!el) return refuse("element_not_found", `${what} ${lid} isn't a level in this model`, [asElementId(lid)]);
    if (el.kind !== "level") return refuse("wrong_kind", `${what} ${lid} is a ${el.kind}, not a level`, [el.id]);
    return el;
  };
  const source = levelOfId(sourceLevelId, "The source level");
  const levels = levelsByHeight(model);
  const units = unitSystemOf(model);

  // Taps and other hosted fittings travel with their host; one copied without it has nothing to sit on.
  for (const el of sources) {
    if (el.kind === "run_fitting" && el.host && !inSet.has(el.host.segmentId)) {
      refuse("invalid_value", `${labelOf(el)} is hosted on ${el.host.segmentId}, which isn't being copied; add its host segment to the copy`, [el.id, el.host.segmentId]);
    }
  }
  const targetLevels = new Map<string, Level>();
  const targets = command.targets.map((t) => {
    const level = levelOfId(t.levelId, "Target level");
    if (level.id === source.id) refuse("invalid_value", `${level.name} is the level the elements are on; choose another level to copy them to`, [level.id]);
    if (targetLevels.has(level.id)) refuse("invalid_value", `${level.name} is listed twice; list each target level once`, [level.id]);
    targetLevels.set(level.id, level);
    return { t, level };
  });

  // A piece that leaves its storey is a riser or a drop between floors: one object through them, never repeated per floor.
  for (const el of sources) {
    if (el.kind !== "run_segment" && el.kind !== "run_fitting") continue;
    const here = storyCrossing(levels, source, el, units);
    if (here) refuse("invalid_value", `${here}. A riser runs through the floors once; leave it out of the copy`, [el.id]);
    for (const { level } of targets) {
      const there = storyCrossing(levels, level, el, units);
      if (there) refuse("invalid_value", `${there.replace(level.name, `${level.name} once copied`)}. Leave it out, or copy it to levels with room for it`, [el.id]);
    }
  }

  // A wall already on the same line on a target would stack two walls in one place.
  const walls = sources.filter((el): el is Wall => el.kind === "wall");
  if (walls.length > 0) {
    for (const other of elementsOfKind(model.elements, "wall")) {
      if (inSet.has(other.id)) continue;
      // Older walls name their level in the partition and have no stored placement.
      const on = other.placement
        ? copySourceLevelId(model.elements, other)
        : elementPlacementOf(model.elements, other)?.placement.levelId;
      const target = on && targetLevels.get(on);
      if (!target) continue;
      // Compare the actual straight runs once per target wall. An arc's chord is not a wall.
      const runs = other.placement?.kind === "path"
        ? pathPieces(other.placement).filter((piece) => piece.kind === "line")
        : [{ from: other.start, to: other.end }];
      const hit = walls.find((w) => runs.some(({ from, to }) => sharesLine(w, from, to)));
      if (hit) refuse("already_exists", `${labelOf(other)} is already on ${labelOf(hit)}'s line on ${target.name}; remove it or leave ${target.name} out`, [other.id, hit.id]);
    }
  }
  const leftBehind = leftBehindOf(model, sources, inSet);
  const copiedWalls = new Set<string>(walls.map((w) => w.id));
  // An absent group is stamped with the active group at commit. Keep the
  // promised General destination explicit when stamping would change it.
  const wallGroup = walls.length && organizationOf(model).activeGroupId !== DEFAULT_GROUP_ID
    ? { groupId: DEFAULT_GROUP_ID } : {};

  const allNew = new Set<string>();
  const records: BimElement[] = [];
  const rejoining = command.rejoin !== undefined || targets.some(({ t }) => t.linkTo && Object.keys(t.linkTo).length > 0);
  const join = rejoining ? rejoiner(model, reader, source, command.rejoin === "coincident") : null;
  const copies: LevelCopy[] = targets.map(({ t, level }) => {
    const map = new Map<string, string>();
    for (const src of ids) {
      const given = t.idMap?.[src];
      const derived = given ?? (command.fromToken && t.token ? replaceLevelToken(src, command.fromToken, t.token) : null);
      if (!derived) {
        const why = command.fromToken && t.token ? `"${command.fromToken}" isn't a token in it` : "no idMap entry or level tokens were given";
        refuse("invalid_value", `Can't name ${src}'s copy on ${level.name}: ${why}. Give its new id in the target's idMap`, [asElementId(src)]);
      }
      const newId = derived.trim();
      if (newId === "" || newId.length > ELEMENT_ID_MAX_LENGTH) refuse("invalid_value", `${src}'s copy on ${level.name} needs an id of 1 to ${ELEMENT_ID_MAX_LENGTH} characters`, [asElementId(src)]);
      if (reader.find(asElementId(newId)) || inSet.has(newId)) refuse("already_exists", `${newId} already exists; choose a new id for ${src}'s copy on ${level.name}`, [asElementId(newId)]);
      if (allNew.has(newId)) refuse("already_exists", `Two copies would both be ${newId}; give each copy its own id`, [asElementId(src)]);
      allNew.add(newId);
      map.set(src, newId);
    }
    const openEnds: CopyOpenEnd[] = [];
    const detached: CopyDetached[] = [];
    const openings: CopiedOpening[] = [];
    const mountedParts: CopiedMountedPart[] = [];
    const rewire = (sourceId: string, port: string, link: PortRef | undefined): PortRef | undefined => {
      if (!link) return undefined;
      const to = map.get(link.elementId);
      if (to) return { elementId: asElementId(to), port: link.port };
      openEnds.push({ copyId: map.get(sourceId) as string, port, sourceId, wasLinkedTo: link });
      return undefined;
    };
    const partition = (el: Copyable) => (el.partition ? { partition: { ...el.partition, level: el.partition.level === source.name ? level.name : el.partition.level } } : {});
    const mark = (was: string): string => {
      if (command.marks !== "renumber" || !was || !command.fromToken || !t.token) return "";
      const next = replaceLevelToken(was, command.fromToken, t.token);
      return next && next.length <= MARK_MAX_LENGTH ? next : "";
    };
    const levelStart = records.length;
    for (const original of sources) {
      // A typical floor repeats its design, never the evidence of work on another floor.
      const src = withCommissioningResults(withInstallRecord(original, null), null);
      const newId = asElementId(map.get(src.id) as string);
      const fresh = { id: newId, version: 0, authoredRev: {}, levelId: level.id, ...partition(src) };
      switch (src.kind) {
        case "part": {
          // Served by nothing and feeding nothing; the typed text that stands in for those links goes too.
          const { links, served: _s, feeds: _f, host, planeId, supportedRunId, castInId, straightSlider, savedOperations, provenance: _p, locked: _l, ...rest } = src as PartInstance & { locked?: unknown };
          const values = unlinkedCopyValues(src.values);
          const nextLinks: Record<string, PortRef> = {};
          for (const [connector, link] of Object.entries(links ?? {})) {
            const to = rewire(src.id, connector, link);
            if (to) nextLinks[connector] = to;
          }
          // A part mounted on a copied wall goes with it: same station and face, on the wall's copy (#2325).
          const wallCopy = host && (host.kind === "wall_face" || host.kind === "element") && copiedWalls.has(host.elementId) ? map.get(host.elementId) : undefined;
          const nextHost = host && wallCopy ? { host: { ...host, elementId: asElementId(wallCopy) } } : {};
          if (host && wallCopy && (host.kind === "wall_face" || host.kind === "element")) {
            mountedParts.push({ sourceId: src.id, copyId: newId, hostId: wallCopy, mount: host.kind, stationMm: host.stationMm, ...(host.kind === "wall_face" ? { side: host.side } : {}), offsetMm: src.offsetMm });
          } else if (host) detached.push({ copyId: newId, field: "host", was: ("elementId" in host && host.elementId) || ("globalId" in host && host.globalId) || host.kind });
          if (planeId) detached.push({ copyId: newId, field: "planeId", was: planeId });
          // Like copy_elements, a new part starts without a parked relationship, even when both parts are copied.
          if (straightSlider) detached.push({ copyId: newId, field: "straightSlider", was: straightSlider.parent.partId });
          if (savedOperations?.length) detached.push({ copyId: newId, field: "savedOperations", was: savedOperations.map((o) => o.id).join(",") });
          const supportedCopy = supportedRunId && map.get(supportedRunId);
          if (supportedRunId && !supportedCopy) detached.push({ copyId: newId, field: "supportedRunId", was: supportedRunId });
          const castInCopy = castInId && map.get(castInId);
          if (castInId && !castInCopy) detached.push({ copyId: newId, field: "castInId", was: castInId });
          records.push({ ...rest, ...fresh, ...nextHost, values, mark: mark(src.mark), ...(supportedCopy ? { supportedRunId: asElementId(supportedCopy) } : {}), ...(castInCopy ? { castInId: asElementId(castInCopy) } : {}), ...(Object.keys(nextLinks).length > 0 ? { links: nextLinks } : {}) } as PartInstance);
          break;
        }
        case "run_segment": {
          const start = rewire(src.id, "start", src.links.start);
          const end = rewire(src.id, "end", src.links.end);
          const branches = src.branches.filter((b) => map.has(b)).map((b) => asElementId(map.get(b) as string));
          records.push({ ...src, ...fresh, links: { ...(start ? { start } : {}), ...(end ? { end } : {}) }, branches } as RunSegment);
          break;
        }
        case "run_fitting": {
          const { provenance: _p, ...rest } = src;
          const ports = src.ports.map((p) => {
            const { link, ...port } = p;
            const to = rewire(src.id, p.id, link);
            return to ? { ...port, link: to } : port;
          });
          const host = src.host ? { host: { ...src.host, segmentId: asElementId(map.get(src.host.segmentId) as string) } } : {};
          records.push({ ...rest, ...fresh, ports, ...host } as RunFitting);
          break;
        }
        case "ceiling": {
          const { spaceId, provenance: _p, locked: _l, ...rest } = src;
          if (spaceId) detached.push({ copyId: newId, field: "spaceId", was: spaceId });
          records.push({ ...rest, ...fresh } as Ceiling);
          break;
        }
        case "wall": {
          // Same plan line, type and height above its own level; the group, tags and outside end attachments stay behind.
          const { provenance: _p, locked: _l, groupId: _g, endAttachments, placement, values, ...rest } = src;
          const { mark: was, ...otherValues } = values ?? {};
          const nextMark = typeof was === "string" ? mark(was) : "";
          const nextValues = { ...otherValues, ...(nextMark ? { mark: nextMark } : {}) };
          const ends: Partial<Record<"start" | "end", { wallId: ElementId; part: string }>> = {};
          for (const [end, att] of Object.entries(endAttachments ?? {}) as ["start" | "end", { wallId: ElementId; part: string } | undefined][]) {
            if (!att) continue;
            const to = map.get(att.wallId);
            if (to) ends[end] = { ...att, wallId: asElementId(to) };
            else detached.push({ copyId: newId, field: "endAttachment", was: att.wallId });
          }
          records.push({
            ...rest,
            id: newId,
            version: 0,
            authoredRev: {},
            ...partition(src),
            ...wallGroup,
            placement: { ...(placement as LinePlacement), levelId: level.id },
            ...(Object.keys(nextValues).length > 0 ? { values: nextValues } : {}),
            ...(Object.keys(ends).length > 0 ? { endAttachments: ends } : {}),
          } as Wall);
          break;
        }
        case "opening": {
          // The same station along the copied wall and the same sill (instance or type value, both kept).
          const { provenance: _p, locked: _l, groupId: _g, ...rest } = src;
          const hostId = asElementId(map.get(src.hostId) as string);
          records.push({ ...rest, id: newId, version: 0, authoredRev: {}, ...partition(src), ...wallGroup, hostId, mark: mark(src.mark) } as Opening);
          openings.push({ sourceId: src.id, copyId: newId, hostId, openingType: src.openingType, stationMm: src.offset, sillMm: openingSillMm(src, model.elements) });
          break;
        }
      }
    }
    if (!join) return { levelId: level.id, levelName: level.name, ids: Object.fromEntries(map), openEnds, rejoined: [], detached, openings, mountedParts, wallEnds: [] };
    const linkTo = t.linkTo ?? {};
    for (const [from, to] of Object.entries(linkTo)) {
      if (inSet.has(from)) refuse("invalid_value", `${from} is being copied, so its links go with the copy; linkTo names elements the copied set meets outside itself`, [asElementId(from)]);
      if (!openEnds.some((e) => e.wasLinkedTo.elementId === from)) {
        refuse("invalid_value", `Nothing being copied is linked to ${from}, so linkTo has nothing to join to ${to} on ${level.name}; name an element the copied set meets outside itself`, [asElementId(from)]);
      }
    }
    const { open, rejoined } = join(level, records, levelStart, openEnds, linkTo);
    return { levelId: level.id, levelName: level.name, ids: Object.fromEntries(map), openEnds: open, rejoined, detached, openings, mountedParts, wallEnds: [] };
  });
  const withEnds = walls.length > 0 ? wallEndsOf(model, walls, copies, records) : copies;
  return { sourceLevelId: source.id, sourceLevelName: source.name, copies: withEnds, leftBehind, records, joined: join ? join.joined() : [] };
}

/** A connector, end or port on an element already on a target level that a copied port can meet. */
/**
 * The copied walls' ends on each target (#2325). Joins are derived from plan
 * lines, never stored, so copies of walls that met at the source meet again
 * on the target: this reads them from the model as the edit leaves it, and
 * says which source joins came across, which were lost (the other wall isn't
 * copied) and which walls already on the target a copy now meets.
 */
function wallEndsOf(model: ModelState, walls: readonly Wall[], copies: readonly LevelCopy[], records: readonly BimElement[]): LevelCopy[] {
  const sourceEnds = new Map(walls.map((w) => [w.id as string, lineJoinsOf(model.elements, w.id)?.cleanups ?? null] as const));
  // The source join index is warm. Derive the preview from just the copied records,
  // as the command core does for the applied revision.
  const after = draftElements(model.elements);
  for (const r of records) after[r.id] = r;
  carryRevision(model.elements, after, records.map(r => r.id));
  return copies.map((c) => {
    const copyIds = new Set(Object.values(c.ids));
    const wallEnds: CopiedWallEnd[] = [];
    for (const wall of walls) {
      const copyId = c.ids[wall.id];
      const was = sourceEnds.get(wall.id);
      const now = copyId ? lineJoinsOf(after, copyId)?.cleanups : undefined;
      if (!copyId || !was || !now) continue;
      for (const i of [0, 1] as const) {
        const before = was[i];
        const here = now[i];
        if (before.with.length === 0 && here.with.length === 0) continue;
        wallEnds.push({
          copyId,
          sourceId: wall.id,
          end: here.end,
          style: here.style,
          sourceStyle: before.style,
          rewired: before.with.flatMap((id) => {
            const to = c.ids[id];
            return to && here.with.includes(asElementId(to)) ? [to] : [];
          }),
          lost: before.with.filter((id) => c.ids[id] === undefined),
          met: here.with.filter((id) => !copyIds.has(id)),
        });
      }
    }
    return { ...c, wallEnds };
  });
}

type Joinable = PartInstance | RunSegment | RunFitting;

function isJoinable(el: BimElement): el is Joinable {
  return el.kind === "part" || el.kind === "run_segment" || el.kind === "run_fitting";
}

function linkAt(el: Joinable, port: string): PortRef | undefined {
  if (el.kind === "part") return el.links?.[port];
  if (el.kind === "run_segment") return port === "start" || port === "end" ? el.links[port] : undefined;
  return el.ports.find((p) => p.id === port)?.link;
}

/** The copy faces the way the original did, so what it meets must too: within about 2.5°. */
const SAME_FACING = 0.999;

interface Refusal {
  readonly code: KernelErrorCode;
  readonly message: string;
  readonly ids: readonly ElementId[];
}

/**
 * Rejoins a level's open ends (#1372) on a working copy of the model: every
 * copy of the level and every element already joined are written there, so a
 * candidate link is checked by validation's own rule (`linkProblem`) exactly
 * as the stored edit will be. `linkTo` ends refuse; coincident ends that fit
 * none or several stay open with a note.
 */
function rejoiner(model: ModelState, reader: TrackedReader, source: Level, coincident: boolean) {
  const working = draftElements(model.elements);
  const units = unitSystemOf(model);
  const tol = model.settings.connectorToleranceMm;
  const joined = new Map<string, BimElement>();
  let partsByLevel: Map<string, PartInstance[]> | null = null;
  const partsOn = (levelId: string): PartInstance[] => {
    // One pass over the per-kind index, only when a coincident search asks.
    partsByLevel ??= elementsOfKind(model.elements, "part").reduce((by, p) => {
      if (p.planned !== undefined) return by;
      const list = by.get(p.levelId);
      if (list) list.push(p);
      else by.set(p.levelId, [p]);
      return by;
    }, new Map<string, PartInstance[]>());
    return partsByLevel.get(levelId) ?? [];
  };
  const nameOf = (el: BimElement, port: string): string => `${labelOf(el)}'s ${port}`;

  /** Join `end`'s copy to `to`, on `working`; on a problem, nothing is written and the refusal is returned. */
  const tryJoin = (level: Level, end: CopyOpenEnd, to: PortRef, write: boolean): Refusal | null => {
    const found = reader.find(asElementId(to.elementId));
    if (!found) return { code: "element_not_found", message: `${to.elementId} isn't in this model`, ids: [asElementId(to.elementId)] };
    const other = working[found.id] ?? found;
    if (!isJoinable(other)) return { code: "wrong_kind", message: `${other.id} is a ${other.kind}; a copied port rejoins a part's connector or a run's end`, ids: [other.id] };
    if (other.levelId !== level.id) {
      const on = model.elements[other.levelId];
      return { code: "invalid_value", message: `${labelOf(other)} is on ${on?.kind === "level" ? on.name : other.levelId}, not ${level.name}; name the element on ${level.name}`, ids: [other.id] };
    }
    if (other.kind === "part" && other.planned !== undefined) return { code: "unsupported_geometry", message: `${labelOf(other)} isn't placed yet; place it before joining to it`, ids: [other.id] };
    const copy = working[end.copyId] as Joinable;
    const original = reader.find(end.wasLinkedTo.elementId);
    const was = portInfoIn(model.elements, end.wasLinkedTo, source.id);
    if (!original || !was || was.link?.elementId !== end.sourceId || was.link.port !== end.port) {
      return { code: "disconnected", message: `Check ${end.wasLinkedTo.elementId}'s ${end.wasLinkedTo.port} on ${source.name}; its link to ${end.sourceId} is missing`, ids: [asElementId(end.sourceId), end.wasLinkedTo.elementId] };
    }
    const there = portInfoIn(working, to, level.id);
    const here = portInfoIn(working, { elementId: copy.id, port: end.port }, level.id);
    if (!there) return { code: "element_not_found", message: `${labelOf(other)} has no connector ${to.port}, the one ${labelOf(original)} joined on ${source.name}`, ids: [other.id] };
    if (!here) return { code: "element_not_found", message: `${end.copyId} has no port ${end.port}`, ids: [copy.id] };
    const already = linkAt(other, to.port);
    if (already) return { code: "already_exists", message: `${nameOf(other, to.port)} is already joined to ${already.elementId}; disconnect it first`, ids: [other.id] };
    const gap = dist3(here.position, there.position);
    if (gap > tol) {
      return { code: "disconnected", message: `${nameOf(other, to.port)} is ${lengthText(gap, units)} from ${nameOf(copy, end.port)}; it must sit where ${labelOf(original)}'s ${end.wasLinkedTo.port} sits on ${source.name}`, ids: [other.id, copy.id] };
    }
    if (dot3(was.direction, there.direction) < SAME_FACING) {
      return { code: "unsupported_geometry", message: `${nameOf(other, to.port)} faces another way than ${nameOf(original, end.wasLinkedTo.port)} on ${source.name}; turn it to match`, ids: [other.id] };
    }
    if (copy.kind === "part" && other.kind === "part" && !peerReads(JOIN_PARTS_FEATURE)) {
      return { code: "invalid_value", message: "Parts can't be joined end to end yet: the model server this model is open on is an older version that doesn't store direct joins", ids: [other.id, copy.id] };
    }
    if (copy.kind === "part" && other.kind === "part") {
      // A manual join may accept a mismatch with advice. A copy must not
      // infer such a connection or claim it fits.
      const a = integrityPortsOf(working, copy).find((p) => p.ref.port === end.port);
      const b = integrityPortsOf(working, other).find((p) => p.ref.port === to.port);
      if (!a || !b || dot3(a.direction, b.direction) > -SAME_FACING) {
        return { code: "unsupported_geometry", message: `${nameOf(copy, end.port)} and ${nameOf(other, to.port)} must face each other`, ids: [copy.id, other.id] };
      }
      const issue = jointIntegrityIssues(a, b)[0];
      if (issue) return { code: "profile_incompatible", message: issue.message, ids: issue.elementIds };
    }
    const nextCopy = withLink(copy, end.port, to);
    const nextOther = withLink(other, to.port, { elementId: copy.id, port: end.port });
    if (!nextCopy || !nextOther) return { code: "wrong_kind", message: `${labelOf(other)} can't take a link on ${to.port}`, ids: [other.id] };
    const before = [working[copy.id], working[other.id]] as const;
    working[copy.id] = nextCopy;
    working[other.id] = nextOther;
    // From both sides: a run's side checks domain, system and size; either side checks distance and fold-back.
    const problem = linkProblem(working, nextCopy, end.port, model.settings) ?? linkProblem(working, nextOther, to.port, model.settings);
    if (problem || !write) {
      working[copy.id] = before[0] as BimElement;
      working[other.id] = before[1] as BimElement;
      if (problem) return { code: problem.code, message: problem.message, ids: problem.elementIds };
      return null;
    }
    joined.set(other.id, nextOther);
    return null;
  };

  const run = (level: Level, records: BimElement[], from: number, openEnds: readonly CopyOpenEnd[], linkTo: Readonly<Record<string, string>>) => {
    const index = new Map<string, number>();
    for (let i = from; i < records.length; i++) {
      const r = records[i] as BimElement;
      index.set(r.id, i);
      working[r.id] = r;
    }
    const open: CopyOpenEnd[] = [];
    const rejoined: CopyRejoined[] = [];
    const joinedTo = (end: CopyOpenEnd, to: PortRef, by: CopyRejoined["by"]) => rejoined.push({ copyId: end.copyId, port: end.port, sourceId: end.sourceId, wasLinkedTo: end.wasLinkedTo, to, by });
    // Explicit assignments reserve their ports before any automatic search.
    const namedFor = (end: CopyOpenEnd) => Object.hasOwn(linkTo, end.wasLinkedTo.elementId) ? linkTo[end.wasLinkedTo.elementId] : undefined;
    // The index returns the same port objects for every query on this level.
    // Defer inferred links until we know a connector has only one claimant.
    const claims = new Map<PortRef, CopyOpenEnd[]>();
    let candidates: ReturnType<typeof openPortIndex> | undefined;
    for (const end of [...openEnds].sort((a, b) => Number(!!namedFor(b)) - Number(!!namedFor(a)))) {
      const named = namedFor(end);
      if (named) {
        const to: PortRef = { elementId: asElementId(named), port: end.wasLinkedTo.port };
        const no = tryJoin(level, end, to, true);
        if (no) refuse(no.code, `Can't rejoin ${end.copyId}'s ${end.port} to ${named} on ${level.name}: ${no.message}`, no.ids);
        joinedTo(end, to, "linkTo");
        continue;
      }
      if (!coincident) {
        open.push(end);
        continue;
      }
      // Resolve connectors once per level after all named joins.
      if (!candidates) {
        candidates = openPortIndex(tol, "position");
        for (const part of partsOn(level.id)) {
          for (const port of integrityPortsOf(working, working[part.id])) candidates.add(port);
        }
      }
      const here = portInfoIn(working, { elementId: asElementId(end.copyId), port: end.port }, level.id);
      const near = here ? candidates.near(here.position)
        .filter((p) => dist3(p.position, here.position) <= tol)
        .map((p) => p.ref) : [];
      const fits = near.map((to) => ({ to, no: tryJoin(level, end, to, false) }));
      const ok = fits.filter((f) => f.no === null);
      const only = ok.length === 1 ? ok[0] : undefined;
      if (only) {
        const prior = claims.get(only.to);
        if (prior) prior.push(end);
        else claims.set(only.to, [end]);
      } else if (ok.length > 1) {
        open.push({ ...end, note: `${ok.map((f) => nameOf(working[f.to.elementId] as BimElement, f.to.port)).join(" and ")} all meet it there; name one with linkTo` });
      } else if (fits[0]?.no) {
        open.push({ ...end, note: `${fits[0].no.message}; left open` });
      } else {
        open.push({ ...end, note: `No unjoined part connector meets this port on ${level.name}; left open` });
      }
    }
    for (const [to, ends] of claims) {
      const [end, ...others] = ends;
      if (!end) continue;
      if (others.length > 0) {
        const note = `Several copied ports meet ${nameOf(working[to.elementId] as BimElement, to.port)}; choose one with linkTo`;
        for (const claimant of ends) open.push({ ...claimant, note });
        continue;
      }
      const no = tryJoin(level, end, to, true);
      if (no) open.push({ ...end, note: `${no.message}; left open` });
      else joinedTo(end, to, "coincident");
    }
    // The copies now carry their rejoined links.
    for (const [id, i] of index) records[i] = working[id] as BimElement;
    return { open, rejoined };
  };
  return Object.assign(run, { joined: (): BimElement[] => [...joined.values()] });
}

/** Summary lines for the copied walls' joins: how many came across, and any copy that now meets a wall already on its level. */
function wallEndLines(plan: CopyToLevelsPlan): string[] {
  const ends = plan.copies.flatMap((c) => c.wallEnds.map((e) => ({ ...e, levelId: c.levelId, levelName: c.levelName })));
  if (ends.length === 0) return [];
  // A corner between two copies is listed at both their ends: count each pair once per level.
  const rewired = new Set(ends.flatMap((e) => e.rewired.map((to) => JSON.stringify([e.levelId, ...[e.copyId, to].sort()])))).size;
  const met = ends.filter((e) => e.met.length > 0);
  return [
    ...(rewired > 0 ? [`Rewired ${rewired} wall join${rewired === 1 ? "" : "s"} to the copies`] : []),
    ...met.slice(0, 3).map((e) => `${e.copyId}'s ${e.end} on ${e.levelName} now meets ${e.met.join(", ")}, already there`),
    ...(met.length > 3 ? [`${met.length - 3} more copied wall end${met.length - 3 === 1 ? "" : "s"} meet walls already on their level`] : []),
  ];
}

export function executeCopyToLevelsCommand(model: ModelState, command: CopyToLevels): ExecuteResult {
  return guard(() => {
    const reader = new TrackedReader(model);
    const plan = planCopyToLevels(model, command, reader);
    // Ceilings are written only to servers that store them (ceilings/feature.ts).
    const ceiling = plan.records.find((r) => r.kind === "ceiling");
    if (ceiling && !ceilingsWritable()) refuse("invalid_value", CEILINGS_NOT_YET, [ceiling.id]);
    const working = draftElements(model.elements);
    for (const r of plan.records) working[r.id] = r;
    for (const r of plan.joined) working[r.id] = r;
    const open = plan.copies.reduce((n, c) => n + c.openEnds.length, 0);
    const rejoined = plan.copies.reduce((n, c) => n + c.rejoined.length, 0);
    const mounted = plan.copies[0]?.mountedParts.length ?? 0;
    const per = plan.copies[0] ? Object.keys(plan.copies[0].ids).length : 0;
    const summary = [
      `Copied ${per} element${per === 1 ? "" : "s"} from ${plan.sourceLevelName} to ${plan.copies.map((c) => c.levelName).join(", ")}`,
      ...(rejoined > 0 ? [`Rejoined ${rejoined} link${rejoined === 1 ? "" : "s"} to elements already on the target levels`] : []),
      ...(open > 0 ? [`${open} open end${open === 1 ? "" : "s"} where the originals connect to elements that weren't copied`] : []),
      ...(mounted > 0 ? [`Kept ${mounted} wall-mounted part${mounted === 1 ? "" : "s"} on the copied walls`] : []),
      ...wallEndLines(plan),
      ...(plan.leftBehind.length > 0 ? [`Left ${plan.leftBehind.length} thing${plan.leftBehind.length === 1 ? "" : "s"} behind: ${plan.leftBehind.slice(0, 5).map((l) => l.id).join(", ")}${plan.leftBehind.length > 5 ? ", …" : ""}`] : []),
    ];
    const touched = [...plan.records, ...plan.joined].map((r) => r.id as ElementId);
    return finish(reader, working, touched, [], (): IntentPredicate[] => [], { summary });
  });
}
