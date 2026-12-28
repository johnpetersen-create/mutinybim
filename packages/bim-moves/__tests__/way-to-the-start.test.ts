/** @jest-environment node */
// A move can start away from where the part is parked. The part has to get there, so what stands in between counts. Distances worked by hand.
import { DEFAULT_SETTINGS, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { checkStraightMove, checkTurnMove, type StraightMove, type TurnMove } from "../src";

type Three = readonly [number, number, number];
const rec = (id: string, kind: string, data: object) => ({ id, kind, version: 1, authoredRev: {}, partition: { level: "floor" }, ...data }) as unknown as BimElement;
const box = (center: Three, size: Three) => ({ kind: "box", center, size });
const part = (id: string, geometry: readonly object[], x = 0, y = 0, offsetMm = 0) => [
  rec(`${id}-type`, "part_type", { definition: { familyName: "Test", typeName: "Part", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" }, geometry } }),
  rec(id, "part", { typeId: `${id}-type`, levelId: "floor", position: { x, y }, offsetMm, rotationDeg: 0, values: {}, mark: id })];
const model = (...elements: readonly (readonly BimElement[])[]): ModelState => ({ modelId: "way", revision: 1 as ModelState["revision"], connections: [], settings: DEFAULT_SETTINGS,
  elements: Object.fromEntries([rec("floor", "level", { name: "floor", elevationMm: 0 }), ...elements.flat()].map(e => [e.id, e])) });
const deck = (x0: number, x1: number) => [rec("deck", "slab", { thickness: 150, outline: [[x0, -900], [x1, -900], [x1, 900], [x0, 900]].map(([x, y]) => ({ x, y })) })];

/** 500 long, its front 250 ahead of its insertion point. */
const CRATE = [box([0, 0, 250], [500, 500, 500])];
const post = (id: string, x: number, y = 0) => part(id, [box([0, 0, 250], [100, 100, 500])], x, y);
const slide = (m: ModelState, fromMm: number, toMm: number, more: Partial<StraightMove> = {}) => checkStraightMove(m, { partId: "mover", kind: "slide", localAxis: [1, 0, 0], fromMm, toMm, ...more }, []);
/** A leaf 1,000 long, hinged at its insertion point. */
const LEAF = [box([500, 0, 1000], [1000, 40, 2000])];
/** 100 square on the circle 800 from the hinge, at this angle. */
const at = (id: string, deg: number, r = 800) => post(id, r * Math.cos(deg * Math.PI / 180), r * Math.sin(deg * Math.PI / 180));
const turn = (m: ModelState, fromDeg: number, toDeg: number) => checkTurnMove(m, { partId: "mover", kind: "turn", localAxis: [0, 0, 1], fromDeg, toDeg } satisfies TurnMove, []);
const REASON = "way-to-the-start-not-clear";
const WALL_ROW = { obstacleId: "wall", reason: REASON, earliestPossibleMm: 0, possibleSpanMm: null };

it("names what stands between a parked part and the start of its slide, and proves nothing past it", () => {
  const m = model(part("mover", CRATE), post("wall", 1000));
  for (const [from, to] of [[2000, 3000], [3000, 2000], [2000, 2000]] as const)
    expect(slide(m, from, to)).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["wall"], unresolvedEvidence: [WALL_ROW], clearBeforeMm: 0, firstContactMm: null,
      prefix: { distanceMm: 0, includesLimit: false, limits: [{ kind: "uncertainty", obstacleId: "wall" }] } });
  expect(slide(model(part("mover", CRATE), post("wall", -1000)), -2000, -3000)).toMatchObject({ state: "not-proven", unresolvedEvidence: [WALL_ROW] });
  // A sheet far thinner than any step.
  expect(slide(model(part("mover", CRATE), part("foil", [box([0, 0, 250], [1e-6, 100, 500])], 1234.5678)), 2000, 3000).unresolved).toEqual(["foil"]);
});

it("keeps a contact inside the slide, without calling it the first thing met", () => {
  expect(slide(model(part("mover", CRATE), post("wall", 1000), post("stop", 3000)), 2000, 4000)).toMatchObject({
    state: "blocked", contacts: [{ obstacleId: "stop", enterMm: 700 }], unresolved: ["wall"], firstContactMm: null, clearBeforeMm: 0 });
});

it("changes nothing when the way there is free, or when the slide passes the parked place itself", () => {
  expect(slide(model(part("mover", CRATE), post("wall", 1000, 400)), 2000, 3000)).toMatchObject({ state: "clear", unresolved: [], clearBeforeMm: 1000 });
  expect(slide(model(part("mover", CRATE), post("wall", -1000)), 2000, 3000).state).toBe("clear");
  const m = model(part("mover", CRATE), post("wall", 1000));
  expect(slide(m, 2000, 0)).toMatchObject({ state: "blocked", firstContactMm: 700, unresolved: [], contacts: [{ obstacleId: "wall", enterMm: 700, exitMm: 1300 }] });
  expect(slide(m, 0, 600)).toMatchObject({ state: "clear", clearBeforeMm: 600 });
  expect(slide(m, -500, 600)).toMatchObject({ state: "clear", clearBeforeMm: 1100 });
  // Placed past the wall, the part is asked about from there.
  expect(slide(model(part("mover", CRATE, 2000), post("wall", 1000)), 0, 1000).state).toBe("clear");
});

it("lets a part leave what it only touches where it's parked, but not what it is in or drags along", () => {
  // The stop's face is the crate's back face.
  expect(slide(model(part("mover", CRATE), post("stop", -300)), 10, 1000)).toMatchObject({ state: "clear", unresolved: [] });
  expect(slide(model(part("mover", CRATE), post("stop", -299.999)), 10, 1000)).toMatchObject({ state: "not-proven", unresolved: ["stop"] });
  // This floor ends before the slide starts, but was still under the part on the way.
  const m = model(part("mover", CRATE), deck(-900, 900));
  expect(slide(m, 2000, 3000)).toMatchObject({ state: "not-proven", unresolved: ["deck"] });
  expect(slide(m, 2000, 3000, { restsOn: ["deck"] })).toMatchObject({ state: "clear" });
});

it("a long requested stroke cannot erase a real penetration before the start", () => {
  // Parked crate reaches -250; stop reaches -249 (1 mm penetration).
  // Its escape ends before the requested slide begins at 10 mm.
  const m = model(part("mover", CRATE), post("stop", -299));
  expect(slide(m, 10, 1000)).toMatchObject({ state: "not-proven", unresolved: ["stop"] });
  expect(slide(m, 10, 1e15)).toMatchObject({ state: "not-proven", unresolved: ["stop"] });
});

it("excuses a floor only if the way to the start is level too", () => {
  // Parked 300 below the floor's top and going up a slope of 1 in 5, the crate comes up through the floor and ends above it.
  const m = model(part("mover", CRATE, 0, 0, -300), deck(500, 900));
  for (const to of [2000, 2000 + 1e-12, 2001])
    expect(slide(m, 2000, to, { localAxis: [1, 0, 0.2], restsOn: ["deck"] })).toMatchObject({ state: "not-proven", unresolved: ["deck"] });
});

it("does the same for a turn, both ways round", () => {
  for (const [deg, from, to] of [[45, 70, 90], [-45, -70, -90], [45, 90, 70], [45, 70, 70]] as const)
    expect(turn(model(part("mover", LEAF), at("wall", deg)), from, to)).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["wall"],
      unresolvedEvidence: [{ obstacleId: "wall", reason: REASON, travelDeg: 0 }], prefix: { travelDeg: 0 }, minimumClearance: null });
  expect(turn(model(part("mover", LEAF), at("wall", -45)), 70, 90)).toMatchObject({ state: "clear", unresolved: [] });
  expect(turn(model(part("mover", LEAF), at("wall", 45, 1200)), 70, 90)).toMatchObject({ state: "clear", unresolved: [] });
  // From open to shut the turn passes the post itself, and says so.
  expect(turn(model(part("mover", LEAF), at("wall", 45)), 90, 0)).toMatchObject({ state: "blocked", unresolved: [], contacts: [{ obstacleId: "wall" }] });
});

it("lets a leaf leave the stop it is shut against, but not one it turns into", () => {
  // The leaf's back face lies in the stop's face, away from the hinge. `into` presses it into the stop.
  const shut = (into: number) => model(part("mover", [box([500, 20 - into, 1000], [1000, 40, 2000])]), part("stop", [box([800, -25, 1000], [400, 50, 2000])]));
  expect(turn(shut(0), 0, 90)).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "stop", atDeg: 0 }] });
  for (const deg of [5, 1e-4]) expect(turn(shut(0), deg, 90)).toMatchObject({ state: "clear", unresolved: [] });
  expect(turn(shut(0), -5, -90)).toMatchObject({ state: "blocked", unresolved: ["stop"] });
  for (const into of [0.001, 0.01, 1]) expect(turn(shut(into), 5, 90)).toMatchObject({ state: "not-proven", unresolved: ["stop"] });
  // A sliver touches the leaf's end beside its back corner. Turning, the corner digs 0.0001 mm into it and is out again within 0.001 degrees.
  const sliver = model(part("mover", LEAF), part("sliver", [box([1050, -20, 1000], [100, 0.01, 2000])]));
  expect(turn(sliver, 2e-4, 2e-4).contacts[0]?.overlapMm).toBeGreaterThan(5e-5);
  expect(turn(sliver, 1, 90)).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["sliver"] });
});
