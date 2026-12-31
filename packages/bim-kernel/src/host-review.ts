// SPDX-License-Identifier: Apache-2.0
/**
 * Whether what is mounted on something still sits on it (#232). `hostState` says if a part touches its host's plane.
 * This also asks if there is any host left at that spot: a wall made shorter or lower, an opening cut where the part
 * hangs, a slab cut back from under it. Reads only. Nothing is moved.
 */
import { clipPolygonToConvex, signedPolygonArea } from "./drawing/polygon-clip";
import { hostVoidsOf } from "./hosting/voids";
import { isOrganized, organizationOf, lastStandingPhase, phasesCoexist, phaseStatusAt } from "./organization/model";
import { isOpeningAccessory, paramNamed, partFootprint } from "./parts";
import { sampleWallProfileMm, wallBaseAtMm } from "./placement/wall-span";
import { pointInOutline } from "./propose/perimeter";
import { hostName, hostState, isWallEndSide, partBaseMm, SEATED_TOLERANCE_MM, standsOnRow, wallFaceFrame, wallFaceSpan } from "./spatial";
import { elementsOfKind, isLiveElement } from "./store";
import type { BimElement, ModelState, PartInstance, PartTypeElement, Wall } from "./types";

export type HostReviewStatus =
  /** Its host is gone, or there is none of it where the part is. */
  | "detached"
  /** The host is there, and the part is off it or sunk into it. */
  | "out_of_place"
  /** It sits on its host, with something to look at. */
  | "look"
  /** The host is in a linked file. The part is only compared with the position stored when it was mounted. */
  | "linked_not_read"
  | "sound";

export type HostReviewReason =
  /** `host_demolished`: the host is demolished while the part stays. */
  | "host_gone" | "host_demolished" | "host_cannot_support" | "over_opening" | "off_slab"
  | "past_wall_end" | "above_wall_top" | "below_wall_base" | "in_wall_opening"
  | "off_host" | "sunk_into_host" | "partly_over_opening" | "linked_host";

export interface HostReviewRow {
  readonly partId: string;
  readonly mark: string;
  readonly hostKind: NonNullable<PartInstance["host"]>["kind"];
  /** The host element. Null for a linked host. */
  readonly hostId: string | null;
  /** The host as people read it. */
  readonly host: string;
  readonly status: HostReviewStatus;
  readonly reason: HostReviewReason | null;
  /** How far off, mm, for `off_host`, `sunk_into_host`, `past_wall_end`, `above_wall_top` and `below_wall_base`. */
  readonly byMm: number | null;
  /** The opening cut where the part is mounted. */
  readonly openingId: string | null;
}

type Finding = Pick<HostReviewRow, "status" | "reason"> & Partial<Pick<HostReviewRow, "byMm" | "openingId">>;
const round = (v: number): number => Math.round(v * 1000) / 1000;

/** A through-wall part declares the depth it crosses and has a body that reaches
 * the other face. Only a plain void can receive it, never a door or window. */
function throughWall(type: PartTypeElement, part: PartInstance, wall: Wall): boolean {
  if (part.host?.kind !== "wall_face" || isWallEndSide(part.host.side)) return false;
  const depth = paramNamed(type.definition, "wall_depth");
  const reach = part.values.wall_depth;
  if (depth?.kind !== "length" || depth.unit !== "mm" || typeof reach !== "number" || Math.abs(reach - wall.thickness) > SEATED_TOLERANCE_MM) return false;
  const { normal, position } = wallFaceFrame(wall, part.host.stationMm, part.host.side);
  return partFootprint(type, part).some((p) =>
    (position.x - p.x) * normal.x + (position.y - p.y) * normal.y >= wall.thickness - SEATED_TOLERANCE_MM,
  );
}

/** What is wrong with a wall mount that touches the wall's face. Openings are for things made to go in them. */
function wallMount(model: ModelState, part: PartInstance, wallLevelMm: number): Finding | null {
  if (part.host?.kind !== "wall_face") return null;
  const wall = model.elements[part.host.elementId];
  if (wall?.kind !== "wall") return null;
  const { stationMm, side } = part.host;
  const lengthMm = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
  if (isWallEndSide(side)) {
    const past = Math.abs(stationMm) - wall.thickness / 2;
    if (past > SEATED_TOLERANCE_MM) return { status: "detached", reason: "past_wall_end", byMm: round(past) };
    const up = partBaseMm(model, part) - wallLevelMm;
    const { baseMm, topMm } = sampleWallProfileMm(wall, side === "start" ? 0 : lengthMm, wall.height);
    if (up - topMm > SEATED_TOLERANCE_MM) return { status: "detached", reason: "above_wall_top", byMm: round(up - topMm) };
    if (baseMm - up > SEATED_TOLERANCE_MM) return { status: "detached", reason: "below_wall_base", byMm: round(baseMm - up) };
    return null;
  }
  const span = wallFaceSpan(model.elements, wall, side);
  const past = Math.max(span.minMm - stationMm, stationMm - span.maxMm);
  if (past > SEATED_TOLERANCE_MM) return { status: "detached", reason: "past_wall_end", byMm: round(past) };
  // `hostState` gives the wall's own level as its top. Heights here are from that level.
  const up = partBaseMm(model, part) - wallLevelMm;
  const { baseMm, topMm } = sampleWallProfileMm(wall, stationMm, wall.height);
  if (up - topMm > SEATED_TOLERANCE_MM) return { status: "detached", reason: "above_wall_top", byMm: round(up - topMm) };
  if (baseMm - up > SEATED_TOLERANCE_MM) return { status: "detached", reason: "below_wall_base", byMm: round(baseMm - up) };
  const type = model.elements[part.typeId];
  const liveType = isLiveElement(type) && type.kind === "part_type" ? type : null;
  if (liveType && isOpeningAccessory(liveType.definition)) return null;
  const org = organizationOf(model);
  const cut = hostVoidsOf(model.elements, wall.id).find((v) => {
    const opening = model.elements[v.elementId];
    // An opening made after the part is taken down never meets it.
    if (!isLiveElement(opening) || opening.id === part.id || v.depthMm !== undefined) return false;
    if (!phasesCoexist(org, part, opening) || !phasesCoexist(org, wall, opening)) return false;
    // A door's sill and head are measured from the foot at its centre, even on a sloping wall.
    const foot = wallBaseAtMm(wall, opening.kind === "opening" ? opening.offset : stationMm);
    if (!pointInOutline({ x: stationMm, y: up - foot }, v.profile)) return false;
    return !(v.role === "open" && liveType && throughWall(liveType, part, wall));
  });
  return cut ? { status: "detached", reason: "in_wall_opening", openingId: cut.elementId } : null;
}

/** True when none of the part is over its slab or roof. */
function offSlab(model: ModelState, part: PartInstance): boolean {
  if (part.host?.kind !== "slab") return false;
  const slab = model.elements[part.host.elementId];
  if (!slab) return false;
  const outline = slab.kind === "slab" ? (slab.placement?.kind === "area" ? slab.placement.outline : slab.outline) : standsOnRow(slab)?.footprint(slab, model.elements);
  if (!outline || outline.length < 3) return false;
  const type = model.elements[part.typeId];
  const foot = type?.kind === "part_type" ? partFootprint(type, part) : [];
  const signed = signedPolygonArea(foot);
  if (!signed) return !pointInOutline(part.position, outline);
  const clip = signed > 0 ? foot : [...foot].reverse();
  return Math.abs(signedPolygonArea(clipPolygonToConvex(outline, clip))) <= Math.max(1e-6, Math.abs(signed) * 1e-9);
}

/**
 * True when the host is demolished while the part stays. A host built after the part isn't one: jobs often mark
 * equipment as existing and leave its wall as it was drawn. A demolition phase the model doesn't have counts as gone.
 */
function demolishedFirst(model: ModelState, part: PartInstance, host: BimElement): boolean {
  if (!isOrganized(host) || host.phaseDemolished === undefined) return false;
  const org = organizationOf(model);
  if (!org.phaseIndex.has(host.phaseDemolished)) return true;
  const status = phaseStatusAt(org, host, lastStandingPhase(org, part));
  return status === "gone" || status === "demolished";
}

function find(model: ModelState, part: PartInstance): Finding {
  if (part.host && "elementId" in part.host) {
    const host = model.elements[part.host.elementId];
    if (!isLiveElement(host)) return { status: "detached", reason: "host_gone" };
    if (demolishedFirst(model, part, host)) return { status: "detached", reason: "host_demolished" };
  }
  const state = hostState(model, part);
  switch (state.status) {
    case "missing": return { status: "detached", reason: "host_gone" };
    case "unsupported": return { status: "detached", reason: "host_cannot_support" };
    case "over_opening": return { status: "detached", reason: "over_opening" };
    default:
  }
  // Ask this before the gap: a part with no slab under it isn't fixed by lowering it.
  if (offSlab(model, part)) return { status: "detached", reason: "off_slab" };
  const mount = state.topMm === null ? null : wallMount(model, part, state.topMm);
  if (mount) return mount;
  if (state.status === "floating") return { status: "out_of_place", reason: "off_host", byMm: round(Math.abs(state.gapMm ?? 0)) };
  if (state.status === "buried") return { status: "out_of_place", reason: "sunk_into_host", byMm: round(Math.abs(state.gapMm ?? 0)) };
  if (part.host?.kind === "linked" || part.host?.kind === "linked_wall_face") return { status: "linked_not_read", reason: "linked_host" };
  return state.opening === "partly" ? { status: "look", reason: "partly_over_opening" } : { status: "sound", reason: null };
}

const ORDER: readonly HostReviewStatus[] = ["detached", "out_of_place", "look", "linked_not_read", "sound"];

/** Every placed part that names a host, worst first. `only`: these parts. Throws a `RangeError` for an id that isn't a part. */
export function reviewHosts(model: ModelState, only?: readonly string[]): readonly HostReviewRow[] {
  for (const id of only ?? []) {
    const part = typeof id === "string" && Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
    if (!isLiveElement(part) || part.kind !== "part" || part.planned !== undefined) throw new RangeError(`"${id}" isn't a placed part in this model.`);
  }
  const wanted = only ? new Set(only) : null;
  const rows: HostReviewRow[] = [];
  for (const part of elementsOfKind(model.elements, "part")) {
    if (!isLiveElement(part) || !part.host || part.planned !== undefined || (wanted && !wanted.has(part.id))) continue;
    const { status, reason, byMm = null, openingId = null } = find(model, part);
    rows.push({ partId: part.id, mark: part.mark ?? "", hostKind: part.host.kind, hostId: "elementId" in part.host ? part.host.elementId : null, host: hostName(model, part.host), status, reason, byMm, openingId });
  }
  return rows.sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.partId.localeCompare(b.partId));
}
