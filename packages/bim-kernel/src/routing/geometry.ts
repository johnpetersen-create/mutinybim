import { isLiveElement } from "../store";
import { withoutOpenEndMark } from "../connections/open-end-keys";
import { livePartType, partToWorld, resolveConnectors, type ResolvedConnector } from "../parts";
import { mountPoint } from "../part-mount";
import type { BimElement, ElementId, PartInstance, PartTypeElement } from "../types";
import type { HostedOn, PortRef, RunFitting, RunPoint, RunPort, RunSegment, RunSize } from "./types";

type Elements = Readonly<Record<string, BimElement>>;

export const p3 = (x: number, y: number, z: number): RunPoint => ({ x, y, z });
export const add3 = (a: RunPoint, b: RunPoint): RunPoint => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub3 = (a: RunPoint, b: RunPoint): RunPoint => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const scale3 = (a: RunPoint, k: number): RunPoint => ({ x: a.x * k, y: a.y * k, z: a.z * k });
export const dot3 = (a: RunPoint, b: RunPoint): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const len3 = (a: RunPoint): number => Math.hypot(a.x, a.y, a.z);
export const dist3 = (a: RunPoint, b: RunPoint): number => len3(sub3(a, b));

/** A flat oval is the sweep of a circle along the longer section axis.
 * Both the preview and a fitting ring may present the long axis upright. */
export function flatOvalSection(halfWidth: number, halfHeight: number) {
  return { wide: halfWidth >= halfHeight, radius: Math.min(halfWidth, halfHeight), halfStraight: Math.abs(halfWidth - halfHeight) };
}

export function unit3(a: RunPoint): RunPoint {
  const l = len3(a);
  return l === 0 ? p3(0, 0, 0) : scale3(a, 1 / l);
}

/** Stored run coordinates use whole micrometres. */
export const RUN_POINT_UNITS_PER_MM = 1000;

function r(v: number): number {
  return Math.round(v * RUN_POINT_UNITS_PER_MM) / RUN_POINT_UNITS_PER_MM;
}

export function round3(a: RunPoint): RunPoint {
  return { x: r(a.x), y: r(a.y), z: r(a.z) };
}

/** Rounded unit direction, so 45° legs compare equal however they were computed. */
export function dir3(a: RunPoint): RunPoint {
  const u = unit3(a);
  return { x: Math.round(u.x * 1e6) / 1e6, y: Math.round(u.y * 1e6) / 1e6, z: Math.round(u.z * 1e6) / 1e6 };
}

export function samePoint(a: RunPoint, b: RunPoint, tol: number): boolean {
  return dist3(a, b) <= tol;
}

/** Degrees between two directions. */
export function angleBetween(a: RunPoint, b: RunPoint): number {
  const c = Math.max(-1, Math.min(1, dot3(unit3(a), unit3(b))));
  return (Math.acos(c) * 180) / Math.PI;
}

export const isVertical = (d: RunPoint): boolean => Math.abs(d.x) < 1e-6 && Math.abs(d.y) < 1e-6 && Math.abs(d.z) > 0;

/** Orientation tolerance for carrying a cross-section through a near-vertical
 * run or fitting. Use isPlumbLeg for physical plan displacement in mm. */
export const isRiserDirection = (direction: RunPoint): boolean => Math.abs(unit3(direction).z) >= 0.999;

/** Test an unnormalized leg in millimetres. The plan residual allowed for a
 * plumb piece is independent of the tolerance between mating connectors. */
export function isPlumbLeg(delta: RunPoint): boolean {
  return Math.hypot(delta.x, delta.y) < 0.01 && Math.abs(delta.z) >= 0.01;
}

/** The least an air run drawn on a slope leans off level or upright. Under it a height or a point is off by mistake, and a plan draws
 * the run as upright. 1/8 in. per foot is 0.6°. */
export const MIN_LEAN_DEG = 0.5;
/** Points are kept to 0.001 mm, so a run drawn at the limit can read a hair under it. */
export const MIN_LEAN_SLACK_DEG = 1e-3;

/** How far a leg is from level or from upright, whichever is nearer, degrees. */
export function leanDeg(v: RunPoint): number {
  const slope = (Math.atan2(Math.abs(v.z), Math.hypot(v.x, v.y)) * 180) / Math.PI;
  return Math.min(slope, 90 - slope);
}

/** Whether a leg that is neither level nor upright leans less than a run may; one drawn exactly at the limit doesn't, at any elevation. */
export const leansTooLittle = (v: RunPoint): boolean => leanDeg(v) < MIN_LEAN_DEG - MIN_LEAN_SLACK_DEG;

const PLUMB_PLAN_TOLERANCE = 1e-6;

/** Use the same centreline tolerance when moving a riser in plan or changing a network's elevation. */
export function isPlumbRiserSegment(seg: Pick<RunSegment, "start" | "end">): boolean {
  const dx = seg.end.x - seg.start.x;
  const dy = seg.end.y - seg.start.y;
  const dz = seg.end.z - seg.start.z;
  return Math.abs(dz) > PLUMB_PLAN_TOLERANCE && Math.hypot(dx, dy) <= PLUMB_PLAN_TOLERANCE * Math.max(1, Math.abs(dz));
}

export function segmentAxis(seg: Pick<RunSegment, "start" | "end">): RunPoint {
  return unit3(sub3(seg.end, seg.start));
}

export function segmentLength3(seg: Pick<RunSegment, "start" | "end">): number {
  return dist3(seg.start, seg.end);
}

/** Full 3D centreline before fitting cutbacks. A flex segment follows its stored path. */
export function segmentAxisLengthMm(seg: Pick<RunSegment, "start" | "end" | "flex">): number {
  if (!seg.flex) return segmentLength3(seg);
  let previous = seg.start;
  let length = 0;
  for (const point of seg.flex.path) {
    length += dist3(previous, point);
    previous = point;
  }
  return length + dist3(previous, seg.end);
}

/** Halfway along the stored 3D centreline, with height relative to the segment's level. */
export function segmentAxisMidpoint(seg: Pick<RunSegment, "start" | "end" | "flex">): RunPoint {
  if (!seg.flex) return scale3(add3(seg.start, seg.end), 0.5);
  let remaining = segmentAxisLengthMm(seg) / 2;
  let from = seg.start;
  const path = seg.flex.path;
  for (let i = 0; i <= path.length; i++) {
    const to = path[i] ?? seg.end;
    const length = dist3(from, to);
    if (length > 0 && remaining <= length) return add3(from, scale3(sub3(to, from), remaining / length));
    remaining -= length;
    from = to;
  }
  return seg.end;
}

/** A part connector in model coordinates: plan from the part's insertion point and rotation, height above the level. */
export interface WorldConnector {
  readonly connector: ResolvedConnector;
  readonly position: RunPoint;
  readonly direction: RunPoint;
}

export function partConnector(part: PartInstance, type: PartTypeElement, connectorId: string): WorldConnector | null {
  // An omitted filter resolves every connector. A failed ID lookup must never select the first one.
  if (!isLiveElement(type) || typeof connectorId !== "string" || !connectorId) return null;
  const c = resolveConnectors(type.definition, part.values, connectorId)[0];
  if (!c) return null;
  return worldConnector(part, c);
}

/** `c` as the type draws it (resolveConnectors); the part's mount is applied here. */
export function worldConnector(part: PartInstance, c: ResolvedConnector): WorldConnector {
  const position = mountPoint(part.mount, c.position);
  const plan = partToWorld(part, { x: position[0], y: position[1] });
  const a = (part.rotationDeg * Math.PI) / 180;
  const [dx, dy, dz] = mountPoint(part.mount, c.direction);
  const d = dir3(p3(dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a), dz));
  return { connector: c, position: round3(p3(plan.x, plan.y, part.offsetMm + position[2])), direction: d };
}

/** Optional material restriction on a size-specific port. Unspecified ports keep their existing size rules. */
export const CONNECTOR_RUN_MATERIAL = "kernel.run_material";

/** Only a dimensional mismatch may be resolved by the router's ordinary transition. */
export function connectorRunFit(c: ResolvedConnector, size: RunSize): "direct" | "transition" | { refused: string } {
  const required = c.values?.[CONNECTOR_RUN_MATERIAL];
  if (required !== undefined) {
    const actual = size.shape === "pipe" ? size.material : size.shape === "conduit" ? size.conduitType : undefined;
    if (actual !== required) {
      return { refused: `${c.label} requires ${String(required).toUpperCase()} and cannot take ${(actual ?? size.shape).toUpperCase()}` };
    }
  }
  return connectorDimensionsFit(c, size) ? "direct" : "transition";
}

export function connectorAccepts(c: ResolvedConnector, size: RunSize): boolean {
  return connectorRunFit(c, size) === "direct";
}

/** Rectangular connectors take either orientation. */
function connectorDimensionsFit(c: ResolvedConnector, size: RunSize): boolean {
  const close = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 0.5;
  switch (c.shape) {
    case "none":
      return true;
    case "rect":
      return (size.shape === "rect" || size.shape === "oval") && ((close(c.width, size.width) && close(c.height, size.height)) || (close(c.width, size.height) && close(c.height, size.width)));
    case "round":
      if (size.shape === "round") return close(c.diameter, size.diameter);
      if (size.shape === "pipe") return close(c.diameter, size.nominalMm);
      if (size.shape === "conduit") return close(c.diameter, size.tradeSizeMm);
      return false;
  }
}

/** The run size a connector itself has, for a run of `like`'s domain and material (null: no size of its own). */
export function connectorSize(c: ResolvedConnector, like: RunSize): RunSize | null {
  if (c.shape === "rect" && c.width !== undefined && c.height !== undefined) return { shape: "rect", width: c.width, height: c.height };
  if (c.shape === "round" && c.diameter !== undefined) {
    if (like.shape === "pipe") return { shape: "pipe", nominalMm: c.diameter, material: like.material };
    if (like.shape === "conduit") return { shape: "conduit", tradeSizeMm: c.diameter, conduitType: like.conduitType };
    return { shape: "round", diameter: c.diameter };
  }
  return null;
}

/** Where a port is and which way it faces, for any element that has ports. */
export interface PortInfo {
  readonly position: RunPoint;
  readonly direction: RunPoint;
  /** Null for a part connector with no size of its own. */
  readonly size: RunSize | null;
  readonly link: PortRef | undefined;
}

export function segmentPort(seg: RunSegment, port: string): PortInfo | null {
  if (port !== "start" && port !== "end") return null;
  const position = seg[port];
  const delta = sub3(position, port === "start" ? seg.end : seg.start);
  // Normalize only after classifying the stored piece, or a short plumb leg
  // can incorrectly acquire a sloping connector from rounding in plan.
  const direction = isPlumbLeg(delta) ? p3(0, 0, Math.sign(delta.z)) : dir3(delta);
  return { position, direction, size: seg.size, link: seg.links[port] };
}

export function fittingPort(f: RunFitting, port: string): RunPort | null {
  return f.ports.find((p) => p.id === port) ?? null;
}

export function portInfo(elements: Elements, ref: PortRef): PortInfo | null {
  const el = elements[ref.elementId];
  if (!el) return null;
  switch (el.kind) {
    case "run_segment":
      return segmentPort(el, ref.port);
    case "run_fitting": {
      const p = fittingPort(el, ref.port);
      return p ? { position: p.position, direction: p.direction, size: p.size, link: p.link } : null;
    }
    case "part": {
      const type = livePartType(elements, el);
      if (!type) return null;
      const w = partConnector(el, type, ref.port);
      if (!w) return null;
      return { position: w.position, direction: w.direction, size: null, link: el.links?.[ref.port] };
    }
    default:
      return null;
  }
}

/** Read one stored link without resolving the connector geometry. */
export function linkAt(el: BimElement, port: string): PortRef | undefined {
  switch (el.kind) {
    case "run_segment":
      return port === "start" ? el.links.start : port === "end" ? el.links.end : undefined;
    case "run_fitting":
      return el.ports.find((p) => p.id === port)?.link;
    case "part":
      return el.links?.[port];
    default:
      return undefined;
  }
}

/** Every linked port of an element: [own port, what it meets]. */
export function linksOf(el: BimElement): Array<[string, PortRef]> {
  switch (el.kind) {
    case "run_segment": {
      const out: Array<[string, PortRef]> = [];
      if (el.links.start) out.push(["start", el.links.start]);
      if (el.links.end) out.push(["end", el.links.end]);
      return out;
    }
    case "run_fitting":
      return el.ports.filter((p): p is RunPort & { link: PortRef } => p.link !== undefined).map((p) => [p.id, p.link]);
    case "part":
      return Object.entries(el.links ?? {});
    case "load_point":
      return el.joinedTo ? [["load", el.joinedTo]] : [];
    default:
      return [];
  }
}

/** Write (or clear) the link on one port, returning the new element; null when it has no such port. */
export function withLink(el: BimElement, port: string, link: PortRef | null): BimElement | null {
  switch (el.kind) {
    case "run_segment": {
      if (port !== "start" && port !== "end") return null;
      const links = { ...el.links };
      if (link) links[port] = link;
      else delete links[port];
      return { ...withoutOpenEndMark(el, port), links };
    }
    case "run_fitting": {
      if (!el.ports.some((p) => p.id === port)) return null;
      const { branchKept, ...rest } = el;
      return { ...rest, ...(branchKept && !link ? { branchKept } : {}), ports: el.ports.map((p) => (p.id !== port ? p : link ? { ...p, link } : withoutLink(p))) };
    }
    case "part": {
      const links: Record<string, PortRef> = { ...(el.links ?? {}) };
      if (link) links[port] = link;
      else delete links[port];
      const { links: _old, ...rest } = el;
      return Object.keys(links).length > 0 ? { ...rest, links } : rest;
    }
    case "load_point": {
      // A load point has one joint: the part connector serving it end to end (join_parts).
      if (port !== "load") return null;
      const { joinedTo: _was, ...rest } = el;
      return link ? { ...rest, joinedTo: link } : rest;
    }
    default:
      return null;
  }
}

function withoutLink(p: RunPort): RunPort {
  const { link: _cut, ...rest } = p;
  return rest;
}

/** Elements whose position depends on another element: a branch fitting on its host. */
export function hostOf(el: BimElement): ElementId | null {
  return el.kind === "run_fitting" && el.host ? el.host.segmentId : null;
}

/**
 * Point on a host at `s` from its start, and where a branch on `side` leaves
 * its face. A vertical host (a stack or riser) has no left or right: `dir` is
 * the level direction the branch leaves in. On a level host `face` `top` or
 * `bottom` leaves straight up or down instead of to the side. When `lateral.angleDeg`
 * is non-square (e.g. 45°), the branch outward unit vector tilts upstream
 * (opposite `downstreamSign` along the host) so flow enters smoothly downstream.
 */
export function hostedPoints(
  host: RunSegment,
  s: number,
  side: 1 | -1,
  dir?: { readonly x: number; readonly y: number },
  face?: string,
  t = 0,
  riserWidthAxis?: RunPoint,
  lateral?: Pick<HostedOn, "angleDeg" | "downstreamSign">,
): { onAxis: RunPoint; branch: RunPoint; outward: RunPoint } {
  const axis = segmentAxis(host);
  const onAxis = round3(add3(host.start, scale3(axis, s)));
  const left = p3(-axis.y, axis.x, 0);
  const vertical = Math.hypot(axis.x, axis.y) < 1e-6;
  const upDown = !vertical && (face === "top" || face === "bottom") ? (face === "top" ? 1 : -1) : 0;
  if (upDown !== 0) {
    const outward = p3(0, 0, upDown);
    // Across the face = outward × along: left of travel on the top, right on the bottom.
    const at = t === 0 ? onAxis : round3(add3(onAxis, scale3(left, t * upDown)));
    return { onAxis: at, branch: round3(add3(at, scale3(outward, hostHalfHeight(host.size)))), outward };
  }
  const angleDeg = lateral?.angleDeg;
  let outward: RunPoint;
  if (vertical) {
    outward = dir3(p3(dir?.x ?? 1, dir?.y ?? 0, 0));
  } else if (angleDeg !== undefined && Math.abs(angleDeg - 90) > 1) {
    const planAxis = unit3(p3(axis.x, axis.y, 0));
    const planLeft = p3(-planAxis.y, planAxis.x, 0);
    const rad = (angleDeg * Math.PI) / 180;
    const dn = lateral?.downstreamSign ?? 1;
    outward = dir3(add3(scale3(planLeft, side * Math.sin(rad)), scale3(planAxis, -dn * Math.cos(rad))));
  } else if (dir) {
    outward = dir3(p3(dir.x, dir.y, 0));
  } else {
    outward = dir3(scale3(left, side));
  }
  const at = t === 0 || vertical ? onAxis : round3(add3(onAxis, p3(0, 0, -side * t)));
  const half = vertical ? riserHalfWidth(host.size, outward, riserWidthAxis) : hostHalfWidth(host.size);
  return { onAxis: at, branch: round3(add3(at, scale3(outward, half))), outward };
}

/** Distance from a riser's axis to the face that a square branch leaves. */
export function riserHalfWidth(size: RunSize, outward: RunPoint, widthAxis?: RunPoint): number {
  if (widthAxis && (size.shape === "rect" || size.shape === "oval")) {
    return Math.abs(dot3(outward, unit3(widthAxis))) > 0.5 ? size.width / 2 : size.height / 2;
  }
  return hostHalfWidth(size);
}

/** Half the drawn height of a level run (its top or bottom face from the centreline); a single-line run's is 0. */
export function hostHalfHeight(size: RunSize): number {
  switch (size.shape) {
    case "rect":
    case "oval":
      return size.height / 2;
    case "round":
      return size.diameter / 2;
    default:
      return 0;
  }
}

export function hostHalfWidth(size: RunSize): number {
  switch (size.shape) {
    case "rect":
    case "oval":
      return size.width / 2;
    case "round":
      return size.diameter / 2;
    // A pipe tee's branch starts on the pipe's centreline; drawings show pipe single-line.
    case "pipe":
    case "conduit":
      return 0;
  }
}
