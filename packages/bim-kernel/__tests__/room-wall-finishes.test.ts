// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Which finish each wall shows a room, and how much of it: the side comes from geometry, the material from the wall's
 * own assignments, and the height from the wall and the ceilings the model states.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ceilingsAt, resolveElementFaceMaterials, roomWallFinishes, takeoffTotals, traceWallFaceMaterials, withUpgradePolicy, type BimElement, type ModelState, type RoomWallFace, type RoomWallFinishes, type Vec2 } from "../src";
import { withModelStatePacks } from "../src/packs";
import { executeSpaceDesignCommand } from "../src/spaces/space-commands";
import { modelWith, wall, box, L1 } from "./a13b-fixtures";

beforeAll(() => { installFirstPartyAddOns(); });

const TILE = "architecture.ceramic_tile";
const PAINT = "architecture.plaster_warm";
const BLOCK = "architecture.cmu_concrete";

const run = <T>(model: ModelState, fn: () => T): T => withModelStatePacks(model, () => withUpgradePolicy(() => true, fn));
const p = (x: number, y: number): Vec2 => ({ x, y });

/** Rooms traced from walls, then whatever else the test adds. */
function rooms(walls: readonly BimElement[], seeds: Readonly<Record<string, Vec2>>, extra: readonly BimElement[] = []): ModelState {
  let model = modelWith(walls);
  for (const [id, seed] of Object.entries(seeds)) {
    const made = run(model, () => executeSpaceDesignCommand(model, { type: "place_space_in_walls", spaceId: id, levelId: L1, seed, number: id, name: id }));
    if (!made.ok) throw new Error(made.error.message);
    model = made.model;
  }
  return edit(model, Object.fromEntries(extra.map((e) => [e.id, e])));
}
const edit = (model: ModelState, elements: Record<string, unknown>): ModelState => ({ ...model, elements: { ...model.elements, ...(elements as Record<string, BimElement>) } });
const change = (model: ModelState, id: string, values: Record<string, unknown>): ModelState => edit(model, { [id]: { ...model.elements[id], ...values } });

const opening = (id: string, hostId: string, offset: number, width: number, height: number, sillMm = 0, type = "door"): BimElement =>
  ({ id, kind: "opening", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, hostId, openingType: type, offset, width, height, values: { "opening.sill_mm": sillMm } }) as unknown as BimElement;
const ceiling = (id: string, outline: readonly Vec2[], heightMm: number, more: Record<string, unknown> = {}): BimElement =>
  ({ id, kind: "ceiling", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, levelId: L1, outline, heightMm, ...more }) as unknown as BimElement;

function read(model: ModelState, id: string): RoomWallFinishes {
  const { rooms: [room] } = run(model, () => roomWallFinishes(model, { spaceIds: [id] }));
  if (!room) throw new Error(`${id} was not read`);
  return room;
}
function face(model: ModelState, spaceId: string, wallId: string): RoomWallFace {
  const found = read(model, spaceId).faces.filter((f) => f.wallId === wallId);
  if (found.length !== 1 || !found[0]) throw new Error(`${wallId} has ${found.length} faces in ${spaceId}`);
  return found[0];
}

const BOX = box("w", 0, 0, 6000, 4000);
/** Two 2.8 m wide rooms with a wall between them, drawn south to north: west is on its left. */
const partition = (values: Record<string, unknown>, start = p(3000, 0), end = p(3000, 4000)) =>
  rooms([...BOX, wall("mid", start, end, { values })], { west: p(1000, 2000), east: p(5000, 2000) });
const TWO_FACED = { "material.exterior_id": TILE, "material.interior_id": PAINT };

describe("which face a room sees", () => {
  it("a shared partition shows tile to one room and paint to the other", () => {
    const model = partition({ ...TWO_FACED, "material.exterior_side": "left" });
    expect(face(model, "west", "mid")).toMatchObject({ side: "left", material: { materialId: TILE, source: "instance_face" }, lengthMm: 3800, heightMm: 3000, heightSource: "wall" });
    expect(face(model, "east", "mid")).toMatchObject({ side: "right", material: { materialId: PAINT, source: "instance_face" } });
    expect(face(model, "west", "mid").grossM2).toBeCloseTo(11.4, 9);
  });

  it("drawing the wall the other way round swaps its sides, not the rooms' finishes", () => {
    const model = partition({ ...TWO_FACED, "material.exterior_side": "right" }, p(3000, 4000), p(3000, 0));
    expect(face(model, "west", "mid")).toMatchObject({ side: "right", material: { materialId: TILE } });
    expect(face(model, "east", "mid")).toMatchObject({ side: "left", material: { materialId: PAINT } });
  });

  it("does not guess a side: two different faces with none stated are measured but not named", () => {
    const f = face(partition(TWO_FACED), "west", "mid");
    expect(f).toMatchObject({ material: null, materialProblem: "side_not_stated", candidates: [TILE, PAINT], netM2: f.grossM2 });
    expect(face(partition({ "material.exterior_id": TILE }), "west", "mid")).toMatchObject({ material: null, materialProblem: "side_not_stated", candidates: [TILE, "none"] });
    // Alike on both sides, the side makes no difference.
    expect(face(partition({ "material.id": BLOCK }), "west", "mid").material).toMatchObject({ materialId: BLOCK, source: "instance_material" });
  });

  it("says so when no material is assigned, or the one named does not exist", () => {
    expect(face(partition({}), "west", "mid")).toMatchObject({ material: null, materialProblem: "none_assigned" });
    const gone = partition({ "material.id": BLOCK, "material.exterior_id": "nowhere.tile", "material.exterior_side": "left" });
    expect(face(gone, "west", "mid")).toMatchObject({ material: null, materialProblem: "unknown_material", candidates: ["nowhere.tile"] });
    expect(face(gone, "east", "mid").material).toMatchObject({ materialId: BLOCK });
  });

  it("names the assignment each material came from, and finds the same material drawings use", () => {
    const type = (values: Record<string, unknown>) => ({ id: "t", kind: "element_type", version: 1, authoredRev: {}, forKind: "wall", name: "T", values });
    const cases: readonly [Record<string, unknown>, Record<string, unknown>, string][] = [
      [{ "material.exterior_id": TILE, "material.id": BLOCK }, { "material.exterior_id": PAINT }, "instance_face"],
      [{ "material.id": BLOCK }, { "material.exterior_id": PAINT }, "instance_material"],
      [{}, { "material.exterior_id": PAINT, "material.id": BLOCK }, "type_face"],
      [{}, { "material.id": BLOCK }, "type_material"],
      [{ "material.exterior_id": "nowhere.tile" }, { "material.id": BLOCK }, "type_material"],
    ];
    for (const [own, typed, source] of cases) {
      const model = edit(partition(own), { t: type(typed) });
      const typedWall = change(model, "mid", { typeId: "t" });
      const el = typedWall.elements.mid as BimElement;
      const [traced, drawn] = run(typedWall, () => [traceWallFaceMaterials(typedWall, el), resolveElementFaceMaterials(typedWall, el)] as const);
      expect(traced.exterior.source).toBe(source);
      expect([traced.exterior.material, traced.interior.material]).toEqual([drawn.exterior, drawn.interior]);
    }
  });
});

describe("a wall whose height steps", () => {
  const at = (atMm: number, topMm: number, baseMm = 0) => ({ atMm, baseMm, topMm });
  // The south wall shows the room 5,800 mm, from station 100 to 5,900. Half is 3 m high and half 2 m.
  const stepped = (bodyProfile: readonly unknown[], start = p(0, 0), end = p(6000, 0)) =>
    face(rooms([...BOX.filter((w) => w.id !== "w-s"), wall("w-s", start, end, { bodyProfile })], { r: p(2000, 2000) }), "r", "w-s");
  const HIGH_LOW = [at(0, 3000), at(3000, 3000), at(3000, 2000), at(6000, 2000)];
  const LOW_HIGH = [at(0, 2000), at(3000, 2000), at(3000, 3000), at(6000, 3000)];

  it("measures both sides of the step, not a ramp across it, whichever way the wall is drawn", () => {
    expect(stepped(HIGH_LOW).grossM2).toBeCloseTo(14.5, 6);
    expect(stepped(LOW_HIGH).grossM2).toBeCloseTo(14.5, 6);
    expect(stepped(HIGH_LOW, p(6000, 0), p(0, 0)).grossM2).toBeCloseTo(14.5, 6);
    expect(stepped(HIGH_LOW)).toMatchObject({ bottomMm: 0, topMm: 3000 });
  });

  it("reads a step in the base, and one where the room's own stretch begins or ends", () => {
    expect(stepped([at(0, 3000), at(3000, 3000), at(3000, 3000, 1000), at(6000, 3000, 1000)]).grossM2).toBeCloseTo(14.5, 6);
    // Only the 2 m side is in the room.
    expect(stepped([at(0, 3000), at(100, 3000), at(100, 2000), at(6000, 2000)]).grossM2).toBeCloseTo(11.6, 6);
    expect(stepped([at(0, 2000), at(5900, 2000), at(5900, 3000), at(6000, 3000)]).grossM2).toBeCloseTo(11.6, 6);
  });

  it("still follows a slope", () => {
    expect(stepped([at(0, 3000), at(6000, 2000)]).grossM2).toBeCloseTo(14.5, 6);
  });
});

describe("how much of it", () => {
  it("follows an L-shaped room, corner to corner along the finished faces", () => {
    const pts = [p(0, 0), p(6000, 0), p(6000, 2000), p(3000, 2000), p(3000, 5000), p(0, 5000)];
    const walls = pts.map((a, i) => wall(`l${i}`, a, pts[(i + 1) % 6] as Vec2, { values: { "material.id": PAINT } }));
    const room = read(rooms(walls, { r: p(1000, 1000) }), "r");
    expect(room.faces.map((f) => Math.round(f.lengthMm)).sort((a, b) => a - b)).toEqual([1800, 2800, 3000, 3000, 4800, 5800]);
    expect(room.byMaterial).toHaveLength(1);
    expect(room.byMaterial[0]?.netM2).toBeCloseTo(21.2 * 3, 9);
  });

  it("gives each room only its own stretch of a wall, and an opening across the division to both", () => {
    // The dividing wall's centre is at x 3000, its faces at 2900 and 3100. The window runs 2500 to 4000.
    const model = rooms([...BOX, wall("mid", p(3000, 0), p(3000, 4000))], { west: p(1000, 2000), east: p(5000, 2000) }, [opening("win", "w-s", 3250, 1500, 1200, 900, "window")]);
    const [west, east] = [face(model, "west", "w-s"), face(model, "east", "w-s")];
    expect([west.lengthMm, east.lengthMm]).toEqual([2800, 2800]);
    expect(west.openings).toEqual([{ elementId: "win", areaM2: expect.closeTo(0.4 * 1.2, 9) }]);
    expect(east.openings).toEqual([{ elementId: "win", areaM2: expect.closeTo(0.9 * 1.2, 9) }]);
  });

  it("takes overlapping openings off once", () => {
    const f = face(rooms(BOX, { r: p(1000, 1000) }, [opening("a", "w-s", 2000, 1000, 2000), opening("b", "w-s", 2600, 1000, 2000)]), "r", "w-s");
    expect(f.openings.map((o) => Math.round(o.areaM2 * 1e6) / 1e6)).toEqual([2, 2]);
    expect(f.openingsM2).toBeCloseTo(3.2, 9);
    expect(f.netM2).toBeCloseTo(17.4 - 3.2, 9);
  });

  it("stops at the room's stated ceiling height, and cuts a taller opening there too", () => {
    const model = change(rooms(BOX, { r: p(1000, 1000) }, [opening("d", "w-s", 2000, 1000, 2800)]), "r", { ceilingHeightMm: 2700 });
    const f = face(model, "r", "w-s");
    expect(f).toMatchObject({ heightMm: 2700, topMm: 2700, heightSource: "room_ceiling_height" });
    expect(f.openingsM2).toBeCloseTo(2.7, 9);
  });

  it("uses the drawn ceiling before the room's number, and the wall's own top when it is lower", () => {
    const over = ceiling("c", [p(0, 0), p(6000, 0), p(6000, 4000), p(0, 4000)], 2400);
    const model = change(rooms(BOX, { r: p(1000, 1000) }, [over]), "r", { ceilingHeightMm: 2700 });
    expect(run(model, () => ceilingsAt(model.elements, L1, p(1000, 1000)))).toHaveLength(1);
    expect(face(model, "r", "w-s")).toMatchObject({ heightMm: 2400, heightSource: "ceiling_element", ceilingId: "c" });
    expect(face(change(model, "w-s", { height: 1100 }), "r", "w-s")).toMatchObject({ heightMm: 1100, heightSource: "wall" });
  });

  it("with no ceiling uses the wall's height, never the next storey's 4,000 mm", () => {
    expect(face(rooms(BOX, { r: p(1000, 1000) }), "r", "w-s")).toMatchObject({ heightMm: 3000, topMm: 3000, heightSource: "wall" });
  });

  it("runs past a cloud and an open-to-structure area up to the wall's top", () => {
    const all = [p(0, 0), p(6000, 0), p(6000, 4000), p(0, 4000)];
    for (const form of ["cloud", "open_to_structure"]) {
      expect(face(rooms(BOX, { r: p(1000, 1000) }, [ceiling("c", all, 2400, { form })]), "r", "w-s")).toMatchObject({ heightMm: 3000, heightSource: "wall" });
    }
  });

  it("does not measure under a sloped ceiling or one that covers part of the edge", () => {
    const part = rooms(BOX, { r: p(1000, 1000) }, [ceiling("c", [p(0, 0), p(3000, 0), p(3000, 4000), p(0, 4000)], 2400)]);
    const room = read(part, "r");
    expect(room.notMeasured.map((n) => [n.elementId, n.reason]).sort()).toEqual([["w-n", "ceiling_varies"], ["w-s", "ceiling_varies"]]);
    expect(room.faces.map((f) => [f.wallId, f.heightMm]).sort()).toEqual([["w-e", 3000], ["w-w", 2400]]);
    const sloped = rooms(BOX, { r: p(1000, 1000) }, [ceiling("c", [p(0, 0), p(6000, 0), p(6000, 4000), p(0, 4000)], 2400, { slope: { directionDeg: 0, pitch: 0.1 }, form: "sloped" })]);
    expect(read(sloped, "r")).toMatchObject({ faces: [], notMeasured: Array(4).fill({ reason: "sloped_ceiling" }) });
  });

  it("starts at the room's floor, and measures a sloping wall top exactly", () => {
    const model = change(rooms(BOX, { r: p(1000, 1000) }), "w-s", { bodyProfile: [{ atMm: 0, baseMm: -500, topMm: 3000 }, { atMm: 6000, baseMm: -500, topMm: 2400 }] });
    const f = face(model, "r", "w-s");
    // The face runs from 100 to 5,900 mm along the wall: 2,990 mm high at one end, 2,410 at the other.
    expect(f).toMatchObject({ bottomMm: 0, topMm: 2990, heightSource: "wall" });
    expect(f.grossM2).toBeCloseTo((5.8 * (2.99 + 2.41)) / 2, 9);
  });
});

describe("what it leaves out, and says so", () => {
  it("gives a separation line no finish", () => {
    const line = { id: "sep", kind: "space_separator", version: 1, authoredRev: {}, levelId: L1, start: p(3000, 100), end: p(3000, 3900), partition: { level: "Level 1", zone: "A", discipline: "architecture" } } as unknown as BimElement;
    const room = read(rooms([...BOX, line], { west: p(1000, 2000) }), "west");
    expect(room.virtualMm).toBeCloseTo(3800, 6);
    expect(room.faces.map((f) => f.wallId).sort()).toEqual(["w-n", "w-s", "w-w"]);
    expect(room.notMeasured).toEqual([]);
  });

  it("gives no net area where an opening can't be placed", () => {
    const f = face(rooms(BOX, { r: p(1000, 1000) }, [opening("odd", "w-s", 2000, Number.NaN, 2000)]), "r", "w-s");
    expect(f).toMatchObject({ netM2: null, openingsM2: null, unplacedOpenings: ["odd"] });
    expect(f.grossM2).toBeCloseTo(17.4, 9);
  });

  it("gives a wall's bare end no finish when its two faces differ", () => {
    // A thick wall meeting a thin one in line leaves a step the room can see.
    const walls = [wall("s1", p(0, 0), p(3000, 0), { values: { ...TWO_FACED, "material.exterior_side": "left" }, thickness: 400 }), wall("s2", p(3000, 0), p(6000, 0)), ...BOX.slice(1)];
    const ends = read(rooms(walls, { r: p(1000, 1000) }), "r").faces.filter((f) => f.side === "end");
    expect(ends).toMatchObject([{ wallId: "s1", lengthMm: 100, heightMm: 3000, material: null, materialProblem: "wall_end", candidates: [TILE, PAINT] }]);
  });

  it("lists a wall that is gone, a room with no wall edges, one whose walls are open, and one that doesn't exist", () => {
    const model = rooms(BOX, { r: p(1000, 1000) });
    const { "w-s": _gone, ...rest } = model.elements;
    expect(read({ ...model, elements: rest }, "r").notMeasured).toEqual([{ elementId: "w-s", lengthMm: 5800, reason: "missing_element" }]);
    const space = model.elements.r as Extract<BimElement, { kind: "space" }>;
    const more = edit(model, { drawn: { ...space, id: "drawn", bounds: { kind: "none" } }, open: { ...space, id: "open", bounds: { ...space.bounds, open: true } }, sketch: { id: "sketch", kind: "room", version: 1, authoredRev: {}, number: "9", name: "Sketch", outline: [p(0, 0), p(1, 0), p(1, 1)] } });
    expect(run(more, () => roomWallFinishes(more).notRead.map((n) => n.spaceId))).toEqual(["drawn", "open", "sketch"]);
    expect(run(more, () => roomWallFinishes(more, { spaceIds: ["drawn", "nope", "open"] }).notRead)).toEqual([
      { spaceId: "drawn", reason: "no_wall_edges" }, { spaceId: "nope", reason: "not_found" }, { spaceId: "open", reason: "walls_open" },
    ]);
  });

  it("changes neither the model nor the takeoff", () => {
    const model = partition({ ...TWO_FACED, "material.exterior_side": "left" });
    const [before, totals] = [JSON.stringify(model), run(model, () => takeoffTotals(model.elements))];
    run(model, () => roomWallFinishes(model));
    expect(JSON.stringify(model)).toBe(before);
    expect(run(model, () => takeoffTotals(model.elements))).toEqual(totals);
  });
});
