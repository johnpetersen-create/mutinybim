/** @jest-environment node */
import { asElementId, measureSelectedSpaceAreas, measureSelectedSpaceVolume, measureZoneSpaceAreas, type BimElement, type Space, type Zone } from "../src";
const id = asElementId;
const base = { version: 1, authoredRev: {} };
const square = (x: number) => [{ x, y: 0 }, { x: x + 3000, y: 0 }, { x: x + 3000, y: 4000 }, { x, y: 4000 }];
const a: Space = {
  ...base, kind: "space", id: id("a"), levelId: id("l1"), number: "1", name: "Studio", origin: { kind: "drawn" },
  bounds: { kind: "outline", outline: square(0) }, use: { libraryId: "test", useId: "studio" },
};
const b: Space = { ...a, id: id("b"), bounds: { kind: "rooms", roomIds: [id("r")] }, use: undefined };
const z: Zone = { ...base, id: id("z"), name: "Suite", kind: "zone", purpose: "thermal", spaceIds: [a.id, b.id] };
const model: Record<string, BimElement> = {
  a, b, z,
  r: { ...base, id: id("r"), kind: "room", number: "2", name: "Room", outline: square(3000), areaSqM: 12 },
  l1: { ...base, id: id("l1"), kind: "level", name: "Level 1", elevationMm: 0 },
  l2: { ...base, id: id("l2"), kind: "level", name: "Level 2", elevationMm: 3000 },
};
describe("measured areas of a zone's explicit spaces", () => {
  it("includes adjacent polygons once and reads only linked geometry and use", () => {
    const reads = new Set<string>();
    const result = measureZoneSpaceAreas(model, "z", (key) => reads.add(key));
    expect(result).toEqual({ zoneId: "z", areaM2: 24, spaces: [{ id: "a", category: "studio", areaM2: 12 }, { id: "b", category: "", areaM2: 12 }] });
    expect([...reads].sort()).toEqual(["a", "b", "l1", "r", "z"]);
  });
  it("measures the room boundary even when the saved area is stale", () => {
    const room = model.r;
    if (room?.kind !== "room") throw new Error("Expected the linked room");
    expect(measureZoneSpaceAreas({ ...model, r: { ...room, areaSqM: 120 } }, "z")).toMatchObject({ areaM2: 24 });
    const wider = room.outline.map(({ x, y }) => ({ x: x > 3000 ? 8000 : x, y }));
    expect(measureZoneSpaceAreas({ ...model, r: { ...room, outline: wider } }, "z")).toMatchObject({ areaM2: 32 });
  });
  it("declines the entire total when even one referenced room is missing, and tracks its repair", () => {
    const { r: _r, ...missing } = model;
    const reads = new Map();
    expect(measureZoneSpaceAreas(missing, "z", (key, el) => reads.set(key, el))).toMatchObject({ spaces: [], reason: expect.stringContaining("missing room") });
    expect(reads.has("r")).toBe(true);
    expect(measureZoneSpaceAreas(model, "z")).toMatchObject({ areaM2: 24 });
  });
  it("uses current bounds, refuses repeats and never credits an obsolete outline", () => {
    const bounds = { kind: "spaces" as const, spaceIds: [a.id, a.id] };
    expect(measureZoneSpaceAreas({ ...model, z: { ...z, bounds } }, "z")).toMatchObject({ reason: expect.stringContaining("repeats") });
    const open = { ...a, bounds: { kind: "bounded" as const, levelId: id("l1"), outline: square(0), boundary: [], seed: { x: 1, y: 1 }, open: { near: { x: 1, y: 1 } } } };
    expect(measureZoneSpaceAreas({ ...model, a: open }, "z")).toMatchObject({ reason: expect.stringContaining("open") });
    expect(measureZoneSpaceAreas({ ...model, a: { ...a, bounds: { kind: "none" } } }, "z")).toMatchObject({ spaces: [] });
  });
  it("rejects shared rooms and same-floor overlap but allows an identical floor above", () => {
    expect(measureZoneSpaceAreas({ ...model, a: { ...a, bounds: b.bounds } }, "z")).toMatchObject({ reason: expect.stringContaining("twice") });
    expect(measureZoneSpaceAreas({ ...model, b: { ...b, bounds: a.bounds } }, "z")).toMatchObject({ reason: expect.stringContaining("overlapping") });
    expect(measureZoneSpaceAreas({ ...model, b: { ...b, levelId: id("l2"), bounds: a.bounds } }, "z")).toMatchObject({ areaM2: 24 });
  });
});

describe("two levels at the same elevation", () => {
  const l2 = { ...base, id: id("l2"), kind: "level" as const, name: "Other", elevationMm: 0 };
  const floor = { ...model, l2 };
  const other = (x: number): Space => ({ ...b, levelId: l2.id, bounds: { kind: "outline", outline: square(x) } });

  it.each([0, 1500])("refuses duplicate or partial floor area at x = %i mm", (x) => {
    const second = other(x);
    const elements = { ...floor, b: second };
    expect(measureZoneSpaceAreas(elements, "z")).toMatchObject({ spaces: [], reason: expect.stringContaining("overlapping") });
    expect(measureSelectedSpaceAreas(elements, [second, a]).problems).toEqual([expect.stringContaining("cover the same floor")]);
  });

  it.each([3000, 12000])("counts adjacent or separate footprints at x = %i mm", (x) => {
    const second = other(x);
    const elements = { ...floor, b: second };
    expect(measureZoneSpaceAreas(elements, "z")).toMatchObject({ areaM2: 24 });
    expect(measureSelectedSpaceAreas(elements, [a, second])).toMatchObject({
      problems: [], rows: [{ areaM2: 12, insideId: null }, { areaM2: 12, insideId: null }],
    });
  });

  it("detects one floor entered in feet and millimetres without merging distinct elevations", () => {
    const second = other(0);
    const at = (elevationMm: number) => ({ ...floor, b: second,
      l1: { ...l2, id: id("l1"), elevationMm: 9 * 304.8 }, l2: { ...l2, elevationMm } });
    expect(measureZoneSpaceAreas(at(2743.2), "z")).toHaveProperty("reason", expect.stringContaining("overlapping"));
    expect(measureSelectedSpaceAreas(at(2743.2), [a, second]).problems).toHaveLength(1);
    expect(measureZoneSpaceAreas(at(2743.201), "z")).toMatchObject({ areaM2: 24 });
  });

  it("requires a live level and reports it as a dependency even when deleted", () => {
    const second = { ...other(3000), ceilingHeightMm: 2500 };
    const elements = { ...floor, b: second, l2: { ...l2, deleted: true } };
    const reads: string[] = [];
    expect(measureZoneSpaceAreas(elements, "z", (key) => reads.push(key))).toMatchObject({ spaces: [], reason: "Space b needs a level." });
    expect(reads).toContain("l2");
    expect(measureSelectedSpaceAreas(elements, [second])).toMatchObject({ problems: ["Space b needs a level."], rows: [{ areaM2: null }] });
    expect(measureSelectedSpaceVolume(elements, [second])).toMatchObject({ volumeM3: null, problems: ["Space b needs a level."] });
    expect(measureZoneSpaceAreas({ ...elements, l2 }, "z")).toMatchObject({ areaM2: 24 });
  });

  it("keeps a live level without a finite elevation in its own group", () => {
    const second = other(0);
    const elements = { ...floor, b: second, l2: { ...l2, elevationMm: NaN } };
    expect(measureZoneSpaceAreas(elements, "z")).toMatchObject({ areaM2: 24 });
    expect(measureSelectedSpaceAreas(elements, [a, second]).problems).toEqual([]);
    expect(measureSelectedSpaceVolume(elements, [{ ...second, ceilingHeightMm: 2500 }])).toMatchObject({ volumeM3: null });
  });

  it("does not use a parent on another level to excuse a repeated floor", () => {
    const child = { ...other(0), parentId: a.id };
    const { problems, rows } = measureSelectedSpaceAreas({ ...floor, b: child }, [a, child]);
    expect(problems).toEqual([expect.stringContaining("cover the same floor")]);
    expect(rows[1]?.insideId).toBeNull();
  });

  it("keeps the cross-level height and plan diagnostic for volume", () => {
    const spaces = [a, other(0)].map((space) => ({ ...space, ceilingHeightMm: 2500 }));
    expect(measureSelectedSpaceVolume(floor, spaces)).toMatchObject({
      volumeM3: null, problems: [expect.stringContaining("overlap in height and plan")],
    });
    expect(measureSelectedSpaceVolume(model, spaces)).toMatchObject({ volumeM3: 60, problems: [] });
  });
});

describe("measured areas of selected spaces", () => {
  it("proves containment across two room outlines without relying on a stale saved area", () => {
    const room = model.r;
    if (room?.kind !== "room") throw new Error("Expected room");
    const suite: Space = { ...b, bounds: { kind: "rooms", roomIds: [room.id, id("s")] } };
    const child: Space = { ...a, parentId: suite.id, bounds: { kind: "outline", outline: square(1500) } };
    const elements = { ...model, a: child, b: suite, s: { ...room, id: id("s"), areaSqM: 100, outline: square(0) } };
    expect(measureSelectedSpaceAreas(elements, [suite, child])).toMatchObject({
      problems: [], rows: [{ areaM2: 24, insideId: null }, { areaM2: 12, insideId: suite.id }],
    });
    expect(measureSelectedSpaceAreas(model, [suite, child]).problems.join(" ")).toContain("missing room");
  });

  it("rejects a child spanning a notch in a concave parent even when all four corners lie inside", () => {
    const outline = ([[-100, -100], [3100, -100], [3100, 4100], [2000, 4100], [2000, 1000], [1000, 1000], [1000, 4100], [-100, 4100]] as const)
      .map(([x, y]) => ({ x, y }));
    const parent: Space = { ...b, bounds: { kind: "outline", outline } };
    const child: Space = { ...a, parentId: parent.id };
    expect(measureSelectedSpaceAreas({ ...model, b: parent, a: child }, [parent, child]).problems).toHaveLength(1);
  });
});
