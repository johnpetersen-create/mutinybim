/** @jest-environment node */
import { findPathsOfTravel, measureRouteOfTravel, type PlanObstacle, type PathOfTravelThroat, type Vec2 } from "../src/index";

/**
 * A route the caller gives, checked with the search's own exact geometry: a 2 m wide corridor (y 0 to 2000)
 * between two long walls, a cabinet against the north wall, and a doorway throat at the east end.
 */
const box = (id: string, x0: number, y0: number, x1: number, y1: number, grade: PlanObstacle["grade"] = "exact"): PlanObstacle =>
  ({ id, grade, outline: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] });
const SOUTH = box("south", -1000, -200, 13000, 0);
const NORTH = box("north", -1000, 2000, 13000, 2200);
const CAB = box("CAB-3", 5000, 1400, 6200, 2000);
const WIDTH = 914;
const p = (x: number, y: number): Vec2 => ({ x, y });

describe("measureRouteOfTravel", () => {
  it("calls a route clear when every leg keeps half the width, with its length and narrowest width", () => {
    const m = measureRouteOfTravel({ obstacles: [SOUTH, NORTH, CAB], route: [p(0, 700), p(12000, 700)], widthMm: WIDTH });
    expect(m.status).toBe("clear");
    expect(m.blockedBy).toEqual([]);
    expect(m.lengthMm).toBeCloseTo(12000, 6);
    expect(m.minClearanceMm).toBeCloseTo(700, 6);
    // Beside the cabinet: 1400 mm between the south wall and CAB-3.
    expect(m.narrowest).toMatchObject({ widthMm: 1400, between: ["CAB-3", "south"] });
  });

  it("names what a leg comes too close to, and what it passes through, by leg", () => {
    const m = measureRouteOfTravel({ obstacles: [SOUTH, NORTH, CAB], route: [p(0, 1000), p(4000, 1000), p(5600, 1700), p(7000, 1000)], widthMm: WIDTH });
    expect(m.status).toBe("blocked");
    // Leg 0 runs 1000 mm from both walls and 1000 mm short of the cabinet's corner: clear.
    expect(m.blockedBy.filter((b) => b.leg === 0)).toEqual([]);
    expect(m.blockedBy.find((b) => b.leg === 1)).toEqual({ leg: 1, id: "CAB-3", distanceMm: 0, grade: "exact" });
    expect(m.blockedBy.filter((b) => b.leg === 1).map((b) => b.id)).toContain("north");
    expect(m.blockedBy.find((b) => b.leg === 2)).toMatchObject({ id: "CAB-3", distanceMm: 0 });
  });

  it("does not call a route blocked when only an outline read larger than its body is in the way", () => {
    const hull = box("sloped", 5000, 1000, 6000, 2000, "outer");
    const m = measureRouteOfTravel({ obstacles: [SOUTH, NORTH, hull], route: [p(0, 700), p(12000, 700)], widthMm: WIDTH });
    expect(m.status).toBe("not_checked");
    expect(m.blockedBy).toEqual([{ leg: 0, id: "sloped", distanceMm: 300, grade: "outer" }]);
  });

  it("holds a leg inside a doorway to the doorway's own width, and reports the door passed", () => {
    // An end wall at x 12000 to 12200 with an 850 mm gap, y 300 to 1150.
    const endS = box("end-s", 12000, 0, 12200, 300), endN = box("end-n", 12000, 1150, 12200, 2000);
    const door: PathOfTravelThroat = { id: "D1", outline: [p(11500, 300), p(12700, 300), p(12700, 1150), p(11500, 1150)], widthMm: 813 };
    const route = [p(0, 725), p(13000, 725)];
    const narrow = measureRouteOfTravel({ obstacles: [SOUTH, NORTH, endS, endN], route, widthMm: WIDTH });
    expect(narrow.status).toBe("blocked");
    expect(narrow.blockedBy.map((b) => b.id).sort()).toEqual(["end-n", "end-s"]);
    const through = measureRouteOfTravel({ obstacles: [SOUTH, NORTH, endS, endN], route, widthMm: WIDTH, throats: [door] });
    expect(through).toMatchObject({ status: "clear", through: ["D1"] });
  });

  it("never reports the thickness of solid material as a clear aisle", () => {
    const solid = box("SOLID", 0, -2000, 4000, 2000);
    const m = measureRouteOfTravel({ obstacles: [solid], route: [p(-1500, 0), p(5500, 0)], widthMm: WIDTH });
    expect(m.status).toBe("blocked");
    expect(m.narrowest).toBeNull();
  });

  it("uses the whole leg to measure and order blockers, even when nearest inside a narrower throat", () => {
    const door: PathOfTravelThroat = { id: "D1", outline: [p(1000, -500), p(1600, -500), p(1600, 500), p(1000, 500)], widthMm: 400 };
    const obstacles = [box("corner", 1210, 200, 1250, 400), box("post", 200, 270, 250, 400)];
    const m = measureRouteOfTravel({ obstacles, route: [p(0, 0), p(2400, 0)], widthMm: 800, throats: [door] });
    expect(m.minClearanceMm).toBe(200);
    expect(m.blockedBy.map((hit) => [hit.id, hit.distanceMm])).toEqual([["corner", 200], ["post", 270]]);
  });

  it("counts a throat once across adjoining legs, twice after leaving and returning", () => {
    const door: PathOfTravelThroat = { id: "D1", outline: [p(900, 0), p(1100, 0), p(1100, 2000), p(900, 2000)], widthMm: 813 };
    const route = [p(0, 700), p(1000, 700), p(2000, 700), p(2000, 800), p(0, 800)];
    const measured = measureRouteOfTravel({ obstacles: [SOUTH, NORTH], route, widthMm: WIDTH, throats: [door] });
    expect(measured.through).toEqual(["D1", "D1"]);
  });

  it("gives a route the search found the same length, the same doors and the same narrowest reading", () => {
    const obstacles = [SOUTH, NORTH, CAB];
    const found = findPathsOfTravel({ obstacles, origins: [{ id: "west", at: p(500, 1000) }], targets: [{ id: "east", at: p(11500, 1000) }], widthMm: WIDTH }).routes[0];
    if (found?.status !== "reached") throw new Error(`expected a route, got ${JSON.stringify(found)}`);
    const m = measureRouteOfTravel({ obstacles, route: found.route, widthMm: WIDTH });
    expect(m.status).toBe("clear");
    expect(m.lengthMm).toBe(found.lengthMm);
    expect(m.minClearanceMm).toBe(found.minClearanceMm);
    expect(m.through).toEqual(found.through);
    expect(m.narrowest).toEqual(found.narrowest);
  });

  it("keeps broad diagonals and obstacles in the exact check, and bounds width sampling", () => {
    const broad = box("large", 500_000, 500_000, 1_000_000, 1_000_000);
    const obstacles = [broad, box("small", 25, 25, 35, 35)];
    const route = [p(0, 0), p(650_000, 650_000), p(650_000, 651_000)];
    expect(measureRouteOfTravel({ obstacles, route, widthMm: WIDTH, sampleMm: 10000 }).blockedBy.map((b) => [b.leg, b.id]))
      .toEqual([[0, "large"], [0, "small"], [1, "large"]]);
    expect(() => measureRouteOfTravel({ obstacles, route, widthMm: WIDTH, sampleMm: 0.01 })).toThrow("too many width readings");
  });

  it("refuses a route of fewer than two points, a point that is not a position, and a width of zero", () => {
    expect(() => measureRouteOfTravel({ obstacles: [], route: [p(0, 0)], widthMm: WIDTH })).toThrow("at least two points");
    expect(() => measureRouteOfTravel({ obstacles: [], route: [p(0, 0), p(Number.NaN, 0)], widthMm: WIDTH })).toThrow("finite");
    expect(() => measureRouteOfTravel({ obstacles: [], route: [p(0, 0), p(1, 0)], widthMm: 0 })).toThrow("width above zero");
  });
});
