/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { runInNewContext } from "node:vm";
import { ARTICULATED_YARD_CASES } from "../examples/check-articulated-yard";
import { checks, type HeldTrackInput, type LoadHandoverInput, type TierFixture, type RoutedTensionFixture } from "../src";

// Each check must answer for the declaration it was handed, even if the caller
// changes that object before the lazily loaded engine arrives.
type Run = (input: never, replay?: never) => Promise<unknown>;
const yard = ARTICULATED_YARD_CASES[0].input;
const track: HeldTrackInput = { range: [0, 1], radiusMm: 40, pinRadiusMm: 5, slotHalfLengthMm: 50, slotHalfWidthMm: 6, strokeMm: [-1, 41], preloadN: 12, rateNPerMm: 0.2, maxReturnTorqueNm: 0.7, maxDepth: 8 };
const load: LoadHandoverInput = { domain: [0, 2], loadN: [100, 100], holders: [{ id: "forks", engages: [0, 0], releases: [2, 2], capacityN: [100, 100] }] };
const cart: TierFixture = {
  drivers: [{ id: "stroke", unit: "m", range: [0, 1] }],
  joints: [{ id: "slide", kind: "P", parent: -1, at: [0, 0, 0], axis: 0, offset: 0, terms: [{ kind: "direct", driver: 0, factor: 1 }] }],
  bodies: [{ id: "cart", frame: 0, center: [0, 0, 0], half: [0.1, 0.1, 0.1] }],
  obstacles: [{ id: "stop", min: [0.45, -0.1, -0.1], max: [0.55, 0.1, 0.1] }], requirements: [], maxDepth: 8, maxLeaves: 128,
};
const cases: [string, Run, object, (x: never) => void][] = [
  ["articulatedYard", checks.articulatedYard as Run, yard, ((x: { maxDiameterMm: number }) => { x.maxDiameterMm = 1; }) as never],
  ["heldTrack", checks.heldTrack as Run, track, ((x: { preloadN: number }) => { x.preloadN = 0; }) as never],
  ["loadedHandover", checks.loadedHandover as Run, load, ((x: { loadN: number[] }) => { x.loadN = [200, 200]; }) as never],
  ["drivenMotion", checks.drivenMotion as Run, cart, ((x: { obstacles: unknown[] }) => { x.obstacles = []; }) as never],
];
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

it.each(cases)("%s answers for the input it was handed", async (_n, run, input, change) => {
  const expected = await run(clone(input) as never);
  const mine = clone(input);
  const pending = run(mine as never);
  change(mine as never);
  expect(JSON.stringify(await pending) === JSON.stringify(expected)).toBe(true);
});
it.each(cases)("%s reads the receipt it was handed", async (_n, run, input) => {
  const first = await run(clone(input) as never) as { witness: unknown };
  const replay = { witness: clone(first.witness) as unknown };
  const pending = run(clone(input) as never, replay as never);
  replay.witness = {};
  expect(JSON.stringify(await pending) === JSON.stringify(first)).toBe(true);
});
const cord: RoutedTensionFixture = {
  graph: { drivers: [{ id: "Take up m", range: [0, 0.04] }], joints: [], seed: [], constraints: [], rows: [], bodies: [], pairs: [], excludeAdjacent: false, maxDepth: 6, maxLeaves: 64 },
  members: [{
    id: "Cord", route: { kind: "eyes", anchors: [{ frame: -1, point: [0, 0, 0] }, { frame: -1, point: [0.65, 0, 0] }] },
    mode: "taut", freeM: [0.6, 0.61], stiffnessNPerM: [100, 120], capN: 15, takeUp: { baseM: 0, driver: 0, mPerUnit: 1 }, takeUpLimitsM: [-0.01, 0.05],
  }],
};
it("routedTension answers for the input and receipt it was handed", async () => {
  const expected = await checks.routedTension(clone(cord));
  expect(expected.verdict).toBe("clear");
  const mine = clone(cord) as unknown as { members: { capN: number }[] };
  const pending = checks.routedTension(mine as unknown as RoutedTensionFixture);
  for (const member of mine.members) member.capN = 1;
  const replay = { receipt: clone(expected.receipt) as unknown };
  const replayed = checks.routedTension(clone(cord), replay);
  replay.receipt = {};
  expect([(await pending).verdict, (await replayed).verdict]).toEqual(["clear", "clear"]);
});

const allChecks = [...cases.map(([name, run, declaration]) => [name, run, declaration, "witness"] as const),
  ["routedTension", checks.routedTension as Run, cord, "receipt"] as const];
it.each(allChecks)("%s rejects non-plain inputs and malformed receipts without invoking getters", async (_name, run, input, key) => {
  let invoked = 0;
  const valid = await run(clone(input) as never) as Record<string, unknown>;
  const unread = Object.defineProperty(clone(input), "hidden", { enumerable: true, get() { invoked++; return true; } });
  const nested = Object.assign(clone(input), { extra: [{ get hidden() { invoked++; return true; } }] });
  const envelope = Object.defineProperty({}, key, { enumerable: true, get() { invoked++; return valid[key]; } });
  const inherited = Object.create({ [key]: valid[key] }) as object;
  const circular: Record<string, unknown> = {}; circular.self = circular;
  let deep: unknown = {}; for (let i = 0; i < 260; i++) deep = { deep };
  for (const bad of [unread, nested, Object.assign(clone(input), { extra: circular }), Object.assign(clone(input), { extra: deep })]) {
    expect((await run(bad as never) as Record<string, unknown>)[key]).toBe(null);
  }
  for (const bad of [null, {}, inherited, envelope, { [key]: undefined }, { [key]: { get bad() { invoked++; return true; } } }]) {
    expect((await run(clone(input) as never, bad as never) as Record<string, unknown>)[key]).toBe(null);
  }
  expect(invoked).toBe(0);
  // Real JSON from another realm survives the same native snapshot policy.
  const foreign = runInNewContext("JSON.parse(text)", { text: JSON.stringify(input) }) as object;
  expect(await run(foreign as never)).toEqual(valid);
  const replay = runInNewContext("JSON.parse(text)", { text: JSON.stringify({ [key]: valid[key] }) }) as object;
  expect(await run(foreign as never, replay as never)).toEqual(valid);
});
