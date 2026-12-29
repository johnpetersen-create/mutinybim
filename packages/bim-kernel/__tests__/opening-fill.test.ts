// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A storefront standing in a plain opening of another wall is that wall's glass: counted once, on that wall, with its
 * own values, never past the hole. A hole to outdoors with nothing in it is not glass, and is named.
 */
import { asElementId, DEFAULT_SETTINGS, type BimElement, type ModelState, type Opening, type Space, type Vec2, type Wall } from "../src";
import { extractModelAnalyticalBoundaries, sharedSpaceBoundaries, unfilledExteriorOpenings } from "../src/spaces/analytical-boundaries";

const core = { version: 1, authoredRev: {} };
const L1 = asElementId("L1");
const at = (x: number, y = 0): Vec2 => ({ x, y });

function wall(id: string, start: Vec2, end: Vec2, more: { readonly thickness?: number; readonly height?: number; readonly raise?: number; readonly level?: string; readonly values?: Record<string, string | number> } = {}): Wall {
  const levelId = asElementId(more.level ?? "L1");
  return {
    ...core, id: asElementId(id), kind: "wall", wallType: "Exterior", start, end, thickness: more.thickness ?? 200, height: more.height ?? 3000,
    partition: { level: levelId === L1 ? "Level 1" : "Level 2", zone: "Z1", discipline: "architecture" },
    placement: { kind: "line", levelId, start, end, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" },
    ...(more.raise ? { bodyProfile: [0, Math.hypot(end.x - start.x, end.y - start.y)].map((atMm) => ({ atMm, baseMm: more.raise!, topMm: more.raise! + (more.height ?? 3000) })) } : {}),
    ...(more.values ? { values: more.values } : {}),
  };
}

const GLASS = { wall_function: "CURTAIN", u_value: 1.5, shgc: 0.25 };
const storefront = (from: Vec2, to: Vec2, raise: number, height: number, more: { readonly thickness?: number; readonly values?: Record<string, string | number> } = {}): Wall =>
  wall("storefront", from, to, { thickness: 120, values: GLASS, ...more, raise, height });

const opening = (id: string, host: Wall, openingType: string, offset: number, width: number, height: number, sill = 0, values: Record<string, number> = {}): Opening => ({
  ...core, id: asElementId(id), kind: "opening", openingType, mark: id.toUpperCase(), hostId: host.id, offset, width, height,
  position: at(host.start.x + offset, host.start.y), values: { "opening.sill_mm": sill, ...values },
});

const south = wall("south", at(0), at(6000));
/** 3000 wide and 2000 tall, 500 above the floor, in the middle of the south wall: 6 m². */
const HOLE = opening("hole", south, "opening", 3000, 3000, 2000, 500);

const outlineOf = (x0: number, x1: number) => [at(x0), at(x1), at(x1, 4000), at(x0, 4000)];
function room(id: string, x0: number, x1: number, walls: readonly string[] | null): Space {
  const outline = outlineOf(x0, x1);
  return {
    ...core, id: asElementId(id), kind: "space", number: id, name: id, levelId: L1, origin: { kind: "drawn" }, ceilingHeightMm: 3000,
    bounds: walls
      ? { kind: "bounded", levelId: L1, seed: at((x0 + x1) / 2, 2000), outline, boundary: walls.map((w, i) => ({ elementId: asElementId(w), start: outline[i]!, end: outline[(i + 1) % 4]! })) }
      : { kind: "outline", outline },
  };
}

const LEVEL: BimElement = { ...core, id: L1, kind: "level", name: "Level 1", elevationMm: 0, buildingStory: true };
const others = [wall("east", at(6000), at(6000, 4000)), wall("north", at(6000, 4000), at(0, 4000)), wall("west", at(0, 4000), at(0))];

/** A 6 m by 4 m room 3 m high: 60 m² of outside wall, 18 m² of it on the south. */
function model(list: readonly BimElement[], base: readonly BimElement[] = [south, room("room", 0, 6000, ["south", "east", "north", "west"])]): ModelState {
  const elements: Record<string, BimElement> = {};
  for (const el of [LEVEL, ...others, ...base, ...list]) elements[el.id] = el;
  return { modelId: "opening-fill", revision: 0 as ModelState["revision"], settings: DEFAULT_SETTINGS, connections: [], elements };
}

function read(m: ModelState) {
  const { spaces, totals } = extractModelAnalyticalBoundaries(m);
  const faces = spaces.flatMap((s) => s.surfaces.filter((f) => f.subSurfaces.length > 0 || f.glazedWall));
  return {
    windowM2: totals.windowAreaM2, wwr: totals.wwr, netM2: totals.exteriorWallNetAreaM2, grossM2: totals.exteriorWallGrossAreaM2, faces,
    subs: faces.flatMap((f) => f.subSurfaces.map((s) => [s.elementId, s.openingType, s.role, Math.round(s.grossAreaM2 * 1e6) / 1e6] as const)),
    empty: unfilledExteriorOpenings(spaces).map((o) => [o.elementId, Math.round(o.areaM2 * 1e6) / 1e6] as const),
  };
}

describe.each([["traced from its walls", ["south", "east", "north", "west"]], ["drawn as an outline", null]] as const)("a hole in the wall of a room %s", (_name, walls) => {
  const of = (...list: BimElement[]) => read(model(list, [south, room("room", 0, 6000, walls)]));

  it("counts a storefront that fills it once, on that wall, with its own values, like the same window", () => {
    const got = of(HOLE, storefront(at(1500), at(4500), 500, 2000));
    const window = of(opening("window", south, "window", 3000, 3000, 2000, 500, { u_value: 1.5, shgc: 0.25 }));
    expect(got.subs).toEqual([["storefront", "curtain_wall", "fill", 6]]);
    expect(got.faces.map((f) => [f.sourceElementId, f.grossAreaM2, f.netAreaM2])).toEqual([["south", 18, 12]]);
    expect(got.faces[0]!.subSurfaces[0]).toMatchObject({ inOpeningId: "hole", glazedWall: "curtain_function", withinHostBounds: true, uValue: { parsedNumericSi: 1.5 }, shgc: { parsedNumericSi: 0.25 } });
    expect([got.windowM2, got.wwr, got.netM2, got.grossM2]).toEqual([6, 0.1, 54, 60]);
    expect([window.windowM2, window.wwr, window.netM2, window.grossM2]).toEqual([6, 0.1, 54, 60]);
    expect(got.faces[0]!.subSurfaces[0]!.verticesMm).toEqual(window.faces[0]!.subSurfaces[0]!.verticesMm);
    expect(got.empty).toEqual([]);
  });

  it("names a hole with nothing in it and counts no glass", () => {
    const got = of(HOLE);
    expect(got.subs).toEqual([["hole", "opening", "open", 6]]);
    expect([got.windowM2, got.wwr]).toEqual([0, 0]);
    expect(got.empty).toEqual([["hole", 6]]);
  });

  it("counts only the glass of one that fills part of it, and names the rest", () => {
    const got = of(HOLE, storefront(at(1500), at(3500), 500, 1500));
    expect(got.windowM2).toBeCloseTo(3, 9);
    expect(got.empty).toEqual([["hole", 3]]);
    expect(got.netM2).toBeCloseTo(54, 9);
  });

  it("takes the door in it out of its glass", () => {
    const front = storefront(at(1500), at(4500), 0, 2400);
    const got = of(opening("hole", south, "opening", 3000, 3000, 2400), front, opening("door", front, "door", 1000, 1000, 2100));
    expect(got.subs.filter((s) => s[1] === "door")).toEqual([["door", "door", "fill", 2.1]]);
    expect(got.windowM2).toBeCloseTo(5.1, 9);
    expect(got.netM2).toBeCloseTo(60 - 7.2, 9);
    expect(got.empty).toEqual([]);
    // The door is where it is drawn, 2 m to 3 m along the wall, and no two parts overlap.
    const parts = got.faces.flatMap((f) => f.subSurfaces);
    expect(parts.find((s) => s.elementId === "door")).toMatchObject({ alongStartMm: 2000, alongEndMm: 3000, inOpeningId: "hole" });
    expect(parts.every((s) => s.withinHostBounds && s.overlapsSiblingIds.length === 0)).toBe(true);
    expect(new Set(parts.map((s) => s.id)).size).toBe(parts.length);
  });

  it("puts the door of a storefront drawn the other way where it is", () => {
    const front = storefront(at(4500), at(1500), 0, 2400);
    const door = { ...opening("door", front, "door", 1000, 1000, 2100), position: at(3500) };
    const got = of(opening("hole", south, "opening", 3000, 3000, 2400), front, door);
    expect(got.faces.flatMap((f) => f.subSurfaces).find((s) => s.elementId === "door")).toMatchObject({ alongStartMm: 3000, alongEndMm: 4000 });
    expect(got.windowM2).toBeCloseTo(5.1, 9);
  });

  it("never counts more glass than the hole, however large or thick the storefront", () => {
    expect(of(HOLE, storefront(at(500), at(5500), 0, 3000)).windowM2).toBeCloseTo(6, 9);
    expect(of(HOLE, storefront(at(1500), at(4500), 500, 2000, { thickness: 400 })).subs).toEqual([["storefront", "curtain_wall", "fill", 6]]);
  });

  it("does not call the joint around a storefront an empty hole", () => {
    const got = of(HOLE, storefront(at(1520), at(4480), 520, 1960));
    expect(got.windowM2).toBeCloseTo(2.96 * 1.96, 9);
    expect(got.empty).toEqual([]);
  });

  it("leaves the hole empty when the glass wall stands clear of it, or is square to it", () => {
    expect(of(HOLE, storefront(at(1500, -1000), at(4500, -1000), 500, 2000)).empty).toEqual([["hole", 6]]);
    expect(of(HOLE, storefront(at(3000, -500), at(3000, -3000), 500, 2000)).empty).toEqual([["hole", 6]]);
  });

  it("does not make a solid wall in the hole into glass", () => {
    const got = of(HOLE, storefront(at(1500), at(4500), 500, 2000, { values: {} }));
    expect([got.windowM2, got.empty]).toEqual([0, [["hole", 6]]]);
  });
});

it("counts the glass once when the room was traced along the storefront itself", () => {
  const got = read(model([HOLE, storefront(at(1500), at(4500), 500, 2000)], [south, room("room", 0, 6000, ["storefront", "east", "north", "west"])]));
  expect(got.faces.map((f) => [f.sourceElementId, f.glazedWall, f.netAreaM2])).toEqual([["south", undefined, 12]]);
  expect([got.windowM2, got.grossM2]).toEqual([6, 60]);
});

it("still counts a glass wall that is the outside wall over its whole face", () => {
  const got = read(model([], [wall("south", at(0), at(6000), { values: GLASS }), room("room", 0, 6000, ["south", "east", "north", "west"])]));
  expect([got.windowM2, got.wwr, got.subs, got.empty]).toEqual([18, 0.3, [], []]);
});

it("shares the glass between two rooms behind it, with nothing lost", () => {
  const mid = wall("mid", at(2500), at(2500, 4000), { thickness: 100 });
  const got = read(model([HOLE, mid, storefront(at(1500), at(4500), 500, 2000)], [south, room("a", 0, 2500, ["south", "mid", "north", "west"]), room("b", 2500, 6000, ["south", "east", "north", "mid"])]));
  expect(got.subs).toEqual([["storefront", "curtain_wall", "fill", 2], ["storefront", "curtain_wall", "fill", 4]]);
  expect(got.windowM2).toBeCloseTo(6, 9);
});

it("gives a storefront between two rooms the same glass on both faces, and none to the outside", () => {
  const mid = wall("mid", at(3000), at(3000, 4000));
  const front = wall("storefront", at(3000, 500), at(3000, 3500), { thickness: 120, values: GLASS, raise: 500, height: 2000 });
  const hole = { ...opening("hole", mid, "opening", 2000, 3000, 2000, 500), position: at(3000, 2000) };
  const got = read(model([mid, hole, front], [south, room("a", 0, 3000, ["south", "mid", "north", "west"]), room("b", 3000, 6000, ["south", "east", "north", "mid"])]));
  expect(got.subs).toEqual([["storefront", "curtain_wall", "fill", 6], ["storefront", "curtain_wall", "fill", 6]]);
  expect([got.windowM2, got.empty]).toEqual([0, []]);
});

it("keeps the walk-through part beside a storefront even when the same opening has another part over the glass", () => {
  const mid = wall("mid", at(3000), at(3000, 4000));
  const front = wall("storefront", at(3000, 1500), at(3000, 3500), { thickness: 120, values: GLASS, height: 1800 });
  const hole = { ...opening("hole", mid, "opening", 2000, 3000, 2200), position: at(3000, 2000) };
  const m = model([mid, hole, front], [south, room("a", 0, 3000, ["south", "mid", "north", "west"]), room("b", 3000, 6000, ["south", "east", "north", "mid"])]);
  const [a, b] = extractModelAnalyticalBoundaries(m).spaces;
  if (!a || !b) throw new Error("Expected two rooms");
  for (const shared of [sharedSpaceBoundaries(m.elements, a, b), sharedSpaceBoundaries(m.elements, b, a)]) {
    const open = shared.flatMap(f => f.openings).filter(o => o.elementId === "hole");
    expect(open.map(o => [o.sillMm, o.widthMm, o.heightMm])).toEqual([[0, 1000, 2200], [1800, 2000, 400]]);
  }
});

it("gives each storey's hole its own part of a storefront that rises through both", () => {
  const L2: BimElement = { ...core, id: asElementId("L2"), kind: "level", name: "Level 2", elevationMm: 3000, buildingStory: true };
  const upper = wall("a-south-2", at(0), at(6000), { level: "L2" });
  const list = [L2, upper, HOLE, opening("a-hole-2", upper, "opening", 3000, 3000, 2000, 500), storefront(at(1500), at(4500), 0, 6000)];
  // The room's south edge was traced along the storefront: the wall around it on this floor is the one on this level.
  const got = read(model(list, [south, room("room", 0, 6000, ["storefront", "east", "north", "west"])]));
  expect(got.faces.map((f) => f.sourceElementId)).toEqual(["south"]);
  expect(got.windowM2).toBeCloseTo(6, 9);
});

describe("round wall openings", () => {
  const bore = { ...opening("vent", south, "opening", 3000, 2000, 2000, 500), values: { "opening.shape": "round", "opening.sill_mm": 500 } };

  it("subtracts the bore from the brick and reports no glass", () => {
    const got = read(model([bore]));
    expect(got.empty).toEqual([["vent", expect.closeTo(Math.PI, 5)]]);
    expect(got.faces[0]?.netAreaM2).toBeCloseTo(18 - Math.PI, 6);
    expect(got.windowM2).toBe(0);
  });

  it("counts the glass in a round opening once, without reporting a hole to outdoors", () => {
    const got = read(model([bore, storefront(at(2000), at(4000), 500, 2000)]));
    expect(got.windowM2).toBeCloseTo(Math.PI, 9);
    expect(got.empty).toEqual([]);
    expect(got.netM2).toBeCloseTo(60 - Math.PI, 9);
  });

  it("counts only the glass up to the transom and names the circular cap above it", () => {
    const got = read(model([bore, storefront(at(2000), at(4000), 500, 1500)]));
    const cap = Math.PI / 3 - Math.sqrt(3) / 4;
    expect(got.windowM2).toBeCloseTo(Math.PI - cap, 9);
    expect(got.empty).toEqual([["vent", expect.closeTo(cap, 5)]]);
    expect(got.netM2).toBeCloseTo(60 - Math.PI, 9);
  });

  it("ignores a pane that only clips the corner of the bounding square", () => {
    const got = read(model([bore, storefront(at(2000), at(2200), 500, 200)]));
    expect(got.windowM2).toBe(0);
    expect(got.empty).toEqual([["vent", expect.closeTo(Math.PI, 5)]]);
  });

  it("measures unequal circular segments on either side of a partition", () => {
    const mid = wall("mid", at(2500), at(2500, 4000), { thickness: 100 });
    const got = read(model([bore, mid], [south, room("a", 0, 2500, ["south", "mid", "north", "west"]), room("b", 2500, 6000, ["south", "east", "north", "mid"])]));
    const cap = Math.PI / 3 - Math.sqrt(3) / 4;
    expect(got.empty.map(([, a]) => a).sort()).toEqual([expect.closeTo(cap, 5), expect.closeTo(Math.PI - cap, 5)]);
  });
});
