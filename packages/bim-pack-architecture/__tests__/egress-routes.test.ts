// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { findImpactedSheets, segmentOutlineDistance, withUpgradePolicy, type Command, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { EGRESS_ROUTE_SHEET_ID, egressRoutes, egressRouteSheetSpec, parseEgressRoutes, type EgressReport, type EgressRouteOptions } from "../src";

beforeAll(() => installFirstPartyAddOns());

const cmd = (c: object): Command => c as Command;
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const wall = (id: string, levelId: string, a: Vec2, b: Vec2) => cmd({ type: "create_element", kind: "wall", elementId: id, levelId, placement: { kind: "line", start: a, end: b }, size: { thicknessMm: 200, heightMm: 2800 } });
const door = (id: string, levelId: string, wallId: string, offsetMm: number) => cmd({ type: "add_architecture", levelId, walls: [], rooms: [], casework: [], openings: [{ openingId: id, wallId, kind: "door", offsetMm, widthMm: 900, heightMm: 2100, mark: id.toUpperCase() }] });
const shell = (l: string): Command[] => [
  wall(`${l}-s`, l, { x: 0, y: 0 }, { x: 12_000, y: 0 }), wall(`${l}-e`, l, { x: 12_000, y: 0 }, { x: 12_000, y: 6000 }),
  wall(`${l}-n`, l, { x: 12_000, y: 6000 }, { x: 0, y: 6000 }), wall(`${l}-w`, l, { x: 0, y: 6000 }, { x: 0, y: 0 }),
];
const RISE = 3000;
/** Two floors 3 m apart. The office upstairs is west of a wall with door D1. The stair climbs west over 4,760 mm, and D9 leads out downstairs. */
function model(...more: Command[]): ModelState {
  const m = withUpgradePolicy(() => true, () => {
    const t = twoLevels("egress");
    for (const c of [
      cmd({ type: "create_level", levelId: "G", name: "Ground", elevationMm: 20_000 }), cmd({ type: "create_level", levelId: "U", name: "Upper", elevationMm: 20_000 + RISE }),
      ...shell("G"), ...shell("U"),
      cmd({ type: "create_element", kind: "slab", elementId: "floor", levelId: "U", size: { thicknessMm: 200 }, placement: { kind: "area", outline: rect(0, 0, 12_000, 6000), holes: [rect(5240, 500, 10_000, 1500)] } }),
      wall("U-mid", "U", { x: 4000, y: 0 }, { x: 4000, y: 6000 }), door("d1", "U", "U-mid", 2550), door("d9", "G", "G-e", 2550),
      cmd({ type: "create_space", spaces: [{ spaceId: "office", number: "201", name: "Office", levelId: "U", outline: rect(100, 100, 3900, 5900) }] }),
      cmd({ type: "create_element", kind: "architecture.stair", elementId: "st1", levelId: "G", placement: { kind: "line", start: { x: 10_000, y: 1000 }, end: { x: 5240, y: 1000 } }, size: { widthMm: 1000 }, values: { "architecture.top_level": "U", "architecture.risers": 18, mark: "ST-1" } }),
      ...more,
    ]) t.ok(c);
    return t.head;
  });
  return m;
}
const cabinet = (id: string, levelId: string, x: number, y: number, w: number, d: number): Command => cmd({ type: "create_element", kind: "component", elementId: id, levelId, placement: { kind: "point", position: { x: x + w / 2, y: y + d / 2 } }, size: { widthMm: w, depthMm: d, heightMm: 900 }, label: id, category: "equipment" });
const WIDTHS = { widthMm: 915, doorWidthMm: 813 };
const OFFICE = { name: "Office", stops: ["201", "D1", "ST-1", "D9"] };
const read = (m: ModelState, more: Partial<EgressRouteOptions> = {}): EgressReport => {
  const r = egressRoutes(m, { routes: [OFFICE], ...WIDTHS, ...more });
  if ("refused" in r) throw new Error(r.refused);
  return r;
};

describe("egressRoutes", () => {
  it("walks a named route down a stair to the last door, and measures it", () => {
    const { routes: [route] } = read(model());
    expect(route).toMatchObject({ name: "Office", status: "continuous", overLongest: null });
    expect(route?.legs.map((l) => [l.kind, l.from, l.to, l.status])).toEqual([["walk", "201 Office", "D1", "continuous"], ["walk", "D1", "ST-1", "continuous"], ["stair", "Upper", "Ground", "continuous"], ["walk", "ST-1", "D9", "continuous"]]);
    // 17 treads of 280 mm and 3,000 mm of rise, and a step of half the width and 10 mm off each end.
    const stair = route?.legs[2];
    expect(stair?.lengthMm).toBeCloseTo(Math.hypot(17 * 280, RISE) + 2 * (915 / 2 + 10), 0);
    expect(stair?.narrowestMm).toBe(1000);
    // From (10,467.5, 1,000) to the middle of D9 at (12,000, 2,550) is 2,179.7 mm in a straight line, and a little more past its jamb.
    const last = route?.legs[3]?.lengthMm ?? 0;
    expect(last).toBeGreaterThanOrEqual(Math.hypot(12_000 - 10_467.5, 1550) - 1);
    expect(last).toBeLessThan(2179.7 * 1.05);
    expect(route?.lengthMm).toBeCloseTo((route?.legs ?? []).reduce((sum, l) => sum + (l.lengthMm ?? 0), 0), 6);
  });

  it("walks round a hole in the floor", () => {
    const straight = { name: "Across", stops: ["d1", "far"] };
    const far = cmd({ type: "create_space", spaces: [{ spaceId: "far", number: "F", name: "", levelId: "U", outline: rect(10_800, 500, 11_800, 1500) }] });
    const leg = read(model(far), { routes: [straight] }).routes[0]?.legs[0];
    expect(leg?.status).toBe("continuous");
    for (const p of leg?.points ?? []) expect(p.x > 5240 - 457 && p.x < 10_457 && p.y > 43 && p.y < 1957).toBe(false);
  });

  it("keeps the part of an opening that no other floor holds up", () => {
    const straight = { name: "Across", stops: ["d1", "far"] };
    const far = cmd({ type: "create_space", spaces: [{ spaceId: "far", number: "F", name: "", levelId: "U", outline: rect(10_800, 500, 11_800, 1500) }] });
    const patch = (id: string, outline: ReturnType<typeof rect>) => cmd({ type: "create_element", kind: "slab", elementId: id, levelId: "U", size: { thicknessMm: 200 }, placement: { kind: "area", outline, holes: [] } });
    const inside = (leg: { readonly points?: readonly { readonly x: number; readonly y: number }[] } | undefined, from = 5240) => (leg?.points ?? []).some((p, i, all) => {
      const q = all[i - 1] ?? p;
      return [0, 0.25, 0.5, 0.75, 1].some((t) => { const x = q.x + (p.x - q.x) * t, y = q.y + (p.y - q.y) * t; return x > from && x < 10_000 && y > 500 && y < 1500; });
    });
    // A 200 x 200 mm slab over the middle covers the opening's centre, and nothing near x = 9,500.
    const partial = read(model(far, patch("patch", rect(7520, 900, 7720, 1100))), { routes: [straight] }).routes[0]?.legs[0];
    expect(partial?.status).toBe("continuous");
    expect(inside(partial, 9000)).toBe(false);
    // A floor over all of it closes the opening, so the route may cross.
    const whole = read(model(far, patch("whole", rect(5240, 500, 10_000, 1500))), { routes: [straight] }).routes[0]?.legs[0];
    expect(whole?.status).toBe("continuous");
    expect(inside(whole)).toBe(true);
  });

  it("keeps the full route width clear of a void above a recessed slab", () => {
    const opening = rect(5240, 500, 10_000, 1500);
    const m = model(
      cmd({ type: "create_space", spaces: [{ spaceId: "far", number: "F", name: "", levelId: "U", outline: rect(10_800, 500, 11_800, 1500) }] }),
      cmd({ type: "create_element", kind: "slab", elementId: "sunken", levelId: "U", size: { thicknessMm: 200 }, placement: { kind: "area", outline: opening, holes: [] } }),
      cmd({ type: "set_element_placement", elementId: "sunken", placement: { kind: "area", levelId: "U", outline: opening, holes: [], offsetMm: -1200, vertical: "bottom" } }),
    );
    const leg = read(m, { routes: [{ name: "Across", stops: ["d1", "far"] }] }).routes[0]?.legs[0];
    expect(leg?.status).toBe("continuous");
    const points = leg?.points ?? [];
    expect(points.length).toBeGreaterThan(1);
    for (const [i, p] of points.entries()) {
      const previous = points[i - 1];
      if (previous) expect(segmentOutlineDistance(previous, p, opening)).toBeGreaterThanOrEqual(WIDTHS.widthMm / 2 - 1e-6);
    }
  });

  it("keeps the required width around exposed floor openings and walks across the supported portions", () => {
    const straight = { name: "Across", stops: ["d1", "far"] };
    const far = cmd({ type: "create_space", spaces: [{ spaceId: "far", number: "F", name: "", levelId: "U", outline: rect(10_800, 500, 11_800, 1500) }] });
    const voidRing = rect(5240, 500, 10_000, 1500);
    const patch = (outline: Vec2[], id = "patch", offsetMm = 0, holes: Vec2[][] = []) => cmd({
      type: "create_element", kind: "slab", elementId: id, levelId: "U", size: { thicknessMm: 200 }, baseOffsetMm: offsetMm, placement: { kind: "area", outline, holes },
    });
    const path = (...cover: Command[]) => {
      const leg = read(model(far, ...cover), { routes: [straight] }).routes[0]?.legs[0];
      expect(leg?.status).toBe("continuous");
      const points = leg?.points ?? [];
      expect(points.length).toBeGreaterThan(1);
      return points;
    };
    const clearance = (points: readonly Vec2[], ring: Vec2[]) =>
      Math.min(...points.slice(1).map((p, i) => segmentOutlineDistance(points[i]!, p, ring)));
    const distance = (...cover: Command[]) => clearance(path(...cover), voidRing);
    const radius = WIDTHS.widthMm / 2;
    expect(distance()).toBeGreaterThanOrEqual(radius - 0.01);
    expect(distance(patch(rect(7520, 900, 7720, 1100)))).toBeGreaterThanOrEqual(radius - 0.01);
    expect(distance(patch(voidRing, "raised", 1000))).toBeGreaterThanOrEqual(radius - 0.01);
    const cut = rect(9400, 700, 9700, 1300);
    expect(clearance(path(patch(voidRing, "cut", 0, [cut])), cut)).toBeGreaterThanOrEqual(radius - 0.01);
    // The qualifying opening still has an exposed corner after patching.
    const corner = [{ x: 10_000, y: 1490 }, { x: 10_000, y: 1500 }, { x: 9990, y: 1500 }];
    const clipped = [{ x: 5240, y: 500 }, { x: 10_000, y: 500 }, { x: 10_000, y: 1490 }, { x: 9990, y: 1500 }, { x: 5240, y: 1500 }];
    expect(clearance(path(patch(clipped)), corner)).toBeGreaterThanOrEqual(radius - 0.01);
    const partlyRestored = path(patch(rect(5600, 500, 10_000, 1500)));
    expect(clearance(partlyRestored, rect(5240, 500, 5600, 1500))).toBeGreaterThanOrEqual(radius - 0.01);
    expect(clearance(partlyRestored, voidRing)).toBe(0);
    expect(distance(patch(voidRing))).toBe(0);
    expect(distance(patch(rect(5240, 500, 7500, 1500)), patch(rect(7500, 500, 10_000, 1500), "second"))).toBe(0);
  });

  it("names what stands in the way", () => {
    const m = model(cabinet("shelf", "U", 4100, 1700, 7800, 300));
    const [route] = read(m).routes;
    expect(route).toMatchObject({ status: "obstructed", lengthMm: null });
    expect(route?.legs[1]).toMatchObject({ status: "obstructed", blockedBy: ["shelf"], lengthMm: null });
    // With room at the end of it, the way goes round.
    expect(read(model(cabinet("shelf", "U", 5300, 1700, 6600, 300))).routes[0]?.status).toBe("continuous");
  });

  it("says a way isn't known where only walls close it, not that there is none", () => {
    const [route] = read(model(wall("block", "U", { x: 4000, y: 1850 }, { x: 12_000, y: 1850 }))).routes;
    expect(route?.legs[1]).toMatchObject({ status: "unknown", blockedBy: [] });
    expect(route?.legs[1]?.basis).toMatch(/doesn't prove there is none/);
    expect(route?.status).toBe("unknown");
  });

  it("finds a stair narrower than the width given", () => {
    const [route] = read(model(), { widthMm: 1050, doorWidthMm: 813 }).routes;
    expect(route?.legs.find((l) => l.kind === "stair")).toMatchObject({ status: "obstructed", blockedBy: ["st1"], narrowestMm: 1000 });
  });

  it("compares only with the lengths given, at the limit and just under it", () => {
    const m = model(), full = read(m).routes[0]?.lengthMm ?? 0;
    expect(read(m, { longestMm: full }).routes[0]?.overLongest).toBe(false);
    expect(read(m, { longestMm: full - 1 }).routes[0]?.overLongest).toBe(true);
  });

  it("measures how far two routes run together", () => {
    const m = model(door("d8", "G", "G-s", 10_500));
    const r = read(m, { routes: [OFFICE, { name: "South", stops: ["201", "D1", "ST-1", "D8"] }], longestSharedMm: 1000 });
    const [shared] = r.shared, [route] = r.routes;
    expect(shared).toMatchObject({ routes: ["Office", "South"], until: "ST-1", over: true });
    expect(shared?.lengthMm).toBeCloseTo((route?.legs.slice(0, 3) ?? []).reduce((sum, l) => sum + (l.lengthMm ?? 0), 0), 6);
  });

  it("doesn't call a way clear past something it can't read, until a person sets that aside", () => {
    // A wall whose ends came in on top of each other has no body to walk round.
    const built = model(wall("odd", "G", { x: 500, y: 5500 }, { x: 900, y: 5500 })), odd = built.elements.odd;
    if (odd?.kind !== "wall") throw new Error("no wall");
    const m: ModelState = { ...built, elements: { ...built.elements, odd: { ...odd, end: odd.start } } }, last = (r: EgressReport) => r.routes[0]?.legs[3];
    expect(last(read(m))).toMatchObject({ status: "unknown", basis: "A way was found, but 1 thing on Ground couldn't be read." });
    expect(read(m)).toMatchObject({ unreadIds: ["odd"], setAsideIds: [] });
    expect(read(m, { setAside: ["odd"] })).toMatchObject({ unreadIds: [], setAsideIds: ["odd"], routes: [{ status: "continuous" }] });
    expect(egressRoutes(m, { routes: [OFFICE], ...WIDTHS, setAside: ["gone"] })).toEqual({ refused: "gone to set aside isn't in the model." });
  });

  it("refuses in plain words", () => {
    const m = model(), no = (o: Partial<EgressRouteOptions>): string => { const r = egressRoutes(m, { routes: [OFFICE], ...WIDTHS, ...o }); return "refused" in r ? r.refused : ""; };
    expect(no({ routes: [] })).toMatch(/Name at least one route/);
    expect(no({ widthMm: 0 })).toMatch(/clear width a route must have/);
    expect(no({ doorWidthMm: 1000 })).toMatch(/no more than the route's/);
    expect(no({ routes: [{ name: "A", stops: ["201", "D77"] }] })).toBe("Route A: There is no room, door or stair called D77.");
    expect(no({ routes: [{ name: "A", stops: ["201", "D9"] }] })).toBe("Route A: 201 Office is on Upper and D9 is on Ground. Name the stair between them.");
    expect(no({ routes: [{ name: "A", stops: ["201", "ST-1"] }] })).toMatch(/must start and end at a room or a door/);
  });
});

describe("the egress route block", () => {
  const options = { routes: "Office: 201 > D1 > ST-1 > D9", ...WIDTHS };

  it("reads routes as text", () => {
    expect(parseEgressRoutes(options.routes)).toEqual([OFFICE]);
    expect(parseEgressRoutes("Office 201 D1")).toMatchObject({ refused: expect.stringContaining("can't be read") });
  });

  it("prints the routes, and goes stale when something new stands on the floor", () => {
    const spec = egressRouteSheetSpec(model(), { options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.map((s) => s.title)).toEqual(["Routes", "Stretch by stretch"]);
    expect(spec.sections?.[0]?.rows[0]?.slice(0, 2)).toEqual(["Office", "Continuous"]);
    const sheet = [cmd({ type: "create_sheet", sheetId: "sh", number: "A-900", name: "X", discipline: "architecture" }), cmd({ type: "add_field_block", itemId: "b", sheetId: "sh", at: { x: 20, y: 20 }, block: { template: "Routes", title: "ROUTES", calc: { template: EGRESS_ROUTE_SHEET_ID, options } } })];
    expect(findImpactedSheets(model(...sheet), model(...sheet, cabinet("new", "G", 10_500, 1500, 1000, 400))).map((x) => x.sheetId)).toContain("sh");
  });

  it("refuses options it can't use", () => {
    const no = (o: Record<string, unknown>): string => { const s = egressRouteSheetSpec(model(), { options: o }); return "refused" in s ? s.refused : ""; };
    expect(no({ ...options, code: "x" })).toMatch(/code is not an option/);
    expect(no({ widthMm: 915 })).toMatch(/Give routes as text/);
    expect(no({ routes: options.routes })).toMatch(/Give widthMm/);
    expect(no({ ...options, longestMm: "30 m" })).toMatch(/must be a number of millimeters/);
  });
});
