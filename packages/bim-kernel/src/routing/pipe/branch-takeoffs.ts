import type { SystemKind } from "../../parts";
import { normalizeAngleDeg } from "../../site";
import type { Vec2 } from "../../types";
import { packFittingFamilies } from "../../registry/fitting-family-point";
import type { RunSize } from "../types";
import { pipeBranchForAngle } from "./families";
import { turnAnglesWords } from "./turn-angles";

/**
 * The angles a pipe branch may leave its trunk at, and the plan routes that
 * end on one of them. Both are read from the branch families in force, so an
 * angle is offered only when a fitting is made at it for this service,
 * material and size.
 */

type PipeSize = Extract<RunSize, { shape: "pipe" }>;

/** One angle a branch fitting is made at, with the first fitting made there. */
export interface PipeTakeoff {
  /** Between the branch pipe and the trunk, degrees: 90 leaves square, less than 90 heads back upstream. */
  readonly angleDeg: number;
  readonly family: string;
  readonly name: string;
}

/** The branch angles made for this service and pipe, smallest first; empty when no family here says. */
export function pipeTakeoffs(kind: SystemKind, size: PipeSize | undefined): readonly PipeTakeoff[] {
  const angles = new Set<number>();
  for (const f of packFittingFamilies()) if (f.domain === "pipe" && f.pipe?.branch) angles.add(f.pipe.branch.angleDeg);
  const out: PipeTakeoff[] = [];
  for (const angleDeg of [...angles].sort((a, b) => a - b)) {
    const f = pipeBranchForAngle(kind, size, angleDeg);
    if (f) out.push({ angleDeg, family: f.id, name: f.name });
  }
  return out;
}

/** "through a wye (45°), its pipe heading back upstream, or square to the trunk". */
export function takeoffWords(takeoffs: readonly PipeTakeoff[]): string {
  const words = takeoffs.map((t) => (t.angleDeg === 90 ? "square to the trunk" : `through a ${t.name.toLowerCase()}, its pipe heading back upstream`));
  return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")}, or ${words[words.length - 1]}`;
}

export interface BranchRoutesInput {
  /** The trunk's ends in plan, in the direction it flows. */
  readonly trunk: { readonly upstream: Vec2; readonly downstream: Vec2 };
  /** Where the branch pipe starts. */
  readonly from: Vec2;
  /** The way the pipe already heads at `from`, degrees counter-clockwise from east. Absent: any way. */
  readonly headingDeg?: number;
  readonly takeoffs: readonly PipeTakeoff[];
  /** The turns this pipe's elbows make, degrees. */
  readonly turnAnglesDeg: readonly number[];
  /** Length of the piece before a bend, and the shortest piece after it. */
  readonly minLegMm: number;
}

export interface BranchRouteOption {
  readonly takeoff: PipeTakeoff;
  /** The elbow on the way, or null when the pipe runs straight into the takeoff. */
  readonly turnDeg: number | null;
  /** From the point on the trunk out to `from`. */
  readonly points: readonly Vec2[];
  readonly lengthMm: number;
}

export interface BranchRoutes {
  /** Fewest bends first, then shortest. */
  readonly options: readonly BranchRouteOption[];
  /** Every takeoff with no route, and why. */
  readonly refused: readonly { readonly takeoff: PipeTakeoff; readonly reason: string }[];
}

const SAME_DEG = 0.5;
const rad = (deg: number) => (deg * Math.PI) / 180;
const um = (v: number) => Math.round(v * 1000) / 1000 || 0;

/**
 * Plan routes from a point to a trunk, straight in or with one elbow. Plan
 * geometry only: the fall, the fittings' lengths and what stands in the way
 * are checked when the route is made.
 */
export function branchRoutes(input: BranchRoutesInput): BranchRoutes {
  const { trunk, from, minLegMm } = input;
  // A heading can accumulate full turns. Use the same bearing to select an elbow and locate its bend.
  const heading = input.headingDeg === undefined ? undefined : normalizeAngleDeg(input.headingDeg);
  const ax = trunk.downstream.x - trunk.upstream.x;
  const ay = trunk.downstream.y - trunk.upstream.y;
  const length = Math.hypot(ax, ay);
  const options: BranchRouteOption[] = [];
  const refused: { takeoff: PipeTakeoff; reason: string }[] = [];
  const u = { x: ax / length, y: ay / length };
  const across = (p: Vec2) => (p.x - trunk.upstream.x) * -u.y + (p.y - trunk.upstream.y) * u.x;
  const away = across(from);
  for (const takeoff of input.takeoffs) {
    const no = (reason: string) => refused.push({ takeoff, reason });
    if (!(length > 1)) { no("The trunk stands upright, so it has no direction in plan"); continue; }
    if (Math.abs(away) < 1) { no("The start is on the trunk's line, so no branch can come in from its side"); continue; }
    // Towards the trunk, leaning downstream.
    const toward = away > 0 ? { x: u.y, y: -u.x } : { x: -u.y, y: u.x };
    const [c, s] = [Math.cos(rad(takeoff.angleDeg)), Math.sin(rad(takeoff.angleDeg))];
    const last = { x: u.x * c + toward.x * s, y: u.y * c + toward.y * s };
    const lastDeg = ((Math.atan2(last.y, last.x) * 180) / Math.PI + 360) % 360;
    let bend: Vec2 | null = null;
    let turnDeg: number | null = null;
    if (heading !== undefined) {
      const turn = Math.abs(normalizeAngleDeg(lastDeg - heading));
      if (turn > SAME_DEG) {
        turnDeg = input.turnAnglesDeg.find((a) => Math.abs(a - turn) <= SAME_DEG) ?? null;
        if (turnDeg === null) { no(`It takes a ${Math.round(turn * 10) / 10}° turn from the way the pipe heads; its elbows turn ${turnAnglesWords(input.turnAnglesDeg)}`); continue; }
        bend = { x: from.x + Math.cos(rad(heading)) * minLegMm, y: from.y + Math.sin(rad(heading)) * minLegMm };
      }
    }
    const at = bend ?? from;
    const left = across(at) * Math.sign(away);
    const reach = left / s;
    if (!(reach >= minLegMm)) { no(bend ? "There isn't room for a straight piece on each side of the elbow before the trunk" : "The start is too close to the trunk for a straight piece"); continue; }
    const on = { x: at.x + last.x * reach, y: at.y + last.y * reach };
    const station = (on.x - trunk.upstream.x) * u.x + (on.y - trunk.upstream.y) * u.y;
    if (station < 0 || station > length) { no(`It would meet the trunk's line past its ${station < 0 ? "upstream" : "downstream"} end`); continue; }
    options.push({
      takeoff,
      turnDeg,
      points: [on, ...(bend ? [bend] : []), from].map((p) => ({ x: um(p.x), y: um(p.y) })),
      lengthMm: um(reach + (bend ? minLegMm : 0)),
    });
  }
  options.sort((a, b) => Number(a.turnDeg !== null) - Number(b.turnDeg !== null) || a.lengthMm - b.lengthMm);
  return { options, refused };
}
