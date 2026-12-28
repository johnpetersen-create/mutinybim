/** @jest-environment node */
// Sheet G-452's race and its dumper. bim-script's showcase-yard test asks Moves about the stops.
import {
  bindWalkGame, crossedArea, driveOf, partTypeIssues, resolveDim, resolvePartModel, simulateWalkGame, WalkGamePlay, walkerBody, walkGameSchema, applyMat4, inFrame, isPartModel3,
  type Command, type PartTypeDefinition, type RunPoint, type WalkArea, type WalkGameEffect,
} from "@permitzip/bim-kernel";
import { siteDumper } from "../src/seed/showcase-yard-dumper";
import { SHOWCASE_YARD, showcaseYardSheet, yardRace } from "../src/seed/showcase-yard";

const { origin, gates, ways } = SHOWCASE_YARD;
const world = ([x, y]: readonly [number, number], z = 0): RunPoint => ({ x: origin.x + x, y: origin.y + y, z });
const race = walkGameSchema.parse(yardRace());
const bound = bindWalkGame(race, {});
const area = (gate: string): WalkArea => {
  const found = bound.places.get(gate);
  if (!found) throw new Error(`no gate ${gate}`);
  return found;
};

/** People in the race, walked along points in short steps. */
function racing(people: number) {
  const play = new WalkGamePlay(race, bound, { people: Array.from({ length: people }, () => "driver") });
  const feet = new Map<string, RunPoint>(), heard: WalkGameEffect[] = [];
  const go = (who: string, points: readonly (readonly [number, number])[], z = 0) => {
    for (const point of points) {
      const from = feet.get(who) ?? world(point, z), to = world(point, z);
      const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 250));
      for (let i = 1; i <= steps; i++) {
        feet.set(who, { x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps, z });
        heard.push(...play.step(0.01, feet));
      }
    }
  };
  const of = (who: string) => play.status().each?.[who];
  /** What was said and which sounds were made at a gate, since the last time this was asked. */
  const said = () => heard.splice(0).flatMap((e) => (e.type === "say" && e.at ? [e.text] : e.type === "sound" && e.at ? [e.sound] : []));
  return { play, go, of, said };
}
const ALLEY = [27_000, 4000] as const, EAST_SIDE = [40_000, 4000] as const, WEST_SIDE = [4200, 4000] as const;
const upAlley = [ALLEY, [27_000, 24_000], [22_000, 24_000]] as const, upEast = [EAST_SIDE, [40_000, 24_000], [22_000, 24_000]] as const;
const home = [[4200, 24_000], [4200, 4000], [20_000, 4000]] as const;
const START = [25_000, 4000] as const;

describe("the race on G-452", () => {
  it("counts a lap by either honest way round, whatever machine the driver sits in", () => {
    // Feet are the eyes, 780 over the seat, less the height the person stands at: 930 + 780 - 1,650 in the forklift,
    // 1,050 + 780 - 1,650 in the dumper, and 1,540 for the dragon in the dumper.
    for (const z of [0, 60, 180, 290]) for (const way of [upAlley, upEast]) {
      const { go, of } = racing(1);
      go("driver~1", [START, ...way], z);
      expect(of("driver~1")).toMatchObject({ gate: 2, laps: 0 });
      go("driver~1", home, z);
      expect(of("driver~1")).toMatchObject({ gate: 0, laps: 1, score: 100 });
    }
  });

  it("never scores for going back the way you came", () => {
    const cheats: Record<string, readonly (readonly [number, number])[]> = {
      // Past the south gate, back west, up the west side to the north gate, and home again.
      "south and back west": [[18_000, 4000], [22_000, 4000], WEST_SIDE, [4200, 24_000], [25_000, 24_000], ...home],
      // Touch the east gate first, then do the same: four gates, and never through the middle.
      "touch east, then back west": [START, [27_000, 7600], ALLEY, WEST_SIDE, [4200, 24_000], [25_000, 24_000], ...home],
      "up the alley and down it": [START, [27_000, 24_000], [22_000, 24_000], [27_000, 24_000], ALLEY, [18_000, 4000]],
      "up the alley, down it, and up to the west gate from below": [START, [27_000, 24_000], [22_000, 24_000], [27_000, 24_000], ALLEY, WEST_SIDE, [4200, 8300], WEST_SIDE, [22_000, 4000]],
      "the whole lap backward": [[22_000, 4000], WEST_SIDE, [4200, 24_000], [27_000, 24_000], ALLEY, [18_000, 4000]],
    };
    for (const [name, points] of Object.entries(cheats)) {
      const { go, of } = racing(1);
      for (let round = 0; round < 3; round++) go("driver~1", points);
      expect([name, of("driver~1")?.laps, of("driver~1")?.score]).toEqual([name, 0, 0]);
    }
  });

  it("says which gate is next, and says so when one was missed", () => {
    const { go, of, said } = racing(1);
    go("driver~1", [START, ...upAlley, ...home]);
    expect(said()).toEqual(["chime", "Next: north, two bars", "chime", "Next: west, three bars", "chime", "Next: south, checkered", "bell", "That's a lap. Next: east, one bar"]);
    // Three gates done, then past the south gate's own post, over y 7,500, and through the east gate: a new lap, and no good chime for it.
    go("driver~1", [START, ...upAlley, [4200, 24_000], [4200, -3000], [27_000, -3000]]);
    expect(of("driver~1")).toMatchObject({ gate: 3, laps: 1 });
    said();
    go("driver~1", [[27_000, 7600]]);
    expect(of("driver~1")).toMatchObject({ gate: 1, laps: 1 });
    expect(said()).toEqual(["buzzer", "You missed a gate. New lap from here. Next: north, two bars"]);
    // Out through the north gate and back the same way: the same.
    go("driver~1", [[27_000, 24_000], [22_000, 24_000], [27_000, 24_000]]);
    said();
    go("driver~1", [ALLEY]);
    expect(said()).toEqual(["buzzer", "You missed a gate. New lap from here. Next: north, two bars"]);
  });

  it("says it within earshot of whoever drives through, wherever they cross", () => {
    // Words at a place are written on the screen of whoever is within 12 m of it (the viewer's HEARD_M), measured from 1.7 m up.
    for (const [gate, { area: [x0, y0, x1, y1] }] of Object.entries(gates)) {
      const { x, y } = area(gate).at;
      const far = Math.max(...[x0, x1].flatMap((cx) => [y0, y1].map((cy) => Math.hypot(origin.x + cx - x, origin.y + cy - y, 2000))));
      expect([gate, far < 12_000]).toEqual([gate, true]);
    }
  });

  it("lets nobody on foot beat a machine", () => {
    const view = showcaseYardSheet().find((c): c is Extract<Command, { type: "create_3d_view" }> => c.type === "create_3d_view" && c.viewId === SHOWCASE_YARD.view);
    const body = walkerBody(view?.walkProfile);
    expect(body.abilities).toEqual({ sprint: false, fly: false, changeSpeed: false, jump: false, climb: false });
    // Walking the short way, 85.6 m at 3.2 m/s, takes 26.75 s. A dumper on the long way, 111.6 m at 7 m/s, takes 15.9 s.
    const dumper = driveOf(siteDumper())?.topSpeedMmPerSec ?? 0;
    expect([ways.short.lapMm / body.walkMmPerSec, ways.long.lapMm / dumper].map((s) => Math.round(s * 100) / 100)).toEqual([26.75, 15.94]);
    // Nothing they could step over: a barrier is 1,000 high.
    expect(body.maxStepMm).toBeLessThan(1000);
  });

  it("counts east, north, west, south in that order and nothing else, in every order of six gates", () => {
    const names = ["east", "north", "west", "south"] as const;
    const middle = names.map((n) => area(n).at), apart = world([14_000, 16_000]);
    for (let n = 0; n < 4 ** 6; n++) {
      const order = Array.from({ length: 6 }, (_, i) => Math.floor(n / 4 ** i) % 4);
      const play = new WalkGamePlay(race, bound, { people: ["driver"] });
      for (const gate of order) for (const at of [middle[gate], apart]) if (at) play.step(0.01, new Map([["driver~1", at]]));
      const lap = order.map((gate) => names[gate]?.charAt(0)).join("").match(/e+n+w+s/g)?.length ?? 0;
      if (play.status().each?.["driver~1"]?.laps !== lap) throw new Error(`${order.map((gate) => names[gate]).join(", ")} should be ${lap} laps`);
    }
  });

  it("has two gates that nothing gets round, so that order is a whole way round", () => {
    // The floor in 100 mm squares, less what stands on it. Shut the east and west gates and the south is cut off from the north.
    const [W, H, CELL] = [440, 340, 100];
    const blocked = (shut: readonly string[]) => (i: number, j: number) => {
      const [x, y] = [(i + 0.5) * CELL, (j + 0.5) * CELL - 6000];
      return SHOWCASE_YARD.solid.some(([x0, y0, x1, y1]) => x > x0 && x < x1 && y > y0 && y < y1) || shut.some((gate) => { const p = world([x, y]); return crossedArea(area(gate), p, p); });
    };
    const joined = (shut: readonly string[]) => {
      const stop = blocked(shut), seen = new Uint8Array(W * H), queue = [[200, 100]];
      for (let next = queue.pop(); next; next = queue.pop()) {
        const [i = 0, j = 0] = next;
        if (i < 0 || j < 0 || i >= W || j >= H || seen[j * W + i] || stop(i, j)) continue;
        seen[j * W + i] = 1;
        queue.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]);
      }
      return seen[300 * W + 240] === 1;
    };
    expect([joined([]), joined(["east"]), joined(["west"]), joined(["east", "west"])]).toEqual([true, true, true, false]);
  });

  it("keeps each driver's gates and laps apart", () => {
    const { play, go, of } = racing(2);
    go("driver~2", [[16_800, -3000]]);
    go("driver~1", [START, ...upAlley]);
    expect([of("driver~1"), of("driver~2")]).toMatchObject([{ gate: 2, laps: 0 }, { gate: 0, laps: 0 }]);
    // The second drives the east gate while the first goes home.
    go("driver~2", [EAST_SIDE, [40_000, 9000]]);
    go("driver~1", home);
    expect([of("driver~1"), of("driver~2")]).toMatchObject([{ gate: 0, laps: 1, score: 100 }, { gate: 1, laps: 0, score: 0 }]);
    for (let i = 0; i < 2; i++) go("driver~1", [...upAlley, ...home]);
    expect(play.status()).toMatchObject({ phase: "complete", each: { "driver~1": { laps: 3, score: 300 }, "driver~2": { gate: 1, laps: 0 } } });
  });

  it("is run on foot in the time the distances say", () => {
    // On the marked lines a lap is a rectangle: 22.8 x 20 m by the alley, 35.8 x 20 m the long way.
    expect([ways.short.lapMm, ways.long.lapMm]).toEqual([2 * (22_800 + 20_000), 2 * (35_800 + 20_000)]);
    const run = simulateWalkGame(race, {}, { people: { driver: [1, 2, 3].map(() => ({ kind: "patrol", places: ["alley", "north", "west", "south"] })) } });
    expect(run).toMatchObject({ phase: "complete", missing: [], score: 300 });
    // North to the line and along it, up the alley and round to the south gate's near edge, then two more laps, at 1.4 m/s.
    const first = 7000 + 2000 + 20_000 + 22_800 + 20_000 + 15_800;
    expect(run.elapsedSeconds).toBeCloseTo((first + 2 * ways.short.lapMm - 500) / 1400, 0);
    expect(run.elapsedSeconds).toBeLessThan(race.timeLimitSeconds ?? 0);
  });
});

/** The furthest each body reaches, posed with these values: its corners along x, y and z. */
function reach(definition: PartTypeDefinition, values: Record<string, number>) {
  const { model } = definition;
  if (!model || !isPartModel3(model)) throw new Error("a dumper has bodies");
  const { bodies = [], issues } = resolvePartModel(model, (d) => resolveDim(definition, values, d), { detail: "fine" });
  expect(issues).toEqual([]);
  return new Map(bodies.map(({ id, transform, program }) => {
    const points = program.steps.flatMap(({ op }) => (op.kind === "extrude" ? [op.start, op.end].flatMap((along) => (op.loops[0] ?? []).map(([u, v]) => applyMat4(transform, inFrame(op.frame, u, v, along)))) : []));
    return [id, [0, 1, 2].map((k) => [Math.min(...points.map((p) => p[k] ?? 0)), Math.max(...points.map((p) => p[k] ?? 0))])] as const;
  }));
}

describe("the site dumper", () => {
  const dumper = siteDumper();

  it("is a part that can be driven, sized as the sheet says", () => {
    expect(partTypeIssues(dumper)).toEqual([]);
    expect(driveOf(dumper)).toMatchObject({ topSpeedMmPerSec: 7000, controls: [{ param: "tip" }], rolled: "rolled", steered: "steer", seat: { z: 1050 } });
    const at = reach(dumper, {});
    // Its skip is what meets a barrier and its roll bar what meets the beam.
    expect(at.get("skip")?.[1]?.[1]).toBeCloseTo(SHOWCASE_YARD.dumperMm.skipFront, 6);
    expect(at.get("roll_bar")?.[1]?.[1]).toBeCloseTo(-SHOWCASE_YARD.dumperMm.rollBarBehind, 6);
    expect(Math.max(...[...at.values()].map(([, , z]) => z?.[1] ?? 0))).toBeCloseTo(SHOWCASE_YARD.dumperMm.top, 6);
    // The lip leans out further, but only above the barriers.
    expect(at.get("skip_lip")?.[2]?.[0]).toBeGreaterThan(1000);
  });

  it("tips its skip forward, clear of the floor, with the ram following it", () => {
    for (const tip of [0, 15, 30, 45, 60]) {
      const at = reach(dumper, { tip });
      expect(Math.min(at.get("skip")?.[2]?.[0] ?? 0, at.get("skip_lip")?.[2]?.[0] ?? 0)).toBeGreaterThan(400);
    }
    // The ram's eye is 420 behind the hinge and 60 under it. Wherever that turns to, the rod's end is there, a radius of 28 either side.
    for (const tip of [0, 15, 30, 45, 60]) {
      const t = tip * Math.PI / 180, rod = reach(dumper, { tip }).get("ram_rod");
      const eye = [1500 - 420 * Math.cos(t) - 60 * Math.sin(t), 860 + 420 * Math.sin(t) - 60 * Math.cos(t)];
      const lean = Math.atan2((eye[1] ?? 0) - 480, (eye[0] ?? 0) - 420);
      expect(rod?.[1]?.[1]).toBeCloseTo((eye[0] ?? 0) + 28 * Math.sin(lean), 0);
      expect(rod?.[2]?.[1]).toBeCloseTo((eye[1] ?? 0) + 28 * Math.cos(lean), 0);
    }
    // Upright at 60: the lip's edge is 350 ahead and 540 above the hinge at (1,500, 860) before it turns.
    const [cos, sin] = [Math.cos(Math.PI / 3), Math.sin(Math.PI / 3)];
    expect(reach(dumper, { tip: 60 }).get("skip_lip")?.[1]?.[1]).toBeCloseTo(1500 + 350 * cos + 540 * sin, 6);
  });
});

it("places everything the sheet names, once", () => {
  const placed = showcaseYardSheet().filter((c): c is Extract<Command, { type: "place_part" }> => c.type === "place_part").map((c) => c.mark ?? "");
  expect(new Set(placed).size).toBe(placed.length);
  expect(placed).toEqual(expect.arrayContaining(["FORKLIFT-1", "FORKLIFT-2", "DUMPER-1", "DUMPER-2", "STORE-4", "BARRIER-8", "LOWBEAM-1"]));
  for (const gate of Object.keys(gates)) expect(placed).toContain(`${gate.toUpperCase()}-1`);
});
