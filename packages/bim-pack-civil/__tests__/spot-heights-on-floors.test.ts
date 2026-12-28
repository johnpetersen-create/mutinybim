/**
 * @jest-environment node
 *
 * What a spot elevation on a plan reads where nothing it is tied to has a
 * height of its own to print. An untied one read the site's ground on every
 * floor, and one tied to a room, a column or an opening read its middle.
 */
import {
  asElementId,
  DEFAULT_SETTINGS,
  dimensionLabels,
  dimensionValues,
  executeCommand,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type DrawingItem,
  type ModelState,
  type Revision,
  type Vec2,
  type ViewElement,
} from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_PACK, IMPORT_LANDXML_SURFACES } from "../src";

const FT = 304.8;
const SET = PackSet.create([CIVIL_PACK]);
/** Flat ground 2 ft below project zero, over x and y from 0 to 100 ft. */
const GROUND = `<?xml version="1.0"?><LandXML version="1.2"><Units><Imperial linearUnit="foot"/></Units><Surfaces>
<Surface name="Finished Grade"><Definition surfType="TIN"><Pnts><P id="1">0 0 -2</P><P id="2">100 0 -2</P><P id="3">100 100 -2</P><P id="4">0 100 -2</P></Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface>
</Surfaces></LandXML>`;
const L2 = 14;
const pt = (x: number, y: number): Vec2 => ({ x: x * FT, y: y * FT });
const box = (x0: number, y0: number, x1: number, y1: number) => [pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)];

/** Records as a model holds them: this add-on set has no command that draws a floor or a wall. */
const record = (id: string, level: string, fields: object) => [asElementId(id), { id: asElementId(id), version: 1, authoredRev: {}, partition: { level, zone: "*", discipline: "architecture" }, ...fields } as unknown as BimElement] as const;
const levelIdOf = (level: string) => (level === "Level 1" ? "L1" : level === "Roof" ? "R" : "L2");
const slab = (id: string, level: string, outline: Vec2[], fields: object = {}, placement: object = {}) =>
  record(id, level, { kind: "slab", outline, thickness: 150, placement: { kind: "area", levelId: levelIdOf(level), outline, offsetMm: 0, vertical: "top", ...placement }, ...fields });
const room = (id: string, level: string, outline: Vec2[], offsetMm = 0) =>
  record(id, level, { kind: "room", number: id, name: id, outline, areaSqM: 1, placement: { kind: "area", levelId: levelIdOf(level), outline, offsetMm, vertical: "bottom" } });

/*
 * Level 2, along x: a floor from 0 to 60 ft with a hole, a recess, a ramp, a
 * demolished topping, a later topping and a hidden one; from 60 ft a room with
 * no floor, then nothing over the ground.
 */
const DRAWN = Object.fromEntries([
  slab("floor-2", "Level 2", box(0, 0, 60, 20), {}, { holes: [box(4, 4, 8, 8), box(14, 4, 18, 8)] }),
  slab("recess", "Level 2", box(14, 4, 18, 8), {}, { offsetMm: -100 }),
  slab("ramp", "Level 2", box(20, 0, 30, 20), {}, { slope: { directionDeg: 0, rise: 0.1 } }),
  slab("topping-old", "Level 2", box(32, 0, 36, 20), { phaseCreated: "phase-existing", phaseDemolished: "phase-new" }, { offsetMm: 200 }),
  slab("topping-later", "Level 2", box(38, 0, 42, 20), { phaseCreated: "phase-later" }, { offsetMm: 300 }),
  slab("canopy", "Level 2", box(44, 0, 48, 20), {}, { offsetMm: 3000 }),
  room("recessed-room", "Level 2", box(12, 2, 20, 10)),
  room("no-floor", "Level 2", box(62, 0, 70, 20), 150),
  room("shaft-room", "Level 2", box(3, 3, 9, 9)),
  slab("pad", "Level 1", box(0, 0, 60, 20)),
  slab("roof-slab", "Roof", box(0, 0, 60, 20)),
  record("wall", "Level 2", { kind: "wall", start: pt(0, 0), end: pt(60, 0), thickness: 200, height: 3000, openings: ["door", "window"], placement: { kind: "line", levelId: "L2", start: pt(0, 0), end: pt(60, 0), startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" } }),
  record("door", "Level 2", { kind: "opening", openingType: "door", mark: "D1", hostId: "wall", offset: 2000, width: 900, height: 2100, position: { x: 2000, y: 0 } }),
  record("window", "Level 2", { kind: "opening", openingType: "window", mark: "W1", hostId: "wall", offset: 5000, width: 900, height: 1200, position: { x: 5000, y: 0 }, placement: { kind: "hosted", hostId: "wall", offsetMm: 5000, sillMm: 900 } }),
  record("column", "Level 2", { kind: "column", material: "steel", position: pt(10, 15), size: { x: 200, y: 200 }, height: 3000, placement: { kind: "point", levelId: "L2", position: pt(10, 15), offsetMm: 50, rotationDeg: 0, vertical: "bottom" } }),
]);

function site(levels: readonly (readonly [string, string, number])[] = [["L1", "Level 1", 0], ["L2", "Level 2", L2], ["R", "Roof", 28]], drawn: Record<string, BimElement> = DRAWN): ModelState {
  const plan = (viewId: string, level: string | undefined, props: object = {}, viewType = "floor_plan") => ({ type: "create_view", viewId, name: viewId, viewType, props: { scale: 50, ...(level ? { level } : {}), ...props } });
  const commands = [
    ...levels.map(([levelId, name, feet]) => ({ type: "create_level", levelId, name, elevationMm: feet * FT })),
    { type: "create_phase", phaseId: "phase-later", name: "Later" },
    { type: IMPORT_LANDXML_SURFACES, landXml: GROUND, levelId: levels[0]?.[0] },
    ...[["curb", 0], ["swale", 78]].map(([id, x]) => ({ type: "civil.create_feature_line", id, name: id, role: "curb_top", vertices: [0, 4].map((d) => ({ xMm: (Number(x) + d) * FT, yMm: FT, elevationMm: 0 })) })),
    ...levels.map(([id, name]) => plan(`plan-${id}`, name)),
    ...(levels.length === 3 ? [
      plan("later", "Level 2", { phaseId: "phase-later" }),
      plan("site", "Level 1", { civilSite: { mode: "grading" } }),
      plan("site-off", "Level 2", { civilSite: { mode: "off" } }),
      plan("site-2", "Level 2", { civilSite: { mode: "utilities" } }),
      plan("floor-hidden", "Level 2", { hiddenElementIds: ["floor-2"] }),
      plan("ceilings", "Level 2", {}, "ceiling_plan"),
      plan("detail", undefined, {}, "detail"),
      { type: "create_ceiling", ceilings: [
        { ceilingId: "lay-in", levelId: "L2", heightMm: 2743.2, outline: box(10, 0, 40, 20) },
        { ceilingId: "exposed", levelId: "L2", form: "open_to_structure", heightMm: 2400, outline: box(78, 0, 90, 20) },
        { ceilingId: "cloud", levelId: "L2", heightMm: 2400, outline: box(14, 4, 18, 8) },
      ] },
    ] : []),
  ] as unknown as Command[];
  return withPackSet(SET, () => withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, c) => {
    const res = executeCommand(m, c);
    if (!res.ok) throw new Error(`${c.type}: ${res.error.message}`);
    return res.model;
  }, { modelId: "spot-floors", revision: 0 as Revision, elements: drawn, connections: [], settings: DEFAULT_SETTINGS })));
}
const drawnSite = site();
/** An older plan that names no level. */
const everything = { ...drawnSite.elements["plan-L1"], id: "everything", props: { scale: 50 } } as unknown as BimElement;
const model: ModelState = { ...drawnSite, elements: { ...drawnSite.elements, everything } };

function read(viewId: string, at: Vec2, elementId?: string, from: ModelState = model): number | string {
  const item = { id: "s", dim: { kind: "spot_elevation", offsetMm: 0, ...(elementId ? { refs: [{ elementId, anchor: "center" }] } : {}) }, points: [at, { x: at.x + 500, y: at.y + 500 }] } as unknown as DrawingItem;
  const view = from.elements[asElementId(viewId)] as ViewElement;
  return withPackSet(SET, () => {
    const [mm] = dimensionValues(from, view, item);
    return mm === undefined ? (dimensionLabels(from, view, item)[0] ?? "") : Math.round((mm / FT) * 1000) / 1000;
  });
}
const mm = (value: number) => Math.round((L2 + value / FT) * 1000) / 1000;
const GRADE = -2;

describe("an untied spot on an upper floor's plan", () => {
  it.each([
    ["the floor", pt(2, 2), L2],
    ["a recess in it, not the floor around it", pt(16, 6), mm(-100)],
    ["a ramp at the arrow, not its top", pt(25, 10), mm(0.1 * 5 * FT)],
    ["the floor under a topping demolished in the plan's phase", pt(34, 10), L2],
    ["the floor under a topping a later phase builds", pt(40, 10), L2],
    ["the floor under a canopy drawn on the same level", pt(46, 10), L2],
    ["the room's own floor where no floor is drawn", pt(65, 10), mm(150)],
  ] as const)("reads %s", (_, at, feet) => {
    expect(read("plan-L2", at)).toBe(feet);
  });

  it.each([["in a hole through the floor", pt(6, 6)], ["off the floor, over the ground", pt(80, 10)]] as const)("%s says it isn't known", (_, at) => {
    expect(read("plan-L2", at)).toBe("EL. ?");
  });

  it("reads the later topping in the later phase's plan, and nothing where the plan hides the floor", () => {
    expect(read("later", pt(40, 10))).toBe(mm(300));
    expect(read("floor-hidden", pt(2, 15))).toBe("EL. ?");
  });
});

it("keeps a raised room's floor when an engineering space follows that room", () => {
  const [id, space] = record("space:no-floor", "Level 2", {
    kind: "space", name: "Office", number: "201", levelId: "L2",
    bounds: { kind: "rooms", roomIds: ["no-floor"] }, origin: { kind: "from_room", roomId: "no-floor" },
  });
  const withSpace = { ...model, elements: { ...model.elements, [id]: space } };
  for (const tie of [undefined, "no-floor", id]) expect(read("plan-L2", pt(66, 10), tie, withSpace)).toBe(mm(150));
});

it("does not read an open-to-structure marker as a ceiling", () => {
  expect(read("ceilings", pt(80, 10))).toBe("EL. ?");
  expect(read("ceilings", pt(16, 6))).toBe(mm(2400));
});

it.each([["recessed-room", pt(16, 6)], ["no-floor", pt(65, 10)], ["shaft-room", pt(6, 6)]] as const)("a spot tied to %s prints what an untied one there prints", (id, at) => {
  expect(read("plan-L2", at, id)).toBe(read("plan-L2", at));
});

it.each(["plan-L2", "detail"])("in %s a column reads its base, a door its threshold and a window its sill", (viewId) => {
  expect(read(viewId, pt(10, 15), "column")).toBe(mm(50));
  expect(read(viewId, { x: 2000, y: 0 }, "door")).toBe(L2);
  expect(read(viewId, { x: 5000, y: 0 }, "window")).toBe(mm(900));
});

it("an add-on's item that stores no height reads the ground at grade, and never takes a floor's height for its own", () => {
  expect(read("plan-L1", pt(80, 10), "swale")).toBe(GRADE);
  expect(read("plan-L1", pt(1, 1), "curb")).toBe("EL. ?");
  expect(read("plan-L2", pt(1, 1), "curb")).toBe("EL. ?");
});

it("in a detail a room reads its own floor and an untied spot has no place to read", () => {
  expect(read("detail", pt(1, 1), "no-floor")).toBe(mm(150));
  expect(read("detail", pt(1, 1))).toBe("EL. ?");
});

it("a roof plan reads the roof, and nothing off it", () => {
  expect(read("plan-R", pt(2, 2))).toBe(28);
  expect(read("plan-R", pt(80, 10))).toBe("EL. ?");
});

it("a ceiling plan reads the ceiling seen from below, tied to a room or not, and never the floor or the ground", () => {
  expect(read("ceilings", pt(25, 10))).toBe(mm(2743.2));
  expect(read("ceilings", pt(16, 6))).toBe(mm(2400));
  expect(read("ceilings", pt(16, 6), "recessed-room")).toBe(mm(2400));
  expect(read("ceilings", pt(65, 10))).toBe("EL. ?");
  expect(read("ceilings", pt(65, 10), "no-floor")).toBe("EL. ?");
});

describe("at grade", () => {
  it("reads the building pad on it and the ground off it", () => {
    expect(read("plan-L1", pt(2, 2))).toBe(0);
    expect(read("plan-L1", pt(80, 10))).toBe(GRADE);
    expect(read("everything", pt(80, 10))).toBe(GRADE);
  });

  it.each(["site", "site-2"])("on a plan that shows the site (%s) reads the ground everywhere, over the pad too", (viewId) => {
    expect(read(viewId, pt(2, 2))).toBe(GRADE);
    expect(read(viewId, pt(80, 10))).toBe(GRADE);
    expect(read(viewId, pt(65, 10), "no-floor")).toBe(GRADE);
  });

  it("reads the floor where the site drawing is switched off", () => {
    expect(read("site-off", pt(2, 2))).toBe(L2);
  });

  it("is the lowest level when none is near project zero", () => {
    const high = site([["A", "Lower", 100], ["B", "Upper", 114]], {});
    expect(read("plan-A", pt(80, 10), undefined, high)).toBe(GRADE);
    expect(read("plan-B", pt(80, 10), undefined, high)).toBe("EL. ?");
  });

  it("isn't guessed when two floors could be the one the site is at", () => {
    const two = site([["A", "Building A Level 1", 0], ["B", "Building B Level 1", 1]], {});
    expect([read("plan-A", pt(80, 10), undefined, two), read("plan-B", pt(80, 10), undefined, two)]).toEqual(["EL. ?", "EL. ?"]);
  });

  it("isn't mistaken for two floors when a datum is drawn near it", () => {
    const datum = site([["A", "Level 1", 0], ["T", "T.O. Footing", -1]], {});
    expect(read("plan-A", pt(80, 10), undefined, datum)).toBe(GRADE);
  });
});

it.each([undefined, "upper"])("reads only the room's active floor and leaves its shaft empty (tie %s)", (tie) => {
  // A tied arrow follows the room's centre. Move the shaft edge past it for the solid control.
  const placed = (levelId: string, edge: number) => site(undefined, Object.fromEntries([record("upper", "Level 2", {
    kind: "room", number: "201", name: "Hall", areaSqM: 1, outline: box(-5, -5, 25, 25),
    placement: { kind: "area", levelId, outline: box(0, 0, 20, 20), holes: [box(8, 8, edge, 12)], vertical: "bottom", offsetMm: 150 },
  })]));
  const upper = placed("L2", 12);
  expect(read("plan-L2", pt(10, 10), tie, upper)).toBe("EL. ?");
  expect(read("plan-L2", pt(10, 10), tie, placed("L2", 9.9))).toBe(mm(150));
  expect(read("plan-L2", pt(10, 10), tie, placed("L1", 9.9))).toBe("EL. ?");
  expect(read("plan-L2", pt(24, 6), undefined, upper)).toBe("EL. ?");
});
