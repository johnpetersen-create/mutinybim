// SPDX-License-Identifier: Apache-2.0
/**
 * Baseboard and crown to buy and how to cut them: the unbroken stretches `roomTrimTakeoff` measures, cut from the
 * lengths the caller can buy. Stock lengths, saw cut and allowances are the caller's own. Nothing is assumed or priced.
 */
import { planStock, splitStockLength, wholeStockJoint, type StockPlan } from "../stock/stock-plan";
import type { BimElement, ElementId } from "../types";
import { roomTrimTakeoff, type RoomNotMeasuredReason, type RoomTrimOptions, type TrimIssue, type TrimPiece, type TrimRun } from "./room-trim";

export interface TrimStockOptions extends RoomTrimOptions {
  /** The lengths that can be bought, mm. */
  readonly stockMm: readonly number[];
  /** Width one saw cut takes out, mm. */
  readonly kerfMm: number;
  /** Added to every piece for mitres and trimming to fit, mm. Default 0. */
  readonly allowanceMm?: number;
  /** Joins a stretch longer than every stock length from pieces at least this long, mm. Absent: such a stretch is reported, not joined. */
  readonly shortestJoinedMm?: number;
}

/** One piece to cut. */
export interface TrimCut {
  /** "219 B3": the room, B for baseboard or C for crown, and its place round the room. A joined stretch adds a number for each part. */
  readonly key: string;
  readonly spaceId: ElementId;
  /** The walls behind it. Walls in one line share a piece. */
  readonly hostIds: readonly ElementId[];
  /** On the wall, before the allowance. */
  readonly netMm: number;
  /** To cut, with the allowance. */
  readonly cutMm: number;
}

export interface TrimStockLine {
  readonly trim: "baseboard" | "crown";
  readonly cuts: readonly TrimCut[];
  /** How many of each length to buy, longest first. */
  readonly buy: readonly { readonly stockMm: number; readonly count: number }[];
  /** Stick by stick. `least` says whether the total length bought is minimal for these cuts, with joint positions fixed. */
  readonly plan: StockPlan;
  /** Stretches longer than every stock length, left out of `buy`. */
  readonly tooLong: readonly TrimCut[];
  readonly joints: number;
  /** Edges left out or not known, by room, as `roomTrimTakeoff` reports them. */
  readonly issues: readonly (TrimIssue & { readonly spaceId: ElementId })[];
}

export interface TrimStockTakeoff {
  readonly lines: readonly TrimStockLine[];
  readonly notMeasured: readonly { readonly spaceId: string; readonly reason: RoomNotMeasuredReason }[];
  /** Every room was read, every edge measured and every stretch fits a stock length. */
  readonly complete: boolean;
}

type Elements = Readonly<Record<string, BimElement>>;
interface Stretch { readonly start: TrimPiece["start"]; readonly end: TrimPiece["end"]; readonly lengthMm: number; readonly hostIds: readonly ElementId[] }

const TOUCH_MM = 1;
/** About half a degree: straighter than this needs no mitre. */
const STRAIGHT_SIN = 0.01;

function continues(a: Stretch, b: Stretch): boolean {
  if (Math.hypot(b.start.x - a.end.x, b.start.y - a.end.y) > TOUCH_MM) return false;
  const [ax, ay, bx, by] = [a.end.x - a.start.x, a.end.y - a.start.y, b.end.x - b.start.x, b.end.y - b.start.y];
  return ax * bx + ay * by > 0 && Math.abs(ax * by - ay * bx) <= STRAIGHT_SIN * a.lengthMm * b.lengthMm;
}
const joined = (a: Stretch, b: Stretch): Stretch => ({ start: a.start, end: b.end, lengthMm: a.lengthMm + b.lengthMm, hostIds: [...new Set([...a.hostIds, ...b.hostIds])] });

/** Trim runs across two walls in one line without a joint, also where the room's edges start over. */
function stretchesOf(run: TrimRun): Stretch[] {
  const out: Stretch[] = [];
  for (const p of run.pieces) {
    const next: Stretch = { start: p.start, end: p.end, lengthMm: p.lengthMm, hostIds: [p.hostId] };
    const last = out[out.length - 1];
    if (last && continues(last, next)) out[out.length - 1] = joined(last, next);
    else out.push(next);
  }
  const [first, last] = [out[0], out[out.length - 1]];
  if (out.length > 1 && first && last && continues(last, first)) return [joined(last, first), ...out.slice(1, -1)];
  return out;
}

const positive = (v: number): boolean => Number.isFinite(v) && v > 0;

/** Trim to buy and cut. Throws a `RangeError` saying which input is wrong. */
export function trimStockTakeoff(elements: Elements, options: TrimStockOptions): TrimStockTakeoff {
  const { stockMm, kerfMm, allowanceMm = 0, shortestJoinedMm, ...trim } = options;
  if (stockMm.length === 0 || !stockMm.every(positive)) throw new RangeError("Give at least one stock length, each more than 0.");
  if (!(Number.isFinite(kerfMm) && kerfMm >= 0)) throw new RangeError("The saw cut must be 0 or more.");
  if (!(Number.isFinite(allowanceMm) && allowanceMm >= 0)) throw new RangeError("The allowance must be 0 or more.");
  const longest = Math.max(...stockMm);
  if (allowanceMm >= longest) throw new RangeError("The allowance must be less than the longest stock length.");
  if (shortestJoinedMm !== undefined && !(positive(shortestJoinedMm) && shortestJoinedMm + allowanceMm <= longest)) throw new RangeError("The shortest joined piece must be more than 0 and fit the longest stock length.");

  const whole = wholeStockJoint(stockMm, allowanceMm);
  const { rooms, notMeasured } = roomTrimTakeoff(elements, trim);
  const line = (kind: TrimStockLine["trim"]): TrimStockLine | null => {
    const runs = rooms.flatMap((r) => { const run = r[kind]; return run ? [{ room: r, run }] : []; });
    if (runs.length === 0) return null;
    let cuts: TrimCut[] = [];
    const alternatives = new Map<number, number>();
    const tooLong: TrimCut[] = [];
    let joints = 0;
    // Two rooms may share a number. The id then tells their pieces apart.
    const numbers = new Map<string, number>();
    for (const { room } of runs) numbers.set(room.number, (numbers.get(room.number) ?? 0) + 1);
    for (const { room, run } of runs) {
      const name = room.number !== "" && numbers.get(room.number) === 1 ? room.number : room.spaceId;
      stretchesOf(run).forEach((s, i) => {
        const key = `${name} ${kind === "baseboard" ? "B" : "C"}${i + 1}`;
        const cut = (k: string, netMm: number): TrimCut => ({ key: k, spaceId: room.spaceId, hostIds: s.hostIds, netMm, cutMm: netMm + allowanceMm });
        if (s.lengthMm + allowanceMm <= longest + 1e-6) return void cuts.push(cut(key, s.lengthMm));
        const parts = shortestJoinedMm === undefined ? [] : splitStockLength(s.lengthMm, longest - allowanceMm, shortestJoinedMm);
        if (parts.length === 0) return void tooLong.push(cut(key, s.lengthMm));
        joints += parts.length - 1;
        const even = whole(s.lengthMm, parts.length, shortestJoinedMm ?? 0);
        parts.forEach((mm, k) => {
          if (even !== undefined && even !== mm) alternatives.set(cuts.length, even);
          cuts.push(cut(`${key}.${k + 1}`, mm));
        });
      });
    }
    const pack = (list: readonly TrimCut[]) => planStock({ pieces: list.map((c) => ({ key: c.key, lengthMm: Math.min(c.cutMm, longest), count: 1 })), stockMm, kerfMm });
    let plan = pack(cuts);
    // Offcuts can satisfy other rooms. Compare complete orders before moving joints.
    if (alternatives.size && plan.boughtMm > plan.netMm) {
      const other = cuts.map((c, i) => {
        const netMm = alternatives.get(i);
        return netMm === undefined ? c : { ...c, netMm, cutMm: netMm + allowanceMm };
      });
      const candidate = pack(other);
      if (candidate.boughtMm < plan.boughtMm) {
        cuts = other;
        plan = candidate;
      }
    }
    const counts = new Map<number, number>();
    for (const s of plan.sticks) counts.set(s.stockMm, (counts.get(s.stockMm) ?? 0) + 1);
    return {
      trim: kind, cuts, plan, tooLong, joints,
      buy: [...counts].sort((a, b) => b[0] - a[0]).map(([mm, count]) => ({ stockMm: mm, count })),
      issues: runs.flatMap(({ room, run }) => run.issues.map((x) => ({ ...x, spaceId: room.spaceId }))),
    };
  };
  const lines = [line("baseboard"), line("crown")].flatMap((l) => (l ? [l] : []));
  return { lines, notMeasured, complete: lines.length > 0 && notMeasured.length === 0 && lines.every((l) => l.tooLong.length === 0 && l.issues.length === 0) };
}
