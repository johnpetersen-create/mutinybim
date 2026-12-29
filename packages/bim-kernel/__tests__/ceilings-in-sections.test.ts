/**
 * @jest-environment node
 *
 * A building section draws ceilings as it draws the rest of the building. Cut: at their thickness, along their
 * slope, broken at their openings. Beyond the cut: their edges, hiding what is behind them. A soffit has its skirt
 * up to the floor over it, and an area open to structure has no board. Picking and crop follow what is drawn.
 *
 * Fails on the previous code: a section drew no ceiling but a flat four-corner room cloud, so only the walls showed.
 */
import { buildViewPickIndex, buildViewScene, pickAt, pickInBox, type ModelState, type Primitive, type Vec2, type ViewElement } from "../src";
import { structureAboveAt } from "../src/surfaces/surfaces-at";
import { elementInCrop } from "../src/drawing/element-in-crop";
import { element, twoLevels, type Log } from "./a13a-fixtures";

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const ROOM = rect(0, 0, 6000, 4000);
const BOARD = 32;
type Raw = Readonly<Record<string, unknown>>;

/** A 6 x 4 m room between two walls, cut across its middle looking north to 1 m past its far edge. */
function room(ceiling: Raw | null, view: Raw = {}, section: Raw = {}): Log {
  const m = twoLevels("ceilings-in-sections");
  for (const [id, x] of [["west", 0], ["east", 6000]] as const) {
    m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", placement: { kind: "line", start: { x, y: 0 }, end: { x, y: 4000 } }, size: { heightMm: 3500, thicknessMm: 152.4 } });
  }
  if (ceiling) m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "clg", levelId: "L1", outline: ROOM, heightMm: 2700, thicknessMm: BOARD, ...ceiling }] });
  m.ok({
    type: "create_view", viewId: "sec", name: "Section", viewType: "section", crop: { min: { x: -1000, y: -500 }, max: { x: 9000, y: 5000 } },
    props: { scale: 50, section: { start: { x: -1000, y: 2000 }, end: { x: 9000, y: 2000 }, depthMm: 3000, direction: 1, ...section }, ...view },
  });
  return m;
}

const viewOf = (m: ModelState): ViewElement => {
  const v = element(m, "sec");
  if (v.kind !== "view") throw new Error("not a view");
  return v;
};

type Seg = { readonly a: Vec2; readonly b: Vec2; readonly pen: string; readonly dash: boolean; readonly tone: string };

/** What a section prints, back in millimetres: x along the cut from the room's west edge, y above project zero. */
function printed(m: ModelState, viewId = "sec"): { segs: Seg[]; fills: Vec2[][] } {
  const { frame, scene } = buildViewScene(m, viewId);
  const at = (q: Vec2) => ({ x: Math.round((q.x - frame.center.x) * frame.scale + frame.modelCenter.x - 1000), y: Math.round((frame.center.y - q.y) * frame.scale + frame.modelCenter.y) });
  const segs: Seg[] = [];
  const fills: Vec2[][] = [];
  for (const p of scene.primitives as Primitive[]) {
    if (p.kind === "line") segs.push({ a: at(p.a), b: at(p.b), pen: p.pen, dash: Boolean(p.dash), tone: p.tone ?? "ink" });
    if (p.kind === "fill") fills.push(p.points.map(at));
  }
  return { segs, fills };
}

const near = (p: Vec2, q: Vec2) => Math.abs(p.x - q.x) <= 1 && Math.abs(p.y - q.y) <= 1;
const lines = (m: ModelState, a: Vec2, b: Vec2) => printed(m).segs.filter((s) => (near(s.a, a) && near(s.b, b)) || (near(s.a, b) && near(s.b, a)));
const drawsLine = (m: ModelState, a: [number, number], b: [number, number]) => lines(m, { x: a[0], y: a[1] }, { x: b[0], y: b[1] }).length > 0;
/** Anything printed with an end in a band of heights. */
const inBand = (m: ModelState, y0: number, y1: number) => printed(m).segs.filter((s) => s.a.y >= y0 && s.a.y <= y1 && s.b.y >= y0 && s.b.y <= y1 && Math.abs(s.a.x - s.b.x) > 200);
/** How much of the level line from x0 to x1 at height y is printed (0..1); a line may print in several pieces. */
function along(m: ModelState, y: number, x0: number, x1: number, viewId = "sec"): number {
  const spans = printed(m, viewId).segs.filter((s) => Math.abs(s.a.y - y) <= 1 && Math.abs(s.b.y - y) <= 1).map((s) => [Math.max(x0, Math.min(s.a.x, s.b.x)), Math.min(x1, Math.max(s.a.x, s.b.x))] as const).sort((p, q) => p[0] - q[0]);
  let total = 0;
  let end = x0;
  for (const [a, b] of spans) if (b > Math.max(a, end)) { total += b - Math.max(a, end); end = b; }
  return total / (x1 - x0);
}
/** Whether a cut fill covers a point. */
const filled = (m: ModelState, x: number, y: number) =>
  printed(m).fills.some((f) => { const s = f.map((q, i) => { const n = f[(i + 1) % f.length]!; return (n.x - q.x) * (y - q.y) - (n.y - q.y) * (x - q.x); }); return s.every((v) => v >= 0) || s.every((v) => v <= 0); });
const fillsAt = (m: ModelState, corners: readonly (readonly [number, number])[]) =>
  printed(m).fills.filter((f) => corners.every(([x, y]) => f.some((q) => near(q, { x, y }))) && f.every((q) => corners.some(([x, y]) => near(q, { x, y }))));

describe("a ceiling cut by a section", () => {
  it("is outlined and filled at its own thickness, up from its underside", () => {
    const m = room({}).head;
    expect(drawsLine(m, [0, 2700], [6000, 2700])).toBe(true);
    expect(drawsLine(m, [0, 2732], [6000, 2732])).toBe(true);
    expect(fillsAt(m, [[0, 2700], [6000, 2700], [6000, 2732], [0, 2732]])).toHaveLength(1);
  });

  it("with no thickness of its own is 20 mm thick, as in 3D", () => {
    const m = twoLevelsWithDefault();
    expect(drawsLine(m, [0, 2700], [6000, 2700])).toBe(true);
    expect(drawsLine(m, [0, 2720], [6000, 2720])).toBe(true);
  });

  it("follows its slope along the cut", () => {
    const m = room({ form: "sloped", slope: { directionDeg: 0, pitch: 0.1 } }).head;
    expect(drawsLine(m, [0, 2700], [6000, 3300])).toBe(true);
    expect(drawsLine(m, [0, 2732], [6000, 3332])).toBe(true);
  });

  it("is broken where the cut crosses an opening", () => {
    const m = room({ holes: [rect(2000, 1000, 3000, 3000)] }, {}, { depthMm: 200 }).head;
    for (const y of [2700, 2732]) {
      expect(along(m, y, 0, 2000)).toBeCloseTo(1, 2);
      expect(along(m, y, 2010, 2990)).toBe(0);
      expect(along(m, y, 3000, 6000)).toBeCloseTo(1, 2);
    }
    expect([1000, 2500, 4500].map((x) => filled(m, x, 2716))).toEqual([true, false, true]);
  });

  it("is drawn in an interior elevation cut through the room", () => {
    const log = room({});
    log.ok({
      type: "create_view", viewId: "north", name: "North wall", viewType: "elevation", crop: { min: { x: -1000, y: -500 }, max: { x: 9000, y: 5000 } },
      props: { scale: 50, section: { start: { x: -1000, y: 2000 }, end: { x: 9000, y: 2000 }, depthMm: 3000, direction: 1 } },
    });
    expect(along(log.head, 2732, 0, 6000, "north")).toBeCloseTo(1, 2);
  });

  it("open to structure has no board", () => {
    for (const c of [{ form: "open_to_structure" }, { role: "open_to_structure" }]) expect(inBand(room(c).head, 2600, 2800)).toEqual([]);
  });
});

function twoLevelsWithDefault(): ModelState {
  const m = room(null);
  m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "clg", levelId: "L1", outline: ROOM, heightMm: 2700 }] });
  return m.head;
}

describe("a soffit in a section", () => {
  const soffit = { form: "soffit", outline: rect(1000, 1000, 5000, 3000) };
  const slab = (m: Log) => m.ok({ type: "create_element", elementId: "floor-2", kind: "slab", levelId: "L2", placement: { kind: "area", outline: rect(-200, -200, 6200, 4200) }, size: { thicknessMm: 200 } });

  it("closes its edges with a skirt up to the underside of the floor over it", () => {
    const m = room(soffit);
    slab(m);
    for (const x of [1000, 5000]) {
      expect([x - 45, x - 30, x + 30, x + 45].map((at) => filled(m.head, at, 3700))).toEqual([false, true, true, false]);
      expect([2690, 2710, 3790].map((y) => filled(m.head, x - 30, y))).toEqual([false, true, true]);
    }
    expect([2716, 2800].map((y) => filled(m.head, 3000, y))).toEqual([true, false]);
  });

  it("stops the skirt at both sides of a pitched roof without tilting the board", () => {
    const m = room(soffit);
    // Underside rises east from 3000. At the two cuts the heights are 3250 and 4250.
    m.ok({
      type: "create_element", elementId: "roof", kind: "architecture.roof", levelId: "L2",
      placement: { kind: "area", outline: rect(0, 0, 6000, 4000) },
      values: { "architecture.base_offset_mm": -1000, "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 0 },
    });
    const index = buildViewPickIndex(m.head, viewOf(m.head));
    for (const x of [1000, 5000]) {
      const top = 3000 + x / 4;
      // Above the joint the roof itself is filled. Test the soffit's own cut.
      expect(pickAt(index, { x: x + 1000, y: top - 25 }, 2)).toContain("clg");
      expect(pickAt(index, { x: x + 1000, y: top + 25 }, 2)).not.toContain("clg");
      expect([2690, 2710].map(y => filled(m.head, x, y))).toEqual([false, true]);
    }
  });

  it("fits a close pitched roof even at the standing tolerance", () => {
    const m = room(soffit);
    // The underside is 2750 at the middle, exactly 50 above the soffit's underside.
    // Even its low end clears the top of the 32 mm board.
    m.ok({
      type: "create_element", elementId: "roof", kind: "architecture.roof", levelId: "L2",
      placement: { kind: "area", outline: rect(0, 0, 6000, 4000) },
      values: { "architecture.base_offset_mm": -1265, "architecture.slope_rise": 0.005, "architecture.slope_direction_deg": 0 },
    });
    // An ordinary standing probe keeps its tolerance.
    expect(structureAboveAt(m.head, { x: 3000, y: 2000 }, 2700)).toBeNull();
    const index = buildViewPickIndex(m.head, viewOf(m.head));
    for (const [x, top] of [[1000, 2740], [5000, 2760]] as const) {
      expect(pickAt(index, { x: x + 1000, y: top - 4 }, 1)).toContain("clg");
      expect(pickAt(index, { x: x + 1000, y: top + 25 }, 1)).not.toContain("clg");
    }
  });

  it("runs the skirt to the next storey when no floor is drawn, and has none with nothing over it", () => {
    const m = room(soffit).head;
    expect([3900, 4100].map((y) => filled(m, 970, y))).toEqual([true, false]);
    const { L2: _storey, ...elements } = m.elements;
    expect([2716, 2800].map((y) => filled({ ...m, elements }, 1020, y))).toEqual([true, false]);
  });
});

describe("a ceiling beyond the cut", () => {
  const beyond = { outline: rect(1000, 2500, 5000, 3500) };

  it("shows its edges", () => {
    const m = room(beyond).head;
    expect(drawsLine(m, [1000, 2700], [5000, 2700])).toBe(true);
    expect(drawsLine(m, [1000, 2732], [5000, 2732])).toBe(true);
    expect(fillsAt(m, [[1000, 2700], [5000, 2700], [5000, 2732], [1000, 2732]])).toEqual([]);
  });

  it("shows nothing in front of the cut or past the view depth", () => {
    expect(inBand(room(beyond, {}, { depthMm: 400 }).head, 2650, 2750)).toEqual([]);
    expect(inBand(room({ outline: rect(1000, 0, 5000, 1500) }).head, 2650, 2750)).toEqual([]);
  });

  it("hides what is behind it: a duct over a ceiling that rises away from the cut", () => {
    const duct = (m: Log) => m.ok({ type: "create_element", elementId: "back", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 2000, y: 3900 }, end: { x: 4000, y: 3900 } }, size: { heightMm: 3000, thicknessMm: 100 } });
    const open = room(null);
    duct(open);
    // Its top at 3000 mm shows until a ceiling rising from 2700 to 3300 mm stands in front of it.
    expect(drawsLine(open.head, [2000, 3000], [4000, 3000])).toBe(true);
    const m = room({ form: "sloped", slope: { directionDeg: 90, pitch: 0.4 }, outline: rect(1000, 2100, 5000, 3600) });
    duct(m);
    expect(drawsLine(m.head, [2000, 3000], [4000, 3000])).toBe(false);
  });
});

describe("a ceiling in a section follows the view's settings", () => {
  it("is left out by category and by hiding it", () => {
    expect(inBand(room({}, { categoryOverrides: { "arch.ceiling": { visible: false } } }).head, 2650, 2750)).toEqual([]);
    expect(inBand(room({}, { hiddenElementIds: ["clg"] }).head, 2650, 2750)).toEqual([]);
  });

  it("follows its phase: not there before it is built, dashed once it is demolished", () => {
    const m = room({});
    for (const [phaseId, name] of [["ph-old", "Shell"], ["ph-new", "Fit-out"]]) m.ok({ type: "create_phase", phaseId, name });
    m.ok({ type: "set_element_phases", ids: ["west", "east"], phaseCreated: "ph-old" });
    m.ok({ type: "set_element_phases", ids: ["clg"], phaseCreated: "ph-new" });
    m.ok({ type: "set_view_properties", viewId: "sec", props: { phaseId: "ph-old" } });
    expect(inBand(m.head, 2650, 2750)).toEqual([]);
    m.ok({ type: "set_view_properties", viewId: "sec", props: { phaseId: "ph-new" } });
    expect(new Set(inBand(m.head, 2650, 2750).map((s) => s.dash))).toEqual(new Set([false]));
    m.ok({ type: "set_element_phases", ids: ["clg"], phaseCreated: "ph-old", phaseDemolished: "ph-new" });
    expect(new Set(inBand(m.head, 2650, 2750).map((s) => s.dash))).toEqual(new Set([true]));
  });

  it("in halftone, leaves the wall it runs into its own cut on top", () => {
    const { scene, frame } = buildViewScene(room({}, { categoryOverrides: { "arch.ceiling": { halftone: true } } }).head, "sec");
    const x = (n: number) => (n + 1000 - frame.modelCenter.x) / frame.scale + frame.center.x;
    const tones = scene.primitives.flatMap((p) => p.kind === "fill" && Math.min(...p.points.map((q) => q.x)) < x(10) && Math.max(...p.points.map((q) => q.x)) > x(-10) ? [p.tone ?? "ink"] : []);
    expect(tones).toEqual(["halftone", "ink"]);
  });

  it("takes its own category's cut pen, not the structure's", () => {
    const pen = (view: Raw) => lines(room({}, view).head, { x: 0, y: 2700 }, { x: 6000, y: 2700 })[0]?.pen;
    const plain = pen({});
    expect(pen({ lineWeights: { structure: { cut: "thin" } } })).toBe(plain);
    expect(pen({ categoryOverrides: { "arch.ceiling": { lineWeights: { cut: "thin" } } } })).toBe("thin");
  });
});

describe("picking and crop follow the drawn ceiling", () => {
  const pick = (m: ModelState, x: number, y: number) => pickAt(buildViewPickIndex(m, viewOf(m)), { x: x + 1000, y }, 5);

  it("picks the cut board and not the air above, below or in its opening", () => {
    const m = room({ holes: [rect(2000, 1000, 3000, 3000)] }, {}, { depthMm: 200 }).head;
    expect(pick(m, 1000, 2716)).toContain("clg");
    expect(pick(m, 1000, 2600)).not.toContain("clg");
    expect(pick(m, 1000, 2800)).not.toContain("clg");
    expect(pick(m, 2500, 2716)).not.toContain("clg");
  });

  it("picks along a slope, and a ceiling beyond the cut, but not one past the view depth", () => {
    const sloped = room({ slope: { directionDeg: 0, pitch: 0.1 } }).head;
    expect(pick(sloped, 5000, 3216)).toContain("clg");
    expect(pick(sloped, 5000, 2716)).not.toContain("clg");
    const outline = rect(1000, 2500, 5000, 3500);
    expect(pick(room({ outline }).head, 3000, 2716)).toContain("clg");
    expect(pick(room({ outline }, {}, { depthMm: 400 }).head, 3000, 2716)).not.toContain("clg");
  });

  it("a crossing box takes it, and a box in its opening doesn't", () => {
    const m = room({ holes: [rect(2000, 1000, 3000, 3000)] }, {}, { depthMm: 200 }).head;
    const index = buildViewPickIndex(m, viewOf(m));
    expect(pickInBox(index, { x: 2000, y: 2600 }, { x: 1900, y: 2800 }, "crossing")).toContain("clg");
    expect(pickInBox(index, { x: 3800, y: 2600 }, { x: 3200, y: 2800 }, "crossing")).not.toContain("clg");
  });

  it("an updated index moves a soffit's skirt with the roof over it", () => {
    const m = room({ form: "soffit", outline: rect(1000, 1000, 5000, 3000) });
    const roof = { type: "create_element", elementId: "roof", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: rect(-600, -600, 6600, 4600) }, values: { "architecture.base_offset_mm": -400 } };
    m.ok(roof);
    const v = viewOf(m.head);
    const before = buildViewPickIndex(m.head, v);
    const top = before.footprints.get("clg")!.max.y;
    m.ok({ type: "delete_elements", ids: ["roof"], policy: "refuse" });
    const updated = buildViewPickIndex(m.head, v, before);
    expect(updated.footprints.get("clg")).toEqual(buildViewPickIndex(m.head, v).footprints.get("clg"));
    expect(updated.footprints.get("clg")!.max.y).not.toBeCloseTo(top, 0);
  });

  it("is in the crop only where the section shows it", () => {
    const inCrop = (m: ModelState) => elementInCrop(m, viewOf(m))(element(m, "clg"));
    expect(inCrop(room({ slope: { directionDeg: 0, pitch: 0.1 } }).head)).toBe(true);
    expect(inCrop(room({ outline: rect(1000, 2500, 5000, 3500) }).head)).toBe(true);
    expect(inCrop(room({ outline: rect(1000, 2500, 5000, 3500) }, {}, { depthMm: 400 }).head)).toBe(false);
    expect(inCrop(room({ form: "open_to_structure" }).head)).toBe(false);
  });
});

describe("a room-hosted finish with no thickness of its own", () => {
  const hosted = (thicknessMm?: number) => {
    const m = room(null);
    m.ok({ type: "create_space", spaces: [{ spaceId: "sp", levelId: "L1", name: "Room", number: "1", outline: ROOM }] });
    m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "clg", levelId: "L1", spaceId: "sp", form: "cloud", outline: rect(1000, 1000, 5000, 3000), heightMm: 2700, ...(thicknessMm ? { thicknessMm } : {}) }] });
    return m.head;
  };

  it("stays one line at its height; stating a thickness draws it", () => {
    const plain = hosted();
    expect(lines(plain, { x: 1000, y: 2700 }, { x: 5000, y: 2700 }).map((s) => s.pen)).toEqual(["wide"]);
    expect(inBand(plain, 2701, 2800)).toEqual([]);
    expect(drawsLine(hosted(BOARD), [1000, 2732], [5000, 2732])).toBe(true);
  });
});
