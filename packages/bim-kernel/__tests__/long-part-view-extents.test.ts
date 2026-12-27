/**
 * @jest-environment node
 *
 * A placed part belongs to every view its body crosses, wherever its insertion point is. Each drawing skips what can't
 * reach its window before building any solid, and that skip read a part as its point: a 40 ft rafter placed at x = 0 was
 * drawn in a section at x = 5 ft and missing, with nothing said, from the same section at x = 15 ft.
 *
 * Fails on the old skip: every "drawn" case below whose window is over 10 ft from the insertion point comes back empty.
 */
import { DEFAULT_SETTINGS, buildViewScene, primitivePlanSymbol, type ModelState, type PartPrimitive, type PartTypeDefinition, type Vec2 } from "../src";
import { Log } from "./a13a-fixtures";

const FT = 304.8;
const COS = Math.cos(Math.PI / 12);
const SIN = Math.sin(Math.PI / 12);
/** A 4 × 12 in rafter climbing 15° east from the insertion point, 40 ft long. */
const RAFTER: PartPrimitive = { kind: "oriented_extrusion", profile: [[-50, 0], [50, 0], [50, 300], [-50, 300]], z: 0, height: 40 * FT, axis: [COS, 0, SIN] };
/** A level beam from the insertion point 40 ft north. */
const NORTH: PartPrimitive = { kind: "box", center: [0, 20 * FT, 150], size: [100, 40 * FT, 300] };

function definition(typeName: string, geometry: PartPrimitive[], symbol: PartTypeDefinition["symbol"] = geometry.map(primitivePlanSymbol)): PartTypeDefinition {
  return { familyName: "Long part", typeName, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry, symbol, tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" } };
}

interface Placed {
  readonly geometry?: PartPrimitive[];
  readonly symbol?: PartTypeDefinition["symbol"];
  readonly at?: Vec2;
  readonly rotationDeg?: number;
  readonly mount?: "turned_over" | "on_side";
}

function withPart({ geometry = [RAFTER], symbol, at = { x: 0, y: 0 }, rotationDeg = 0, mount }: Placed): Log {
  const m = new Log({ modelId: "long-part", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m.ok({ type: "place_part", partId: "long", typeId: "t-long", partType: definition("40 ft", geometry, symbol), levelId: "L1", position: at, offsetMm: 1000, rotationDeg, mark: "", ...(mount ? { mount } : {}) });
  return m;
}

const box = (cx: number, cy: number, halfFt = 2) => ({ min: { x: (cx - halfFt) * FT, y: (cy - halfFt) * FT }, max: { x: (cx + halfFt) * FT, y: (cy + halfFt) * FT } });

/** What the part adds to the view: the drawing with it, less the drawing without it. */
function inkOf(m: Log, viewId: string): number {
  const scene = (model: ModelState) => buildViewScene(model, viewId).scene.primitives.length;
  return scene(m.head) - scene({ ...m.head, elements: Object.fromEntries(Object.entries(m.head.elements).filter(([id]) => id !== "long")) });
}

/** A section 6 ft wide through (x, y) feet, looking `depthFt` past the cut. */
function section(m: Log, a: Vec2, b: Vec2, depthFt = 1, viewType: "section" | "elevation" = "section"): number {
  const f = (q: Vec2) => ({ x: q.x * FT, y: q.y * FT });
  m.ok({ type: "create_view", viewId: "v", name: "Cut", viewType, crop: { min: { x: 0, y: -FT }, max: { x: 6 * FT, y: 20 * FT } }, props: { scale: 48, section: { start: f(a), end: f(b), direction: 1, depthMm: depthFt * FT } } });
  return inkOf(m, "v");
}

function plan(m: Log, crop: ReturnType<typeof box>, viewType: "floor_plan" | "ceiling_plan" | "three_d" = "floor_plan"): number {
  m.ok({ type: "create_view", viewId: "v", name: "Window", viewType, crop, props: { ...(viewType === "three_d" ? {} : { level: "Level 1" }), scale: 48 } });
  return inkOf(m, "v");
}

const across = (xFt: number): [Vec2, Vec2] => [{ x: xFt, y: -3 }, { x: xFt, y: 3 }];

describe("a long part draws wherever its body is", () => {
  it("across it: the cut at 15 ft and 35 ft shows what the cut at 5 ft shows", () => {
    const near = section(withPart({}), ...across(5));
    expect(near).toBeGreaterThan(0);
    expect(section(withPart({}), ...across(15))).toBe(near);
    expect(section(withPart({}), ...across(35))).toBe(near);
  });

  it("along it, over its far end", () => {
    expect(section(withPart({}), { x: 30, y: 0 }, { x: 36, y: 0 })).toBeGreaterThan(0);
    expect(section(withPart({}), { x: 30, y: -1 }, { x: 36, y: -1 }, 3, "elevation")).toBeGreaterThan(0);
  });

  it("turned in plan: the window follows the turned body, not the drawn one", () => {
    const at = (deg: number): Vec2 => ({ x: 30 * Math.cos((deg * Math.PI) / 180), y: 30 * Math.sin((deg * Math.PI) / 180) });
    for (const deg of [90, 180, 215]) {
      const c = at(deg);
      expect(plan(withPart({ rotationDeg: deg }), box(c.x, c.y))).toBeGreaterThan(0);
      expect(section(withPart({ rotationDeg: deg }), { x: c.x - 3, y: c.y }, { x: c.x + 3, y: c.y }, 2)).toBeGreaterThan(0);
      // The way it was drawn there is nothing now.
      expect(plan(withPart({ rotationDeg: deg }), box(30, 0))).toBe(0);
    }
  });

  it("turned over: a body drawn to the north lies to the south", () => {
    const turned = () => withPart({ geometry: [NORTH], mount: "turned_over" });
    expect(plan(turned(), box(0, -30))).toBeGreaterThan(0);
    expect(plan(turned(), box(0, 30))).toBe(0);
    expect(section(turned(), { x: -3, y: -30 }, { x: 3, y: -30 })).toBeGreaterThan(0);
    expect(section(turned(), { x: -3, y: 30 }, { x: 3, y: 30 })).toBe(0);
  });

  it("in every plan and 3D window over its far end", () => {
    for (const viewType of ["floor_plan", "ceiling_plan", "three_d"] as const) {
      expect(plan(withPart({}), box(30, 0), viewType)).toBeGreaterThan(0);
      expect(plan(withPart({}), box(30, 25), viewType)).toBe(0);
    }
  });

  it("in a saved 3D view cropped to its far end", () => {
    const m = withPart({});
    m.ok({
      type: "create_3d_view", viewId: "v", name: "3D",
      camera: { eye: { x: 30 * FT, y: -60 * FT, z: 40 * FT }, target: { x: 30 * FT, y: 0, z: 10 * FT }, up: { x: 0, y: 0, z: 1 }, fovDeg: 45, orthoHeightMm: 20 * FT },
      cropBox: { center: { x: 30 * FT, y: 0, z: 10 * FT }, halfSize: { x: 2 * FT, y: 2 * FT, z: 10 * FT }, rotationDeg: 0 },
    });
    expect(inkOf(m, "v")).toBeGreaterThan(0);
  });

  it("by a plan symbol that reaches past its body", () => {
    const small: PartPrimitive = { kind: "box", center: [0, 0, 150], size: [300, 300, 300] };
    const m = withPart({ geometry: [small], symbol: [{ kind: "line", from: [0, 0], to: [40 * FT, 0] }] });
    expect(plan(m, box(30, 0))).toBeGreaterThan(0);
  });

  it("by each part's own length, and by its type's as it is now", () => {
    const beam = (typeLengthFt: number): PartTypeDefinition => ({
      ...definition("Cut to length", [{ kind: "box", center: [{ param: "length", scale: 0.5 }, 0, 150], size: [{ param: "length" }, 100, 300] }], [{ kind: "line", from: [0, 0], to: [{ param: "length" }, 0] }]),
      instanceParams: [{ name: "length", label: "Length", kind: "length", default: typeLengthFt * FT }],
    });
    const drawn = (typeLengthFt: number, values: Record<string, number>): number => {
      const m = withPart({});
      const el = m.head.elements;
      const model: ModelState = { ...m.head, elements: { ...el, "t-long": { ...el["t-long"]!, definition: beam(typeLengthFt) } as never, long: { ...el.long!, values } as never } };
      return section(new Log(model), ...across(30));
    };
    expect(drawn(5, {})).toBe(0);
    expect(drawn(5, { length: 40 * FT })).toBeGreaterThan(0);
    expect(drawn(40, {})).toBeGreaterThan(0);
    expect(drawn(40, { length: 5 * FT })).toBe(0);
  });

  const levelOnly = () => {
    const { L1, "t-long": _type, long: _part, ...rest } = withPart({}).head.elements;
    return new Log({ ...withPart({}).head, elements: { ...rest, L1: L1! } });
  };

  it("so does a long pier", () => {
    const m = levelOnly();
    m.ok({ type: "create_element", elementId: "long", levelId: "L1", kind: "column", placement: { kind: "point", position: { x: 0, y: 0 }, rotationDeg: 90 }, size: { widthMm: 40 * FT, depthMm: 600, heightMm: 3000 } });
    expect(section(m, { x: -3, y: 17 }, { x: 3, y: 17 })).toBeGreaterThan(0);
  });

  it("so does a tiled ceiling over the whole window, with no corner near it", () => {
    const m = levelOnly();
    const outline = [[-30, -30], [30, -30], [30, 30], [-30, 30]].map(([x, y]) => ({ x: x! * FT, y: y! * FT }));
    m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "long", levelId: "L1", outline, heightMm: 2700, grid: { spacingXMm: 610, spacingYMm: 610 } }] });
    expect(plan(m, box(0, 0), "ceiling_plan")).toBeGreaterThan(0);
  });

  it("stays out of a window its body misses, on every side", () => {
    // Its insertion point stands within the old 10 ft allowance; its body runs away from the window.
    expect(section(withPart({}), ...across(-5))).toBe(0);
    expect(section(withPart({}), ...across(45))).toBe(0);
    expect(section(withPart({ at: { x: 0, y: 20 * FT } }), ...across(15))).toBe(0);
    for (const [x, y] of [[-15, 0], [60, 0], [20, 20], [20, -20]] as const) expect(plan(withPart({}), box(x, y))).toBe(0);
  });
});
