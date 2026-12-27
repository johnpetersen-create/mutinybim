/** @jest-environment node */
import { loftConvex, p3, type Convex, type P3 } from "@permitzip/bim-lint";
import { sweepTurn } from "../src/turn-contact";
import { firstTouch, gapBetween, meet, solidOf, turned } from "./turn-oracle";

/** More with MOVES_TURN_CASES, other models with MOVES_TURN_SEED. */
const CASES = Number(process.env.MOVES_TURN_CASES ?? 400), SEED = Number(process.env.MOVES_TURN_SEED ?? 1);
const RAD = Math.PI / 180;
/** Closer calls than this (mm) are left to the hand-worked cases: the points themselves are rounded. */
const SURE = 1e-6;

function dice(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (lo: number, hi: number) => lo + (hi - lo) * next();
  const pick = <T,>(options: readonly [T, ...T[]]): T => options[Math.floor(next() * options.length)] ?? options[0];
  const direction = (): P3 => {
    const z = between(-1, 1), t = between(0, 2 * Math.PI), r = Math.sqrt(1 - z * z);
    return p3(r * Math.cos(t), r * Math.sin(t), z);
  };
  return { between, pick, direction };
}
type Dice = ReturnType<typeof dice>;

const move = (c: Convex, by: P3): Convex => {
  const points = c.points.map(p => p3(p.x + by.x, p.y + by.y, p.z + by.z));
  return loftConvex(points.slice(0, points.length / 2), points.slice(points.length / 2), { preserveDirections: true });
};
/** A box or a tapered prism with 3 to 8 sides, square to the plan or tipped any way. */
function solid(d: Dice, sizes: readonly [number, number], square: boolean): Convex {
  const sides = d.pick([4, 4, 4, 3, 5, 8]), [w, l, h] = [d.between(...sizes), d.between(...sizes), d.between(...sizes)];
  const taper = d.pick([1, 1, 0.6]);
  const ring = (k: number, z: number) => Array.from({ length: sides }, (_, i) => {
    const t = (2 * i + 1) * Math.PI / sides;
    return p3(k * w * Math.cos(t), k * l * Math.sin(t), z);
  });
  const u = square ? p3(0, 0, 1) : d.direction(), t = square ? 0 : d.between(0, 2 * Math.PI), c = Math.cos(t), s = Math.sin(t);
  const tip = (p: P3) => {
    const k = (u.x * p.x + u.y * p.y + u.z * p.z) * (1 - c);
    return p3(p.x * c + (u.y * p.z - u.z * p.y) * s + u.x * k, p.y * c + (u.z * p.x - u.x * p.z) * s + u.y * k, p.z * c + (u.x * p.y - u.y * p.x) * s + u.z * k);
  };
  return loftConvex(ring(1, -h / 2).map(tip), ring(taper, h / 2).map(tip), { preserveDirections: true });
}

interface Turn { a: Convex; b: Convex; pivot: P3; axis: P3; from: number; to: number }
/** The other solid's frame: relative to the pivot, at the starting angle, turning the positive way. */
function seen({ a, b, pivot, axis, from, to }: Turn) {
  const way = to < from ? -1 : 1, spin = [way * axis.x, way * axis.y, way * axis.z] as const;
  return { a: turned(solidOf(a, pivot), spin, way * (from % 360) * RAD), b: solidOf(b, pivot), axis: spin, end: Math.min(360, Math.abs(to - from)) * RAD };
}
/** Smallest gap over the turn: a sweep of samples, then a closing search around the best ones. */
function smallestGap(turn: Turn): { mm: number; at: number } {
  const { a, b, axis, end } = seen(turn), gap = (t: number) => gapBetween(turned(a, axis, t), b);
  const step = end / 90;
  let best = { mm: Infinity, at: 0 };
  const rows = Array.from({ length: 91 }, (_, i) => ({ mm: gap(i * step), at: i * step })).sort((x, y) => x.mm - y.mm);
  for (const row of rows.slice(0, 3)) {
    let { at, mm } = row;
    for (let reach = step; reach > 1e-9; reach /= 2) for (const t of [at - reach / 2, at + reach / 2]) {
      const here = t >= 0 && t <= end ? gap(t) : Infinity;
      if (here < mm) { mm = here; at = t; }
    }
    if (mm < best.mm) best = { mm, at };
  }
  return best;
}

function randomTurn(d: Dice): Turn {
  const site = d.pick([0, 0, 12_345.678, 10_000_000]);
  const pivot = p3(site, -site / 2, d.between(-3000, 3000)), axis = d.pick([p3(0, 0, 1), p3(0, 0, 1), p3(1, 0, 0), d.direction()]);
  const square = d.pick([true, false]);
  // The hinge runs through the part, along its edge, near it, or up to 60 m away.
  const arm = d.pick([0, 400, 1500, 60_000]), out = d.direction();
  const a = move(solid(d, [20, 1200], square), p3(pivot.x + arm * out.x, pivot.y + arm * out.y, pivot.z + arm * out.z * (square ? 0 : 1)));
  // Something standing within reach of the swept ring.
  const far = d.direction(), near = arm + d.between(-900, 1400);
  const b = move(solid(d, [20, 900], square), p3(pivot.x + near * far.x, pivot.y + near * far.y, pivot.z + (square ? d.between(-300, 300) : near * far.z)));
  const from = d.pick([0, 0, 90, d.between(-400, 400)]), sweep = d.pick([90, 360, 725, d.between(0.01, 180), 0]);
  const turn = { a, b, pivot, axis, from, to: from + d.pick([1, -1]) * sweep };
  if (d.pick([true, false])) return turn;
  // A leaf just above a floor: the two faces stay parallel for the whole turn.
  if (square && axis.z === 1 && d.pick([true, false])) {
    const top = Math.max(...b.points.map(p => p.z)), under = Math.min(...a.points.map(p => p.z));
    return { ...turn, b: move(b, p3(0, 0, under - top - d.pick([0.01, 0.1, 1, 10, 0, -0.01]))) };
  }
  // Bring a clear obstacle in along the shortest line until a hair is left, or until it just bites.
  const { a: start, b: fixed, axis: spin, end } = seen(turn);
  if (firstTouch(start, fixed, spin, end, SURE) !== null) return turn;
  const { mm, at } = smallestGap(turn), h = 1e-3 * mm, moving = turned(start, spin, at);
  const slope = [p3(h, 0, 0), p3(0, h, 0), p3(0, 0, h)].map(e => (gapBetween(moving, solidOf(move(b, e), pivot)) - gapBetween(moving, solidOf(move(b, p3(-e.x, -e.y, -e.z)), pivot))) / (2 * h));
  const length = Math.hypot(...slope), close = d.pick([0.01, 0.01, 0.1, 1, 5, 0, -0.01, -1]);
  if (!(mm > 1) || !(Math.abs(length - 1) < 0.01)) return turn;
  const [x = 0, y = 0, z = 0] = slope.map(v => v / length * (close - mm));
  return { ...turn, b: move(b, p3(x, y, z)) };
}

test(`${CASES} random turns agree with a separate exact solution`, () => {
  const wrong: string[] = [], tally = { clear: 0, blocked: 0, notProven: 0, tooClose: 0, notProvenWithRoom: 0, coarseGap: 0 };
  let worstAngle = 0, tightest = Infinity;
  for (let i = 0; i < CASES; i++) {
    const turn = randomTurn(dice(SEED * 1_000_003 + i));
    const { a, b, axis, end } = seen(turn);
    const loose = firstTouch(a, b, axis, end, SURE), sure = firstTouch(a, b, axis, end, -SURE);
    const answer = sweepTurn(turn.a, turn.b, turn.pivot, turn.axis, turn.from, turn.to);
    const near = sweepTurn(turn.a, turn.b, turn.pivot, turn.axis, turn.from, turn.to, 1);
    const say = (fault: string) => wrong.push(`${fault} (case ${i})`);
    const travel = (deg: number) => Math.abs(deg - turn.from) * RAD;
    if (sure !== null && near.state === "clear") say("FALSE CLEAR beside a known gap");
    if (near.state === "clear" && answer.state === "clear" && near.lowerMm < Math.min(1, answer.upperMm) - 0.0101) tally.coarseGap++;
    if (answer.state === "blocked") {
      tally.blocked++;
      if (loose === null) { say("phantom contact"); continue; }
      const free = Math.min(travel(answer.loDeg), travel(answer.hiDeg)), hit = travel(answer.atDeg);
      if (answer.hiDeg - answer.loDeg > 0.001) say("wide bracket");
      if (hit < loose - 1e-9) say("contact too early");
      if (sure !== null && free > sure + 1e-9) say("proven past the contact");
      if (sure !== null) worstAngle = Math.max(worstAngle, (hit - sure) / RAD, (loose - hit) / RAD);
    } else if (answer.state === "clear") {
      tally.clear++;
      if (sure !== null) { say("FALSE CLEAR"); continue; }
      if (loose !== null) { tally.tooClose++; continue; }
      const { mm } = smallestGap(turn), measured = gapBetween(turned(a, axis, travel(answer.atDeg)), b);
      tightest = Math.min(tightest, mm);
      if (answer.lowerMm > mm + SURE) say("clearance floor too high");
      // It may read long by the rounding allowance and by the hair the corners are drawn in, never short.
      // Two faces within 0.01 mm at the only pose can be proven apart with no gap measured. A wider gap must be measured.
      if (answer.upperMm === Infinity ? mm > 0.01 + SURE : answer.upperMm < measured - SURE || answer.upperMm > measured + 0.002) say("measured gap is not the gap at its angle");
      if (answer.upperMm - answer.lowerMm > 0.0101) tally.coarseGap++;
    } else {
      tally.notProven++;
      if (sure !== null && answer.travelDeg * RAD > sure + 1e-9) say("proven past the contact");
      if (loose === null && smallestGap(turn).mm > 0.005) { tally.notProvenWithRoom++; if (process.env.MOVES_TURN_CASES) console.log(`room ${smallestGap(turn).mm} ${answer.reason} case ${i}`); }
    }
  }
  if (process.env.MOVES_TURN_CASES) console.log(JSON.stringify({ ...tally, worstAngleDeg: worstAngle, tightestClearMm: tightest, wrong: wrong.length }));
  expect(wrong).toEqual([]);
  expect(worstAngle).toBeLessThanOrEqual(0.001);
});

test("a leaf above a floor reads clear with its own gap, whatever the gap and the size of the floor", () => {
  const plate = (x: number, y: number, z0: number, z1: number) => {
    const ring = (z: number) => [p3(0, -y, z), p3(x, -y, z), p3(x, y, z), p3(0, y, z)];
    return loftConvex(ring(z0), ring(z1));
  };
  const wrong: string[] = [];
  for (const gap of [0.01, 0.1, 0.5, 1, 2, 3, 6, 10, 12, 50]) for (const size of [300, 3000, 60_000]) for (const from of [0, 37]) {
    const floor = move(plate(2 * size, size, -200, 0), p3(-size, 0, 0));
    const answer = sweepTurn(plate(1000, 20, gap, gap + 2100), floor, p3(0, 0, 0), p3(0, 0, 1), from, from + 90);
    if (answer.state !== "clear" || Math.abs(answer.lowerMm - gap) > 0.01 || Math.abs(answer.upperMm - gap) > 0.01) wrong.push(`${gap} mm over ${size}: ${JSON.stringify(answer)}`);
  }
  expect(wrong).toEqual([]);
});

test("a leaf beside its own jamb is proven the gap it keeps, wherever the hinge stands", () => {
  const upright = (x0: number, x1: number, y0: number, y1: number) => {
    const ring = (z: number) => [p3(x0, y0, z), p3(x1, y0, z), p3(x1, y1, z), p3(x0, y1, z)];
    return loftConvex(ring(0), ring(2000));
  };
  const wrong: string[] = [];
  for (const gap of [0.5, 2, 3, 5]) for (const thick of [35, 40, 50, 100]) for (const long of [900, 30_000]) for (const [x, y] of [[0, 0], [gap / 2, 0], [gap, 0], [gap / 2, 10]] as const) {
    // On the jamb's corner the gap stays `gap` for the whole turn, though its direction turns with the leaf.
    const turn = { a: upright(gap, gap + long, -thick, 0), b: upright(-100, 0, -thick, 0), pivot: p3(x, y, 0), axis: p3(0, 0, 1), from: 0, to: 90 };
    const { mm } = smallestGap(turn), answer = sweepTurn(turn.a, turn.b, turn.pivot, turn.axis, turn.from, turn.to);
    if (x === 0 && Math.abs(mm - gap) > SURE) wrong.push(`the separate solution reads ${mm} for ${gap}`);
    if (answer.state !== "clear" || answer.lowerMm > mm + SURE || answer.lowerMm < mm - 0.0101) wrong.push(`${mm} mm, ${thick} by ${long}, hinge ${x},${y}: ${JSON.stringify(answer)}`);
  }
  expect(wrong).toEqual([]);
});

test("a gap beside a long edge a little out of square is proven, not left unresolved", () => {
  const ring = (corners: readonly (readonly [number, number])[], z: number) => corners.map(([x, y]) => p3(x, y, z));
  const prism = (corners: readonly (readonly [number, number])[], z0: number, z1: number) =>
    loftConvex(ring(corners, z0), ring(corners, z1), { preserveDirections: true });
  const leaf = prism([[0, -20], [900, -20], [900, 20], [0, 20]], 0, 2000), tip = Math.hypot(900, 20);
  const wrong: string[] = [];
  for (const gap of [0.1, 1]) for (const skew of [1e-5, 1e-4, 1e-3, 1e-2]) for (const back of [5000, 11_000, 17_000, 23_000, 29_000, 35_000]) for (const from of [0, 31, 74]) {
    // The near edge is a line exactly `gap` outside the circle the leaf's corner draws.
    const edge = (x: number) => (tip + gap) * Math.hypot(1, skew) + skew * x;
    const slab = prism([[-back, edge(-back)], [40_000 - back, edge(40_000 - back)], [40_000 - back, 5000], [-back, 5000]], -100, 100);
    const answer = sweepTurn(leaf, slab, p3(0, 0, 0), p3(0, 0, 1), from, from + 100);
    if (answer.state !== "clear" || answer.lowerMm > gap + SURE || answer.upperMm < gap - SURE) wrong.push(`${gap} mm, skew ${skew}, ${back}, from ${from}: ${JSON.stringify(answer)}`);
  }
  expect(wrong).toEqual([]);
});

test("a gap wider than one already found is proven that wide without being measured", () => {
  const block = (x: number, y: number) => move(loftConvex([p3(0, 0, 0), p3(100, 0, 0), p3(100, 40, 0), p3(0, 40, 0)],
    [p3(0, 0, 100), p3(100, 0, 100), p3(100, 40, 100), p3(0, 40, 100)]), p3(x, y, 0));
  const sweep = (withinMm?: number) => sweepTurn(block(0, 0), block(500, 0), p3(0, 0, 0), p3(0, 0, 1), 0, 90, withinMm);
  expect(sweep()).toMatchObject({ state: "clear", upperMm: expect.closeTo(400, 6) });
  const near = sweep(50);
  expect(near).toMatchObject({ state: "clear", upperMm: 50 });
  expect(near.state === "clear" && near.lowerMm).toBeGreaterThan(49.99);
});

test("the separate solution matches angles worked by hand", () => {
  const box = (x0: number, x1: number, y0: number, y1: number) => {
    const ring = (z: number) => [p3(x0, y0, z), p3(x1, y0, z), p3(x1, y1, z), p3(x0, y1, z)];
    return solidOf(loftConvex(ring(0), ring(100)), p3(0, 0, 0));
  };
  const leaf = box(0, 1000, -20, 20), up = [0, 0, 1] as const;
  // The leading corner stands 1000 sin t + 20 cos t high, so a rail at 500 + 10 √3 is met at 30 degrees.
  expect((firstTouch(leaf, box(-2000, 2000, 500 + 10 * Math.sqrt(3), 2000), up, Math.PI / 2, 0) ?? NaN) / RAD).toBeCloseTo(30, 9);
  // Its farthest corner is hypot(1000, 20) out: a rail beyond that is never met, and the two are 25 mm apart at the start.
  const rail = box(-2000, 2000, Math.hypot(1000, 20) + 0.01, 2000);
  expect(firstTouch(leaf, rail, up, Math.PI / 2, 0)).toBeNull();
  expect(gapBetween(leaf, box(1025, 1100, -20, 20))).toBeCloseTo(25, 9);
  expect(meet(leaf, box(900, 1100, -20, 20), 0)).toBe(true);
});
