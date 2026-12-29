/** @jest-environment node */
// Moves in order: each step sees the parts moved before it where they were left. Distances and angles worked by hand.
import { DEFAULT_SETTINGS, mountPoint, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { checkMoveSequence, checkStraightMove, checkTurnMove, linkedMoveBounds, type MoveSequenceAnswer, type MoveStep } from "../src";
import { MAX_SEQUENCE_STEPS } from "../src/move-sequence";
import { unmoved, type RigidMove } from "../src/rigid-move";

type Three = readonly [number, number, number];
type Place = { x?: number; y?: number; offsetMm?: number; rotationDeg?: number; mount?: string };
const rec = (id: string, kind: string, data: object) => ({ id, kind, version: 1, authoredRev: {}, partition: { level: "floor" }, ...data }) as unknown as BimElement;
const box = (center: Three, size: Three) => ({ kind: "box", center, size });
const part = (id: string, geometry: readonly object[], { x = 0, y = 0, offsetMm = 0, rotationDeg = 0, mount }: Place = {}) => [
  rec(`${id}-type`, "part_type", { definition: { familyName: "Test", typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" }, geometry } }),
  rec(id, "part", { typeId: `${id}-type`, levelId: "floor", position: { x, y }, offsetMm, rotationDeg, values: {}, mark: id, ...(mount ? { mount } : {}) })];
const model = (...elements: readonly (readonly BimElement[])[]): ModelState => ({ modelId: "order", revision: 1 as ModelState["revision"], connections: [], settings: DEFAULT_SETTINGS,
  elements: Object.fromEntries([rec("floor", "level", { name: "floor", elevationMm: 0 }), ...elements.flat()].map(e => [e.id, e])) });
const slab = [rec("slab", "slab", { thickness: 150, outline: [[-5000, -5000], [5000, -5000], [5000, 5000], [-5000, 5000]].map(([x, y]) => ({ x, y })) })];

const slide = (partId: string, localAxis: Three, byMm: number, more: object = {}): MoveStep => ({ kind: "slide", partId, localAxis, byMm, ...more });
const turn = (partId: string, byDeg: number, more: object = {}): MoveStep => ({ kind: "turn", partId, localAxis: [0, 0, 1], byDeg, ...more });
const run = (m: ModelState, ...steps: readonly MoveStep[]) => checkMoveSequence(m, { kind: "sequence", steps }, []);
const states = (a: MoveSequenceAnswer) => a.steps.map(s => s?.state ?? null);

/** Hinged at the origin and shut along +x, its near face at y = -20. */
const leaf = part("leaf", [box([500, 0, 1000], [1000, 40, 2000])]);
/** 400 square, its front face at y = -600. */
const cart = part("cart", [box([0, 0, 250], [400, 400, 500])], { x: 500, y: -800 });
const doorway = model(leaf, cart);
const open = turn("leaf", 100), shut = turn("leaf", -100);
const out = slide("cart", [0, 1, 0], 2400);

it("a door opens, a cart rolls through, and the door shuts behind it", () => {
  const a = run(doorway, open, out, shut);
  expect(a).toMatchObject({ kind: "sequence", state: "clear", blockedAt: null, firstNotClear: null });
  expect(states(a)).toEqual(["clear", "clear", "clear"]);
});

it("the wrong order is blocked where the parts meet, and what follows isn't asked", () => {
  const early = run(doorway, out, open, shut);
  expect(early).toMatchObject({ state: "blocked", blockedAt: 0, firstNotClear: 0 });
  expect(early.steps[0]).toMatchObject({ contacts: [{ obstacleId: "leaf", enterMm: 580 }] });
  expect(states(early)).toEqual(["blocked", null, null]);

  // Rolled only 800 out, the cart's middle is on the sill: its near corner stands in the leaf's way.
  const shy = run(doorway, open, slide("cart", [0, 1, 0], 1200), shut);
  expect(shy).toMatchObject({ state: "blocked", blockedAt: 2 });
  const hit = shy.steps[2];
  if (!hit || !("kind" in hit)) throw new Error("the third step is a turn");
  // The leaf shuts clockwise. Its lower face, 20 to that side of the hinge line, meets the cart's far left corner at (300, 600).
  const meets = Math.atan2(600, 300) * 180 / Math.PI + Math.asin(20 / Math.hypot(300, 600)) * 180 / Math.PI - 100;
  expect(hit.contacts[0]?.obstacleId).toBe("cart");
  expect(hit.contacts[0]?.loDeg).toBeLessThanOrEqual(meets);
  expect(hit.contacts[0]?.hiDeg).toBeGreaterThanOrEqual(meets);
});

it("a part moved again starts where it was left, along its own turned axes", () => {
  // A quarter turn, then 1,000 along its own x, which now points along +y.
  const mover = part("mover", [box([0, 0, 250], [400, 400, 500])]);
  const post = (x: number, y: number) => part("post", [box([0, 0, 250], [100, 100, 500])], { x, y });
  const steps = [turn("mover", 90), slide("mover", [1, 0, 0], 1000)];
  expect(run(model(mover, post(0, 700)), ...steps).steps[1]).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "post", enterMm: 450 }] });
  expect(run(model(mover, post(700, 0)), ...steps).state).toBe("clear");
  // Its pivot went along: from 1,000 out it turns there, not about where it was placed.
  const long = part("mover", [box([300, 0, 250], [600, 100, 500])]);
  const away = [slide("mover", [1, 0, 0], 1000), turn("mover", 90)];
  expect(run(model(long, post(1000, 500)), ...away)).toMatchObject({ state: "blocked", blockedAt: 1 });
  expect(run(model(long, post(0, 500)), ...away).state).toBe("clear");
  // Given in its own frame, a pivot goes along too.
  const about = [slide("mover", [1, 0, 0], 1000), turn("mover", 90, { localPivotMm: [600, 0, 0] })];
  expect(run(model(long, post(1600, -500)), ...about)).toMatchObject({ state: "blocked", blockedAt: 1 });
});

it("a moved part no longer stands where the model has it, and its return is checked", () => {
  const a = part("a", [box([0, 0, 250], [400, 400, 500])]);
  const b = part("b", [box([0, 0, 250], [400, 400, 500])], { x: -1000 });
  expect(run(model(a, b), slide("b", [1, 0, 0], 1000)).state).toBe("blocked");
  const swap = [slide("a", [0, 1, 0], 1000), slide("b", [1, 0, 0], 1000)];
  expect(run(model(a, b), ...swap).state).toBe("clear");
  expect(run(model(a, b), ...swap, slide("a", [0, -1, 0], 1000)).steps[2]).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "b", enterMm: 600 }] });
});

it("left exactly face to face counts as touching, and a hair more than rounding doesn't", () => {
  for (const at of [0, 1e5 / 3, 1e8 / 3]) {
    const a = part("a", [box([0, 0, 250], [400, 400, 500])], { x: at });
    const b = part("b", [box([0, 0, 250], [400, 400, 500])], { x: at + 1000, y: 1000 });
    // It ends beside `a`, their faces in one plane.
    const steps = (gap: number) => [turn("b", 90), turn("b", 90), slide("b", [1, 0, 0], 600 - gap), slide("b", [0, 1, 0], 1000)];
    expect(run(model(a, b), ...steps(0)).steps[3]).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "a" }] });
    expect(run(model(a, b), ...steps(1e-5)).state).toBe("clear");
  }
});

it("standing on something goes on working after a move, and a part can stand on one that moved", () => {
  const m = model(slab, part("leaf", [box([500, 0, 1000], [1000, 40, 2000])]), cart);
  const on = { restsOn: ["slab"] };
  expect(run(m, turn("leaf", 100), out, shut).steps[0]?.state).toBe("blocked");
  expect(run(m, turn("leaf", 100, on), slide("cart", [0, 1, 0], 2400, on), turn("leaf", -100, on)).state).toBe("clear");
  // The tray leaves the table only once the table is under it, lowered from 700 to 500 or not.
  const table = part("table", [box([0, 0, 250], [800, 800, 500])], { x: 2000 });
  const tray = part("tray", [box([0, 0, 50], [300, 300, 100])], { offsetMm: 500 });
  const under = slide("table", [-1, 0, 0], 2000), off = slide("tray", [1, 0, 0], 100, { restsOn: ["table"] });
  expect(run(model(table, tray), slide("table", [0, 0, -1], 1), under, off).state).toBe("clear");
  // Raised a millimetre into it instead, the table can't get under.
  expect(run(model(table, tray), slide("table", [0, 0, 1], 1), under, off)).toMatchObject({ state: "blocked", blockedAt: 1 });
});

it("a tilted part keeps its tilt: a flap laid flat stops what would have passed over it upright", () => {
  // It hangs from (0, 0, 1000) down to the floor and swings up to stick out along +y at 1,000 high.
  const flap = part("flap", [box([0, 0, -500], [1000, 20, 998])], { offsetMm: 1000 });
  const lamp = part("lamp", [box([0, 0, 50], [200, 200, 100])], { x: -2000, y: 500, offsetMm: 950 });
  const pass = slide("lamp", [1, 0, 0], 4000);
  expect(run(model(flap, lamp), pass).state).toBe("clear");
  const up: MoveStep = { kind: "turn", partId: "flap", localAxis: [1, 0, 0], byDeg: 90 };
  expect(run(model(flap, lamp), up, pass).steps[1]).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "flap", enterMm: 1400 }] });
  expect(run(model(flap, lamp), up, { ...up, byDeg: -90 }, pass).state).toBe("clear");
  // Its own z now points along -y, so 'up' for the flap pulls it back out of the lamp's way.
  expect(run(model(flap, lamp), up, slide("flap", [0, 0, 1], 700), pass).state).toBe("clear");
});

it("a plate tilted askew keeps the slant of its faces", () => {
  // Turned 35 degrees about (1, 2, 0). A block's corner stands 1 mm off the middle of its face, and only that face can tell them apart.
  const [ux, uy] = [1 / Math.sqrt(5), 2 / Math.sqrt(5)], t = 35 * Math.PI / 180;
  const n = [uy * Math.sin(t), -ux * Math.sin(t), Math.cos(t)] as const;
  const plate = part("plate", [box([0, 0, 0], [1000, 1000, 20])], { offsetMm: 3000 });
  const block = (gap: number) => part("block", [box([200, -200, 200], [400, 400, 400])], { x: n[0] * (10 + gap), y: n[1] * (10 + gap), offsetMm: 6000 + n[2] * (10 + gap) });
  const tilt: MoveStep = { kind: "turn", partId: "plate", localAxis: [1, 2, 0], byDeg: 35 };
  // The block waits overhead while the plate tilts.
  const back = slide("block", [0, 0, -1], 3000);
  expect(run(model(plate, block(1)), tilt, back).state).toBe("clear");
  expect(run(model(plate, block(-1)), tilt, back)).toMatchObject({ state: "blocked", blockedAt: 1 });
});

it("a crate lifted to a table's height slides on to it, and one left lower doesn't", () => {
  const crate = part("crate", [box([0, 0, 200], [400, 400, 400])], { offsetMm: 10 });
  const table = part("table", [box([0, 0, 250], [800, 800, 500])], { x: 1000 });
  const on = slide("crate", [1, 0, 0], 1000, { restsOn: ["table"] });
  expect(run(model(crate, table), slide("crate", [0, 0, 1], 490), on).state).toBe("clear");
  expect(run(model(crate, table), slide("crate", [0, 0, 1], 489), on)).toMatchObject({ state: "blocked", blockedAt: 1 });
});

it("an unproven step never lets the order read clear, but a later proven hit still blocks it", () => {
  // Nothing says what the linked model holds.
  const unread = (...steps: readonly MoveStep[]) => checkMoveSequence(doorway, { kind: "sequence", steps }, linkedMoveBounds([]));
  expect(unread(open, out, shut)).toMatchObject({ state: "not-proven", blockedAt: null, firstNotClear: 0 });
  expect(states(unread(open, out, shut))).toEqual(["not-proven", "not-proven", "not-proven"]);
  expect(unread(open, slide("cart", [0, 1, 0], 1200), shut)).toMatchObject({ state: "blocked", blockedAt: 2, firstNotClear: 0 });
});

it("a step with no readable end stops there, and an unreadable order proves nothing", () => {
  const bad: readonly MoveStep[] = [slide("nobody", [1, 0, 0], 10), slide("cart", [0, 0, 0], 10), slide("cart", [1, 0, 0], NaN), slide("floor", [1, 0, 0], 10),
    turn("leaf", 10, { localPivotMm: null }), turn("leaf", 10, { localAxis: [0, 0] })];
  for (const step of bad) {
    const a = run(doorway, step, out);
    expect(a).toMatchObject({ state: "not-proven", blockedAt: null, firstNotClear: 0 });
    expect(a.steps[1] ?? null).toBeNull();
  }
  const many = Array.from({ length: MAX_SEQUENCE_STEPS + 1 }, () => open);
  for (const steps of [[], many, null, [null], [{ ...open, kind: "drive" }], [{ ...open, get byDeg() { return 1; } }]])
    expect(checkMoveSequence(doorway, { kind: "sequence", steps: steps as unknown as MoveStep[] }, [])).toMatchObject({ state: "not-proven", firstNotClear: 0, steps: [] });
  expect(run(doorway, ...many.slice(1).map((_, i) => i % 2 ? shut : open)).state).toBe("clear");
});

it("one step says just what the check it asks says, and the receipt follows the order and the geometry", () => {
  const plain = (a: object | null | undefined) => ({ ...a, basis: null });
  expect(plain(run(doorway, out).steps[0])).toEqual(plain(checkStraightMove(doorway, { kind: "slide", partId: "cart", localAxis: [0, 1, 0], fromMm: 0, toMm: 2400 }, [])));
  expect(plain(run(doorway, open).steps[0])).toEqual(plain(checkTurnMove(doorway, { kind: "turn", partId: "leaf", localAxis: [0, 0, 1], fromDeg: 0, toDeg: 100 }, [])));
  const a = run(doorway, open, out).basis;
  expect(run(doorway, open, out).basis).toEqual(a);
  expect(run(doorway, out, open).basis.moveKey).not.toBe(a.moveKey);
  expect(run(model(leaf, cart, part("far", [box([0, 0, 0], [1, 1, 1])], { x: 9000 })), open, out).basis.geometryKey).not.toBe(a.geometryKey);
});

/** Repeatable, so a failure names its seed. */
const dice = (seed: number) => () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };

it("agrees with a model in which every earlier move was really made", () => {
  let blocked = 0, cleared = 0;
  for (let seed = 1; seed <= 250; seed++) {
    const roll = dice(seed * 7919), between = (lo: number, hi: number) => lo + (hi - lo) * roll();
    const ids = ["a", "b", "c", "d"];
    let made = model(...ids.map(id => part(id, [box([between(-300, 300), between(-300, 300), 250], [between(100, 700), between(100, 700), 500])],
      { x: between(-1500, 1500), y: between(-1500, 1500), rotationDeg: between(0, 360) })));
    const saved = made, steps: MoveStep[] = [];
    for (let i = 0; i < 6; i++) {
      const id = ids[Math.floor(roll() * 4)] ?? "a";
      const step = roll() < 0.5 ? slide(id, [between(-1, 1), between(-1, 1), 0], between(-900, 900)) :
        turn(id, between(-120, 120), { localPivotMm: [between(-500, 500), between(-500, 500), 0] });
      steps.push(step);
      const alone = step.kind === "slide" ? checkStraightMove(made, { partId: id, kind: "slide", localAxis: step.localAxis, fromMm: 0, toMm: step.byMm }, [])
        : checkTurnMove(made, { partId: id, kind: "turn", localAxis: step.localAxis, localPivotMm: step.localPivotMm ?? [0, 0, 0], fromDeg: 0, toDeg: step.byDeg }, []);
      const inOrder = run(saved, ...steps).steps[i];
      if (inOrder?.state !== alone.state) throw new Error(`seed ${seed}, step ${i}: ${inOrder?.state} in order, ${alone.state} once made`);
      const first = (x: typeof alone) => x.contacts.map(c => [c.obstacleId, "enterMm" in c ? c.enterMm : c.hiDeg] as const);
      expect(first(inOrder).map(([o]) => o)).toEqual(first(alone).map(([o]) => o));
      first(inOrder).forEach(([, at], k) => expect(at).toBeCloseTo(first(alone)[k]?.[1] ?? NaN, 2));
      if (alone.state !== "clear") { blocked += 1; break; }
      cleared += 1;
      const e = made.elements[id];
      if (e?.kind !== "part") throw new Error("a part");
      // Written out by hand, not with the code under test.
      const r = e.rotationDeg * Math.PI / 180, world = (x: number, y: number) => ({ x: x*Math.cos(r) - y*Math.sin(r), y: x*Math.sin(r) + y*Math.cos(r) });
      let position: { x: number; y: number }, rotationDeg = e.rotationDeg;
      if (step.kind === "slide") {
        const [ax, ay] = step.localAxis, d = world(ax, ay), k = step.byMm / Math.hypot(ax, ay);
        position = { x: e.position.x + d.x*k, y: e.position.y + d.y*k };
      } else {
        const [px, py] = step.localPivotMm ?? [0, 0, 0], q = world(px, py), t = step.byDeg * Math.PI / 180;
        position = { x: e.position.x + q.x - q.x*Math.cos(t) + q.y*Math.sin(t), y: e.position.y + q.y - q.x*Math.sin(t) - q.y*Math.cos(t) };
        rotationDeg += step.byDeg;
      }
      made = { ...made, elements: { ...made.elements, [id]: { ...e, position, rotationDeg } } };
    }
  }
  expect(Math.min(blocked, cleared)).toBeGreaterThan(100);
});

/** Boxes as nothing but eight corners, moved by arithmetic written here, to judge tilted and mounted parts. */
type Vec = [number, number, number];
const minus = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]];
const dot = (a: Vec, b: Vec) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const unit = (a: Vec): Vec => { const l = Math.hypot(...a); return [a[0]/l, a[1]/l, a[2]/l]; };
/** The least overlap over every separating direction of two boxes: below 0 they are apart, above it they cut into each other. */
function depth(a: readonly Vec[], b: readonly Vec[]): number {
  const edges = (c: readonly Vec[]) => [c[1], c[2], c[4]].map(q => unit(minus(q ?? [0, 0, 0], c[0] ?? [0, 0, 0])));
  const ea = edges(a), eb = edges(b);
  return Math.min(...[...ea, ...eb, ...ea.flatMap(u => eb.map(v => cross(u, v)))].filter(n => Math.hypot(...n) > 1e-6).map(n => {
    const d = unit(n), pa = a.map(q => dot(q, d)), pb = b.map(q => dot(q, d));
    return Math.min(Math.max(...pa) - Math.min(...pb), Math.max(...pb) - Math.min(...pa));
  }));
}

it("never reads a tilted or mounted part clear when its corners say it cuts in", () => {
  const seen = { clear: 0, blocked: 0, tilted: 0 };
  for (let seed = 1; seed <= 150; seed++) {
    const roll = dice(seed * 6151), between = (lo: number, hi: number) => lo + (hi - lo) * roll();
    const ids = ["a", "b", "c"], corners = new Map<string, Vec[]>(), axes = new Map<string, (v: Vec) => Vec>(), origins = new Map<string, Vec>();
    const m = model(...ids.map(id => {
      const c: Vec = [between(-200, 200), between(-200, 200), between(-200, 200)], size: Vec = [between(80, 700), between(80, 700), between(80, 700)];
      const at: Vec = [between(-900, 900), between(-900, 900), between(-600, 600)], rotationDeg = between(0, 360), r = rotationDeg * Math.PI / 180;
      const mount = [undefined, "on_side", "turned_over"][Math.floor(roll() * 3)];
      const world = (v: Vec): Vec => { const [x, y, z] = mountPoint(mount as Parameters<typeof mountPoint>[0], v); return [x*Math.cos(r) - y*Math.sin(r), x*Math.sin(r) + y*Math.cos(r), z]; };
      corners.set(id, Array.from({ length: 8 }, (_, k): Vec => { const w = world([c[0] + size[0]*((k & 1) - 0.5), c[1] + size[1]*((k >> 1 & 1) - 0.5), c[2] + size[2]*((k >> 2) - 0.5)]); return [w[0] + at[0], w[1] + at[1], w[2] + at[2]]; }));
      axes.set(id, world); origins.set(id, at);
      return part(id, [box(c, size)], { x: at[0], y: at[1], offsetMm: at[2], rotationDeg, ...(mount ? { mount } : {}) });
    }));
    const steps: MoveStep[] = [], poses: ((t: number) => Vec[])[] = [], before: Map<string, Vec[]>[] = [];
    for (let i = 0; i < 5; i++) {
      const id = ids[Math.floor(roll() * 3)] ?? "a", local: Vec = [between(-1, 1), between(-1, 1), between(-1, 1)], line = unit((axes.get(id) ?? (v => v))(local));
      const start = corners.get(id) ?? [], o = origins.get(id) ?? [0, 0, 0], turnIt = axes.get(id) ?? (v => v);
      const by = roll() < 0.4 ? between(-700, 700) : 0, deg = between(-150, 150);
      const spin = (v: Vec, d: number): Vec => {
        const t = d * Math.PI / 180, k = dot(line, v) * (1 - Math.cos(t)), w = cross(line, v);
        return [0, 1, 2].map(j => (v[j] ?? 0)*Math.cos(t) + (w[j] ?? 0)*Math.sin(t) + (line[j] ?? 0)*k) as Vec;
      };
      const go = (v: Vec, t: number): Vec => {
        if (by) return [v[0] + line[0]*by*t, v[1] + line[1]*by*t, v[2] + line[2]*by*t];
        const w = spin(minus(v, o), deg*t); return [w[0] + o[0], w[1] + o[1], w[2] + o[2]];
      };
      before.push(new Map(corners)); poses.push(t => start.map(v => go(v, t)));
      steps.push(by ? slide(id, local, by) : { kind: "turn", partId: id, localAxis: local, byDeg: deg });
      corners.set(id, start.map(v => go(v, 1))); origins.set(id, go(o, 1));
      if (!by) axes.set(id, v => spin(turnIt(v), deg));
    }
    run(m, ...steps).steps.forEach((answer, i) => {
      if (!answer) return;
      const id = steps[i]?.partId ?? "", others = ids.filter(o => o !== id).map(o => before[i]?.get(o) ?? []);
      const deepest = Math.max(...Array.from({ length: 121 }, (_, k) => k / 120).flatMap(t => others.map(o => depth(poses[i]?.(t) ?? [], o))));
      if (answer.state === "clear" && deepest > 1e-6) throw new Error(`seed ${seed}, step ${i} reads clear, but is ${deepest} mm in`);
      // Samples 1/120 apart can step over a graze, never over 20 mm.
      if (answer.state === "blocked" && deepest < -20) throw new Error(`seed ${seed}, step ${i} reads blocked, but stays ${-deepest} mm away`);
      if (answer.state !== "not-proven") seen[answer.state] += 1;
      if (steps[i]?.kind === "turn") seen.tilted += 1;
    });
  }
  expect(Math.min(seen.clear, seen.blocked, seen.tilted)).toBeGreaterThan(50);
});

/** Two blocks 600 apart, one swung about a point 100 m off and back before it slides those 600. */
const swungBack = (at: number, gap: number, more: readonly object[], pivot: Three, byDeg: number, way: 1 | -1) => {
  const m = model(part("a", [box([0, 0, 200], [400, 400, 400]), ...more], { x: at }), part("b", [box([0, 0, 200], [400, 100, 400])], { x: at + way * (1000 + gap) }));
  const swing = (deg: number) => turn("a", deg, { localPivotMm: pivot });
  return run(m, swing(byDeg), swing(-byDeg), slide("a", [way, 0, 0], 600));
};
it("does not promote drift from distant turns to a proved slide contact", () => {
  const atGap = (gap: number) => swungBack(0, gap, [], [0, 1e7, 0], 30, -1);
  expect(atGap(1e-9).steps[2]).toMatchObject({ state: "not-proven", contacts: [] });
  expect(atGap(-1e-9).steps[2]).toMatchObject({ state: "not-proven", contacts: [] });
  const collision = atGap(-0.01).steps[2];
  expect(collision).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "b" }], firstContactMm: null });
  if (!collision || !("clearBeforeMm" in collision)) throw new Error("the last step is a slide");
  expect(collision.clearBeforeMm).toBeLessThanOrEqual(599.99);
  expect(collision.contacts[0]?.enterMm).toBeGreaterThanOrEqual(599.99);
  expect(atGap(0.01).state).toBe("clear");
});

it("keeps a moved obstacle's drift even after a slide, including on an axis parallel to the faces", () => {
  const pass = (overlap: number) => {
    const a = part("a", [box([0, 0, 200], [400, 400, 400])], { x: -1000, y: 250 - overlap });
    const b = part("b", [box([0, 0, 200], [400, 100, 400])]);
    const swing = (deg: number) => turn("b", deg, { localPivotMm: [0, 1e7, 0] });
    return run(model(a, b), swing(30), swing(-30), slide("b", [1, 0, 0], 10), slide("a", [1, 0, 0], 700));
  };
  expect(pass(1e-9).steps[3]).toMatchObject({ state: "not-proven", contacts: [], unresolvedEvidence: [{ obstacleId: "b", reason: "closer-than-rounding-in-earlier-moves" }] });
  expect(pass(0.01).steps[3]).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "b" }] });
  expect(pass(-0.01).state).toBe("clear");
});

it("a touch isn't lost to rounding in the moves before it", () => {
  for (const way of [1, -1] as const) for (const more of [[], [box([-400 * way, 0, 200], [150, 150, 150])]]) {
    // A quarter turn undone leaves nothing behind, so the touch is still a touch.
    expect(swungBack(1e-6, 0, more, [1e5, 0, 0], 90, way)).toMatchObject({ state: "blocked", blockedAt: 2, steps: [{ state: "clear" }, { state: "clear" }, { contacts: [{ obstacleId: "b" }] }] });
    expect(swungBack(1e-6, -1e-6, more, [1e5, 0, 0], 90, way).state).toBe("blocked");
    expect(swungBack(1e-6, 1e-6, more, [1e5, 0, 0], 90, way).state).toBe("clear");
  }
  const seen = { blocked: 0, "not-proven": 0, clear: 0, unasked: 0 };
  for (let seed = 1; seed <= 200; seed++) {
    const roll = dice(seed * 9973), between = (lo: number, hi: number) => lo + (hi - lo) * roll();
    const a = swungBack(between(-1e5, 1e5), 0, [], [between(-1e5, 1e5), between(-1e5, 1e5), 0], between(-170, 170), roll() < 0.5 ? 1 : -1);
    seen[a.steps[2]?.state ?? "unasked"] += 1;
  }
  // Where rounding hides the touch it says so. In the rest, the swing itself hits.
  expect(seen.clear).toBe(0);
  expect(seen["not-proven"]).toBeGreaterThan(0);
});

it("knows how far rounding can have moved a part", () => {
  let worst = 0;
  for (let seed = 1; seed <= 1500; seed++) {
    const roll = dice(seed * 7331), between = (lo: number, hi: number) => lo + (hi - lo) * roll();
    const near = 10 ** between(0, 6), far = 10 ** between(0, 7);
    const spot = (r: number) => ({ x: between(-r, r), y: between(-r, r), z: between(-r, r) });
    const about = spot(far), line = () => { const v = spot(1), l = Math.hypot(v.x, v.y, v.z); return roll() < 0.3 ? { x: 0, y: 0, z: 1 } : { x: v.x / l, y: v.y / l, z: v.z / l }; };
    const off = spot(near), p = { x: about.x + off.x, y: about.y + off.y, z: about.z + off.z };
    const back: ((at: RigidMove) => RigidMove)[] = [];
    let at = unmoved(about);
    // Sixteen moves, then the same sixteen undone: the true place is where it began.
    for (let i = 0; i < 16; i++) {
      const way = line();
      if (roll() < 0.4) { const mm = between(-near, near); at = at.slid(way, mm); back.unshift(m => m.slid(way, -mm)); }
      else { const arm = spot(near), pivot = { x: about.x + arm.x, y: about.y + arm.y, z: about.z + arm.z }, deg = roll() < 0.3 ? 90 : between(-180, 180);
        at = at.turned(pivot, way, deg); back.unshift(m => m.turned(pivot, way, -deg)); }
    }
    for (const undo of back) at = undo(at);
    const q = at.point(p);
    worst = Math.max(worst, Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) / at.offMm(p));
  }
  expect(worst).toBeGreaterThan(1e-4);
  expect(worst).toBeLessThan(0.5);
});

it("a turn after a far swing isn't clear by less than the swing's rounding", () => {
  // Its corners swing at 500 from its middle, past a face that much farther off.
  const past = (gap: number) => model(part("a", [box([0, 0, 250], [600, 800, 500])]), part("b", [box([250, 0, 250], [500, 100, 500])], { x: 500 + gap }));
  const swing = (deg: number) => turn("a", deg, { localPivotMm: [0, 1e7, 0] });
  expect(run(past(1e-7), turn("a", 90)).state).toBe("clear");
  expect(run(past(1e-7), swing(-30), swing(30), turn("a", 90))).toMatchObject({ state: "not-proven", firstNotClear: 2 });
  expect(run(past(0.1), swing(-30), swing(30), turn("a", 90)).state).toBe("clear");
});

it("adds up the rounding of many small turns", () => {
  const here = { x: 0, y: 0, z: 0 }, up = { x: 0, y: 0, z: 1 }, p = { x: 1e6, y: 0, z: 0 };
  let at = unmoved(here);
  for (let i = 0; i < 2880; i++) at = at.turned(here, up, 0.125);
  const q = at.point(p), off = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
  expect(off).toBeGreaterThan(0);
  expect(off).toBeLessThan(at.offMm(p) / 2);
  // One turn's rounding wouldn't have covered it.
  expect(off).toBeGreaterThan(unmoved(here).offMm(p));
});

/** `a` stands on `b`, whose top is `top` above a's bottom. */
const stands = (top: number) => model(part("a", [box([0, 0, 200], [400, 400, 400])]), part("b", [box([0, 0, top - 50], [400, 400, 100])], { x: 1000 }));
const onB = slide("a", [1, 0, 0], 1000, { restsOn: ["b"] });
const far = (id: string, deg: number, axis: Three = [0, 0, 1], more: object = {}): MoveStep => ({ kind: "turn", partId: id, localAxis: axis, localPivotMm: [100_000, 0, 0], byDeg: deg, ...more });
const fromStart = (m: ModelState) => checkStraightMove(m, { kind: "slide", partId: "a", localAxis: [1, 0, 0], fromMm: 0, toMm: 1000, restsOn: ["b"] }, []);

it("rounding in earlier moves never excuses a support that stands too high", () => {
  // Neither upright turns nor level slides change a height, so the answer is the one with no moves before it.
  const before: Record<string, readonly MoveStep[]> = {
    "the mover turned": [far("a", 90), far("a", -90)],
    "the support turned": [far("b", 90), far("b", -90)],
    "the mover turned the other way": [far("a", -90), far("a", 90)],
    "both turned": [far("a", 90), far("a", -90), far("b", 90), far("b", -90)],
    "turned by odd angles": Array.from({ length: 12 }, () => far("a", 30)),
    "slid away and back": [slide("a", [0, 1, 0], 1e6), slide("a", [0, 1, 0], -1e6)],
  };
  for (const top of [-1e-6, 0, 1e-10, 1e-9, 1e-8, 1e-7, 1e-6]) for (const [how, steps] of Object.entries(before)) {
    const m = stands(top), last = run(m, ...steps, onB).steps.at(-1);
    expect([how, top, last?.state]).toEqual([how, top, top > 0 ? "blocked" : "clear"]);
    expect(last?.state).toBe(fromStart(m).state);
  }
});

it("a slide that dips toward its support isn't level because of rounding before it", () => {
  const dip = (z: number) => slide("a", [1, 0, z], 1000, { restsOn: ["b"] }), turned = [far("a", 90), far("a", -90)];
  for (const z of [-1e-13, -1e-12, -1e-11]) expect([z, run(stands(0), dip(z)).state, run(stands(0), ...turned, dip(z)).state]).toEqual([z, "blocked", "blocked"]);
  expect(run(stands(0), ...turned, dip(0)).state).toBe("clear");
});

it("a support is excused after a lift, and after a tilt only when it is clearly lower", () => {
  const lift = (mm: number) => slide("a", [0, 0, 1], mm);
  const lifted = (top: number) => run(stands(top), lift(top), onB).steps.at(-1)?.state;
  expect([750, 812.8, 1000.1].map(lifted)).toEqual(["clear", "clear", "clear"]);
  expect(run(stands(750 + 1e-8), lift(750), onB)).toMatchObject({ state: "blocked", blockedAt: 1 });

  // Tipped over about a far pivot and back again: exact on paper, but the height went through that rounding.
  const tipped = (top: number) => run(stands(top), far("a", 90, [0, 1, 0]), far("a", -90, [0, 1, 0]), onB).steps.at(-1);
  expect(tipped(0)).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["b"], unresolvedEvidence: [{ obstacleId: "b", reason: "closer-than-rounding-in-earlier-moves" }] });
  expect([tipped(-0.001)?.state, tipped(1e-9)?.state, tipped(0.001)?.state]).toEqual(["clear", "not-proven", "blocked"]);
});

it("a turn on a support takes no excuse from rounding either", () => {
  const under = { restsOn: ["b"] }, spin = turn("a", 45, under);
  const on = (top: number) => model(part("a", [box([0, 0, 200], [400, 400, 400])]), part("b", [box([0, 0, top - 50], [900, 900, 100])]));
  const after = (top: number) => run(on(top), far("a", 90, [0, 0, 1], under), far("a", -90, [0, 0, 1], under), spin).state;
  for (const top of [-1e-6, 0]) expect(after(top)).toBe("clear");
  for (const top of [1e-9, 1e-8, 1e-6, 0.001]) expect([top, after(top)]).not.toEqual([top, "clear"]);
  // Tipped and set back beside it, then slid on to it and turned there.
  const tipped = (top: number) => states(run(stands(top), far("a", 90, [0, 1, 0]), far("a", -90, [0, 1, 0]), onB, spin)).slice(2);
  expect([tipped(-0.001), tipped(0)]).toEqual([["clear", "clear"], ["not-proven", "not-proven"]]);
});

it("a support the part swings over is excused by the same rule", () => {
  // An arm 350 up and a body on the floor. The kerb stands outside the body's circle, and the quarter turn brings the arm over it.
  const swing = (high: number) => model(part("a", [box([0, 0, 200], [400, 400, 400]), box([0, 750, 400], [300, 300, 100])]),
    part("kerb", [box([0, 0, (350 + high) / 2], [100, 200, 350 + high])], { x: -750 }));
  const quarter = turn("a", 90, { restsOn: ["kerb"] }), last = (high: number, ...steps: readonly MoveStep[]) => run(swing(high), ...steps, quarter).steps.at(-1)?.state;
  for (const high of [-1e-6, 0, 1e-8, 1e-7, 1e-6]) {
    expect([high, last(high) === "clear"]).toEqual([high, high <= 0]);
    expect([high, last(high, far("a", 90), far("a", -90)) === "clear"]).toEqual([high, high <= 0]);
  }
  expect([-0.001, 0].map(high => last(high, far("a", 90, [1, 0, 0]), far("a", -90, [1, 0, 0])))).toEqual(["clear", "not-proven"]);
});
