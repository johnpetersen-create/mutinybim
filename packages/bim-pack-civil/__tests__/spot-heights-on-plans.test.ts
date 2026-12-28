/**
 * @jest-environment node
 *
 * A spot elevation on a plan reads the height of the element it is tied to.
 * A wall on an upper floor printed 0'-0", a linked model's floor printed the
 * site's ground, and an add-on item with no height of its own printed 9'-0".
 * Where the height isn't known the label says so.
 */
import {
  asElementId,
  DEFAULT_SETTINGS,
  dimensionLabels,
  dimensionValues,
  executeCommand,
  linkedElementKey,
  withLinkedReferenceModels,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type DrawingItem,
  type LinkedReferenceElement,
  type LinkedReferenceModel,
  type ModelState,
  type Revision,
  type ViewElement,
} from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_PACK, IMPORT_LANDXML_SURFACES } from "../src";

const FT = 304.8;
const SET = PackSet.create([CIVIL_PACK]);
/** Flat ground 2 ft below project zero, over x and y from 0 to 60 ft. */
const GROUND = `<?xml version="1.0"?><LandXML version="1.2"><Units><Imperial linearUnit="foot"/></Units><Surfaces>
<Surface name="Finished Grade"><Definition surfType="TIN"><Pnts><P id="1">0 0 -2</P><P id="2">60 0 -2</P><P id="3">60 60 -2</P><P id="4">0 60 -2</P></Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface>
</Surfaces></LandXML>`;
const L2 = 14 * FT;
const at = { x: 2000, y: 3000 };

/** Records as a model holds them: this add-on set has no command that draws a wall. */
const record = (id: string, y: number, fields: object) => [asElementId(id), { id: asElementId(id), version: 1, authoredRev: {}, start: { x: 0, y }, end: { x: 4000, y }, ...fields } as unknown as BimElement] as const;
const wall = (id: string, y: number, startOffsetMm: number, endOffsetMm: number) => record(id, y, { kind: "wall", thickness: 200, height: 3000, openings: [], partition: { level: "Level 2" }, placement: { kind: "line", levelId: "L2", start: { x: 0, y }, end: { x: 4000, y }, startOffsetMm, endOffsetMm, lateral: "center", vertical: "bottom" } });
const DRAWN = Object.fromEntries([wall("flat", 3000, 0, 0), wall("raised", 5000, 600, 600), wall("sloped", 7000, 0, 1000), record("A", 3000, { kind: "grid", label: "A" })]);

function site(ground: boolean): ModelState {
  const commands = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: L2 },
    ...(ground ? [{ type: IMPORT_LANDXML_SURFACES, landXml: GROUND, levelId: "L1" }] : []),
    ...(["floor_plan", "ceiling_plan", "detail"] as const).map((viewType) => ({ type: "create_view", viewId: viewType, name: viewType, viewType, props: { scale: 50, ...(viewType === "detail" ? {} : { level: "Level 2" }) } })),
  ] as unknown as Command[];
  return withPackSet(SET, () => withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, c) => {
    const res = executeCommand(m, c);
    if (!res.ok) throw new Error(`${c.type}: ${res.error.message}`);
    return res.model;
  }, { modelId: "spot-plans", revision: 0 as Revision, elements: DRAWN, connections: [], settings: DEFAULT_SETTINGS })));
}
const overGround = site(true);
const noGround = site(false);

const spot = (elementId?: string, anchor = "mid", point = at): DrawingItem => ({ id: "s", dim: { kind: "spot_elevation", offsetMm: 0, ...(elementId ? { refs: [{ elementId, anchor }] } : {}) }, points: [point, { x: 2500, y: 3500 }] } as unknown as DrawingItem);
function read(model: ModelState, viewId: string, item: DrawingItem, links: readonly LinkedReferenceModel[] = []) {
  const view = model.elements[asElementId(viewId)] as ViewElement;
  return withPackSet(SET, () => withLinkedReferenceModels(links, () => ({ values: dimensionValues(model, view, item), prints: dimensionLabels(model, view, item)[0] })));
}

/**
 * An element of a linked file drawn in feet, as the host lists it: its corners scaled to millimetres, turned 30 degrees,
 * lifted 14 ft and boxed. `z` is the file's own height in feet.
 */
function linked(globalId: string, ifcClass: string, size: readonly [number, number], z: readonly [number, number], kind?: string): LinkedReferenceElement {
  const turn = Math.PI / 6;
  const hull = [[0, 0], [size[0], 0], [size[0], size[1]], [0, size[1]]].flatMap(([x = 0, y = 0]) => [(x * Math.cos(turn) - y * Math.sin(turn)) * FT, (x * Math.sin(turn) + y * Math.cos(turn)) * FT]);
  const xs = hull.filter((_, i) => i % 2 === 0);
  const ys = hull.filter((_, i) => i % 2 === 1);
  return { globalId, name: globalId, ifcClass, ...(kind ? { kind } : {}), hull, box: [Math.min(...xs), Math.min(...ys), z[0] * FT + L2, Math.max(...xs), Math.max(...ys), z[1] * FT + L2] };
}
const LINK: LinkedReferenceModel = { modelId: "arch", label: "Architect", elements: [
  linked("wall", "IFCWALL", [20, 0.5], [0, 10]),
  linked("floor", "IFCSLAB", [20, 20], [-0.5, 0]),
  linked("ceiling", "IFCCOVERING", [20, 20], [9, 9.1]),
  linked("column", "IFCCOLUMN", [1, 1], [0, 10]),
  linked("pipe", "IFCPIPESEGMENT", [20, 0.5], [8, 8.5]),
  linked("falling-pipe", "IFCPIPESEGMENT", [20, 0.5], [7, 8.5]),
  linked("roof", "IFCSLAB", [20, 20], [10, 10.5], "roof"),
  linked("ramp", "IFCSLAB", [20, 20], [0, 3]),
  linked("stair", "IFCSTAIR", [10, 4], [0, 10]),
] };
const key = (globalId: string) => linkedElementKey({ sourceId: "arch", globalId });

describe.each(["floor_plan", "ceiling_plan", "detail"])("a spot elevation in a %s", (viewId) => {
  describe.each([["over ground", overGround], ["with no ground", noGround]] as const)("%s", (_, model) => {
    it("on an upper floor's wall reads the wall's base", () => {
      expect(read(model, viewId, spot("flat")).values).toEqual([expect.closeTo(L2, 3)]);
      expect(read(model, viewId, spot("flat")).prints).toBe(`EL. +14'-0"`);
      expect(read(model, viewId, spot("raised")).values).toEqual([expect.closeTo(L2 + 600, 3)]);
    });

    it.each([["start", 0], ["mid", 500], ["end", 1000]] as const)("on a wall with a sloping base reads it at the wall's %s", (anchor, offset) => {
      expect(read(model, viewId, spot("sloped", anchor)).values).toEqual([expect.closeTo(L2 + offset, 3)]);
    });

    it("on a grid line, which has no height, says so", () => {
      expect(read(model, viewId, spot("A"))).toEqual({ values: [], prints: "EL. ?" });
    });

    it.each([["wall", 14], ["floor", 14], ["ceiling", 23], ["column", 14], ["pipe", 22.25]] as const)("on a linked %s, from a file in feet that is turned and lifted, reads its height in this project", (id, feet) => {
      expect(read(model, viewId, spot(key(id), "center"), [LINK]).values).toEqual([expect.closeTo(feet * FT, 3)]);
    });

    it.each(["roof", "ramp", "stair", "falling-pipe", "gone"])("on a linked %s, whose height isn't known, says so", (id) => {
      expect(read(model, viewId, spot(key(id), "center"), [LINK])).toEqual({ values: [], prints: "EL. ?" });
    });

    it("on a linked element whose model isn't loaded, says so", () => {
      expect(read(model, viewId, spot(key("floor"), "center"))).toEqual({ values: [], prints: "EL. ?" });
    });
  });
});

it("an add-on's item with no height of its own reads the ground on a plan, and never the stand-in 9'-0\"", () => {
  const ground = Object.values(overGround.elements).find((el) => "name" in el && el.name === "Finished Grade");
  if (!ground) throw new Error("no ground");
  expect(read(overGround, "floor_plan", spot(ground.id, "center")).values).toEqual([expect.closeTo(-2 * FT, 3)]);
  // A detail isn't a place on the ground.
  expect(read(overGround, "detail", spot(ground.id, "center"))).toEqual({ values: [], prints: "EL. ?" });
  // Off the ground there is nothing to read either.
  const off = { ...spot(ground.id, "center"), dim: { kind: "spot_elevation", offsetMm: 0 }, points: [{ x: -90000, y: 0 }, { x: 0, y: 0 }] } as unknown as DrawingItem;
  expect(read(overGround, "floor_plan", off)).toEqual({ values: [], prints: "EL. ?" });
});

it.each(["floor_plan", "ceiling_plan"])("a spot tied to nothing on an upper floor's %s doesn't print the ground far below it", (viewId) => {
  expect(read(overGround, viewId, spot())).toEqual({ values: [], prints: "EL. ?" });
});
