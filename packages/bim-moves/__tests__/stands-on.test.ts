/** @jest-environment node */
// What a part stands on touches it all the way. Naming it excuses that touch and nothing else. Distances worked by hand.
import { DEFAULT_SETTINGS, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { showcaseDrivablePartsSheet } from "../../bim-first-party/src/seed/showcase-drivable-parts";
import { boxConvex } from "@permitzip/bim-lint";
import { underfoot } from "../src/moves";
import { checkStraightMove, type MoveAnswer, type StraightMove } from "../src";

type Data = Record<string, unknown>;
type Three = readonly [number, number, number];
const rec = (id: string, kind: string, data: Data) => ({ id, kind, version: 1, authoredRev: {}, partition: { level: "floor" }, ...data }) as unknown as BimElement;
const box = (center: Three, size: Three) => ({ kind: "box", center, size });
const typeOf = (geometry: readonly object[]) => ({ familyName: "Test", typeName: "Part", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" }, geometry });
/** A crate on the floor: its front is 500 ahead. */
const CRATE = typeOf([box([0, 0, 250], [1000, 1000, 500])]);
/** A body 200 up on two rollers of radius 150, and the body's front 500 ahead. */
const CART = typeOf([box([0, 0, 350], [1000, 1000, 300]), ...[-300, 300].map(y => ({ kind: "cylinder", center: [0, y, 150], axis: "x", radius: 150, height: 1100 }))]);
const [TRUCK] = showcaseDrivablePartsSheet().flatMap(c => c.type === "place_part" && c.partId === "showcase-drive-truck" && c.partType ? [c.partType] : []);
if (!TRUCK) throw new Error("the Showcase has no forklift");

/** A slab across the path from `y0` to `y1`, its top `top` above the level. */
const slab = (id: string, y0: number, y1: number, top = 0, more: Data = {}) => rec(id, "slab", { thickness: 150,
  outline: [[-3000, y0], [3000, y0], [3000, y1], [-3000, y1]].map(([x, y]) => ({ x, y })), placement: { kind: "area", levelId: "floor", vertical: "top", offsetMm: top, ...more } });
const FLOOR = slab("deck", -3000, 20_000);
const part = (id: string, geometry: readonly object[], y: number, z = 0) => [rec(`${id}-type`, "part_type", { definition: typeOf(geometry) }), rec(id, "part", { typeId: `${id}-type`, levelId: "floor", position: { x: 0, y }, offsetMm: z, rotationDeg: 0, values: {}, mark: id })];

function drive(definition: object, others: readonly BimElement[], restsOn: readonly string[] | undefined, { offsetMm = 0, elevationMm = 0, values = {}, ...spec }: { offsetMm?: number; elevationMm?: number; values?: Data } & Partial<StraightMove> = {}): MoveAnswer {
  const list = [rec("floor", "level", { name: "floor", elevationMm }), rec("mover-type", "part_type", { definition }), ...others,
    rec("mover", "part", { typeId: "mover-type", levelId: "floor", position: { x: 0, y: 0 }, offsetMm, rotationDeg: 0, values, mark: "M" })];
  const model: ModelState = { modelId: "floors", revision: 1 as ModelState["revision"], elements: Object.fromEntries(list.map(e => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
  return checkStraightMove(model, { partId: "mover", kind: "slide", localAxis: [0, 1, 0], fromMm: 0, toMm: 8000, ...(restsOn ? { restsOn } : {}), ...spec }, []);
}
const why = (answer: MoveAnswer, id: string) => answer.coverage.find(c => c.id === id)?.reason;
const EXCUSED = /; stood-on-and-excused$/, REFUSED = /; named-as-stood-on-but-not-excused$/;
const CLEAR = { state: "clear", contacts: [], unresolved: [], clearBeforeMm: 8000 } as const;

it.each([["a crate", CRATE], ["a cart on rollers", CART], ["the Showcase forklift", TRUCK]] as [string, object][])("%s crosses the floor it is said to stand on, and says so", (_, mover) => {
  const unsaid = drive(mover, [FLOOR], undefined), said = drive(mover, [FLOOR], ["deck"]);
  expect(unsaid).toMatchObject({ clearBeforeMm: 0 });
  expect(unsaid.state).not.toBe("clear");
  expect(said).toMatchObject(CLEAR);
  expect(why(unsaid, "deck")).not.toMatch(/stood-on/);
  expect(why(said, "deck")).toMatch(EXCUSED);
  expect(said.basis.moveKey).not.toBe(unsaid.basis.moveKey);
  // Coming to a floor it doesn't stand on is still contact.
  expect(drive(mover, [FLOOR, slab("next", 20_000, 21_000)], ["next"]).clearBeforeMm).toBe(0);
});

it("never excuses a floor from a malformed list of supports", () => {
  const floor = slab("d", -3000, 20_000);
  expect(drive(CRATE, [floor], ["deck"])).toMatchObject({ state: "blocked", firstContactMm: 0 });
  expect(drive(CRATE, [floor], ["d"])).toMatchObject(CLEAR);
  for (const bad of ["deck", ["d", 1], ["d", " "], ["d", undefined]]) {
    const answer = drive(CRATE, [floor], bad as unknown as string[]);
    expect(answer).toMatchObject({ state: "not-proven", clearBeforeMm: 0, unresolvedEvidence: [{ reason: "invalid-rests-on" }] });
  }
});

it("still names what stands on that floor, and how far away it is", () => {
  const rail = part("rail", [box([0, 0, 50], [4000, 100, 100])], 5050);
  expect(drive(CRATE, [FLOOR, ...rail], ["deck"])).toMatchObject({ state: "blocked", firstContactMm: 4500, contacts: [{ obstacleId: "rail", enterMm: 4500 }] });
  // The front roller's axle is 300 ahead. At the rail's top it reaches sqrt(150² - 50²) further, and a round can't prove a hit.
  const cart = drive(CART, [FLOOR, ...rail], ["deck"]);
  expect(cart).toMatchObject({ state: "not-proven", contacts: [] });
  const reach = 300 + Math.sqrt(150 ** 2 - 50 ** 2);
  expect(cart.clearBeforeMm).toBeLessThanOrEqual(5000 - reach);
  expect(cart.clearBeforeMm).toBeGreaterThan(5000 - reach - 2);
});

it("keeps a lip in the way, however low", () => {
  // A floor drawn as one part with a 5 mm lip across it at y 4000: some of it is above the crate's underside, so none is excused.
  const lipped = part("lipped", [box([0, 8500, -75], [6000, 23_000, 150]), box([0, 4050, -70], [6000, 100, 150])], 0);
  const whole = drive(CRATE, lipped, ["lipped"]);
  expect(whole).toMatchObject({ state: "blocked", firstContactMm: 0 });
  expect(why(whole, "lipped")).toMatch(REFUSED);
  // Drawn apart, the floor is excused and the lip isn't, though both are named.
  const apart = drive(CRATE, [FLOOR, slab("lip", 4000, 4100, 5)], ["deck", "lip"]);
  expect(apart).toMatchObject({ state: "blocked", firstContactMm: 3500, contacts: [{ obstacleId: "lip" }] });
  expect(why(apart, "deck")).toMatch(EXCUSED);
  expect(why(apart, "lip")).toMatch(REFUSED);
  const cart = drive(CART, [FLOOR, slab("lip", 4000, 4100, 5)], ["deck", "lip"]);
  expect(cart).toMatchObject({ state: "not-proven", unresolved: ["lip"] });
  expect(cart.clearBeforeMm).toBeGreaterThan(3500);
  expect(cart.clearBeforeMm).toBeLessThan(4000 - 300 - Math.sqrt(150 ** 2 - 145 ** 2) + 0.001);
});

it("with two floors at different heights, a step down is excused and a step up is not", () => {
  const near = slab("near", -3000, 4000), named = ["near", "far"];
  expect(drive(CRATE, [near, slab("far", 4000, 20_000, -30)], named)).toMatchObject(CLEAR);
  const up = drive(CRATE, [near, slab("far", 4000, 20_000, 30)], named);
  expect(up).toMatchObject({ state: "blocked", firstContactMm: 3500, contacts: [{ obstacleId: "far" }] });
  expect(why(up, "far")).toMatch(REFUSED);
  // A level neighbour nobody named still counts.
  expect(drive(CRATE, [near, slab("far", 4000, 20_000)], ["near"])).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "far", enterMm: 3500 }] });
});

it("never excuses a sloped slab, a floor it is sunk in, or a slide that isn't level", () => {
  const ramp = drive(CRATE, [slab("ramp", -3000, 20_000, -5000, { slope: { directionDeg: 90, rise: 0.05 } })], ["ramp"]);
  expect(ramp).toMatchObject({ state: "not-proven", unresolved: ["ramp"], clearBeforeMm: 0 });
  expect(why(ramp, "ramp")).toMatch(REFUSED);
  for (const mover of [CRATE, CART, TRUCK]) for (const offsetMm of [-1, -0.001]) {
    const sunk = drive(mover, [FLOOR], ["deck"], { offsetMm });
    expect(sunk.state).not.toBe("clear");
    expect(sunk.clearBeforeMm).toBe(0);
    expect(why(sunk, "deck")).toMatch(REFUSED);
  }
  for (const localAxis of [[0, 0, 1], [0, 0, -1], [0, 1, -1e-6], [0, 1, 1e-6]] as const) {
    const answer = drive(CRATE, [FLOOR], ["deck"], { localAxis: [...localAxis] });
    expect(answer.clearBeforeMm).toBe(0);
    expect(why(answer, "deck")).toMatch(REFUSED);
  }
});

it("finds a floor again after the rounding of a high level", () => {
  for (const elevationMm of [4267.2, -1066.8, 123_456.789]) for (const mover of [CRATE, CART, TRUCK]) {
    // The slab's top and the part's underside are each placed 0.1 mm up in their own way.
    expect(drive(mover, [slab("deck", -3000, 20_000, 0.1)], ["deck"], { elevationMm, offsetMm: 0.1 })).toMatchObject(CLEAR);
  }
});

it("holds a forklift's wheels at their saved turn: it does not roll them", () => {
  // Each wheel's square hub sticks out 8 past its round and turns with it. This rail is just above the wheel, beside the body.
  const rail = part("rail", [box([641, 0, 508.5], [118, 100, 23])], 5050), saved = 125, hit = 4639;
  expect(drive(TRUCK, [FLOOR, ...rail], ["deck"], { toMm: 6000, values: { rolled: saved } })).toMatchObject({ ...CLEAR, clearBeforeMm: 6000 });
  // The same truck, that far along and rolled that far, is touching it.
  expect(drive(TRUCK, [FLOOR, ...rail], ["deck"], { fromMm: hit, toMm: hit + 0.001, values: { rolled: saved + hit } })).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "rail" }] });
});

it("counts a load on the forks as in the way, since nothing travels with the truck", () => {
  const load = part("load", [box([0, 0, 402.5], [1200, 1000, 805])], 1500, 95);
  expect(drive(TRUCK, [FLOOR, ...load], ["deck"])).toMatchObject({ state: "blocked", firstContactMm: 0, contacts: [{ obstacleId: "load" }] });
});

it("never excuses geometry graded as unknown or reference, even with a box under the mover", () => {
  const part = { pieces: [boxConvex({ min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 5, z: 5 } })], grade: "exact" as const, reason: "part" };
  const support = { pieces: [boxConvex({ min: { x: 0, y: 0, z: -5 }, max: { x: 5, y: 5, z: 0 } })], reason: "support" };
  const below = underfoot(part, 0, 0, 10);
  expect(below({ ...support, grade: "exact" })).toBe(true);
  expect(below({ ...support, grade: "outer" })).toBe(true);
  expect(below({ ...support, grade: "unknown" })).toBe(false);
  expect(below({ ...support, grade: "reference" })).toBe(false);
});
