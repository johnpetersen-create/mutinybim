/** @jest-environment node */
import {
  DEFAULT_SETTINGS, executeCommand, planObstaclesInBand, pointOutlineDistance, STANDING_SPOTS_BAND, standingSpots, withUpgradePolicy,
  type Command, type LookPoint, type ModelState, type Revision, type StandingSpotsInput,
} from "../src/index";

/** A 10 m by 6 m room with a door in its south wall, and a closed closet nobody can get into in its north-east corner. */
const wall = (wallId: string, a: readonly [number, number], b: readonly [number, number]) => ({ wallId, start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, thicknessMm: 200, heightMm: 3000 });
const box = (id: string, x: number, y: number, widthMm = 500, depthMm = 500, extra: Record<string, unknown> = {}): Command => ({
  type: "create_element", elementId: id, levelId: "L1", kind: "component", category: "furniture",
  placement: { kind: "point", position: { x, y } }, size: { widthMm, depthMm, heightMm: 900 }, ...extra,
} as Command);

function room(extra: readonly Command[] = []): ModelState {
  const start: ModelState = { modelId: "spots", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: readonly Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    {
      type: "add_architecture", levelId: "L1", rooms: [], casework: [],
      walls: [
        wall("s", [0, 0], [10000, 0]), wall("e", [10000, 0], [10000, 6000]), wall("n", [10000, 6000], [0, 6000]), wall("w", [0, 6000], [0, 0]),
        wall("cw", [7000, 6000], [7000, 3500]), wall("cs", [7000, 3500], [10000, 3500]),
      ],
      openings: [{ openingId: "door", wallId: "s", kind: "door", offsetMm: 2000, widthMm: 914, heightMm: 2134, mark: "D1" }],
    },
    ...extra,
  ];
  return withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
    const result = executeCommand(m, command);
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    return result.model;
  }, start));
}
const SIZE = 300, WIDTH = 900;
const look = (id: string, x: number, y: number, z = 500, of: readonly string[] = [id]): LookPoint => ({ id, at: { x, y, z }, of });
const spots = (model: ModelState, points: readonly LookPoint[], more: Partial<StandingSpotsInput> = {}) =>
  standingSpots(model, { read: planObstaclesInBand(model, "L1", STANDING_SPOTS_BAND), wanted: [{ points, count: 4 }], start: { x: 4000, y: 3000 }, sizeMm: SIZE, heightMm: 1100, widthMm: WIDTH, apartMm: 1000, ...more });
const why = (model: ModelState, point: LookPoint) => spots(model, [point]).refused.get(point.id);

it("finds a spot beside a thing, clear of it, turned to it", () => {
  const model = room([box("a", 4000, 5000)]);
  const [[spot] = []] = spots(model, [look("a", 4000, 5000)]).spots;
  if (!spot) throw new Error("no spot");
  const body = planObstaclesInBand(model, "L1", STANDING_SPOTS_BAND).obstacles.find((o) => o.id === "a");
  expect(pointOutlineDistance(spot.at, body?.outline ?? [])).toBeGreaterThan(SIZE / 2);
  const turn = (spot.turnDeg * Math.PI) / 180;
  const far = Math.hypot(4000 - spot.at.x, 5000 - spot.at.y);
  expect(spot.at.x + far * Math.cos(turn)).toBeCloseTo(4000, -2);
  expect(spot.at.y + far * Math.sin(turn)).toBeCloseTo(5000, -2);
});

it("leaves out what nobody could see", () => {
  // `in` is wholly inside `big`; `low` is behind nothing but under the floor.
  const model = room([box("big", 4000, 5000, 1200, 1200), box("in", 4000, 5000, 200, 200)]);
  expect(why(model, look("in", 4000, 5000, 400, ["in", "big"]))).toBe("hidden");
  expect(why(model, look("low", 4000, 4000, -100, ["big"]))).toBe("hidden");
  expect(why(model, look("nothing", 4000, 4000, 400, ["nobody"]))).toBe("hidden");
  // Inside a body it isn't about: no line to it is open.
  expect(why(model, look("in", 4000, 5000, 400, ["in"]))).toBe("no_room");
});

it("leaves out a room nobody can get into", () => {
  const model = room([box("shut-in", 8500, 4800)]);
  expect(why(model, look("shut-in", 8500, 4800))).toBe("not_reached");
});

it("walks round on a floor that goes past the walls", () => {
  // A wall right across, with no door in it: the only way is over the slab beyond its end.
  const across: Command = { type: "add_architecture", levelId: "L2", rooms: [], casework: [], openings: [], walls: [wall("a", [0, 3000], [6000, 3000])] };
  const slab = (to: number): Command => ({ type: "create_element", elementId: "floor", levelId: "L2", kind: "slab", placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: to, y: 0 }, { x: to, y: 6000 }, { x: 0, y: 6000 }] }, size: { thicknessMm: 150 } });
  const beyond = (to: number, more: Partial<LookPoint> = {}) => {
    const model = room([{ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 }, slab(to), across, box("far", 3000, 4500, 500, 500, { levelId: "L2" })]);
    return standingSpots(model, { read: planObstaclesInBand(model, "L2", STANDING_SPOTS_BAND), wanted: [{ points: [{ ...look("far", 3000, 4500, 4400), ...more }], count: 1 }], start: { x: 3000, y: 1500 }, sizeMm: SIZE, heightMm: 1100, widthMm: WIDTH, apartMm: 1000 });
  };
  expect(beyond(8000).spots[0]).toHaveLength(1);
  expect(beyond(6000).refused.get("far")).toBe("not_reached");
  // Never off the floor, though the ground between it and the next thing is searched too.
  const edge = room([{ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 }, slab(6000), box("edge", 5750, 4500, 500, 500, { levelId: "L2" }), box("next", 9000, 4500, 500, 500, { levelId: "L2" })]);
  const [[beside] = []] = standingSpots(edge, { read: planObstaclesInBand(edge, "L2", STANDING_SPOTS_BAND), wanted: [{ points: [look("edge", 5750, 4500, 4400)], count: 1 }], start: { x: 3000, y: 1500 }, sizeMm: SIZE, heightMm: 1100, widthMm: WIDTH, apartMm: 1000 }).spots;
  expect(beside?.at.x).toBeLessThan(6000);
  // Where they stood is taken by now: as near there as it goes, not beside the thing.
  const taken = room([box("crate", 2000, 4500), box("seen", 5000, 2000)]);
  const [near] = spots(taken, [{ ...look("seen", 5000, 2000), from: { x: 2000, y: 4500 } }]).spots[0] ?? [];
  expect(Math.hypot((near?.at.x ?? 0) - 2000, (near?.at.y ?? 0) - 4500)).toBeLessThan(1001);
  // Someone saw it from this side of the wall.
  expect(beyond(6000, { from: { x: 3000, y: 1500 } }).spots[0]?.[0]?.at).toEqual({ x: 3000, y: 1500 });
});

it("keeps out of a doorway and the floor a door needs", () => {
  const model = room([box("a", 2000, 1700)]);
  const [[spot] = []] = spots(model, [look("a", 2000, 1700)]).spots;
  if (!spot) throw new Error("no spot");
  expect(Math.abs(spot.at.x - 2000) > 457 || Math.abs(spot.at.y) > 1220).toBe(true);
});

it("never narrows the only way past", () => {
  // Two long counters leave one 1100 mm aisle. The thing to look at stands at its side.
  const aisle = [box("left", 4000, 2000, 200, 3700), box("right", 5300, 2000, 200, 3700), box("wide", 4000, 4900, 200, 2000), box("wide2", 5300, 4900, 200, 2000)];
  const model = room(aisle);
  const inAisle = ({ x }: { readonly x: number }) => x > 4100 && x < 5200;
  const all = spots(model, [look("left", 4100, 2000)], { start: { x: 4650, y: 1000 } });
  expect(all.spots[0]?.some((s) => inAisle(s.at)) ?? false).toBe(false);
  // The same point with the far side open is fine.
  const open = spots(room([box("left", 4000, 2000, 200, 3700)]), [look("left", 4100, 2000)], { start: { x: 6000, y: 3000 } });
  expect(open.spots[0]).toHaveLength(1);
});

it("gives one place one spot, and keeps the spot it had", () => {
  const model = room([box("a", 4000, 5000), box("b", 4600, 5000), box("c", 1000, 4500)]);
  const points = [look("a", 4000, 5000), look("b", 4600, 5000), look("c", 1000, 4500)];
  const { spots: [list = []], refused } = spots(model, points);
  expect(list.map((s) => s.id)).toEqual(["a", "c"]);
  expect(refused.get("b")).toBe("near_another");
  const was = { x: 4000, y: 3300 };
  expect(spots(model, [{ ...look("a", 4000, 5000), was }]).spots[0]?.[0]?.at).toEqual(was);
  // Something stands there now.
  expect(spots(room([box("a", 4000, 5000), box("new", 4000, 3300)]), [{ ...look("a", 4000, 5000), was }]).spots[0]?.[0]?.at).not.toEqual(was);
});

it("searches the level once for any number of points", () => {
  const many = Array.from({ length: 12 }, (_, i) => box(`t${i}`, 1200 + (i % 4) * 1500, 2200 + Math.floor(i / 4) * 1400, 300, 300));
  const model = room(many);
  const points = Array.from({ length: 12 }, (_, i) => look(`t${i}`, 1200 + (i % 4) * 1500, 2200 + Math.floor(i / 4) * 1400));
  const read = planObstaclesInBand(model, "L1", STANDING_SPOTS_BAND);
  const { spots: [a = [], b = []] } = standingSpots(model, { read, wanted: [{ points: points.slice(0, 6), count: 3 }, { points: points.slice(6), count: 2 }], start: { x: 9000, y: 1500 }, sizeMm: SIZE, heightMm: 1100, widthMm: WIDTH, apartMm: 1000 });
  expect([a.length, b.length]).toEqual([3, 2]);
});
