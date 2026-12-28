/** @jest-environment node */
import { DEFAULT_SETTINGS, asElementId, commandSchema, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision, type Vec2 } from "@permitzip/bim-kernel";
import { PackSet, runPackLint } from "@permitzip/bim-pack";
import { CIVIL_PACK, CREATE_FEATURE_LINE, SITE_LAYOUT_CLASS, evaluateSiteStatistics, evaluateSweptPath } from "../src";

// An early site plan: a gatehouse and a workshop 400 ft apart, drawn as rooms or spaces with no floor slab yet.
// The 6 ft gatehouse fits wholly under an SU-30, which is 8 ft wide and 30 ft long.
const FT = 304.8;
const set = PackSet.create([CIVIL_PACK]);
const BUILDINGS = { gatehouse: [60, -3, 66, 3], workshop: [60, 400, 100, 440] } as const;
type Building = keyof typeof BUILDINGS;
/** A linked room has a space made from it. An upstairs room is on Level 2. */
type DrawnAs = "room" | "linked room" | "space" | "slab" | "upstairs room";
type Drawing = readonly (readonly [Building, DrawnAs])[];

const turned = (xFt: number, yFt: number, deg: number): Vec2 => {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  return { x: (xFt * c - yFt * s) * FT, y: (xFt * s + yFt * c) * FT };
};
const box = ([x0, y0, x1, y1]: readonly [number, number, number, number], deg: number) =>
  [turned(x0, y0, deg), turned(x1, y0, deg), turned(x1, y1, deg), turned(x0, y1, deg)];

function draw(id: Building, as: DrawnAs, deg: number): Command[] {
  const outline = box(BUILDINGS[id], deg);
  if (as === "slab") return [{ type: "create_element", elementId: `slab-${id}`, levelId: "L1", kind: "slab", typeId: "slab-type", placement: { kind: "area", outline }, size: { thicknessMm: 150 } }];
  if (as === "space") return [{ type: "create_space", spaces: [{ spaceId: id, levelId: "L1", number: id, name: id, outline }] }];
  return [
    { type: "add_architecture", levelId: as === "upstairs room" ? "L2" : "L1", walls: [], openings: [], casework: [], rooms: [{ roomId: id, number: id, name: id, outline }] },
    ...(as === "linked room" ? [{ type: "make_spaces_from_rooms", roomIds: [id] } as Command] : []),
  ];
}

function site(drawing: Drawing, deg = 0): ModelState {
  const zone = (zoneId: string, purpose: string, at: readonly [number, number, number, number]): Command =>
    ({ type: "create_zone", zoneId, name: zoneId, purpose, outline: { levelId: "L1", outline: box(at, deg) } });
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
    { type: "create_element_type", typeId: "slab-type", name: "Slab", forKinds: ["slab"], values: {} },
    zone("setback", SITE_LAYOUT_CLASS.setback, [-20, 20, 220, 480]),
    zone("easement", SITE_LAYOUT_CLASS.easement, [-20, -10, 220, 10]),
    commandSchema.parse({
      type: CREATE_FEATURE_LINE, id: "drive", name: "SU-30", role: "swept_path", closed: false, levelId: "L1",
      vertices: [0, 150].map((x) => { const p = turned(x, 0, deg); return { xMm: p.x, yMm: p.y, elevationMm: 0 }; }),
    }) as Command,
    ...drawing.flatMap(([id, as]) => draw(id, as, deg)),
  ];
  return withUpgradePolicy(() => true, () => commands.reduce<ModelState>((model, command) => {
    const next = executeCommand(model, command);
    if (!next.ok) throw new Error(`${command.type}: ${next.error.message}`);
    return next.model;
  }, { modelId: "early-site", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }));
}

const read = (model: ModelState) => {
  const path = evaluateSweptPath(model, { vehicle: "su_30", featureLineId: "drive" });
  const stats = evaluateSiteStatistics(model);
  return {
    truck: path.conflicts.map((c) => c.obstacleId), truckPass: path.pass,
    setback: stats.setbacks.encroachments.map((e) => e.buildingId), easement: stats.easements.flatMap((e) => e.buildingConflictIds),
  };
};
const hit = (id: string) => ({ truck: [id], truckPass: false, setback: [id], easement: [id] });
const CLEAR = { truck: [], truckPass: true, setback: [], easement: [] };
const footprintSqFt = (drawing: Drawing) => evaluateSiteStatistics(site(drawing)).buildingFootprintSqFt;

describe("buildings drawn without a floor slab", () => {
  describe.each([0, 17, 45, 133.7])("with the site turned %d degrees", (deg) => {
    test.each([["room", "room"], ["space", "space"], ["space", "room"], ["room", "space"], ["linked room", "room"], ["linked room", "linked room"]] as const)("a %s under the truck is found alone, before and after a far %s", (near, far) => {
      expect(read(site([["gatehouse", near]], deg))).toEqual(hit("gatehouse"));
      expect(read(site([["gatehouse", near], ["workshop", far]], deg))).toEqual(hit("gatehouse"));
      expect(read(site([["workshop", far], ["gatehouse", near]], deg))).toEqual(hit("gatehouse"));
    });

    test.each(["room", "space", "linked room"] as const)("a far %s does not matter", (far) => {
      expect(read(site([["workshop", far]], deg))).toEqual(CLEAR);
    });
  });

  test("the check names the building the truck hits, whichever was drawn first", () => {
    for (const order of [["gatehouse", "workshop"], ["workshop", "gatehouse"]] as const) {
      const found = runPackLint(site(order.map((id) => [id, "room"] as const)), set);
      expect(found.filter((f) => f.rule === "civil.swept_path_conflict").map((f) => f.elementIds)).toEqual([["drive", "gatehouse"]]);
    }
  });

  test("a room upstairs is not in the way", () => {
    expect(read(site([["workshop", "room"], ["gatehouse", "upstairs room"]]))).toEqual(CLEAR);
  });

  test("a room counts once in the building footprint, with or without a space", () => {
    expect(footprintSqFt([["gatehouse", "room"], ["workshop", "room"]])).toBeCloseTo(1636, 0);
    expect(footprintSqFt([["gatehouse", "linked room"], ["workshop", "linked room"]])).toBeCloseTo(1636, 0);
  });

  test("a room nested in a suite is in the way, and adds no area to the suite", () => {
    const model = site([["workshop", "space"], ["gatehouse", "linked room"]]);
    const elements = Object.fromEntries(Object.values(model.elements).map((el) =>
      [el.id, el.kind === "space" && el.bounds.kind === "rooms" ? { ...el, parentId: asElementId("workshop") } : el]));
    expect(read({ ...model, elements })).toEqual(hit("gatehouse"));
    expect(evaluateSiteStatistics({ ...model, elements }).buildingFootprintSqFt).toBeCloseTo(1600, 0);
  });

  test("a drawn space over rooms with spaces of their own counts the floor once", () => {
    const suite: Command = { type: "create_space", spaces: [{ spaceId: "suite", levelId: "L1", number: "S", name: "suite", outline: box([60, 400, 100, 440], 0) }] };
    const next = withUpgradePolicy(() => true, () => executeCommand(site([["workshop", "linked room"]]), suite));
    if (!next.ok) throw new Error(next.error.message);
    expect(evaluateSiteStatistics(next.model).buildingFootprintSqFt).toBeCloseTo(1600, 0);
  });

  test("a room with a stated area and no outline keeps its area beside a drawn space", () => {
    const model = site([["workshop", "space"], ["gatehouse", "linked room"]]);
    const elements = Object.fromEntries(Object.values(model.elements).map((el) => [el.id, el.kind === "room" ? { ...el, outline: [], areaSqM: 10 } : el]));
    expect(evaluateSiteStatistics({ ...model, elements }).buildingFootprintSqFt).toBeCloseTo(1707.6, 0);
  });

  test("floor slabs still stand for the building, without counting its rooms again", () => {
    const drawing: Drawing = [["workshop", "slab"], ["workshop", "room"], ["gatehouse", "room"], ["gatehouse", "slab"]];
    expect(read(site(drawing))).toEqual(hit("slab-gatehouse"));
    expect(footprintSqFt(drawing)).toBeCloseTo(1636, 0);
  });
});
