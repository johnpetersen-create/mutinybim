import type { BimElement, PartInstance } from "../types";
import type { DoubleChoiceBranch } from "../registry/fitting-family-point";
import { PUMPED_SEGMENT_KEY } from "../connections/regimes/from-model";
import { segmentWidthAxis } from "./fittings/geometry";
import { fittingFamilies, fittingFamily, resolveParams, type FittingFamily } from "./fittings/library";
import { pipeFittingLabel } from "./pipe/families";
import { angleBetween, hostedPoints, segmentAxis } from "./geometry";
import type { HostedOn, RunFitting, RunPoint, RunPort, RunSegment } from "./types";

/**
 * A hosted branch fitting with two branches leaving opposite sides of its run
 * at one point: two branches joining a riser back to back, two laterals
 * meeting a sloped run at one point, a cross on a main (#1176).
 *
 * It is one fitting. Its first branch is the port `branch`, placed where its
 * `host` says (side, or level direction on a riser). The second is the port
 * `branch_2`, placed by the same `host` turned to the other side: the
 * opposite `side`, the opposite `dir`, the same station, angle and flow
 * sign. So everything that slides, re-hosts or re-derives a hosted fitting
 * keeps both openings where they belong from the one `host`.
 *
 * Which family a single branch fitting becomes when it is doubled is data on
 * the families (`pipe.doubleOf`), contributed by the add-on that owns them.
 */

export const BRANCH_PORT = "branch";
export const OPPOSITE_BRANCH_PORT = "branch_2";

/** Within this distance along the run (mm) a second branch is "at the same point" as the first. */
export const DOUBLE_STATION_TOL_MM = 0.5;

type Elements = Readonly<Record<string, BimElement>>;

export function isDoubleBranch(f: Pick<RunFitting, "host" | "ports">): boolean {
  // Imported single openings may have any valid port name, including "branch_2".
  return f.host !== undefined && f.ports.length === 2 && f.ports[0]?.id !== OPPOSITE_BRANCH_PORT && f.ports[1]?.id === OPPOSITE_BRANCH_PORT;
}

/** Compare the plan headings of a pipe and its opening, independent of pitch. */
export function matchesBranchHeading(a: Pick<RunPoint, "x" | "y">, b: Pick<RunPoint, "x" | "y">): boolean {
  return angleBetween({ ...a, z: 0 }, { ...b, z: 0 }) <= 1;
}

function isRiser(host: RunSegment): boolean {
  const a = segmentAxis(host);
  return Math.hypot(a.x, a.y) < 1e-6;
}

/**
 * The same place on the run, turned to the other side: on a riser the
 * opposite level direction; on a level or sloped run the other side, with a
 * lateral's stored direction mirrored across the run (it still leans upstream).
 */
export function oppositeHostedOn(host: RunSegment, h: HostedOn): HostedOn {
  const side: 1 | -1 = h.side === 1 ? -1 : 1;
  if (!h.dir) return { ...h, side };
  if (isRiser(host)) return { ...h, side, dir: { x: -h.dir.x || 0, y: -h.dir.y || 0 } };
  const a = segmentAxis(host);
  const len = Math.hypot(a.x, a.y);
  const ax = a.x / len;
  const ay = a.y / len;
  const along = h.dir.x * ax + h.dir.y * ay;
  const r = (v: number) => Math.round(v * 1e6) / 1e6 || 0;
  return { ...h, side, dir: { x: r(2 * along * ax - h.dir.x), y: r(2 * along * ay - h.dir.y) } };
}

/** Where a hosted fitting's centre and each of its openings sit for `h` on `host`. */
export function hostedPortsAt(elements: Elements, host: RunSegment, h: HostedOn, ports: readonly RunPort[]): { readonly onAxis: RunPoint; readonly branch: RunPoint; readonly ports: RunPort[] } {
  const wAxis = h.dir ? segmentWidthAxis(elements, host) : undefined;
  const at = hostedPoints(host, h.s, h.side, h.dir, h.face, h.t, wAxis, h);
  const two = isDoubleBranch({ host: h, ports });
  const o = two ? oppositeHostedOn(host, h) : null;
  const at2 = o ? hostedPoints(host, o.s, o.side, o.dir, o.face, o.t, wAxis, o) : null;
  return {
    onAxis: at.onAxis,
    branch: at.branch,
    ports: ports.map((p) => {
      const where = p.id === OPPOSITE_BRANCH_PORT && at2 ? at2 : at;
      return { ...p, position: where.branch, direction: where.outward };
    }),
  };
}

/** The families that are the double of `singleId`, in library order. */
export function doubleFamiliesOf(singleId: string): readonly FittingFamily[] {
  return fittingFamilies().filter((f) => f.pipe?.doubleOf === singleId);
}

/**
 * What a branch carries at its far end, walking out from `ref` (the branch's
 * first piece) along straight pieces and two-opening fittings (elbows,
 * transitions): its terminating part and connector (null when it ends
 * anywhere else, joins another run, or runs past `maxSteps`), and whether any
 * segment walked along it is lifted (`flow.pumped: true`).
 */
export function branchEndInfo(find: (id: string) => BimElement | undefined, ref: { readonly elementId: string; readonly port: string } | undefined, maxSteps = 64): DoubleChoiceBranch {
  let at = ref;
  let pumped = false;
  for (let i = 0; at && i < maxSteps; i++) {
    const el = find(at.elementId);
    if (el?.kind === "part") return { part: el, connectorId: at.port, pumped };
    if (el?.kind === "run_segment") {
      if (el.values?.[PUMPED_SEGMENT_KEY] === true) pumped = true;
      at = at.port === "start" ? el.links.end : at.port === "end" ? el.links.start : undefined;
      continue;
    }
    if (el?.kind === "run_fitting" && !el.host && el.ports.length === 2) {
      const { port } = at;
      at = el.ports.find((p) => p.id !== port)?.link;
      continue;
    }
    return { part: null, connectorId: null, pumped };
  }
  return { part: null, connectorId: null, pumped };
}

/**
 * The part a branch ends on, walking out from `ref` (the branch's first piece)
 * along straight pieces and two-opening fittings (elbows, transitions); null
 * when it ends anywhere else, joins another run, or runs past `maxSteps`.
 */
export function partAtBranchEnd(find: (id: string) => BimElement | undefined, ref: { readonly elementId: string; readonly port: string } | undefined, maxSteps = 64): PartInstance | null {
  return branchEndInfo(find, ref, maxSteps).part;
}

/** The double of `singleId`: `preferred` when it is one, else the first in library order; null when none is made. */
export function doubleFamilyFor(singleId: string, preferred?: string): FittingFamily | null {
  const all = doubleFamiliesOf(singleId);
  return (preferred ? all.find((f) => f.id === preferred) : undefined) ?? all[0] ?? null;
}

/** The single-branch family a double family halves back to, or null. */
export function singleFamilyOf(doubleId: string | undefined): FittingFamily | null {
  const single = doubleId ? fittingFamily(doubleId)?.pipe?.doubleOf : undefined;
  return single ? fittingFamily(single) : null;
}

/**
 * The hosted fitting already at this point of `host` that a branch leaving
 * from `h` would make into a double: a single tee or wye, at the same
 * station, on the opposite side (or level direction), at the same angle and
 * flow sign. Top and bottom taps never pair.
 */
export function oppositeBranchAt(elements: Elements, host: RunSegment, h: HostedOn): RunFitting | null {
  if (h.face) return null;
  for (const id of host.branches) {
    const e = elements[id];
    if (e?.kind !== "run_fitting" || !e.host || e.host.face) continue;
    if (e.fittingType !== "tee" && e.fittingType !== "wye") continue;
    if (e.ports.length !== 1 || e.ports[0]?.id !== BRANCH_PORT) continue;
    if (Math.abs(e.host.s - h.s) > DOUBLE_STATION_TOL_MM) continue;
    const angle = (x: HostedOn) => (x.angleDeg !== undefined && Math.abs(x.angleDeg - 90) > 1 ? x.angleDeg : 90);
    if (Math.abs(angle(e.host) - angle(h)) > 1) continue;
    if (angle(h) !== 90 && (e.host.downstreamSign ?? 1) !== (h.downstreamSign ?? 1)) continue;
    if (isRiser(host)) {
      if (!e.host.dir || !h.dir) continue;
      if (!matchesBranchHeading(e.host.dir, { x: -h.dir.x, y: -h.dir.y })) continue;
    } else if (e.host.side === h.side) continue;
    return e;
  }
  return null;
}

/**
 * A double fitting that lost one branch: the single fitting it halves back
 * to, keeping the branch still joined as its `branch`. When that is the
 * second branch, the fitting's `host` turns to its side. Null when neither
 * branch is joined any more, or `f` is not a double.
 */
export function withoutBranch(host: RunSegment, f: RunFitting, lost: string): { readonly fitting: RunFitting; readonly renamed: { readonly from: string; readonly to: string } | null } | null {
  if (!f.host || !isDoubleBranch(f)) return null;
  const keep = f.ports.find((p) => p.id !== lost);
  if (!keep) return null;
  const single = singleFamilyOf(f.family);
  const { coefficientOverride: _cleared, ...rest } = f;
  const hostOn = keep.id === OPPOSITE_BRANCH_PORT ? oppositeHostedOn(host, f.host) : f.host;
  const params = single ? resolveParams(single, f.params) : f.params;
  return {
    fitting: {
      ...rest,
      host: hostOn,
      ...(single ? { family: single.id, label: pipeFittingLabel(single, [keep.size], host.size) } : {}),
      ...(params && Object.keys(params).length > 0 ? { params } : {}),
      ports: [{ ...keep, id: BRANCH_PORT }],
    },
    renamed: keep.id === BRANCH_PORT ? null : { from: keep.id, to: BRANCH_PORT },
  };
}
