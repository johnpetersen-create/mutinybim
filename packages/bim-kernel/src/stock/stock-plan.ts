// SPDX-License-Identifier: Apache-2.0

import { stockPrices, type Pattern, type Problem } from "./stock-prices";

/**
 * How to cut a list of pieces from bought lengths: which lengths to buy, what
 * comes out of each stick, and what is left over. Pure arithmetic, in whole
 * nanometres, so the same list always gives the same plan.
 *
 * A piece comes whole from one stick. One longer than every stated length is
 * handed back as too long; nothing is spliced. A saw cut is lost between two
 * pieces and after the last one when anything is left.
 *
 * The aim is the least total length bought, then the fewest sticks. Small
 * lists are searched to the end, so their plan is known to be the least. For
 * a longer one the plan is the best found, beside a length no plan can go
 * under (stock-prices.ts): when the two are equal it is the least as well.
 */

export interface StockPiece {
  /** What the piece is, and how many alike. Two entries may have the same length. */
  readonly key: string;
  readonly lengthMm: number;
  readonly count: number;
}
export interface StockStick {
  readonly stockMm: number;
  /** Longest first. */
  readonly pieces: readonly { readonly key: string; readonly lengthMm: number }[];
  readonly kerfMm: number;
  readonly offcutMm: number;
}
export interface StockPlan {
  readonly sticks: readonly StockStick[];
  readonly tooLong: readonly StockPiece[];
  /** Pieces, bought length, saw cuts and offcuts: bought = net + kerf + offcut. */
  readonly netMm: number;
  readonly boughtMm: number;
  readonly kerfMm: number;
  readonly offcutMm: number;
  /** No plan can buy less than this. */
  readonly boundMm: number;
  /** Whether this is known to be the least that can be bought. */
  readonly least: boolean;
}
export interface StockInput {
  readonly pieces: readonly StockPiece[];
  readonly stockMm: readonly number[];
  readonly kerfMm: number;
  /** How many steps the search may take. Counted, never timed, so a slow machine gets the same plan. */
  readonly effort?: number;
  /** For repeated estimates, pack longest pieces into the first stick with room.
   * Skips the price and search stages. Check least before claiming an optimum. */
  readonly firstFitOnly?: boolean;
}

/** In whole nanometres 1/16 in is exact, so pieces that just fill a stick do. */
const NM = 1e6;
const nm = (mm: number) => Math.max(0, Math.round(mm * NM));
const EFFORT = 60_000;

/** The least total length of whole sticks that is at least `need`. */
function reachable(need: number, costs: readonly number[]): number {
  if (need <= 0) return 0;
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const unit = costs.reduce(gcd);
  const steps = Math.ceil(need / unit - 1e-9);
  const most = costs.reduce((a, b) => Math.max(a, b), 0) / unit;
  // Odd lengths have no useful common step: the plain bound stands.
  if (steps > 200_000 || most > 200_000) return need;
  const can = new Uint8Array(steps + most + 1);
  can[0] = 1;
  for (let i = 1; i < can.length; i++) if (costs.some((c) => { const j = i - c / unit; return j >= 0 && can[j] === 1; })) { can[i] = 1; if (i >= steps) return i * unit; }
  return need;
}

/** What `left` must cost at least, by its pieces' prices. */
function bound(left: readonly number[], price: readonly number[]): number {
  return left.reduce((n, c, i) => n + c * (price[i] ?? 0), 0);
}

/** Every way to fill a stick round the longest piece left, such that nothing more fits. Fullest first. */
function fills(p: Problem, left: readonly number[], first: number, spend: () => boolean): (Pattern & { readonly spare: number })[] {
  const out: (Pattern & { spare: number })[] = [];
  p.stock.forEach((stick, stock) => {
    const size = p.sizes[first] ?? 0;
    if (size > stick.room) return;
    const take = p.sizes.map(() => 0);
    take[first] = 1;
    const go = (i: number, room: number) => {
      if (!spend()) return;
      if (i === p.sizes.length) {
        // Leave out a fill something still fits in: the fuller one is never worse.
        if (p.sizes.every((s, k) => s > room || (left[k] ?? 0) <= (take[k] ?? 0))) out.push({ stock, take: [...take], spare: room });
        return;
      }
      const s = p.sizes[i] ?? Infinity;
      const base = take[i] ?? 0;
      for (let n = Math.min((left[i] ?? 0) - base, Math.floor(room / s)); n >= 0; n--) { take[i] = base + n; go(i + 1, room - n * s); }
      take[i] = base;
    };
    go(first, stick.room - size);
  });
  const waste = (x: { stock: number; spare: number }) => { const s = p.stock[x.stock]; return s ? x.spare / s.cost : 1; };
  return out.sort((a, b) => waste(a) - waste(b) || a.stock - b.stock || b.take.join().localeCompare(a.take.join()));
}

const less = (left: readonly number[], take: readonly number[]) => left.map((n, i) => n - (take[i] ?? 0));
const costOf = (p: Problem, plan: readonly Pattern[]) => plan.reduce((n, x) => n + (p.stock[x.stock]?.cost ?? 0), 0);

/** Longest first, each into the fullest stick it fits. Sticks open at `open`, then shrink to the shortest that holds them. */
function firstFit(p: Problem, count: readonly number[], open: number): Pattern[] | null {
  const sticks: { take: number[]; used: number; room: number }[] = [];
  for (let i = 0; i < p.sizes.length; i++) for (let n = 0; n < (count[i] ?? 0); n++) {
    const s = p.sizes[i] ?? 0;
    let best: (typeof sticks)[number] | null = null;
    for (const x of sticks) if (x.used + s <= x.room && (!best || x.used > best.used)) best = x;
    if (!best) {
      const own = [p.stock[open], ...p.stock].find((x) => x !== undefined && x.room >= s);
      if (!own) return null;
      best = { take: p.sizes.map(() => 0), used: 0, room: own.room };
      sticks.push(best);
    }
    best.take[i] = (best.take[i] ?? 0) + 1;
    best.used += s;
  }
  // Stock is in order of length, so the first that holds a stick is its shortest.
  return sticks.map((x) => ({ stock: p.stock.findIndex((s) => s.room >= x.used), take: x.take }));
}

/** Fill one stick after another as full as can be, round the longest piece left. */
function greedy(p: Problem, count: readonly number[], effort: number): Pattern[] | null {
  const plan: Pattern[] = [];
  let left: readonly number[] = count;
  while (left.some((n) => n > 0)) {
    let steps = effort;
    const best = fills(p, left, left.findIndex((n) => n > 0), () => steps-- > 0)[0];
    if (!best) return null;
    // Cut the same stick again for as long as its pieces last.
    do { plan.push(best); left = less(left, best.take); } while (best.take.every((n, i) => n <= (left[i] ?? 0)));
  }
  return plan;
}

const better = (p: Problem, a: readonly Pattern[] | null, b: readonly Pattern[] | null) => (!a ? b : !b ? a : costOf(p, b) < costOf(p, a) || (costOf(p, b) === costOf(p, a) && b.length < a.length) ? b : a);

/** The best plan `effort` steps find, and whether that was all of them. */
function search(p: Problem, count: readonly number[], price: readonly number[], effort: number, start: readonly Pattern[] | null): { plan: readonly Pattern[]; whole: boolean } {
  const costs = p.stock.map((s) => s.cost);
  const tried = p.stock.reduce((a, _, i) => better(p, a, firstFit(p, count, i)), start);
  let plan = better(p, tried, greedy(p, count, 4000)) ?? [];
  let cost = costOf(p, plan);
  let steps = effort;
  let whole = true;
  const spend = () => { if (steps-- > 0) return true; whole = false; return false; };
  const seen = new Map<string, readonly [cost: number, sticks: number]>();
  const go = (left: readonly number[], spent: number, sofar: readonly Pattern[]) => {
    if (!spend()) return;
    const first = left.findIndex((n) => n > 0);
    if (first < 0) { if (spent < cost || (spent === cost && sofar.length < plan.length)) { cost = spent; plan = [...sofar]; } return; }
    const least = spent + reachable(bound(left, price), costs);
    if (least > cost || (least === cost && sofar.length + 1 >= plan.length)) return;
    const k = left.join();
    const before = seen.get(k);
    if (before && (before[0] < spent || (before[0] === spent && before[1] <= sofar.length))) return;
    seen.set(k, [spent, sofar.length]);
    for (const f of fills(p, left, first, spend)) {
      if (!whole) return;
      go(less(left, f.take), spent + (p.stock[f.stock]?.cost ?? 0), [...sofar, f]);
    }
  };
  go(count, 0, []);
  return { plan, whole };
}

function solve(p: Problem, count: readonly number[], effort: number): { plan: readonly Pattern[]; bound: number; least: boolean } {
  const { price, plan: part } = stockPrices(p, count);
  const floor = reachable(bound(count, price), p.stock.map((s) => s.cost));
  // The whole sticks of the plan in fractions, and what is left over searched on its own.
  const sure = part.flatMap(({ pattern, times }) => Array.from({ length: Math.floor(times + 1e-7) }, () => pattern));
  const left = sure.reduce<readonly number[]>((n, x) => less(n, x.take), count);
  const rounded = left.some((n) => n < 0) ? null : [...sure, ...search(p, left, price, Math.ceil(effort / 2), null).plan];
  const r = search(p, count, price, Math.ceil(effort / 2), rounded);
  const cost = costOf(p, r.plan);
  // Searched to the end: what was found is the least, whatever the bound says.
  return { plan: r.plan, bound: r.whole ? cost : Math.min(floor, cost), least: r.whole || cost <= floor };
}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Cutting plan references missing stock");
  return value;
}

type Cut = { key: string; lengthMm: number };
type Board = { cost: number; pieces: Cut[] };

/** Very diverse schedules need linear memory, not one column per distinct length on
 * each board. Longest cuts first, into the earliest stick with room. The tree
 * keeps the most room in each half, so finding the next stick is logarithmic.
 * After cutting, choose the shortest sold length that holds each pattern. */
function manyCuts(sizes: readonly number[], bySize: ReadonlyMap<number, Cut[]>, stock: Problem["stock"], count: number): Board[] {
  const width = 2 ** Math.ceil(Math.log2(count));
  const room = new Float64Array(2 * width);
  const longest = required(stock[stock.length - 1]).room;
  const boards: Board[] = [];
  for (const size of sizes) for (const piece of bySize.get(size) ?? []) {
    let i = 1;
    if ((room[i] ?? 0) < size) {
      i = width + boards.length;
      boards.push({ cost: 0, pieces: [] });
      room[i] = longest;
    } else {
      while (i < width) i = 2 * i + ((room[2 * i] ?? 0) < size ? 1 : 0);
    }
    const board = required(boards[i - width]);
    board.pieces.push(piece);
    board.cost += size;
    room[i] = (room[i] ?? 0) - size;
    while (i > 1) {
      i = Math.floor(i / 2);
      room[i] = Math.max(room[2 * i] ?? 0, room[2 * i + 1] ?? 0);
    }
  }
  for (const board of boards) board.cost = required(stock.find((s) => s.room >= board.cost)).cost;
  return boards;
}

/** Candidate joint layout for any cut list. Keep the joint count fixed. Each blank
 * includes its own end allowance. Require an exact fit at the planner's precision. */
export function wholeStockJoint(stockMm: readonly number[], allowanceMm: number) {
  const sizes = new Set(stockMm.map(nm));
  return (lengthMm: number, pieces: number, minimumMm: number): number | undefined => {
    const length = nm(lengthMm);
    if (pieces < 2 || !Number.isSafeInteger(length) || length % pieces !== 0) return undefined;
    const net = length / pieces;
    return net >= nm(minimumMm) && sizes.has(net + nm(allowanceMm)) ? net / NM : undefined;
  };
}

/** Cut a requested length into the fewest end-to-end pieces, reserving the
 * minimum for every remaining piece before filling the next stock length.
 * The caller decides whether joining is allowed. An empty plan is infeasible. */
export function splitStockLength(lengthMm: number, longestMm: number, leastMm: number): readonly number[] {
  const [length, longest, least] = [nm(lengthMm), nm(longestMm), nm(leastMm)] as const;
  if (![length, longest, least].every((v) => Number.isSafeInteger(v) && v > 0)) return [];
  const n = Math.ceil(length / longest);
  if (length < n * least || n > 1_000_000) return [];
  let remaining = length;
  return Array.from({ length: n }, (_, i) => {
    const size = Math.min(longest, remaining - (n - i - 1) * least);
    remaining -= size;
    return size / NM;
  });
}

/** A single profile at a time, in millimetres. Callers retain material and usage rules. */
export function planStock(input: StockInput): StockPlan {
  if (!Number.isFinite(input.kerfMm) || input.kerfMm < 0) throw new RangeError("Saw kerf must be finite and nonnegative");
  if (input.pieces.some((p) => !Number.isSafeInteger(p.count) || p.count < 0)) throw new RangeError("Cut quantities must be nonnegative whole numbers");
  if (input.pieces.some((p) => p.count && (!Number.isSafeInteger(nm(p.lengthMm)) || !nm(p.lengthMm)))) throw new RangeError("Cut lengths must be finite and positive");
  const kerf = nm(input.kerfMm);
  const stock = [...new Set(input.stockMm.map(nm).filter((s) => Number.isSafeInteger(s) && s > 0))].sort((a, b) => a - b).map((cost) => ({ cost, room: cost + kerf }));
  const longest = stock[stock.length - 1]?.cost ?? 0;
  const real = input.pieces.filter((x) => x.count > 0 && x.lengthMm > 0);
  const tooLong = real.filter((x) => nm(x.lengthMm) > longest);
  const fits = real.filter((x) => nm(x.lengthMm) <= longest);
  const bySize = new Map<number, { key: string; lengthMm: number }[]>();
  for (const x of [...fits].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    const at = nm(x.lengthMm) + kerf;
    const list = bySize.get(at) ?? [];
    for (let i = 0; i < x.count; i++) list.push({ key: x.key, lengthMm: x.lengthMm });
    bySize.set(at, list);
  }
  const sizes = [...bySize.keys()].sort((a, b) => b - a);
  const none = { sticks: [], tooLong, netMm: 0, boughtMm: 0, kerfMm: 0, offcutMm: 0, boundMm: 0, least: true };
  if (!sizes.length) return none;
  const p: Problem = { sizes, stock };
  const counts = sizes.map((s) => bySize.get(s)?.length ?? 0);
  const count = counts.reduce((a, b) => a + b, 0);
  // Bound the dense price matrix and search depth independently of model size.
  const r = !input.firstFitOnly && sizes.length <= 256 && count <= 2048 ? solve(p, counts, input.effort ?? EFFORT) : null;
  const boards = r ? r.plan.map((x): Board => ({
    cost: required(stock[x.stock]).cost,
    pieces: x.take.flatMap((n, i) => (bySize.get(sizes[i] ?? 0) ?? []).splice(0, n)),
  })) : manyCuts(sizes, bySize, stock, count);
  const sticks = boards.map(({ cost: own, pieces }): StockStick => {
    const net = pieces.reduce((n, q) => n + nm(q.lengthMm), 0);
    const between = (pieces.length - 1) * kerf;
    // The cut after the last piece takes what is there, up to one saw cut.
    const last = Math.min(kerf, own - net - between);
    return { stockMm: own / NM, pieces, kerfMm: (between + last) / NM, offcutMm: (own - net - between - last) / NM };
  }).sort((a, b) => b.stockMm - a.stockMm || a.offcutMm - b.offcutMm || (a.pieces.map((q) => q.key).join() < b.pieces.map((q) => q.key).join() ? -1 : 1));
  const sum = (f: (s: StockStick) => number) => Math.round(sticks.reduce((n, s) => n + f(s), 0) * NM) / NM;
  const netMm = sum((s) => s.pieces.reduce((n, q) => n + nm(q.lengthMm) / NM, 0));
  const boughtMm = sum((s) => s.stockMm);
  // Even without the dense solver every purchase must cover the net piece length.
  const boundMm = r ? r.bound / NM : netMm;
  return {
    sticks, tooLong, netMm, boughtMm, kerfMm: sum((s) => s.kerfMm), offcutMm: sum((s) => s.offcutMm),
    boundMm, least: r?.least ?? (boughtMm === boundMm),
  };
}
