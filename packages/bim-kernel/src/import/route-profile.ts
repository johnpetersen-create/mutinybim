// SPDX-License-Identifier: Apache-2.0
import { fromSI } from "@permitzip/bim-units";
import type { ObjectClassIfc } from "../registry/types";
import { familyMismatch, fittingFamily } from "../routing/fittings/library";
import { add3, dir3, dist3, dot3, scale3, sub3 } from "../routing/geometry";
import { profileSizeIssue } from "../routing/rules";
import { FITTING_TYPES, type RunSize } from "../routing/types";
import { activeServiceRegistry } from "../services/registry";
import type { ServiceDef } from "../services/types";
import { groupOf } from "./system-group";
import type { ImportRuleContext } from "./rule-point";
import type { ImportGroup, ImportPoint, ImportPort, ImportProduct } from "./types";

type Rect = Extract<RunSize, { readonly shape: "rect" }>;
const [BEND_SHAPE] = FITTING_TYPES;
export const PROFILE_MATE_MM = 0.1;
const MATCH_ANGLE = 1e-4;
const profileHint = (p: ImportProduct, hint: ObjectClassIfc): boolean =>
  p.entity === hint.entity && p.predefinedType === hint.predefinedType &&
  (!hint.objectType || p.objectType === hint.objectType);
const close = (a: number, b: number) => Math.abs(a - b) <= PROFILE_MATE_MM;
const sameProfile = (a: Rect, b: Rect) => close(a.width, b.width) && close(a.height, b.height) && a.openWallMm === b.openWallMm;
const exact = (n: number) => Math.round(n * 1e6) / 1e6 + 0;

export function importProfileRow(ctx: ImportRuleContext): ServiceDef | null {
  const name = ctx.options.profileService;
  if (typeof name !== "string") return null;
  const row = activeServiceRegistry().byId.get(name);
  return row?.routeProfile && row.ifc.routeProfile ? row : null;
}


/** A generic fitting such as a carrier BEND keeps its ordinary import path unless the file declares this profile service. */
export function importProfileBendRow(p: ImportProduct, ctx: ImportRuleContext): ServiceDef | null {
  const registry = activeServiceRegistry();
  for (const id of p.groupIds) {
    const kind = ctx.group(id)?.stated?.systemKind;
    const row = kind ? registry.byId.get(kind) : null;
    if (row?.routeProfile && row.ifc.routeProfile && profileHint(p, row.ifc.routeProfile.elbow)) return row;
  }
  return null;
}
/** A distribution enum alone does not identify a profiled route. */
export function profileGroup(p: ImportProduct, ctx: ImportRuleContext, row: ServiceDef): ImportGroup | null {
  const membership = groupOf(ctx, p);
  if (!membership || typeof membership === "string" || p.conflictingSystemLabels) return null;
  const { group } = membership;
  return group.entity.toUpperCase() === row.ifc.system.toUpperCase() &&
    group.stated?.systemKind === row.id && group.predefinedType === row.ifc.predefinedType ? group : null;
}

type Point2 = readonly [number, number];
const same2 = (a: Point2, b: Point2) => close(a[0], b[0]) && close(a[1], b[1]);
function sameLoop(actual: readonly Point2[], wanted: readonly Point2[]): boolean {
  if (actual.length !== wanted.length) return false;
  return wanted.some((_, offset) => [1, -1].some((d) =>
    actual.every((p, i) => {
      const expected = wanted[(offset + d * i + wanted.length) % wanted.length];
      return !!expected && same2(p, expected);
    })));
}

type ProfilePort = ImportPort & { readonly position: ImportPoint; readonly direction: ImportPoint };
function positioned(port: ImportPort): port is ProfilePort {
  return !!port.position && !!port.direction && Math.abs(port.direction.z) <= MATCH_ANGLE;
}
interface ProfileStraight {
  readonly ports: readonly [ProfilePort, ProfilePort];
  readonly axis: ImportPoint;
  readonly size: Rect;
}

/** Recognize actual upright closed rectangle/open U body and match both face centres to the stated ports. */
function profileStraight(p: ImportProduct, row: ServiceDef): ProfileStraight | null {
  const hint = row.ifc.routeProfile?.segment;
  const [body] = p.geometry.extrusions;
  if (!hint || !profileHint(p, hint) || !body || p.geometry.extrusions.length !== 1 || p.geometry.unread ||
      body.outerBound || body.holes?.length || Math.abs(body.along.z) > PROFILE_MATE_MM ||
      Math.hypot(body.along.x, body.along.y) < 1 || p.ports.length !== 2) return null;
  const axis = dir3(body.along), across = { x: -axis.y, y: axis.x, z: 0 };
  const first = body.base[0];
  if (!first) return null;
  const points = body.base.map((q): Point2 => [dot3(sub3(q, first), across), q.z - first.z]);
  const last = points.at(-1);
  if (points.length > 1 && points[0] && last && same2(points[0], last)) points.pop();
  if (points.length !== (row.routeProfile === "open" ? 8 : 4) || body.base.some((q) => Math.abs(dot3(sub3(q, first), axis)) > PROFILE_MATE_MM)) return null;
  const us = points.map((q) => q[0]), vs = points.map((q) => q[1]);
  const minU = Math.min(...us), minV = Math.min(...vs);
  const w = Math.max(...us) - minU, h = Math.max(...vs) - minV;
  if (w <= PROFILE_MATE_MM || h <= PROFILE_MATE_MM) return null;
  const explicit = p.lengths?.MutinyBIM_Run;
  if ((explicit?.width !== undefined && !close(fromSI(explicit.width, "mm"), w)) ||
      (explicit?.height !== undefined && !close(fromSI(explicit.height, "mm"), h))) return null;
  const t = explicit?.openWallMm !== undefined ? fromSI(explicit.openWallMm, "mm") : null;
  // A rotated body's corners keep 0.01 mm in the file, so its measured section can miss by a few millionths.
  // The stated size has already been checked against it; keep the stated one.
  const width = explicit?.width !== undefined ? fromSI(explicit.width, "mm") : w;
  const height = explicit?.height !== undefined ? fromSI(explicit.height, "mm") : h;
  const size: Rect = { shape: "rect", width: exact(width), height: exact(height), ...(t === null ? {} : { openWallMm: exact(t) }) };
  if (profileSizeIssue(row.id, size)) return null;
  const shape: Point2[] = [[0, 0], [w, 0], [w, h], ...(t === null ? [] : [[w - t, h], [w - t, t], [t, t], [t, h]] as Point2[]), [0, h]];
  if (!sameLoop(points.map(([u, v]) => [u - minU, v - minV]), shape)) return null;
  const start = add3(add3(first, scale3(across, minU + w / 2)), { x: 0, y: 0, z: minV + h / 2 });
  const face = (centre: ImportPoint, direction: ImportPoint) => p.ports.find((port): port is ProfilePort =>
    positioned(port) && dist3(port.position, centre) <= PROFILE_MATE_MM && dot3(port.direction, direction) > 1 - MATCH_ANGLE);
  const a = face(start, scale3(axis, -1)), b = face(add3(start, body.along), axis);
  return a && b && a.id !== b.id ? { axis, ports: [a, b], size } : null;
}

function reciprocal(a: ImportPort, b: ImportPort): boolean {
  return a.connectedTo.length === 1 && a.connectedTo[0] === b.id && b.connectedTo.length === 1 && b.connectedTo[0] === a.id;
}

export interface ProfileBend {
  readonly group: ImportGroup;
  readonly corner: ImportPoint;
  readonly size: Rect;
  readonly family: string;
  readonly sides: readonly { readonly port: ProfilePort; readonly run: ImportProduct; readonly end: "start" | "end" }[];
}

/** A file's placed, level mitred elbow, when the registry, both straight bodies and both trimmed faces agree. */
export function profileBend(p: ImportProduct, ctx: ImportRuleContext, row: ServiceDef): ProfileBend | null {
  const hint = row.ifc.routeProfile?.elbow;
  const group = profileGroup(p, ctx, row);
  const origin = p.placement?.origin;
  // This is the scope the native writer can prove today. Do not invent a bend from only two nearby axes.
  if (!hint || !profileHint(p, hint) || !group || !origin || p.geometry.unread !== "a mesh" || !p.geometry.bounds || p.ports.length !== 2) return null;
  const family = p.fittingMake?.family ? fittingFamily(p.fittingMake.family) : null;
  if (!family || family.geometry !== "mitred_elbow" || family.domain !== "profile" || !family.fittingTypes.includes(BEND_SHAPE)) return null;
  const sides: ProfileBend["sides"][number][] = [];
  let size: Rect | null = null;
  for (const port of p.ports) {
    const joins = ctx.joinedTo(port);
    const far = joins[0];
    if (!far || joins.length !== 1 || !positioned(port) || !positioned(far.port) || !reciprocal(port, far.port) ||
        dist3(port.position, far.port.position) > PROFILE_MATE_MM || dot3(port.direction, far.port.direction) > -1 + MATCH_ANGLE ||
        profileGroup(far.product, ctx, row)?.sourceId !== group.sourceId) return null;
    const run = profileStraight(far.product, row);
    if (!run || size && !sameProfile(run.size, size)) return null;
    const which = run.ports.findIndex((q) => q.id === far.port.id);
    // A perpendicular, level mitred elbow from this family cuts back half the width in plan.
    if (which < 0 || dist3(port.position, add3(origin, scale3(port.direction, run.size.width / 2))) > PROFILE_MATE_MM) return null;
    size = run.size;
    sides.push({ port, run: far.product, end: which === 0 ? "start" : "end" });
  }
  const [a, b] = sides;
  if (!a || !b || !size || a.run.sourceId === b.run.sourceId || Math.abs(dot3(a.port.direction, b.port.direction)) > MATCH_ANGLE ||
      familyMismatch(family, { domain: "profile", fittingType: BEND_SHAPE, sizes: [size, size], angleDeg: 90, systemKind: row.id }) !== null) return null;
  const { min, max } = p.geometry.bounds;
  const w = size.width / 2, h = size.height / 2;
  const x = w * (Math.abs(a.port.direction.x) + Math.abs(b.port.direction.x));
  const y = w * (Math.abs(a.port.direction.y) + Math.abs(b.port.direction.y));
  if (dist3(min, sub3(origin, { x, y, z: h })) > PROFILE_MATE_MM ||
      dist3(max, add3(origin, { x, y, z: h })) > PROFILE_MATE_MM) return null;
  return { group, corner: origin, size, family: family.id, sides };
}

function profileAxisEnd(p: ImportProduct, local: ProfilePort, end: "start" | "end", ctx: ImportRuleContext, row: ServiceDef, size: Rect): ImportPoint | null {
  if (local.connectedTo.length === 0) return local.position;
  const joins = ctx.joinedTo(local);
  const far = joins[0];
  if (!far || joins.length !== 1 || !reciprocal(local, far.port)) return null;
  const bend = profileBend(far.product, ctx, row);
  if (bend?.sides.some((side) => side.run.sourceId === p.sourceId && side.end === end)) return bend.corner;
  // A directly joined, co-located same-system piece needs no takeoff.
  const other = profileStraight(far.product, row);
  return other && sameProfile(other.size, size) && profileGroup(p, ctx, row)?.sourceId === profileGroup(far.product, ctx, row)?.sourceId &&
    other.ports.some((q) => q.id === far.port.id && dist3(local.position, q.position) <= PROFILE_MATE_MM &&
      dot3(local.direction, q.direction) < -1 + MATCH_ANGLE) ? local.position : null;
}

export function profileAxis(p: ImportProduct, ctx: ImportRuleContext, row: ServiceDef) {
  const straight = profileStraight(p, row);
  if (!straight) return null;
  const [a, b] = straight.ports;
  const start = profileAxisEnd(p, a, "start", ctx, row, straight.size), end = profileAxisEnd(p, b, "end", ctx, row, straight.size);
  return start && end && dist3(start, end) > PROFILE_MATE_MM && dot3(dir3(sub3(end, start)), straight.axis) > 1 - MATCH_ANGLE
    ? { start, end, size: straight.size } : null;
}

// A supported bend lengthens the adjacent axes from the stated cut faces to its corner. If a mate elsewhere
// on that same path cannot be planned, leave the connected source component linked instead of writing a
// longer unsupported straight. A disconnected component of the same service is independent.
const checkedPaths = new WeakMap<ImportRuleContext["joinedTo"], Map<string, boolean>>();
export function profileComponentFits(p: ImportProduct, ctx: ImportRuleContext, row: ServiceDef, group: ImportGroup): boolean {
  if (!row.ifc.routeProfile) return false;
  const { segment, elbow } = row.ifc.routeProfile;
  const cache = checkedPaths.get(ctx.joinedTo) ?? new Map<string, boolean>();
  checkedPaths.set(ctx.joinedTo, cache);
  const key = (product: ImportProduct) => `${row.id}:${group.sourceId}:${product.sourceId}`;
  const cached = cache.get(key(p));
  if (cached !== undefined) return cached;
  const queue = [p];
  const seen = new Set([key(p)]);
  const level = ctx.level(p)?.id;
  let valid = !!level;
  for (const candidate of queue) {
    if (ctx.level(candidate)?.id !== level || (profileHint(candidate, segment) ? !profileAxis(candidate, ctx, row)
      : !profileHint(candidate, elbow) || !profileBend(candidate, ctx, row))) valid = false;
    for (const port of candidate.ports) for (const { product } of ctx.joinedTo(port)) {
      if (profileGroup(product, ctx, row)?.sourceId !== group.sourceId) continue;
      const id = key(product);
      if (!seen.has(id)) { seen.add(id); queue.push(product); }
    }
  }
  for (const id of seen) cache.set(id, valid);
  return valid;
}
