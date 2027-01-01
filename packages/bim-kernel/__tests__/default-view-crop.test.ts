/**
 * @jest-environment node
 *
 * A view created with no crop frames what it draws. Two ways it did not:
 *
 * - A plan was measured from its own level's elements, while it draws the grid
 *   lines of every level: an upper floor with nothing on it yet took a 60 x
 *   60 ft box at the origin and printed blank wherever the grid stood.
 * - A section always ran from 6 in. below its level to 30 ft above it, so a
 *   taller building lost its upper storeys without a word. "Fit crop to
 *   content" and a section with its crop off were cut at the same height.
 *
 * Controls: a low building's section and a plan holding its own grid keep the
 * crop they always had, and another building on the site stretches neither.
 */
import { applyChangeset, buildViewScene, canonicalJson, DEFAULT_PLAN_CROP, DEFAULT_SETTINGS, fitCrop, levelContentExtent, viewWindowIn, type ModelState, type SectionGraphicsFrame, type Vec2, type ViewElement } from "../src";
import { Log } from "./a13a-fixtures";
import { sectionFrame } from "../src/drawing/section-cuts";

const FT = 304.8;
const ft = (n: number) => Math.round(n * FT);
/** Where the building stands: nowhere near the 60 x 60 ft default box. */
const C = { x: ft(400), y: ft(250) };
const at = (radiusFt: number, turn: number, c: Vec2 = C): Vec2 => ({ x: Math.round(c.x + ft(radiusFt) * Math.cos(turn * 2 * Math.PI)), y: Math.round(c.y + ft(radiusFt) * Math.sin(turn * 2 * Math.PI)) });
const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: C.x + ft(x0), y: C.y + ft(y0) }, { x: C.x + ft(x1), y: C.y + ft(y0) }, { x: C.x + ft(x1), y: C.y + ft(y1) }, { x: C.x + ft(x0), y: C.y + ft(y1) }];

/** Levels every 14 ft from `baseFt`, named Level 1 up. */
function site(storeys: number, baseFt = 0): Log {
  const m = new Log({ modelId: "default-crop", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  for (let i = 0; i < storeys; i++) m.ok({ type: "create_level", levelId: `L${i + 1}`, name: `Level ${i + 1}`, elevationMm: ft(baseFt + i * 14) });
  return m;
}

const grid = (m: Log, id: string, start: Vec2, end: Vec2, levelId = "L1") => m.ok({ type: "create_element", elementId: id, kind: "grid", levelId, placement: { kind: "line", start, end }, label: id });
const slab = (m: Log, id: string, levelId: string, outline: readonly Vec2[], more: object = {}) => m.ok({ type: "create_element", elementId: id, kind: "slab", levelId, placement: { kind: "area", outline }, size: { thicknessMm: 152.4 }, ...more });
const column = (m: Log, id: string, levelId: string, position: Vec2, heightFt: number, more: object = {}) => m.ok({ type: "create_element", elementId: id, kind: "column", levelId, placement: { kind: "point", position }, size: { heightMm: ft(heightFt) }, ...more });
const wall = (m: Log, id: string, levelId: string, start: Vec2, end: Vec2, heightFt: number) => m.ok({ type: "create_element", elementId: id, kind: "wall", levelId, placement: { kind: "line", start, end }, size: { heightMm: ft(heightFt), thicknessMm: 200 } });

function view(m: Log, id: string): ViewElement {
  const el = m.head.elements[id];
  if (el?.kind !== "view") throw new Error(`no view ${id}`);
  return el;
}

function plan(m: Log, level: string, props: object = {}): ViewElement {
  const id = `plan-${level}`;
  m.ok({ type: "create_view", viewId: id, name: id, viewType: "floor_plan", props: { level, scale: 192, ...props } });
  return view(m, id);
}

/** West to east through the building, looking north 30 ft. */
const CUT = { start: { x: C.x - ft(40), y: C.y }, end: { x: C.x + ft(40), y: C.y }, direction: 1, depthMm: ft(30) };

function section(m: Log, props: object = {}, viewType = "section"): ViewElement {
  m.ok({ type: "create_view", viewId: "sec", name: "Building section", viewType, props: { scale: 192, section: CUT, ...props } });
  return view(m, "sec");
}

const heightsFt = (v: Pick<ViewElement, "cropMin" | "cropMax">) => [v.cropMin.y / FT, v.cropMax.y / FT].map((n) => Math.round(n * 100) / 100);
const extentFt = (v: Pick<ViewElement, "cropMin" | "cropMax">) => [v.cropMin.x - C.x, v.cropMin.y - C.y, v.cropMax.x - C.x, v.cropMax.y - C.y].map((n) => Math.round((n / FT) * 10) / 10);
const labels = (m: Log, viewId: string) => buildViewScene(m.head, viewId).scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));

/** Six grid lines through the centre of a round building, drawn on the lowest level. */
function roundGrid(m: Log): Log {
  for (let i = 0; i < 6; i++) grid(m, `R${i + 1}`, at(60, i / 12 + 0.5), at(60, i / 12));
  return m;
}

describe("a plan created without a crop", () => {
  it("frames the grid of a level with nothing on it, wherever the grid stands", () => {
    const m = roundGrid(site(3));
    const v = plan(m, "Level 3");
    expect(extentFt(v)).toEqual([-70, -70, 70, 70]);
    // Every line prints with the heads at both its ends.
    expect(labels(m, v.id).filter((t) => /^R\d$/.test(t)).sort()).toEqual(["R1", "R1", "R2", "R2", "R3", "R3", "R4", "R4", "R5", "R5", "R6", "R6"]);
  });

  it("frames the whole grid around a little work standing between its lines", () => {
    const m = site(2);
    for (const x of [-60, 0, 60]) grid(m, `N${x + 60}`, { x: C.x + ft(x), y: C.y - ft(50) }, { x: C.x + ft(x), y: C.y + ft(50) });
    slab(m, "landing", "L2", box(26, 6, 34, 14));
    expect(extentFt(plan(m, "Level 2"))).toEqual([-70, -60, 70, 60]);
  });

  it("leaves another building's grid out, unless the level is empty and the grids alone say where to look", () => {
    const m = roundGrid(site(3));
    const far = { x: C.x + ft(700), y: C.y };
    grid(m, "Z1", at(40, 0.5, far), at(40, 0, far));
    slab(m, "floor-2", "L2", box(-50, -50, 50, 50));
    expect(extentFt(plan(m, "Level 2"))).toEqual([-70, -70, 70, 70]);
    expect(extentFt(plan(m, "Level 3"))).toEqual([-70, -70, 750, 70]);
  });

  it("frames columns rising through an empty level, and failing those the work that reaches up into it", () => {
    const m = site(3);
    column(m, "tall-w", "L1", { x: C.x - ft(20), y: C.y }, 40);
    column(m, "tall-e", "L1", { x: C.x + ft(20), y: C.y }, 40);
    expect(extentFt(plan(m, "Level 2"))).toEqual([-30, -10, 30, 10]);
    const roofs = site(2);
    roofs.ok({ type: "route_run", idPrefix: "loop", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 50, material: "copper" }, elevationMm: ft(16), system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold water" }, points: [{ x: C.x - ft(20), y: C.y }, { x: C.x + ft(20), y: C.y }] });
    expect(extentFt(plan(roofs, "Level 2"))).toEqual([-30, -10, 30, 10]);
  });

  it("counts only grid lines the view shows", () => {
    const m = roundGrid(site(2));
    slab(m, "floor-2", "L2", box(-50, -50, 50, 50));
    expect(extentFt(plan(m, "Level 2", { hiddenCategories: ["grids"] }))).toEqual([-60, -60, 60, 60]);
  });

  it("fits a reflected ceiling plan to its visible grids, excluding hidden work on either level", () => {
    const m = roundGrid(site(2));
    grid(m, "hidden", at(750, 0), at(800, 0), "L2");
    m.ok({ type: "create_view", viewId: "rcp", name: "RCP", viewType: "ceiling_plan", props: { level: "Level 2", hiddenElementIds: ["hidden", "R2"] } });
    expect(extentFt(view(m, "rcp"))).toEqual([-70, -70, 70, 70]);
    expect(labels(m, "rcp")).not.toContain("R2");
  });

  it("keeps the saved box when fit and a polygon are requested together", () => {
    const m = roundGrid(site(2));
    const before = plan(m, "Level 2");
    expect(m.refused({ type: "set_view_crop", viewId: before.id, fit: true, cropPolygon: box(1, 2, 3, 4) })).toMatch(/not both/);
    expect(view(m, before.id)).toEqual(before);
  });

  it("control: the grid's own level keeps the crop it had, and an empty model its 60 x 60 ft box", () => {
    const m = roundGrid(site(1));
    slab(m, "floor-1", "L1", box(-50, -50, 50, 50));
    const v = plan(m, "Level 1");
    expect({ min: v.cropMin, max: v.cropMax }).toEqual(levelContentExtent(m.head, "Level 1"));
    const empty = plan(site(1), "Level 1");
    expect({ min: empty.cropMin, max: empty.cropMax }).toEqual({ min: DEFAULT_PLAN_CROP.min, max: { x: expect.closeTo(DEFAULT_PLAN_CROP.max.x, 2) as number, y: expect.closeTo(DEFAULT_PLAN_CROP.max.y, 2) as number } });
  });

  it("fit and crop off frame the same content", () => {
    const m = roundGrid(site(2));
    m.ok({ type: "create_view", viewId: "p", name: "p", viewType: "floor_plan", crop: { min: { x: 0, y: 0 }, max: { x: 5000, y: 5000 } }, props: { level: "Level 2" } });
    m.ok({ type: "set_view_crop", viewId: "p", cropView: false });
    const all = viewWindowIn(m.head, view(m, "p"));
    expect(extentFt({ cropMin: all.min, cropMax: all.max })).toEqual([-70, -70, 70, 70]);
    m.ok({ type: "set_view_crop", viewId: "p", fit: true });
    expect(extentFt(view(m, "p"))).toEqual([-70, -70, 70, 70]);
  });
});

/** A frame with a floor and two columns on every level, and a roof slab on the last. */
function tower(storeys: number, baseFt = 0): Log {
  const m = site(storeys + 1, baseFt);
  for (let i = 0; i <= storeys; i++) {
    slab(m, `floor-${i + 1}`, `L${i + 1}`, box(-30, -20, 30, 20));
    if (i < storeys) for (const x of [-25, 25]) column(m, `c${i + 1}-${x}`, `L${i + 1}`, { x: C.x + ft(x), y: C.y + ft(10) }, 14);
  }
  return m;
}

describe("a section created without a crop", () => {
  it("shares a section read across floors but never across draws, models, slices or visibility filters", () => {
    const full = site(2).head;
    const section = (model: ModelState, hidden?: string) =>
      sectionFrame({ ...CUT, direction: 1 }, 0, model, 48, "fine", (el) => el.id !== hidden);
    const read = jest.fn((frame: SectionGraphicsFrame) => {
      expect(frame).not.toHaveProperty("floorMm");
      return Object.values(frame.elements).filter((el) => frame.shows?.(el)).map((el) => el.id).sort();
    });
    const frame = section(full);
    const first = frame.context(0).oncePerFrame!(read);
    expect(first).toEqual(["L1", "L2"]);
    for (let i = 0; i < 100; i++) expect(frame.context(i * 3000).oncePerFrame!(read)).toBe(first);
    expect(read).toHaveBeenCalledTimes(1);
    const absent = jest.fn(() => undefined);
    frame.context(0).oncePerFrame!(absent);
    frame.context(3000).oncePerFrame!(absent);
    expect(absent).toHaveBeenCalledTimes(1);
    expect(section(full).context(0).oncePerFrame!(read)).not.toBe(first);
    expect(section(full, "L1").context(0).oncePerFrame!(read)).toEqual(["L2"]);
    expect(section({ ...full, elements: {} }).context(0).oncePerFrame!(read)).toEqual([]);
    expect(section(site(1).head).context(0).oncePerFrame!(read)).toEqual(["L1"]);
    expect(read).toHaveBeenCalledTimes(5);
  });

  it("passes the seen cut, scale, floor and project units to add-on graphics in either direction", () => {
    const model = site(1).head;
    for (const unitSystem of ["metric", "imperial"] as const) for (const direction of [-1, 1] as const) {
      const frame = sectionFrame({ ...CUT, direction }, 0, { ...model, settings: { ...model.settings, unitSystem } }, 48, "fine");
      expect(frame.context(3400)).toMatchObject({
        unitSystem, scale: 48, detail: "fine", floorMm: 3400, depthMm: CUT.depthMm,
        cutStart: direction === 1 ? CUT.start : CUT.end, axis: { x: direction }, look: { y: direction },
      });
    }
  });

  it("control: a building that fits keeps the band from 6 in. below its level to 30 ft above it", () => {
    const m = tower(2);
    const v = section(m);
    expect(heightsFt(v)).toEqual([-0.5, 30]);
    expect([v.cropMin.x, v.cropMax.x]).toEqual([0, expect.closeTo(80 * FT, 0)]);
  });

  it("shows a tall building to its roof, with the parapet's level and room for the grid heads", () => {
    const m = tower(10);
    m.ok({ type: "create_level", levelId: "PAR", name: "T.O. Parapet", elevationMm: ft(144) });
    const v = section(m);
    expect(heightsFt(v)).toEqual([-0.5, 154]);
    const printed = labels(m, "sec");
    for (const name of ["LEVEL 1", "LEVEL 4", "LEVEL 11", "T.O. PARAPET"]) expect(printed).toContain(name);
  });

  it("an elevation, a fitted crop and a crop turned off reach as high", () => {
    const m = tower(6);
    const outside = { ...CUT, start: { x: C.x - ft(40), y: C.y - ft(30) }, end: { x: C.x + ft(40), y: C.y - ft(30) }, depthMm: ft(60) };
    expect(heightsFt(section(m, { section: outside }, "elevation"))).toEqual([-0.5, 94]);
    m.ok({ type: "set_view_crop", viewId: "sec", crop: { min: { x: 0, y: 0 }, max: { x: ft(80), y: ft(30) } } });
    m.ok({ type: "set_view_crop", viewId: "sec", cropView: false });
    const all = viewWindowIn(m.head, view(m, "sec"));
    expect(heightsFt({ cropMin: all.min, cropMax: all.max })).toEqual([-0.5, 94]);
    m.ok({ type: "set_view_crop", viewId: "sec", fit: true });
    expect(heightsFt(view(m, "sec"))).toEqual([-0.5, 94]);
  });

  it("measures only what stands between the cut and the far clip, along the cut", () => {
    const m = tower(2);
    for (let i = 3; i < 12; i++) m.ok({ type: "create_level", levelId: `L${i + 1}`, name: `Level ${i + 1}`, elevationMm: ft(i * 14) });
    // Behind the viewer, past the far clip, and beside the cut: a tower next door, on the same levels.
    for (const [id, x, y] of [["behind", 0, -8], ["past", 0, 45], ["beside", 60, 10]] as const) column(m, id, "L1", { x: C.x + ft(x), y: C.y + ft(y) }, 150);
    // Its levels don't stretch the low building's section either.
    expect(heightsFt(section(m))).toEqual([-0.5, 30]);
    column(m, "mast", "L1", { x: C.x, y: C.y + ft(10) }, 60);
    m.ok({ type: "set_view_crop", viewId: "sec", fit: true });
    expect(heightsFt(view(m, "sec"))).toEqual([-0.5, 70]);
  });

  it("uses the new far clip in the same fit and honours a cut looking right", () => {
    const m = site(1);
    column(m, "behind", "L1", { x: C.x, y: C.y + ft(10) }, 90);
    column(m, "beyond", "L1", { x: C.x, y: C.y - ft(40) }, 50);
    expect(heightsFt(section(m, { section: { ...CUT, direction: -1 } }))).toEqual([-0.5, 30]);
    m.ok({ type: "set_view_crop", viewId: "sec", fit: true, farClipMm: ft(60) });
    expect(heightsFt(view(m, "sec"))).toEqual([-0.5, 60]);
  });

  it("includes a ceiling board cut above the usual band", () => {
    const m = site(1);
    slab(m, "floor", "L1", box(-20, -20, 20, 20));
    m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "board", levelId: "L1", outline: box(-10, -10, 10, 10), heightMm: ft(42) }] });
    const v = section(m);
    expect(v.cropMax.y).toBeGreaterThanOrEqual(ft(52));
    expect(v.cropMax.y).toBeLessThan(ft(53));
  });

  it("shows a wall to its top: walls carry no cached heights", () => {
    const m = site(1);
    wall(m, "shaft", "L1", { x: C.x - ft(10), y: C.y + ft(10) }, { x: C.x + ft(10), y: C.y + ft(10) }, 70);
    expect(heightsFt(section(m))).toEqual([-0.5, 80]);
  });

  it("starts below a basement or a footing", () => {
    const m = tower(2);
    slab(m, "pit", "L1", box(-10, -10, 10, 10), { baseOffsetMm: -ft(12) });
    expect(heightsFt(section(m))).toEqual([-13, 30]);
  });

  it("follows a building drawn at its true elevation instead of framing the empty air under it", () => {
    expect(heightsFt(section(tower(1, 650)))).toEqual([649, 679.5]);
    expect(heightsFt(section(tower(5, 650)))).toEqual([649, 730]);
  });

  it("reads the levels while nothing is drawn in the cut, and leaves out what the view hides", () => {
    expect(heightsFt(section(site(8)))).toEqual([-0.5, 108]);
    const m = site(2);
    column(m, "mast", "L1", { x: C.x, y: C.y + ft(10) }, 60);
    expect(heightsFt(section(m, { hiddenCategories: ["structure"] }))).toEqual([-0.5, 30]);
  });

  it("a moved cut line keeps the heights the section had", () => {
    const m = tower(2);
    section(m);
    m.ok({ type: "set_view_crop", viewId: "sec", crop: { min: { x: 0, y: -ft(12) }, max: { x: ft(80), y: ft(50) } } });
    m.ok({ type: "set_view_properties", viewId: "sec", props: { section: { ...CUT, end: { x: C.x + ft(20), y: C.y } } } });
    const v = view(m, "sec");
    expect(heightsFt(v)).toEqual([-12, 50]);
    expect(v.cropMax.x / FT).toBeCloseTo(60, 1);
  });
});

describe("saved views and other peers", () => {
  it("a saved crop never moves by itself, and a peer takes the crop the server stored", () => {
    const m = tower(2);
    const before = m.head;
    const { cropMin, cropMax } = section(m);
    const created = m.log[m.log.length - 1];
    if (!created) throw new Error("nothing committed");
    column(m, "mast", "L1", { x: C.x, y: C.y + ft(10) }, 60);
    expect(view(m, "sec")).toMatchObject({ cropMin, cropMax });
    // The changeset carries the rectangle: whoever applies it, whatever default they would have worked out, stores this one.
    const small = { min: { x: 0, y: 0 }, max: { x: 1000, y: 1000 } };
    const stored = { ...created, elements: created.elements.map((el) => (el.kind === "view" ? { ...el, cropMin: small.min, cropMax: small.max } : el)) };
    const peer = applyChangeset(before, stored).elements["sec"];
    expect(canonicalJson(peer)).toBe(canonicalJson(stored.elements.find((el) => el.id === "sec")));
  });

  it("measuring is repeatable: the same model gives the same crop", () => {
    const m = tower(10);
    const v = section(m);
    expect(fitCrop(m.head, v, [])).toEqual({ min: v.cropMin, max: v.cropMax });
  });
});
