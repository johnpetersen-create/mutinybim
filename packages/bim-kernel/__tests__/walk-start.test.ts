/** @jest-environment node */
import { containsPoint, roomiestPoint, walkMapAt, walkStart, type BimElement, type Vec2 } from "../src";

const rect = (x: number, y: number, w: number, h: number): Vec2[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
/** An L whose centroid falls outside it. */
const thinL: Vec2[] = [{ x: 0, y: 0 }, { x: 20000, y: 0 }, { x: 20000, y: 2000 }, { x: 2000, y: 2000 }, { x: 2000, y: 20000 }, { x: 0, y: 20000 }];

const model = (...items: object[]) => Object.fromEntries(items.map((e) => [(e as { id: string }).id, e])) as unknown as Record<string, BimElement>;
const level = (id: string, elevationMm: number) => ({ id, kind: "level", name: id.toUpperCase(), elevationMm });
const space = (id: string, levelId: string, outline: Vec2[]) => ({ id, kind: "space", number: "", name: id, levelId, bounds: { kind: "outline", outline } });
const slab = (id: string, outline: Vec2[]) => ({ id, kind: "slab", outline, thickness: 100, partition: { level: "L1" } });
const levels = [level("b1", -3000), level("l1", 0), level("l2", 4000)];

describe("where a walk starts", () => {
  it("is the ground floor's largest room when nothing in particular is in view", () => {
    const start = walkStart(model(...levels, space("closet", "l1", rect(0, 0, 1000, 1000)), space("hall", "l1", rect(2000, 0, 12000, 8000)), space("attic", "l2", rect(0, 0, 40000, 40000)), space("cellar", "b1", rect(0, 0, 40000, 40000))));
    expect(start).toMatchObject({ elementId: "hall", floorMm: 0 });
    expect(start?.at.x).toBeCloseTo(8000, -3);
    expect(start?.at.y).toBeCloseTo(4000, -2);
  });

  it("is the room being looked at, the inner one where two overlap", () => {
    const m = model(...levels, space("zone", "l1", rect(0, 0, 20000, 20000)), space("office", "l1", rect(1000, 1000, 3000, 3000)));
    expect(walkStart(m, { near: { x: 2000, y: 2000 } })?.elementId).toBe("office");
    expect(walkStart(m, { near: { x: 15000, y: 15000 } })?.elementId).toBe("zone");
    expect(walkStart(m, { near: { x: 90000, y: 0 } })?.elementId).toBe("zone");
  });

  it("stands clear of the walls of a bent room and looks down its length", () => {
    const start = walkStart(model(...levels, space("corridor", "l1", thinL)));
    expect(start).not.toBeNull();
    if (!start) return;
    expect(containsPoint(thinL, start.at)).toBe(true);
    const at = roomiestPoint(thinL);
    expect(at).toEqual(start.at);
    // Each leg is 2000 mm wide, so this is close to its middle.
    expect(Math.min(start.at.x, start.at.y)).toBeGreaterThan(800);
    expect(Math.hypot(start.toward.x - start.at.x, start.toward.y - start.at.y)).toBeGreaterThan(9000);
  });

  it("faces down the corridor from each starting spot, even across a T junction", () => {
    const hall = [
      { x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 2000 }, { x: 7000, y: 2000 },
      { x: 7000, y: 14000 }, { x: 5000, y: 14000 }, { x: 5000, y: 2000 }, { x: 0, y: 2000 },
    ];
    const m = model(...levels, space("hall", "l1", hall));
    for (let place = 0; place < 16; place++) {
      const start = walkStart(m, { place });
      if (!start) throw new Error("no start");
      const { at, toward } = start;
      const dx = toward.x - at.x, dy = toward.y - at.y;
      // Even the middle of either run has at least six metres of clear corridor.
      expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(6000 - 1e-6);
      for (let i = 1; i < 20; i++) {
        expect(containsPoint(hall, { x: at.x + dx * i / 20, y: at.y + dy * i / 20 })).toBe(true);
      }
    }
  });

  it("allows a smaller body to face past a corner and stays finite in a narrow room", () => {
    const bend = [
      { x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 4000 },
      { x: 2200, y: 4000 }, { x: 2200, y: 24000 }, { x: 0, y: 24000 },
    ];
    const m = model(...levels, space("bend", "l1", bend));
    expect(walkStart(m)?.toward.x).toBeCloseTo(12000);
    expect(walkStart(m, { radiusMm: 50 })?.toward.y).toBeGreaterThan(12000);
    const narrow = model(...levels, space("narrow", "l1", rect(0, 0, 10000, 400)));
    expect(walkStart(narrow)?.toward.x).toBeCloseTo(10000);
  });

  it("prefers a room with a floor drawn under it, and takes any room when none has one", () => {
    const yard = space("yard", "l1", rect(50000, 0, 40000, 40000));
    const hall = space("hall", "l1", rect(0, 0, 9000, 6000));
    expect(walkStart(model(...levels, yard, hall, slab("floor", rect(0, 0, 9000, 6000))))?.elementId).toBe("hall");
    expect(walkStart(model(...levels, yard, hall))?.elementId).toBe("yard");
    // A wing the open view hides has no floor to stand on.
    const wing = model(...levels, yard, hall, slab("yard-floor", rect(50000, 0, 40000, 40000)), slab("floor", rect(0, 0, 9000, 6000)));
    expect(walkStart(wing)?.elementId).toBe("yard");
    expect(walkStart(wing, { shown: (id) => id !== "yard-floor" })?.elementId).toBe("hall");
  });

  it("spreads people who start together, all inside the room and clear of its walls", () => {
    const m = model(...levels, space("corridor", "l1", thinL));
    const spots = Array.from({ length: 8 }, (_, place) => walkStart(m, { place })?.at);
    spots.forEach((p, i) => {
      if (!p) throw new Error("no start");
      expect(containsPoint(thinL, p)).toBe(true);
      expect(Math.min(p.x, 2000 - p.x)).toBeGreaterThanOrEqual(400);
      for (const q of spots.slice(i + 1)) if (q) expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(800);
    });
    // A closet has room for one: nobody is put outside it.
    const closet = rect(0, 0, 900, 900);
    expect(walkStart(model(...levels, space("closet", "l1", closet)), { place: 7 })?.at).toEqual(walkStart(model(...levels, space("closet", "l1", closet)))?.at);
  });

  it("is the floor being looked at when no room stands on it", () => {
    const hall = space("hall", "l1", rect(0, 0, 9000, 6000));
    const m = model(...levels, hall, slab("floor", rect(-1000, -1000, 20000, 8000)), slab("warehouse", rect(60000, 0, 20000, 15000)));
    expect(walkStart(m, { near: { x: 62000, y: 2000 } })).toMatchObject({ elementId: "warehouse", at: { x: 70000 } });
    // Beside the hall, on the floor it stands on: the hall, not a spot that may be inside a wall.
    expect(walkStart(m, { near: { x: 15000, y: 3000 } })?.elementId).toBe("hall");
  });

  it("stays inside the open view's crop", () => {
    const m = model(...levels, space("hall", "l1", rect(0, 0, 40000, 6000)), space("office", "l1", rect(50000, 0, 4000, 4000)), slab("floor", rect(-1000, -1000, 60000, 9000)));
    expect(walkStart(m, { drawnAt: ({ x }) => x > 45000 })?.elementId).toBe("office");
    expect(walkStart(m, { drawnAt: () => false })).toBeNull();
    // The crop keeps one end of the hall: everyone starts in that end, wherever they looked.
    for (const near of [{ x: 3000, y: 2000 }, { x: 30000, y: 2000 }, undefined]) {
      for (let place = 0; place < 8; place++) {
        const start = walkStart(m, { ...(near ? { near } : {}), place, drawnAt: ({ x }) => x < 5000 });
        expect(start?.elementId).toBe("hall");
        expect(start?.at.x).toBeLessThan(5000);
      }
    }
  });

  it("starts on the level a cropped view shows", () => {
    const m = model(...levels, space("hall", "l1", rect(0, 0, 9000, 6000)), space("attic", "l2", rect(0, 0, 9000, 6000)), space("cellar", "b1", rect(0, 0, 9000, 6000)));
    expect(walkStart(m, { drawnAt: (_at, z) => z >= 4000 })).toMatchObject({ elementId: "attic", floorMm: 4000 });
    expect(walkStart(m, { drawnAt: (_at, z) => z < 0 })).toMatchObject({ elementId: "cellar", floorMm: -3000 });
    expect(walkStart(m, { drawnAt: () => true })?.elementId).toBe("hall");
  });

  it("falls back to the floors, and to nothing in an empty model", () => {
    expect(walkStart(model(...levels, slab("pad", rect(0, 0, 9000, 6000))))).toMatchObject({ elementId: "pad" });
    expect(walkStart(model(...levels))).toBeNull();
    expect(walkStart(model())).toBeNull();
  });
});

describe("the map under a walker", () => {
  it("fits the entire storey, switches at the landing, and refreshes after an edit", () => {
    const ground = rect(-6000, 2000, 12000, 9000);
    const elements = model(...levels, slab("base", ground), space("hall", "l1", thinL), space("loft", "l2", rect(0, 0, 3000, 4000)));
    const plan = walkMapAt(elements, 0);
    expect(plan).toMatchObject({ name: "L1", floors: [ground], rooms: [thinL], bounds: { minX: -6000, maxX: 20000, minY: 0, maxY: 20000 } });
    expect(walkMapAt(elements, 3500)).toBe(plan);
    expect(walkMapAt(elements, 3999)).toMatchObject({ name: "L2", elevationMm: 4000, floors: [] });
    const updated = model(...levels, slab("base", ground));
    expect(walkMapAt(updated, 0)?.bounds.maxX).toBe(6000);
    expect(walkMapAt(model(...levels), 0)).toBeNull();
  });

  it("keeps an empty landing distinct from the storeys above and below it", () => {
    const elements = model(...levels, space("below", "b1", thinL), space("loft", "l2", rect(0, 0, 3000, 4000)));
    expect(walkMapAt(elements, -3000)?.name).toBe("B1");
    expect(walkMapAt(elements, -101)?.name).toBe("B1");
    expect(walkMapAt(elements, -100)).toBeNull();
    expect(walkMapAt(elements, 0)).toBeNull();
    expect(walkMapAt(elements, 3899)).toBeNull();
    expect(walkMapAt(elements, 3900)?.name).toBe("L2");
  });

  it("never borrows the first map from above the walker", () => {
    const elements = model(...levels, space("loft", "l2", thinL));
    expect(walkMapAt(elements, 4000)?.name).toBe("L2");
    expect(walkMapAt(elements, 0)).toBeNull();
    expect(walkMapAt(elements, -8000)).toBeNull();
  });

  it("leaves doorways open even on a diagonal wall and keeps windows solid", () => {
    const wall = { kind: "wall", id: "w", start: { x: 0, y: 0 }, end: { x: 3000, y: 4000 } };
    const door = { kind: "opening", id: "d", openingType: "door", hostId: "w", offset: 2500, width: 1000 };
    const window = { ...door, openingType: "window", id: "window", offset: 1000 };
    expect(walkMapAt(model(wall, door, window), 0)?.walls).toEqual([
      [wall.start, { x: 1200, y: 1600 }], [{ x: 1800, y: 2400 }, wall.end],
    ]);
  });
});
