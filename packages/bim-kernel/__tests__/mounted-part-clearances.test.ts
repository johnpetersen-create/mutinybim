/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * A placed part's clearance zones turn with it (`mountClearance`).
 *
 * Fails on the previous code: a part turned over or stood on its side took its housing with it and left its zones where
 * the type was drawn, so plans drew the space over a housing that had moved out from under it.
 */
import {
  buildSheetSceneFor, buildViewScene, CLEARANCE_FACES, clearanceDepth, derivedZonesOfHost, derivedZoneTop, drawnFace, isKind, localBounds, mountClearance, mountedGeometry, mountFace, partClearances, PART_MOUNTS,
  resolveClearances, resolveGeometry, technicalRoomFitSchedule, withUpgradePolicy, type ClearanceFace, type ClearanceOverride, type ClearanceZone, type PartMount, type PartTypeDefinition, type Primitive, type Vec2,
} from "../src";
import { element, twoLevels, type Log } from "./a13a-fixtures";

const AT = { x: 5000, y: 4000 };
const BASE = 2000;
const TOP: ClearanceZone = { id: "wiring", name: "Wiring space", purpose: "service_access", face: "top", depth: 150 };
const OVERHEAD: ClearanceZone = { id: "over", name: "Space above", purpose: "dedicated_space", face: "top", depth: 1000, fromFloor: true, depthFromFace: true, excludes: "foreign_systems", toStructure: true, endsAtSuspendedCeiling: true };

/** A 1200 x 600 x 80 housing drawn standing on its insertion point. */
const housing = (...clearances: ClearanceZone[]): PartTypeDefinition => ({
  familyName: "Sample panel", typeName: "1200 x 600", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [],
  geometry: [{ kind: "box", center: [0, 0, 40], size: [1200, 600, 80] }], symbol: [{ kind: "rect", center: [0, 0], size: [1200, 600] }],
  tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1" }, connectors: [], clearances,
});

function placed(def: PartTypeDefinition, mount?: PartMount, rotationDeg = 0, overrides?: Record<string, ClearanceOverride>): Log {
  const m = twoLevels("mounted-clearances");
  m.ok({ type: "place_part", partId: "p", typeId: "t", partType: def, levelId: "L1", position: AT, offsetMm: BASE, rotationDeg, mark: "P-1", ...(mount ? { mount } : {}) });
  if (overrides) m.ok({ type: "set_part_clearances", id: "p", scope: "instance", overrides });
  return m;
}

function partOf(m: Log) {
  const el = element(m.head, "p");
  if (!isKind(el, "part")) throw new Error("not a part");
  return el;
}

function zonesOf(m: Log) {
  return partClearances(m.head, partOf(m));
}

function zoneOf(def: PartTypeDefinition, mount?: PartMount, rotationDeg = 0) {
  const [zone, ...more] = zonesOf(placed(def, mount, rotationDeg));
  if (!zone || more.length > 0) throw new Error("expected one zone");
  return zone;
}

/** A local plan point of the placed part, in the model. */
function world(x: number, y: number, rotationDeg: number): Vec2 {
  const a = (rotationDeg * Math.PI) / 180;
  return { x: AT.x + x * Math.cos(a) - y * Math.sin(a), y: AT.y + x * Math.sin(a) + y * Math.cos(a) };
}

describe("where a zone goes", () => {
  it.each([
    [undefined, { min: [-600, -300, 80], max: [600, 300, 230], face: "top", bottomMm: BASE + 80, topMm: BASE + 230 }],
    ["turned_over", { min: [-600, -300, -230], max: [600, 300, -80], face: "bottom", bottomMm: BASE - 230, topMm: BASE - 80 }],
    ["on_side", { min: [-230, -300, -600], max: [-80, 300, 600], face: "back", bottomMm: BASE - 600, topMm: BASE + 600 }],
  ] as const)("a zone on the drawn top, mount %s", (mount, expected) => {
    const zone = zoneOf(housing(TOP), mount, 30);
    expect(zone).toMatchObject(expected);
    expect(clearanceDepth(zone)).toBe(150);
    const [x0, y0] = expected.min, [x1, y1] = expected.max;
    [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].forEach(([x = 0, y = 0], i) => {
      const at = world(x, y, 30);
      expect(zone.corners[i]?.x).toBeCloseTo(at.x, 6);
      expect(zone.corners[i]?.y).toBeCloseTo(at.y, 6);
    });
  });

  it.each([["turned_over", { face: "bottom", bottomMm: BASE - 230, topMm: BASE - 80 }], ["on_side", { face: "back", bottomMm: BASE - 600, topMm: BASE + 600 }]] as const)(
    "a part that marks its wires as supports, %s, has its zone at the housing and not at the wire tops", (mount, expected) => {
      const wired = (support: boolean): PartTypeDefinition => ({
        ...housing(TOP), geometry: [...housing().geometry, { kind: "cylinder", axis: "z", center: [550, 0, 1580], radius: 3, height: 3000, ...(support ? { support: true } : {}) }],
      });
      const zone = zoneOf(wired(true), mount);
      expect(zone).toMatchObject(expected);
      expect(zone).toEqual(zoneOf(housing(TOP), mount));
      expect(zone).not.toEqual(zoneOf(wired(false), mount));
    });

  it("every face, under each mount, sits against the turned housing on the side it names", () => {
    for (const mount of PART_MOUNTS) {
      const solids = resolveGeometry(housing());
      const turned = localBounds(mountedGeometry(solids, mount));
      const sides = new Set<ClearanceFace>();
      for (const face of CLEARANCE_FACES) {
        const [drawn] = resolveClearances([{ ...TOP, face, offset: 20 }], undefined, localBounds(solids), Number);
        if (!drawn) throw new Error("no zone");
        const zone = mountClearance(drawn, mount);
        const axis = zone.face === "front" || zone.face === "back" ? 0 : zone.face === "left" || zone.face === "right" ? 1 : 2;
        const outward = zone.face === "front" || zone.face === "left" || zone.face === "top";
        expect(outward ? zone.min[axis] : zone.max[axis]).toBeCloseTo(outward ? turned.max[axis] : turned.min[axis], 9);
        expect(clearanceDepth(zone)).toBeCloseTo(150, 9);
        expect(zone.face).toBe(mountFace(mount, face));
        expect(drawnFace(mount, zone.face)).toBe(face);
        sides.add(zone.face);
      }
      expect(sides.size).toBe(6);
    }
  });

  it("a part with no mount is untouched, down to the same record", () => {
    const [drawn] = resolveClearances([{ ...TOP, fromFloor: true, depthFromFace: true, toStructure: true }], undefined, localBounds(resolveGeometry(housing())), Number);
    if (!drawn) throw new Error("no zone");
    expect(mountClearance(drawn, undefined)).toBe(drawn);
    for (const face of CLEARANCE_FACES) {
      expect(mountFace(undefined, face)).toBe(face);
      expect(drawnFace(undefined, face)).toBe(face);
    }
  });

  it("a position's drawn envelope turns the same way", () => {
    const def: PartTypeDefinition = { ...housing(), positions: [{ id: "open", name: "Open", role: "open", envelopes: [{ ...TOP, id: "lid", name: "Lid" }] }] };
    expect(zoneOf(def, "turned_over")).toMatchObject({ id: "open.lid", bottomMm: BASE - 230, topMm: BASE - 80 });
    expect(zoneOf(def, "on_side")).toMatchObject({ id: "open.lid", min: [-230, -300, -600], max: [-80, 300, 600] });
  });
});

describe("zones measured from the floor, and to what is above", () => {
  const WORKING: ClearanceZone = { id: "work", name: "Working space", purpose: "working_space", face: "front", depth: 900, height: 1980, fromFloor: true };

  it("a side zone of a part turned over still starts at the floor, at the same height", () => {
    expect(zoneOf(housing(WORKING), "turned_over", 30)).toMatchObject({ face: "front", fromFloor: true, bottomMm: 0, topMm: 1980 });
    const left = { ...WORKING, face: "left" as const };
    expect(zoneOf(housing(left), "turned_over")).toMatchObject({ face: "right", fromFloor: true, bottomMm: 0, topMm: 1980, min: expect.arrayContaining([-1200]) });
  });

  it("once its height lies level there is nothing to measure from the floor: it is measured from the part", () => {
    expect(zoneOf(housing(WORKING), "on_side")).toMatchObject({ face: "top", fromFloor: false, bottomMm: BASE + 600, topMm: BASE + 1500 });
    expect(zoneOf(housing({ ...WORKING, face: "left" }), "on_side")).toMatchObject({ face: "left", fromFloor: false, bottomMm: BASE - 600, topMm: BASE + 600 });
  });

  /** A zone off the top face that also runs down to the floor and stops at what is above, but keeps out anything: it belongs to the face. */
  const COLUMN: ClearanceZone = { ...OVERHEAD, purpose: "service_access", excludes: "solid" };

  it("a floor-to-above zone off a face that now looks down is the space below the part, and no structure or ceiling cuts it", () => {
    const m = placed(housing(COLUMN), "turned_over", 30, { over: { structureMm: 1500, suspendedCeilingMm: 1400 } });
    const [region] = derivedZonesOfHost(m.head, partOf(m), "clearance:service_access");
    if (!region?.clearance) throw new Error("no region");
    expect(region).toMatchObject({ bottomMm: BASE - 1080, topMm: BASE - 80 });
    // What the engineer said is over the part is still on the zone, for the form that edits it.
    expect(region.clearance).toMatchObject({ face: "bottom", fromFloor: false, toStructure: false, endsAtSuspendedCeiling: false, structureMm: 1500, suspendedCeilingMm: 1400 });
    expect(derivedZoneTop(region, { structureMm: 1500, suspendedCeilingMm: 1400 })).toEqual({ topMm: BASE - 80, endsAt: "depth", structureAssumed: false });
  });

  it("the drawn face that now looks up keeps the floor and stops at the structure", () => {
    for (const [mount, face, top] of [["turned_over", "bottom", BASE], ["on_side", "front", BASE + 600]] as const) {
      const m = placed(housing({ ...COLUMN, face }), mount, 30);
      const [region] = derivedZonesOfHost(m.head, partOf(m), "clearance:service_access");
      if (!region) throw new Error("no region");
      expect(region).toMatchObject({ bottomMm: 0, topMm: top + 1000 });
      expect(derivedZoneTop(region, { structureMm: top + 400, suspendedCeilingMm: null })).toMatchObject({ topMm: top + 400, endsAt: "structure" });
    }
  });

  it("a dedicated zone on top stays over the part as it stands, from the type or set on the part", () => {
    for (const [mount, x0, x1, top] of [["turned_over", -600, 600, BASE], ["on_side", -80, 0, BASE + 600]] as const) {
      const { id, ...whole } = OVERHEAD;
      for (const m of [placed(housing(OVERHEAD), mount, 30), placed(housing(), mount, 30, { [id]: whole as ClearanceOverride })]) {
        const [region] = derivedZonesOfHost(m.head, partOf(m), "clearance:dedicated_space");
        if (!region?.clearance) throw new Error("no region");
        // The footprint of the turned housing, from the floor to 1000 over its top.
        expect(region).toMatchObject({ bottomMm: 0, topMm: top + 1000 });
        expect(region.clearance).toMatchObject({ face: "top", fromFloor: true, toStructure: true, min: [x0, -300, top - BASE], max: [x1, 300, top - BASE + 1000] });
        expect(derivedZoneTop(region, { structureMm: top + 400, suspendedCeilingMm: null })).toMatchObject({ topMm: top + 400, endsAt: "structure" });
      }
    }
  });

  it("a stored face puts a dedicated zone on every side but the one the drawn top turned to", () => {
    expect(PART_MOUNTS.map((mount) => CLEARANCE_FACES.filter((side) => drawnFace(mount, side, "foreign_systems") === null))).toEqual(PART_MOUNTS.map((mount) => [mountFace(mount, "top")]));
    for (const mount of PART_MOUNTS) expect(drawnFace(mount, "top", "foreign_systems")).toBe("top");
    expect(CLEARANCE_FACES.map((side) => drawnFace(undefined, side, "foreign_systems"))).toEqual([...CLEARANCE_FACES]);
  });
});

describe("a wall beside the part", () => {
  /** A wall 150 thick across the part's local +y side, its near face `gap` past the housing, running along local x. */
  const withWall = (def: PartTypeDefinition, mount: PartMount | undefined, overrides?: Record<string, ClearanceOverride>) => {
    const m = placed(def, mount, 30, overrides);
    m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: world(-3000, 395, 30), end: world(3000, 395, 30) }, size: { heightMm: 3500, thicknessMm: 150 } });
    const [zone] = zonesOf(m);
    if (!zone) throw new Error("no zone");
    return [Math.round(zone.min[1]), Math.round(zone.max[1])];
  };

  it("a zone that is now beside the part slides along it clear of the wall", () => {
    const wide = { ...TOP, width: 900 };
    expect(withWall(housing(wide), "on_side")).toEqual([-580, 320]);
    // Centred when the engineer set the slide; and above or below the part it never slid.
    expect(withWall(housing(wide), "on_side", { wiring: { offset: 0 } })).toEqual([-450, 450]);
    expect(withWall(housing(wide), "turned_over")).toEqual([-450, 450]);
    expect(withWall(housing(wide), undefined)).toEqual([-450, 450]);
  });

  it("a front zone slides away from the wall whichever way up the part is, and stops sliding once it looks up", () => {
    const front = { ...TOP, face: "front" as const, width: 900 };
    expect(withWall(housing(front), undefined)).toEqual([-580, 320]);
    expect(withWall(housing(front), "turned_over")).toEqual([-580, 320]);
    expect(withWall(housing(front), "on_side")).toEqual([-450, 450]);
  });

  it("a zone whose height now runs sideways slides only as far as it still covers the housing", () => {
    // On its side the housing is x -80 to 0 and the 1000 high zone x -1000 to 0: all of its spare is on the far side.
    const spanBeside = (wallX: number) => {
      const m = placed(housing({ ...TOP, face: "left", height: 1000 }), "on_side");
      m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: world(wallX, -3000, 0), end: world(wallX, 3000, 0) }, size: { heightMm: 3500, thicknessMm: 100 } });
      const [zone] = zonesOf(m);
      if (!zone) throw new Error("no zone");
      return [zone.min[0], zone.max[0]];
    };
    // A wall near the housing can't push the zone off it; one at the far end pushes it clear, past half the spare.
    expect(spanBeside(-150)).toEqual([-1000, 0]);
    expect(spanBeside(-950)).toEqual([-900, 100]);
    expect(spanBeside(-510)).toEqual([-460, 540]);
  });
});

it("the room fit reads the zone beside the part, not where the type was drawn", () => {
  const m = placed(housing(TOP), "on_side", 90);
  const room = (id: string, y0: number) => ({ id, kind: "space", version: 1, authoredRev: {}, name: id, number: id, levelId: "L1", origin: { kind: "drawn" }, bounds: { kind: "outline", outline: [{ x: 4500, y: y0 }, { x: 5500, y: y0 }, { x: 5500, y: 4200 }, { x: 4500, y: 4200 }] } });
  const model = { ...m.head, elements: { ...m.head.elements, big: room("big", 3700), small: room("small", 3850), drawing: { id: "drawing", kind: "sheet", version: 1, authoredRev: {}, number: "Q-1", title: "Sample", viewIds: [] } } } as unknown as typeof m.head;
  const report = technicalRoomFitSchedule(model, { equipmentId: "p", drawingBasisIds: ["drawing"], inletIds: ["none"], clearanceIds: ["wiring"], variants: [{ name: "Big", regionId: "big" }, { name: "Small", regionId: "small" }] });
  // Turned 90 degrees, "back" is south: the housing takes y 3920 to 4000 and its zone y 3770 to 3920.
  expect(report.variants.map((v) => [v.footprint.status, v.clearances[0]?.status])).toEqual([["inside_plan", "inside_plan"], ["inside_plan", "crosses_plan"]]);
});

/** A view's lines, back in model millimetres. */
function lines(m: Log, viewId: string): { a: Vec2; b: Vec2; dash: string }[] {
  const { frame, scene } = buildViewScene(m.head, viewId);
  const at = (q: Vec2) => ({ x: (q.x - frame.center.x) * frame.scale + frame.modelCenter.x, y: (frame.center.y - q.y) * frame.scale + frame.modelCenter.y });
  return (scene.primitives as Primitive[]).flatMap((p) => (p.kind === "line" ? [{ a: at(p.a), b: at(p.b), dash: String(p.dash ?? "") }] : []));
}
const CLEARANCE_DASH = "2.2,1.2";

it.each(["floor_plan", "ceiling_plan"] as const)("hides only the %s clearance graphics and preserves the equipment and its model zones", (viewType) => {
  const m = placed(housing({ ...TOP, face: "front", depth: 900 }));
  const zones = zonesOf(m);
  const crop = { min: { x: 3000, y: 2000 }, max: { x: 7000, y: 6000 } };
  for (const id of ["plan", "coordination"]) {
    m.ok({ type: "create_view", viewId: id, name: id, viewType, crop, props: { level: "Level 1", scale: 20, cutHeightMm: viewType === "ceiling_plan" ? 1200 : 3500 } });
  }
  m.ok({ type: "create_sheet", sheetId: "sheet", number: "A-101", name: "Plan" });
  m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "plan", center: { x: 300, y: 250 } });
  const paper = () => buildSheetSceneFor(m.head, "sheet", { projectName: "Test" }).primitives;
  const printedOutline = () => paper().some(p => p.kind === "line" && String(p.dash) === CLEARANCE_DASH);
  const printedLabel = () => paper().some(p => p.kind === "text" && /Wiring space/i.test(p.text));
  const before = lines(m, "plan");
  expect(before.some(l => l.dash === CLEARANCE_DASH)).toBe(true);
  const equipment = before.filter(l => l.dash !== CLEARANCE_DASH);
  expect(equipment.length).toBeGreaterThan(0);
  const hasLabel = () => buildViewScene(m.head, "plan").scene.primitives.some(p => p.kind === "text" && /Wiring space/i.test(p.text));
  expect(hasLabel()).toBe(true);
  expect(printedOutline()).toBe(true);
  expect(printedLabel()).toBe(true);
  m.ok({ type: "set_view_properties", viewId: "plan", props: { showClearanceOutlines: false } });
  expect(lines(m, "plan")).toEqual(equipment);
  expect(printedOutline()).toBe(false);
  expect(printedLabel()).toBe(false);
  expect(hasLabel()).toBe(false);
  expect(lines(m, "coordination")).toEqual(before);
  expect(zonesOf(m)).toEqual(zones);
  m.ok({ type: "set_view_properties", viewId: "plan", props: { showClearanceOutlines: true, showClearanceLabels: false } });
  expect(lines(m, "plan")).toEqual(before);
  expect(printedOutline()).toBe(true);
  expect(printedLabel()).toBe(false);
  expect(hasLabel()).toBe(false);
});

const spread = (values: readonly number[]) => [Math.min(...values), Math.max(...values)].map((v) => Math.round(v) + 0);

describe.each(["turned_over", "on_side"] as const)("drawn, %s", (mount) => {
  it("a plan draws the zone where the part's mount puts it, at 30 degrees", () => {
    // A top zone turned over keeps its place in plan, so that part shows a zone on its drawn left, which is now its right.
    const zone: ClearanceZone = mount === "on_side" ? { ...TOP, width: 400, offset: 100, height: 500 } : { ...TOP, face: "left", width: 500, offset: 100 };
    const m = placed(housing(zone), mount, 30);
    m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: 3000, y: 2000 }, max: { x: 7000, y: 6000 } }, props: { level: "Level 1", scale: 20, cutHeightMm: 3500 } });
    const ends = lines(m, "plan").filter((l) => l.dash === CLEARANCE_DASH).flatMap((l) => [l.a, l.b]);
    expect(ends.length).toBeGreaterThan(0);
    // Back into the part's own plan frame.
    const a = (-30 * Math.PI) / 180;
    const local = ends.map((q) => ({ x: (q.x - AT.x) * Math.cos(a) - (q.y - AT.y) * Math.sin(a), y: (q.x - AT.x) * Math.sin(a) + (q.y - AT.y) * Math.cos(a) }));
    expect([spread(local.map((q) => q.x)), spread(local.map((q) => q.y))]).toEqual(mount === "on_side" ? [[-230, -80], [-200, 200]] : [[-150, 350], [-450, -300]]);
  });

  it("in a section, the zone stands against the housing the section draws, on the side it turned to, at 90 degrees", () => {
    const m = placed(housing(TOP), mount, 90);
    // North along x = 5000, looking west: u runs with y. The part's x is north and its y west.
    m.ok({ type: "create_view", viewId: "sec", name: "Section", viewType: "section", crop: { min: { x: 0, y: 0 }, max: { x: 4000, y: 4000 } }, props: { scale: 20, section: { start: { x: 5000, y: 2000 }, end: { x: 5000, y: 6000 }, depthMm: 1500, direction: 1 } } });
    const solid = lines(m, "sec").filter((l) => l.dash === "").flatMap((l) => [l.a, l.b]).filter((q) => q.y > 1000 && q.y < 3000);
    const drawn = { u: spread(solid.map((q) => q.x)), v: spread(solid.map((q) => q.y)) };
    const [zone] = zonesOf(m);
    if (!zone) throw new Error("no zone");
    const seen = { u: spread(zone.corners.map((c) => c.y - 2000)), v: spread([zone.bottomMm, zone.topMm]) };
    if (mount === "turned_over") {
      expect(drawn).toEqual({ u: [1400, 2600], v: [BASE - 80, BASE] });
      expect(seen).toEqual({ u: drawn.u, v: [BASE - 230, BASE - 80] });
    } else {
      expect(drawn).toEqual({ u: [1920, 2000], v: [BASE - 600, BASE + 600] });
      expect(seen).toEqual({ u: [1770, 1920], v: drawn.v });
    }
  });
});

describe.each(["turned_over", "on_side"] as const)("a part that models its own hanger wires, %s", (mount) => {
  /** Four wires 1500 long off the drawn top, marked as holding the part up: they turn with it and no zone starts at their ends. */
  const wired = (...clearances: ClearanceZone[]): PartTypeDefinition => {
    const def = housing(...clearances);
    const wires = [-550, 550].flatMap((x) => [-250, 250].map((y) => ({ kind: "cylinder" as const, axis: "z" as const, center: [x, y, 830] as [number, number, number], radius: 3, height: 1500, support: true })));
    return { ...def, geometry: [...def.geometry, ...wires] };
  };
  const hung = (rotationDeg: number, ...clearances: ClearanceZone[]) => withUpgradePolicy(() => true, () => placed(wired(...clearances), mount, rotationDeg));

  it("its zones turn with it and start at the housing, as if the wires weren't there", () => {
    const { min, max } = localBounds(mountedGeometry(resolveGeometry(wired()), mount));
    expect(mount === "on_side" ? min[0] : min[2]).toBe(-1580);
    expect(max[2]).toBe(mount === "on_side" ? 600 : 0);
    for (const zone of [TOP, { ...TOP, face: "front" }, OVERHEAD] satisfies ClearanceZone[]) {
      expect(zonesOf(hung(30, zone))).toEqual(zonesOf(placed(housing(zone), mount, 30)));
    }
  });

  it("a section draws the zone against the turned housing, at 90 degrees", () => {
    const m = hung(90, TOP);
    m.ok({ type: "create_view", viewId: "sec", name: "Section", viewType: "section", crop: { min: { x: 0, y: 0 }, max: { x: 4000, y: 4000 } }, props: { scale: 20, showClearanceLabels: false, section: { start: { x: 5000, y: 2000 }, end: { x: 5000, y: 6000 }, depthMm: 1500, direction: 1 } } });
    const ends = lines(m, "sec").filter((l) => l.dash === CLEARANCE_DASH).flatMap((l) => [l.a, l.b]);
    expect([spread(ends.map((q) => q.x)), spread(ends.map((q) => q.y))]).toEqual(mount === "turned_over" ? [[1400, 2600], [BASE - 230, BASE - 80]] : [[1770, 1920], [BASE - 600, BASE + 600]]);
    const body = lines(m, "sec").filter(l => l.dash !== CLEARANCE_DASH);
    m.ok({ type: "set_view_properties", viewId: "sec", props: { showClearanceOutlines: false } });
    expect(lines(m, "sec")).toEqual(body);
  });
});
