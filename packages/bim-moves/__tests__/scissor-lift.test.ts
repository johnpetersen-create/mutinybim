/** @jest-environment node */
import { qty } from "@permitzip/bim-units";
import { evaluateGraph, readGraph } from "../src/geometry/joint-graph-witness";
import { proveScissorLift, readScissorLiftWitness, type ScissorLiftInput, type ScissorLiftSectionRect } from "../src";
import { scissorLiftQuestion } from "../src/geometry/scissor-lift";

const angles = (a: number, b: number) => [qty("angle", a, "deg"), qty("angle", b, "deg")] as const;
const m = (x: number) => x / 1000;
const section = (id: string, x: readonly [number, number], z: readonly [number, number]): ScissorLiftSectionRect =>
  ({ id, centerM: [m(x[0] + x[1]) / 2, m(z[0] + z[1]) / 2], halfM: [m(x[1] - x[0]) / 2, m(z[1] - z[0]) / 2] });
const ram = (closed: number, stroke: number): ScissorLiftInput["ram"] =>
  ({ baseM: [1.25, -0.04], alongM: 0.6, offM: 0.04, lengthM: [m(closed), m(closed + stroke)] });
const base: ScissorLiftInput = {
  stages: 3, armLengthM: 1.4, baseHeightM: 0.3, deckOffsetM: 0.12, atM: 0, angleRad: angles(3.5, 54), ram: ram(650, 440),
  deck: [section("platform", [-150, 2300], [-120, 0]), section("left-rail", [-150, -100], [0, 1100]), section("right-rail", [2250, 2300], [0, 1100])],
  obstacles: [section("beam", [2350, 2650], [3200, 3600]), section("overhang", [2650, 6000], [3450, 3600]), section("post", [-900, -600], [0, 6000])],
};
function checked(q: ScissorLiftInput) {
  const result = proveScissorLift(q);
  if (result.status !== "checked") throw Error(result.reason);
  const replay = readScissorLiftWitness(JSON.parse(JSON.stringify(result.witness)), q);
  expect(replay).toEqual({ status: "ok", summary: result.summary, unpaired: [] });
  return result;
}

/** Independent comparison oracle, not the native proof: analytic extrema of the ram
 * length and monotone deck height in the supported positive acute interval. */
function analytic(q: ScissorLiftInput) {
  const [start, end] = q.angleRad, lo = start * 180 / Math.PI, hi = end * 180 / Math.PI, d = q.ram;
  const rad = (x: number) => x * Math.PI / 180;
  const height = (x: number) => q.baseHeightM + q.deckOffsetM + q.stages * q.armLengthM * Math.sin(rad(x));
  const length = (x: number) => {
    const c = Math.cos(rad(x)), s = Math.sin(rad(x));
    return Math.hypot(d.alongM * c - d.offM * s - d.baseM[0], d.alongM * s + d.offM * c - d.baseM[1]);
  };
  const u = d.alongM * d.baseM[0] + d.offM * d.baseM[1], v = d.alongM * d.baseM[1] - d.offM * d.baseM[0];
  const root = Math.atan2(v, u) * 180 / Math.PI;
  const angles = [lo, hi, ...[-2, -1, 0, 1, 2].map(k => root + 180 * k).filter(x => lo < x && x < hi)];
  const lengths = angles.map(length);
  if (Math.min(...lengths) < d.lengthM[0] - 1e-9 || Math.max(...lengths) > d.lengthM[1] + 1e-9) return "blocked";
  for (const a of q.deck) for (const b of q.obstacles) {
    const dx = Math.min(q.atM + a.centerM[0] + a.halfM[0], b.centerM[0] + b.halfM[0]) - Math.max(q.atM + a.centerM[0] - a.halfM[0], b.centerM[0] - b.halfM[0]);
    const dz = Math.min(height(hi) + a.centerM[1] + a.halfM[1], b.centerM[1] + b.halfM[1]) - Math.max(height(lo) + a.centerM[1] - a.halfM[1], b.centerM[1] - b.halfM[1]);
    if (dx > 1e-9 && dz > 1e-9) return "blocked";
    if (dx >= -1e-9 && dz >= -1e-9) return "boundary";
  }
  return "clear";
}
it("matches the independent analytic oracle on the public 63-declaration comparison", () => {
  let seed = 7;
  const rnd = (a: number, b: number) => { seed = (seed * 48271) % 2147483647; return a + (b - a) * seed / 2147483647; };
  const cases: ScissorLiftInput[] = [base, { ...base, ram: ram(720, 380) },
    { ...base, deck: [section("platform", [-150, 2300], [-120, 0]), section("right-rail", [2300, 2420], [-150, 1100])] }];
  for (let i = 0; i < 60; i++) {
    const stages = 1 + Math.floor(rnd(0, 4)), armLengthM = m(rnd(1000, 1800)), angleRad = angles(rnd(3, 10), rnd(35, 58));
    const r = ram(rnd(600, 760), rnd(300, 520));
    cases.push({ ...base, stages, armLengthM, angleRad, ram: r,
      deck: [section("platform", [-150, 2300], [-120, 0])], obstacles: [section("beam", [rnd(2200, 2500), 2700], [rnd(1500, 5200), 5400])] });
  }
  const tally = { clear: 0, blocked: 0, not_proven: 0 };
  for (const q of cases) {
    const answer = checked(q);
    expect(answer.summary.verdict).toBe(analytic(q));
    tally[answer.summary.verdict]++;
  }
  expect(tally).toEqual({ clear: 18, blocked: 45, not_proven: 0 });
});
it("the native joint translation and both ram rows enclose independently calculated endpoint/interior values", () => {
  const q = scissorLiftQuestion(base);
  if (!q) throw Error("expected a native question");
  expect(q.motion).toEqual({ kind: "box" });
  expect(q.graph.joints).toHaveLength(1);
  expect(q.graph.bodies).toHaveLength(base.deck.length + base.obstacles.length);
  expect(q.graph.pairs).toHaveLength(base.deck.length * base.obstacles.length);
  for (const theta of [3.5, 26, 54]) {
    const t = theta * Math.PI / 180, d = base.ram;
    const expectedHeight = base.baseHeightM + base.deckOffsetM + base.stages * base.armLengthM * Math.sin(t);
    const expectedRam = Math.hypot(d.alongM * Math.cos(t) - d.offM * Math.sin(t) - d.baseM[0], d.alongM * Math.sin(t) + d.offM * Math.cos(t) - d.baseM[1]);
    const state = evaluateGraph(q.graph, [[theta, theta]], []);
    const pose = state.frames[0];
    if (!pose) throw Error("expected deck frame");
    const h = pose.t[2].v;
    expect(h[0]).toBeLessThanOrEqual(expectedHeight + 1e-12);
    expect(h[1]).toBeGreaterThanOrEqual(expectedHeight - 1e-12);
    for (const row of q.graph.rows) {
      const r = state.expr(row.value).v;
      expect(r[0]).toBeLessThanOrEqual(expectedRam + 1e-12);
      expect(r[1]).toBeGreaterThanOrEqual(expectedRam - 1e-12);
    }
  }
});
it("checks ram-only without claiming any arm or deck obstacle sweep", () => {
  const q: ScissorLiftInput = { ...base, deck: [], obstacles: [] };
  const answer = checked(q);
  expect(answer.witness.request.graph.bodies).toEqual([]);
  expect(answer.summary.verdict).toBe("clear");
  expect(checked({ ...q, ram: ram(720, 380) }).summary.verdict).toBe("blocked");
});
it("flat, reversed and malformed declarations are Not proven, never a graph success", () => {
  const foreign = { ...base, unsupportedArmSweep: true };
  for (const q of [ { ...base, angleRad: angles(0, 54) }, { ...base, angleRad: angles(54, 3.5) }, { ...base, angleRad: angles(1, 90) },
    { ...base, ram: { ...base.ram, alongM: 2 } }, { ...base, obstacles: [] }, { ...base, deck: [base.deck[0], base.deck[0]] }, foreign, null]) {
    expect(proveScissorLift(q as ScissorLiftInput)).toMatchObject({ status: "not_proven", witness: null });
  }
});
it("requires the receiving fixture and rejects edited question, proof or summary", () => {
  const { witness } = checked(base);
  expect(readGraph(witness).status).toBe("unbound");
  expect(readScissorLiftWitness(witness, { ...base, baseHeightM: 0.31 }).status).toBe("rejected");
  expect(readScissorLiftWitness(witness, { ...base, ram: ram(651, 440) }).status).toBe("rejected");
  expect(readScissorLiftWitness(witness, { ...base, angleRad: angles(0, 54) }).status).toBe("rejected");
  const forged = JSON.parse(JSON.stringify(witness));
  forged.request.graph.pairs.pop();
  expect(readScissorLiftWitness(forged, base).status).toBe("rejected");
  const proof = JSON.parse(JSON.stringify(witness));
  proof.proof = [];
  expect(readScissorLiftWitness(proof, base).status).toBe("rejected");
  const summary = JSON.parse(JSON.stringify(witness));
  summary.summary.verdict = "blocked";
  expect(readScissorLiftWitness(summary, base).status).toBe("rejected");
});

it("catches an interior ram-length violation despite acceptable endpoint lengths", () => {
  const q: ScissorLiftInput = { ...base, stages: 1, armLengthM: 1, angleRad: angles(20, 70), deck: [], obstacles: [],
    ram: { baseM: [0.5, 0.5], alongM: 1, offM: 0, lengthM: [0.4, 1] } };
  const length = (degrees: number) => Math.hypot(Math.cos(degrees * Math.PI / 180) - 0.5, Math.sin(degrees * Math.PI / 180) - 0.5);
  expect(length(20)).toBeGreaterThan(0.4);
  expect(length(70)).toBeGreaterThan(0.4);
  expect(length(45)).toBeLessThan(0.4);
  expect(analytic(q)).toBe("blocked");
  const degrees = checked(q);
  expect(degrees.summary.verdict).toBe("blocked");
  const radians: ScissorLiftInput = { ...q, angleRad: [Math.PI / 9, 7 * Math.PI / 18] };
  expect(checked(radians).summary.verdict).toBe("blocked");
  expect(readScissorLiftWitness(degrees.witness, radians).status).toBe("ok");
});
it("cannot turn exact deck-face tangency into a certified overlap or invented clearance", () => {
  const q: ScissorLiftInput = { ...base, stages: 1, armLengthM: 1, baseHeightM: 0, deckOffsetM: 0, angleRad: angles(10, 20),
    ram: { baseM: [0, 0], alongM: 0.5, offM: 0, lengthM: [0.4, 0.6] },
    deck: [{ id: "platform", centerM: [0, 0], halfM: [0.5, 0.1] }],
    obstacles: [{ id: "touch", centerM: [1, 0.3], halfM: [0.5, 1] }] };
  expect(analytic(q)).toBe("boundary");
  expect(checked(q).summary.verdict).toBe("not_proven");
});

it("rejects dynamic declarations and receipts without invoking their accessors", () => {
  const { witness } = checked(base);
  const lookup = jest.fn(() => base.ram);
  const dynamic = { ...base, get ram() { return lookup(); } };
  expect(scissorLiftQuestion(dynamic)).toBeNull();
  expect(proveScissorLift(dynamic).status).toBe("not_proven");
  expect(readScissorLiftWitness(witness, dynamic).status).toBe("rejected");
  const get = jest.fn(() => witness.summary);
  expect(readScissorLiftWitness({ ...witness, get summary() { return get(); } }, base).status).toBe("rejected");
  expect(get).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
  expect(readScissorLiftWitness(Object.defineProperty({ ...witness }, "hidden", { value: true }), base).status).toBe("rejected");
});

it("maps an SI angle to the same graph driver whether declared in degrees or radians", () => {
  const declaration = { ...base, angleRad: angles(20, 60) };
  const radians: ScissorLiftInput = { ...declaration, angleRad: [Math.PI / 9, Math.PI / 3] };
  const answer = checked(declaration);
  expect(answer.witness.request.graph.drivers[0]?.range[1]).toBeCloseTo(60, 12);
  expect(readScissorLiftWitness(answer.witness, radians).status).toBe("ok");
  // @ts-expect-error Angles are not lengths even though both are numbers on the wire.
  const wrong: ScissorLiftInput = { ...base, armLengthM: qty("angle", 60, "deg") };
  expect(wrong).toBeDefined();
});
