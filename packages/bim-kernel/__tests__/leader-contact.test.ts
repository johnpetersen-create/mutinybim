/** @jest-environment node */
import { routeLeader, RouteObstacles } from "../src/annotation/leader-routing";
import { intersect } from "../src/drawing/annotation-geometry";

const point = (x: number, y = 2) => ({ x, y });
const tip = point(40);
const note = {
  itemId: "note", origin: point(0, 0), rotation: 0,
  layout: { width: 10, height: 4, contentHeight: 4, lines: [], overflow: false },
};

it.each([
  ["other", 25, 40], ["other", 40, 25], ["note", 11, 25], ["note", 25, 11],
] as const)("never accepts a coincident leader as a shared point (%s, %i to %i)", (owner, from, to) => {
  const obstacles = new RouteObstacles();
  const seg = { a: point(from), b: point(to) };
  obstacles.addSegment({ kind: "leader", owner, seg });
  const route = routeLeader(note, tip, obstacles);
  expect(route.path.at(-1)).toEqual(tip);
  const overlaps = route.path.slice(1).some((b, i) => {
    const a = route.path[i];
    return a && intersect({ a, b }, seg)?.kind === "overlap";
  });
  if (overlaps) {
    expect(route.status).toBe("unresolved");
    expect(route.issues).toContainEqual(expect.objectContaining({ kind: "crosses_leader", with: owner }));
  } else expect(route.bends).toBeGreaterThan(0);
});

it("keeps a straight route when only the tip is shared", () => {
  const obstacles = new RouteObstacles();
  obstacles.addSegment({ kind: "leader", owner: "other", seg: { a: point(40, 10), b: tip } });
  expect(routeLeader(note, tip, obstacles)).toMatchObject({ status: "valid", bends: 0, issues: [] });
});
