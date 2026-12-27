// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The site vehicles example, and the same parts recorded for the Showcase.
 * After changing the example, record them again:
 * RECORD_VEHICLES=1 npx jest packages/bim-script/__tests__/site-vehicles-example.test.ts
 */
import { join } from "node:path";
import { showcaseVehicleType } from "@permitzip/bim-first-party/seed";
import { asElementId, driveControls, driveFollowers, driveOf, driveSeat, elementsOfKind, GROUND_BODY, partDrawnMeshes, partPoser, partTypeDefinitionSchema, partTypeIssues, playInteractions, type ModelState, type ParamValue, type PartTypeDefinition, type ResolvedBody } from "@permitzip/bim-kernel";
import { openDrive } from "@permitzip/bim-moves";
import forklift from "../examples/drivable-forklift";
import example from "../examples/site-vehicles";
import { commandsOf, madeBy, modelMadeBy, modelOf, must, plain, record, writeRecording } from "./support/record-part";

const RECORDING = join(__dirname, "../../bim-first-party/src/seed/showcase-site-vehicles.recorded.ts");
const NAMES = ["lift", "mezzanine", "button", "dock", "truck", "jack", "pallet"] as const;
type Name = (typeof NAMES)[number];
const MOVING = ["lift", "button", "dock", "truck", "jack"] as const;

const made = new Map<Name, PartTypeDefinition>();
const madeOf = (name: Name) => must(made.get(name), name);
beforeAll(async () => {
  const definitions = await madeBy(example, NAMES.map((name) => `example.site-${name}`));
  NAMES.forEach((name, i) => made.set(name, must(definitions[i], name)));
  if (process.env.RECORD_VEHICLES === "1") {
    writeRecording(RECORDING, '// Recorded from the site-vehicles script example by packages/bim-script/__tests__/site-vehicles-example.test.ts. Don\'t edit it by hand.\nimport type { RecordedPart } from "@permitzip/bim-pack-architecture";', "RECORDED_VEHICLES", Object.fromEntries(made));
  }
}, 120_000);

const steps = (min: number, max: number, count: number) => Array.from({ length: count + 1 }, (_, i) => min + ((max - min) * i) / count);
/** Each control through its whole travel, straight and at both locks, and then everything at each end at once. One nobody drives goes through all it does when it is used. */
function posesOf(definition: PartTypeDefinition): Record<string, ParamValue>[] {
  const drive = driveOf(definition);
  if (!drive) {
    return playInteractions(definition).flatMap(({ states = [] }) => Object.keys(states[0]?.values ?? {}).flatMap((param) => {
      const [from, to] = states.map(({ values }) => Number(values[param]));
      return steps(must(from, param), must(to, param), 40).map((value) => ({ [param]: value }));
    }));
  }
  const range = (name: string) => {
    const { min, max } = must(definition.instanceParams.find((p) => p.name === name), name);
    return [must(min, `${name} min`), must(max, `${name} max`)] as const;
  };
  const [right, left] = range(must(drive.steered, "steering"));
  const [, turn] = range(must(drive.rolled, "rolling"));
  const params = driveControls(drive).map((c) => c.param);
  const all = (pick: (ends: readonly [number, number]) => number) => Object.fromEntries(params.map((p) => [p, pick(range(p))]));
  return [
    ...params.flatMap((param) => steps(...range(param), 24).map((value) => ({ [param]: value }))),
    ...[right, 0, left].flatMap((steer) => [all(([min]) => min), all(([, max]) => max)].map((at) => ({ ...at, steer }))),
    ...driveControls(drive).flatMap(({ param, stroke }) => (stroke ? steps(...range(stroke.param), 12).map((value) => ({ [stroke.param]: value, [param]: range(param)[1] / 2 })) : [])),
    ...steps(0, turn, 8).map((rolled) => ({ rolled, steer: left / 2 })),
  ];
}

type Box = { readonly lo: number[]; readonly hi: number[] };
/** Each body's box where this pose puts it. */
function boxesOf(definition: PartTypeDefinition, bodies: readonly ResolvedBody[]): Map<string, Box> {
  const boxes = new Map<string, Box>();
  for (const { bodyId, mesh: { positions } } of partDrawnMeshes(definition)) {
    const t = must(bodies.find((b) => b.id === bodyId), bodyId).transform;
    const box = boxes.get(bodyId) ?? { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
    for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) {
      const v = (t[k] ?? 0) * (positions[i] ?? 0) + (t[4 + k] ?? 0) * (positions[i + 1] ?? 0) + (t[8 + k] ?? 0) * (positions[i + 2] ?? 0) + (t[12 + k] ?? 0);
      box.lo[k] = Math.min(box.lo[k] ?? v, v);
      box.hi[k] = Math.max(box.hi[k] ?? v, v);
    }
    boxes.set(bodyId, box);
  }
  return boxes;
}
const touch = (a: Box, b: Box) => [0, 1, 2].every((k) => (a.lo[k] ?? 0) <= (b.hi[k] ?? 0) + 2 && (b.lo[k] ?? 0) <= (a.hi[k] ?? 0) + 2);

it.each(NAMES)("the Showcase has the %s as the example makes it: record it again when the example changes", (name) => {
  expect(plain(record(showcaseVehicleType(name)))).toEqual(plain(record(madeOf(name))));
});

it.each(NAMES)("the %s is a sound part, and leaves nothing that moves behind", (name) => {
  const definition = madeOf(name);
  expect(partTypeDefinitionSchema.safeParse(definition).error).toBeUndefined();
  expect(partTypeIssues(definition)).toEqual([]);
  // A left wheel drawn again only to be mirrored would stand where it was while the real one steers.
  const { solids, bodies } = record(definition);
  const moving = new Set(bodies.flatMap((body) => body.solids));
  const drawn = solids.map((solid) => JSON.stringify(solid));
  expect(drawn.filter((solid, i) => !moving.has(i) && drawn.some((other, j) => moving.has(j) && other === solid))).toEqual([]);
});

it.each(MOVING)("the %s holds together and stays on the floor through all its travel", (name) => {
  const definition = madeOf(name);
  const pose = must(partPoser(definition), "poser");
  const { bodies, joints, closures } = modelOf(definition);
  // What carries each body: what its joint is on, or what is pinned to it, as the scissors are to the platform.
  const carriers = joints.map(({ parent, child }) => ({
    child, by: [parent, ...closures.flatMap((c) => {
      const pair = c.kind === "coincident" ? [c.a.body, c.b.body] : [c.point.body, c.line.body];
      return pair.includes(child) ? pair.filter((id) => id !== child) : [];
    })],
  }));
  // A jack has nothing that stands still, so what rests on its floor is held by the rest of it.
  const drawn = [...new Set(partDrawnMeshes(definition).map(({ bodyId }) => bodyId))];
  const heldBy = ({ child, by }: (typeof carriers)[number]) => (by.some((id) => drawn.includes(id)) ? by.filter((id) => drawn.includes(id)) : drawn.filter((id) => id !== child));
  const poses = posesOf(definition);
  expect(poses.length).toBeGreaterThan(35);
  for (const values of poses) {
    const posed = must(pose(values), `pose at ${JSON.stringify(values)}`);
    const boxes = boxesOf(definition, posed);
    expect(boxes.size).toBe(bodies.length + (drawn.includes(GROUND_BODY) ? 1 : 0));
    const lowest = Math.min(...[...boxes.values()].map(({ lo }) => lo[2] ?? 0));
    expect([values, lowest > -1 && lowest < 1 ? "on the floor" : lowest]).toEqual([values, "on the floor"]);
    const apart = carriers.filter((carried) => !heldBy(carried).some((id) => touch(must(boxes.get(id), id), must(boxes.get(carried.child), carried.child)))).map(({ child }) => child);
    expect([values, apart]).toEqual([values, []]);
  }
}, 60_000);

it.each([["site vehicles", example, 16_000], ["forklift", forklift, 26_000]] as const)("the %s example starts at the origin, and lands clear of the floors already there", async (_, script, wide) => {
  const there = await modelMadeBy(script);
  const floor = must(elementsOfKind(there.elements, "slab")[0], "floor");
  expect([Math.min(...floor.outline.map(({ x }) => x)), Math.max(...floor.outline.map(({ x }) => x))]).toEqual([0, wide]);
  // One far off to the north is not in its way.
  const far = { ...floor, id: asElementId("far"), outline: floor.outline.map(({ x, y }) => ({ x: x + 500_000, y: y + 100_000 })) };
  const westmost = async (model?: ModelState) => Math.min(...(await commandsOf(script, model)).flatMap((command) => (command.type === "place_part" ? [command.position.x] : [])));
  expect(await westmost({ ...there, elements: { ...there.elements, far } }) - await westmost()).toBe(wide + 5000);
}, 60_000);

it("keeps the pickup driver's hands on the rim of the wheel, each on its own side and neither so low it would turn over", () => {
  const definition = madeOf("truck");
  const drive = must(driveOf(definition), "drive");
  const { left, right } = must(drive.grips, "grips");
  const pose = must(partPoser(definition), "poser");
  const at = (steer: number, grip: typeof left) => {
    const { at: [x, y, z], body } = must(grip, "grip");
    return driveSeat({ ...drive, seat: { x, y, z }, ...(body ? { seatBody: body } : {}) }, must(pose({ steer }), "pose"));
  };
  const [l, r] = [at(0, left), at(0, right)];
  for (const steer of [-30, -15, 0, 15, 30]) {
    const [a, b] = [at(steer, left), at(steer, right)];
    // The middle of the wheel is where its column puts it.
    for (const hand of [a, b]) expect(Math.hypot(hand.x - 2230, hand.y - 380, hand.z - 1195)).toBeCloseTo(174, 1);
    expect([steer, a.y > 380, b.y < 380]).toEqual([steer, true, true]);
    // A left turn takes the left hand down and the right hand up.
    if (steer !== 0) expect([steer, Math.sign(l.z - a.z), Math.sign(b.z - r.z)]).toEqual([steer, Math.sign(steer), Math.sign(steer)]);
    // Past 50 degrees round, the viewer's hand has to turn over to hold it from outside: 25 up at the start, 45 round, so 20 down.
    expect(Math.min(a.z, b.z)).toBeGreaterThan(1195 - 174 * Math.sin(Math.PI / 7.2));
  }
}, 60_000);

it("carries the driver up with the platform, standing on its deck", () => {
  const definition = madeOf("lift");
  const drive = must(driveOf(definition), "drive");
  const pose = must(partPoser(definition), "poser");
  expect(drive.standing).toBe(true);
  for (const raise of [0, 1000, 4840]) {
    const bodies = must(pose({ raise }), "pose");
    const seat = driveSeat(drive, bodies);
    const deck = must(boxesOf(definition, bodies).get("deck"), "deck");
    expect(seat.z).toBeCloseTo(972 + raise, 6);
    expect(seat.z - (deck.lo[2] ?? 0)).toBeCloseTo(18, 0);
  }
});

it("slides the jack's forks into the pallet when they are down, and stands them higher than its deck when they are pumped up", () => {
  const jack = madeOf("jack");
  const drive = must(driveOf(jack), "drive");
  const pose = must(partPoser(jack), "poser");
  const forks = (raise: number) => must(boxesOf(jack, must(pose({ raise }), "pose")).get("forks"), "forks");
  const { lo: [, , bottom = 0], hi: [, , top = 0] } = forks(0);
  // Each face the pallet has at the height of the lowered forks is a stringer's: beside a fork, never in its way.
  const inTheWay = partDrawnMeshes(madeOf("pallet")).flatMap(({ mesh: { positions, indices } }) => Array.from({ length: indices.length / 3 }, (_, i) => {
    const corners = [0, 1, 2].map((k) => 3 * (indices[3 * i + k] ?? 0));
    const [ys, zs] = [1, 2].map((axis) => corners.map((c) => positions[c + axis] ?? 0));
    return { from: Math.min(...ys ?? []), to: Math.max(...ys ?? []), low: Math.min(...zs ?? []), high: Math.max(...zs ?? []) };
  })).filter(({ low, high }) => high > bottom && low < top);
  expect(inTheWay.length).toBeGreaterThan(10);
  for (const { from, to } of inTheWay) for (const [near, far] of [[180, 342], [-342, -180]] as const) expect(to < near || from > far).toBe(true);
  expect(forks(120).hi[2]).toBeGreaterThan(124);
  // Whoever walks with it is on the floor behind the handle, with both hands on it all through a stroke.
  expect(drive).toMatchObject({ onFoot: true, seat: { z: 0 } });
  for (const pump of [0, 90, 180, 270]) for (const grip of [must(drive.grips?.left, "left"), must(drive.grips?.right, "right")]) {
    const [x, y, z] = grip.at;
    const hand = driveSeat({ ...drive, seat: { x, y, z }, seatBody: must(grip.body, "body") }, must(pose({ pump }), "pose"));
    expect(Math.hypot(drive.seat.x - hand.x, 1400 - hand.z)).toBeLessThan(650);
    expect(drive.seat.x - hand.x).toBeGreaterThan(200);
  }
});

it.each(["as the example makes them", "as the Showcase has them"])("lifts the pallet with the jack %s, by the check a walk asks, once its forks are two thirds of the way under", async (which) => {
  const made = await modelMadeBy(example);
  const swapped = (["jack", "pallet"] as const).map((name) => [`example.site-${name}`, { ...must(made.elements[asElementId(`example.site-${name}`)], name), definition: showcaseVehicleType(name) }] as const);
  const model = which.includes("Showcase") ? { ...made, elements: { ...made.elements, ...Object.fromEntries(swapped) } as ModelState["elements"] } : made;
  const byMark = (mark: string) => must(elementsOfKind(model.elements, "part").find((part) => part.mark === mark), mark).id;
  const [jack, load] = [byMark("JACK-1"), byMark("LOAD-1")];
  const forks = must(must(openDrive(model, jack), "drive").forks, "forks");
  expect(forks.reads(load)).toBe(true);
  const under = (ahead: number) => forks.under({ pose: { xMm: ahead, yMm: 0, headingDeg: 0 }, upMm: 0, nearIds: [load], loads: new Map(), valuesAt: (share) => ({ raise: 120 * share }) });
  // The pallet's near face is at x = 3,010 and the jack's middle at 3,600, with its tips 176 past that. So 1,220 of pallet is two thirds covered 1,228 on.
  expect(under(1220)).toMatchObject({ refused: "short" });
  const met = must(under(1640), "a load");
  expect(met).toMatchObject({ loadId: load, refused: null, place: { on: jack } });
  // From 84 high to the straps under the deck, at 104.
  expect(met.share * 120).toBeCloseTo(20, 2);
}, 60_000);

it("turns and steers its own wheels as it goes", () => {
  for (const name of ["lift", "truck", "jack"] as const) {
    const definition = madeOf(name);
    const followers = driveFollowers(definition, must(driveOf(definition), "drive"));
    expect([name, followers?.rolled?.param, followers?.steered?.param]).toEqual([name, "rolled", "steer"]);
    // A quarter turn of a wheel moves it about its own axle, and a whole turn puts it back.
    const pose = must(partPoser(definition), "poser");
    const wheel = modelOf(definition).bodies.find((b) => /wheel/.test(b.id) && !/mount|steering/.test(b.id))?.id;
    const at = (rolled: number) => must(must(pose({ rolled }), "pose").find((b) => b.id === wheel), "wheel").transform.map((v) => Math.round(v * 1000) / 1000 + 0);
    const round = must(followers?.rolled?.max, "a turn");
    expect(at(round / 4)).not.toEqual(at(0));
    expect(at(round)).toEqual(at(0));
  }
});

it.each(["lift", "dock", "truck", "jack"] as const)("the %s drops its bolts and treads below fine detail, and has an outline for a plan", (name) => {
  const definition = madeOf(name);
  const triangles = (detail: "medium" | "fine") => partDrawnMeshes(definition, {}, detail).reduce((sum, { mesh }) => sum + mesh.triangleCount, 0);
  expect(triangles("medium")).toBeGreaterThan(0);
  expect(triangles("medium")).toBeLessThan(triangles("fine") * 0.8);
  const { symbols, planDisplay } = modelOf(definition);
  expect(planDisplay).toBe("symbol");
  expect(symbols.map(({ view, detailLevels }) => [view, detailLevels])).toEqual([["plan", ["coarse", "medium"]]]);
});
