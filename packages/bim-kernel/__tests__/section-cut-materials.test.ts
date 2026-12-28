/**
 * @jest-environment node
 *
 * A section with `cutFill: "material"` fills each layer of a cut wall, slab or roof by its own material. Before this,
 * every cut below was one grey (`drawCutShape`'s role grey), whatever its layers were and whatever the view was set to.
 */
import { buildSheetSceneFor, buildViewScene, documentRestoreRefusal, paperToModel, resolveViewProps, sheetDependsOn, VIEW_CUT_FILL_FEATURE, type ModelState, type Vec2, type ViewElement } from "../src";
import { materialCutLook } from "../src/drawing/cut-materials";
import { withModelStatePacks } from "../src/packs";
import { twoLevels, type Log } from "./a13a-fixtures";

const SOLID = 0.76;
const LAYERS = [
  { id: "project.plaster", thicknessMm: 100 },
  { id: "project.studs", thicknessMm: 50 },
  { id: "project.board", thicknessMm: 150 },
] as const;
/** Shades that no other fill in these views has. Under a pattern they print at half strength: 0.95 and 0.8. */
const MATERIALS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  "project.plaster": { planCutFill: 0.7 },
  "project.studs": { planCutFill: 0.9, pattern: "insulation" },
  "project.board": { planCutFill: 0.6, planCutHatch: "diagonal" },
};

function base(): Log {
  const m = twoLevels("section-cut-materials");
  for (const [id, more] of Object.entries(MATERIALS)) m.ok({ type: "save_catalog_entry", entry: { type: "material", id, name: id, category: "sample", color: "#999999", ...more } });
  m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.set", name: "Set", layers: LAYERS.map((l) => ({ materialId: l.id, thicknessMm: l.thicknessMm })) } });
  return m;
}

/** A wall running east, 300 thick, 3 m high: its left face is north. */
function wall(values: Readonly<Record<string, string>> = { "material.layer_set": "project.set", "material.exterior_side": "left" }): Log {
  const m = base();
  m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }], closed: false, size: { thicknessMm: 300, heightMm: 3000 } });
  if (Object.keys(values).length > 0) m.ok({ type: "set_element_values", elementIds: ["w-1"], values });
  return m;
}

/** A section across it, south to north at x = 3000. Along the cut the wall's centre line is at 1000 and its left face at 1150. */
function cut(m: Log, props: Readonly<Record<string, unknown>> = {}): void {
  m.ok({ type: "create_view", viewId: "cut", name: "Cut", viewType: "section", crop: { min: { x: 0, y: -500 }, max: { x: 2000, y: 3500 } }, props: { scale: 10, detailLevel: "fine", cutFill: "material", section: { start: { x: 3000, y: -1000 }, end: { x: 3000, y: 1000 }, direction: 1, depthMm: 100 }, ...props } });
}

const round = (v: number) => Math.round(v * 10) / 10 + 0;
interface Fill { readonly grey: number; readonly u: readonly [number, number]; readonly v: readonly [number, number] }

function read(model: ModelState) {
  return withModelStatePacks(model, () => {
    const { scene, frame } = buildViewScene(model, "cut");
    const fills = scene.primitives.flatMap((p): Fill[] => {
      if (p.kind !== "fill" || p.grey <= 0.5 || p.grey >= 1) return [];
      const pts = p.points.map((q) => paperToModel(frame, q));
      const [us, vs] = [pts.map((q) => q.x), pts.map((q) => q.y)];
      return [{ grey: round(p.grey * 100) / 100, u: [round(Math.min(...us)), round(Math.max(...us))], v: [round(Math.min(...vs)), round(Math.max(...vs))] }];
    });
    const lines = scene.primitives.flatMap((p): Array<{ a: Vec2; b: Vec2; dash: boolean }> => (p.kind === "line" && p.pen === "thin" ? [{ a: paperToModel(frame, p.a), b: paperToModel(frame, p.b), dash: p.dash !== undefined }] : []));
    return { fills, lines };
  });
}
const strips = (m: Log) => read(m.head).fills.filter((f) => f.grey !== SOLID);
/** Slanted strokes in the wall: layer joints, faces and level lines are plumb or level, and the level head is beside it. */
const slanted = (m: Log) => read(m.head).lines.filter(({ a, b }) => Math.abs(a.x - b.x) > 1 && Math.abs(a.y - b.y) > 1 && [a, b].every((q) => q.x > 849 && q.x < 1151));

describe("a cut wall filled by material", () => {
  it("fills each layer at its own place across the wall, from the face the first layer is on", () => {
    const m = wall();
    cut(m);
    expect(strips(m)).toEqual([
      { grey: 0.7, u: [1050, 1150], v: [0, 3000] },
      { grey: 0.95, u: [1000, 1050], v: [0, 3000] },
      { grey: 0.8, u: [850, 1000], v: [0, 3000] },
    ]);
    const other = wall({ "material.layer_set": "project.set", "material.exterior_side": "right" });
    cut(other);
    expect(strips(other).map((f) => [f.grey, ...f.u])).toEqual([[0.7, 850, 950], [0.95, 950, 1000], [0.8, 1000, 1150]]);
  });

  it("lays each material's own pattern inside its own layer", () => {
    const m = wall();
    cut(m);
    const strokes = slanted(m);
    const within = (lo: number, hi: number) => strokes.filter(({ a, b }) => Math.min(a.x, b.x) >= lo - 0.1 && Math.max(a.x, b.x) <= hi + 0.1).length;
    expect(within(850, 1000)).toBeGreaterThan(20);
    expect(within(1000, 1050)).toBeGreaterThan(20);
    // The plaster states no pattern, and no stroke crosses a joint.
    expect(within(1050, 1150)).toBe(0);
    expect(within(850, 1000) + within(1000, 1050)).toBe(strokes.length);
  });

  it("keeps one grey by default, at medium detail and at small scales", () => {
    for (const props of [{ cutFill: undefined }, { cutFill: "solid" }, { detailLevel: "medium" }, { scale: 96 }]) {
      const m = wall();
      cut(m, props);
      expect(strips(m)).toEqual([]);
      expect(slanted(m)).toEqual([]);
      expect(read(m.head).fills.some((f) => f.grey === SOLID && f.u[0] === 850 && f.u[1] === 1150)).toBe(true);
    }
  });

  it("leaves an opening clear", () => {
    const m = wall();
    m.ok({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "opening", hostId: "w-1", s: 3000, side: 1, size: { widthMm: 1200, heightMm: 1200 }, values: { "opening.sill_mm": 900 } });
    cut(m);
    expect(strips(m).filter((f) => f.grey === 0.7).map((f) => f.v).sort((a, b) => a[0] - b[0])).toEqual([[0, 900], [2100, 3000]]);
  });

  it("guesses nothing: no side, layers that don't fit, or a material the model lacks stay grey", () => {
    const noSide = wall({ "material.layer_set": "project.set" });
    cut(noSide);
    expect(strips(noSide)).toEqual([]);
    // As thick from both faces, but not the same materials: only a side can say which is where.
    const mirrored = base();
    mirrored.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.even", name: "Even", layers: ["project.plaster", "project.studs", "project.board"].map((materialId) => ({ materialId, thicknessMm: 100 })) } });
    mirrored.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }], closed: false, size: { thicknessMm: 300, heightMm: 3000 } });
    mirrored.ok({ type: "set_element_values", elementIds: ["w-1"], values: { "material.layer_set": "project.even" } });
    cut(mirrored);
    expect(strips(mirrored)).toEqual([]);
    mirrored.ok({ type: "set_element_values", elementIds: ["w-1"], values: { "material.exterior_side": "left" } });
    expect(strips(mirrored)).toHaveLength(3);
    const unfit = wall();
    unfit.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.set", name: "Set", layers: [{ materialId: "project.plaster", thicknessMm: 100 }] } });
    cut(unfit);
    expect(strips(unfit)).toEqual([]);
  });

  it("draws a wall with no layers as its own material", () => {
    const m = wall({ "material.id": "project.board" });
    cut(m);
    expect(strips(m)).toEqual([{ grey: 0.8, u: [850, 1150], v: [0, 3000] }]);
    const plain = wall({});
    cut(plain);
    expect(strips(plain)).toEqual([]);
  });
});

it("reprints a placed section when a material it fills with changes", () => {
  const m = wall();
  const section = { start: { x: 3000, y: -1000 }, end: { x: 3000, y: 1000 }, direction: 1, depthMm: 100 };
  cut(m, { level: "Level 1", section });
  m.ok({ type: "create_sheet", sheetId: "sheet", number: "A-1", name: "Details" });
  m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "cut", center: { x: 400, y: 300 } });
  const greys = () => withModelStatePacks(m.head, () => buildSheetSceneFor(m.head, "sheet", { projectName: "Sample" }).primitives.flatMap((p) => (p.kind === "fill" ? [Math.round(p.grey * 100) / 100] : [])));
  expect(greys()).toContain(0.7);
  m.ok({ type: "save_catalog_entry", entry: { type: "material", id: "project.plaster", name: "project.plaster", category: "sample", color: "#999999", planCutFill: 0.83 } });
  expect(greys()).toContain(0.83);
  expect(greys()).not.toContain(0.7);
});

it("tells the print dialog that an unsaved material or layer set edit reaches the sheet, and no such thing for a plain section", () => {
  // The dialog counts the pending edits a sheet depends on (`sheetDependsOn`); a scene rebuilt from the cache can't show a miss.
  const section = { start: { x: 3000, y: -1000 }, end: { x: 3000, y: 1000 }, direction: 1, depthMm: 100 };
  const reaches = (cutFill: string) => {
    const m = wall();
    cut(m, { level: "Level 1", section, cutFill });
    m.ok({ type: "create_sheet", sheetId: "sheet", number: "A-1", name: "Details" });
    m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "cut", center: { x: 400, y: 300 } });
    const depends = sheetDependsOn(m.head, "sheet");
    const records = Object.values(m.head.elements).filter((el) => el.kind === "service_catalog");
    return Object.fromEntries(records.map((el) => [el.id, depends(el.id, el)]));
  };
  expect(reaches("material")).toEqual({ "etype:material:PROJECT.PLASTER": true, "etype:material:PROJECT.STUDS": true, "etype:material:PROJECT.BOARD": true, "etype:layer_set:PROJECT.SET": true });
  expect(reaches("solid")).toEqual({ "etype:material:PROJECT.PLASTER": false, "etype:material:PROJECT.STUDS": false, "etype:material:PROJECT.BOARD": false, "etype:layer_set:PROJECT.SET": false });
});

describe("a cut slab filled by material", () => {
  it("fills its layers down from the top, with a line at each joint", () => {
    const m = base();
    m.ok({ type: "create_element", elementId: "s", levelId: "L1", kind: "slab", placement: { kind: "area", outline: [{ x: 0, y: -800 }, { x: 6000, y: -800 }, { x: 6000, y: 800 }, { x: 0, y: 800 }] }, size: { thicknessMm: 300 }, values: { "material.layer_set": "project.set" } });
    cut(m);
    expect(strips(m)).toEqual([
      { grey: 0.7, u: [200, 1800], v: [-100, 0] },
      { grey: 0.95, u: [200, 1800], v: [-150, -100] },
      { grey: 0.8, u: [200, 1800], v: [-300, -150] },
    ]);
    const joints = () => read(m.head).lines.filter(({ a, b, dash }) => !dash && Math.abs(a.y - b.y) < 0.1 && Math.abs(Math.abs(a.x - b.x) - 1600) < 1).map(({ a }) => round(a.y));
    expect(joints()).toEqual([-100, -150]);
    m.ok({ type: "set_view_properties", viewId: "cut", props: { cutFill: "solid" } });
    expect(joints()).toEqual([]);
    expect(strips(m)).toEqual([]);
  });
});

it("carries a slab's structure on below it, and draws nothing where that is no more than its underside", () => {
  const m = base();
  m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.set", name: "Set", layers: LAYERS.map((l) => ({ materialId: l.id, thicknessMm: l.thicknessMm, ...(l.id === "project.board" ? { function: "structure" } : {}) })) } });
  m.ok({ type: "create_element", elementId: "s", levelId: "L1", kind: "slab", placement: { kind: "area", outline: [{ x: 0, y: -800 }, { x: 6000, y: -800 }, { x: 6000, y: 800 }, { x: 0, y: 800 }] }, size: { thicknessMm: 300 }, values: { "material.layer_set": "project.set" } });
  cut(m);
  expect(strips(m).map((f) => f.v)).toEqual([[-100, 0], [-150, -100], [-300, -150]]);
});

describe("a material's cut look", () => {
  const mat = { id: "project.x", name: "X", color: "#808080" };
  it("is its own fill and hatch, else its colour's shade and its pattern's hatch", () => {
    expect(materialCutLook({ ...mat, planCutFill: 0.8, planCutHatch: "cross", pattern: "wood" })).toEqual({ grey: 0.9, hatch: "crosshatch" });
    expect(materialCutLook({ ...mat, pattern: "concrete" })).toEqual({ grey: expect.closeTo(0.751, 3), hatch: "concrete" });
    expect(materialCutLook({ ...mat, pattern: "concrete", planCutHatch: "solid" }).hatch).toBe("solid");
    expect(materialCutLook({ ...mat, planCutHatch: "none", planCutFill: 0.2 })).toEqual({ grey: 1, hatch: "solid" });
  });
});

describe("the setting", () => {
  it("is refused while the model server is older, on a view and on undo", () => {
    const older = (feature: string) => feature !== VIEW_CUT_FILL_FEATURE;
    const m = wall();
    cut(m);
    expect(m.refused({ type: "set_view_properties", viewId: "cut", props: { cutFill: "solid" } }, older)).toMatch(/older version/);
    const view = m.head.elements.cut;
    expect(view && documentRestoreRefusal(view, view)).toBeNull();
  });

  it("belongs to a view template's detail group", () => {
    const m = wall();
    cut(m, { cutFill: "solid" });
    m.ok({ type: "create_view_template", viewTemplateId: "t", name: "Details", locks: ["detail_level"], props: { scale: 10, detailLevel: "fine", cutFill: "material" } });
    m.ok({ type: "set_view_properties", viewId: "cut", props: { viewTemplateId: "t" } });
    expect(resolveViewProps(m.head.elements, m.head.elements.cut as ViewElement).props.cutFill).toBe("material");
    expect(strips(m)).toHaveLength(3);
  });
});
