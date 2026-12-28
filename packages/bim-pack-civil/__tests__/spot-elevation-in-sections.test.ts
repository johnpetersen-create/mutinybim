/**
 * @jest-environment node
 *
 * A spot elevation in a section or an elevation reads the height it is placed
 * at. Its points are (along the cut, height), and they used to be read as a
 * plan position: where the site has ground at that position the label printed
 * the ground's height. A ceiling clicked at 8'-10 3/8" over ground 2 ft down printed -2'-0".
 */
import {
  asElementId,
  DEFAULT_SETTINGS,
  dimensionLabels,
  dimensionValues,
  executeCommand,
  linkedElementKey,
  withUpgradePolicy,
  type Command,
  type DrawingItem,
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
const PLACED = 106.375 * 25.4; // 8'-10 3/8"
const cut = { start: { x: 0, y: 5000 }, end: { x: 15000, y: 5000 }, depthMm: 3000, direction: 1 };

function site(): ModelState {
  const views = (["floor_plan", "ceiling_plan", "section", "elevation", "detail"] as const).map((viewType): Command => ({
    type: "create_view", viewId: viewType, name: viewType, viewType, crop: { min: { x: 0, y: -1000 }, max: { x: 15000, y: 9000 } },
    props: { scale: 50, ...(viewType === "section" || viewType === "elevation" ? { section: cut } : viewType === "detail" ? {} : { level: "Level 1" }) },
  } as Command));
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: IMPORT_LANDXML_SURFACES, landXml: GROUND, levelId: "L1" } as unknown as Command,
    { type: "create_ceiling", ceilings: [{ ceilingId: "nine", levelId: "L1", heightMm: 2743.2, outline: [{ x: 1000, y: 4000 }, { x: 4000, y: 4000 }, { x: 4000, y: 6000 }, { x: 1000, y: 6000 }] }] },
    ...views,
  ];
  return withPackSet(SET, () => withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, c) => {
    const res = executeCommand(m, c);
    if (!res.ok) throw new Error(`${c.type}: ${res.error.message}`);
    return res.model;
  }, { modelId: "spot-frames", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS })));
}

const model = site();
const spot = (refs?: unknown): DrawingItem => ({ id: "s", dim: { kind: "spot_elevation", offsetMm: 0, ...(refs ? { refs } : {}) }, points: [{ x: 2000, y: PLACED }, { x: 2500, y: 3000 }] } as unknown as DrawingItem);
function read(viewId: string, item: DrawingItem) {
  const view = model.elements[asElementId(viewId)] as ViewElement;
  return withPackSet(SET, () => ({ values: dimensionValues(model, view, item), prints: dimensionLabels(model, view, item)[0] }));
}

describe.each(["section", "elevation"])("a spot elevation in the %s view, over a site with ground", (viewId) => {
  it("reads the height of its own point", () => {
    expect(read(viewId, spot()).values).toEqual([PLACED]);
    expect(read(viewId, spot()).prints).toBe(`EL. +8'-10 3/8"`);
  });

  it("reads the same height on a linked model's element, which keeps the point it was placed at", () => {
    const elementId = linkedElementKey({ sourceId: "arch", globalId: "0abcdefghijklmnopqrstu" } as never);
    expect(read(viewId, spot([{ elementId, anchor: "mid" }])).values).toEqual([PLACED]);
  });

  it("reads an element at 9'-0\"", () => {
    expect(read(viewId, spot([{ elementId: "nine", anchor: "center" }])).values).toEqual([2743.2]);
  });
});

it("a detail has no height to read, so the label says so and doesn't print the ground's", () => {
  expect(read("detail", spot())).toEqual({ values: [], prints: "EL. ?" });
});

it("a floor plan at grade still reads the ground under the point", () => {
  expect(read("floor_plan", spot()).values).toEqual([-2 * FT]);
  expect(read("floor_plan", spot()).prints).toBe(`EL. -2'-0"`);
});

it("a ceiling plan reads the ceiling over the point, and says so where there is none", () => {
  const over = { ...spot(), points: [{ x: 2000, y: 5000 }, { x: 2500, y: 5500 }] } as unknown as DrawingItem;
  expect(read("ceiling_plan", over)).toEqual({ values: [2743.2], prints: `EL. +9'-0"` });
  expect(read("ceiling_plan", spot())).toEqual({ values: [], prints: "EL. ?" });
});

it.each(["floor_plan", "ceiling_plan", "detail"])("a %s reads a ceiling at exactly 9'-0\" at its own height, not the ground's", (viewId) => {
  expect(read(viewId, spot([{ elementId: "nine", anchor: "center" }]))).toEqual({ values: [2743.2], prints: `EL. +9'-0"` });
});

it("a new spot elevation can still be tied to the ground, and reads its height", () => {
  const ground = Object.values(model.elements).find((el) => "name" in el && el.name === "Finished Grade");
  if (!ground) throw new Error("no ground");
  const done = withPackSet(SET, () => withUpgradePolicy(() => true, () => executeCommand(model, {
    type: "add_drawing_item", itemId: "s", ownerId: "floor_plan", shape: "dimension", points: [{ x: 6000, y: 6000 }, { x: 6500, y: 6500 }],
    dim: { kind: "spot_elevation", offsetMm: 0, refs: [{ elementId: ground.id, anchor: "center" }, null] },
  } as Command)));
  if (!done.ok) throw new Error(done.error.message);
  const values = withPackSet(SET, () => dimensionValues(done.model, done.model.elements[asElementId("floor_plan")] as ViewElement, done.model.elements[asElementId("s")] as DrawingItem));
  expect(values).toEqual([expect.closeTo(-2 * FT, 3)]);
});
