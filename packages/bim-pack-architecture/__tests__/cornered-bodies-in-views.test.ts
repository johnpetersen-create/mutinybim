/**
 * @jest-environment node
 *
 * A curb, a cornice, a railing or a stair that turns a corner belongs to every view its body crosses. Each drawing
 * skips what can't reach its window before building any solid, and that skip read an add-on's element as the box between
 * its start and its end: a section across the far side of a curb that ran round an island cut and filled the paving on
 * both sides and left the curb out, with nothing said.
 *
 * A printed isometric keeps or drops whole elements, so it asks for the body itself, not the box round it.
 *
 * Fails on the old skip: every "turns a corner" case, the stair past its landing, the sweep far off its path and the
 * outside add-on come back empty. The two floors and the straight sweep pass either way.
 */
import { buildViewScene, commandSchema, DEFAULT_SETTINGS, ELEMENT_KIND_POINT, executeCommand, explainPlanVisibility, withUpgradePolicy, type Command, type ElementKindItem, type ModelState, type Primitive, type Revision, type Vec2 } from "@permitzip/bim-kernel";
import { PACK_CONTRACT_VERSION, PackSet, contribute, definePack, withPackSet } from "@permitzip/bim-kernel/packs";
import { ARCHITECTURE_PACK, encodeSweepPoints, trimProfileSection } from "../src";

const FT = 304.8;
const IN = 25.4;
type Pt = readonly [number, number];
const ft = ([x, y]: Pt): Vec2 => ({ x: x * FT, y: y * FT });

/** An outside add-on's body placed by one point: a 40 ft canopy north from it. */
const CANOPY: ElementKindItem = {
  kind: "acme.canopy", label: "Canopy", nature: "physical",
  shape: { fields: [{ name: "position", form: "point" }], points: (el) => [(el as unknown as { position: Vec2 }).position] },
  solid: (el) => {
    const { x, y } = (el as unknown as { position: Vec2 }).position;
    return { form: "prism", outline: [{ x: x - FT, y }, { x: x + FT, y }, { x: x + FT, y: y + 40 * FT }, { x: x - FT, y: y + 40 * FT }], z0: 9 * FT, z1: 10 * FT, category: "structure", role: "architecture" };
  },
};
const ACME = definePack({ id: "acme", name: "Acme canopies", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(ELEMENT_KIND_POINT, [CANOPY])]);
const PACKS = PackSet.create([ARCHITECTURE_PACK, ACME]);
const inPack = <T>(fn: () => T): T => withPackSet(PACKS, () => withUpgradePolicy(() => true, fn));

function run(commands: readonly unknown[], start?: ModelState): ModelState {
  return inPack(() => {
    let cur: ModelState = start ?? { modelId: "cornered", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    for (const command of commands) {
      const res = executeCommand(cur, commandSchema.parse(command) as Command);
      if (!res.ok) throw new Error(res.error.message);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
    return cur;
  });
}

const LEVELS = [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 14 * FT }];
/** A curb 6 in. wide and 12 in. deep, its top on the level, centred on its path. */
const CURB: Vec2[] = [{ x: -3 * IN, y: -12 * IN }, { x: 3 * IN, y: -12 * IN }, { x: 3 * IN, y: 0 }, { x: -3 * IN, y: 0 }];
const path = (points: readonly Pt[], closed: boolean) => (points.length > 2 ? { kind: "polyline", points: points.map(ft), ...(closed ? { closed } : {}) } : { kind: "line", start: ft(points[0]!), end: ft(points[1]!) });
const sweep = (points: readonly Pt[], { closed = false, section = CURB, base = 0, material = "civil.concrete_sidewalk" as string | null } = {}) => ({
  type: "create_element", elementId: "body", levelId: "L1", kind: "architecture.sweep", placement: path(points, closed),
  values: { "architecture.sweep_section": encodeSweepPoints(section), "architecture.base_offset_mm": base, ...(material ? { "material.id": material } : {}) },
});
/** Paving 6 in. thick on both sides of the curb across the view, stopping at its faces. */
const paving = (at: Pt) => ([["left", -10, -0.25], ["right", 0.25, 10]] as const).map(([elementId, x0, x1]) => ({
  type: "create_element", elementId, levelId: "L1", kind: "slab", size: { thicknessMm: 6 * IN },
  placement: { kind: "area", outline: [[x0, -5], [x1, -5], [x1, 5], [x0, 5]].map(([x, y]) => ft([at[0] + x!, at[1] + y!])) },
}));
/** A section 6 ft wide with its middle at `at`, cut along `axis`, 1 ft deep. */
const section = (at: Pt, axis: Pt = [1, 0], viewType = "section") => ({
  type: "create_view", viewId: "v", name: "Cut", viewType, crop: { min: { x: 0, y: -3 * FT }, max: { x: 6 * FT, y: 16 * FT } },
  props: { scale: 12, detailLevel: "fine", section: { start: ft([at[0] - 3 * axis[0], at[1] - 3 * axis[1]]), end: ft([at[0] + 3 * axis[0], at[1] + 3 * axis[1]]), direction: 1, depthMm: FT } },
});
const plan = (at: Pt, half = 2) => ({ type: "create_view", viewId: "v", name: "Window", viewType: "floor_plan", crop: { min: ft([at[0] - half, at[1] - half]), max: ft([at[0] + half, at[1] + half]) }, props: { level: "Level 1", scale: 24 } });

const without = (m: ModelState, ids: readonly string[]): ModelState => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([id]) => !ids.includes(id))) });
const prims = (m: ModelState): readonly Primitive[] => inPack(() => buildViewScene(m, "v").scene.primitives);
const shapes = (m: ModelState) => prims(m).reduce((n, p) => ({ fills: n.fills + (p.kind === "fill" ? 1 : 0), lines: n.lines + (p.kind === "line" ? 1 : 0) }), { fills: 0, lines: 0 });
/** The poché and lines `ids` add to the view. */
function ink(m: ModelState, ...ids: string[]) {
  const all = shapes(m);
  const rest = shapes(without(m, ids));
  return { fills: all.fills - rest.fills, lines: all.lines - rest.lines };
}
/** Printed width and height, in model mm, of the poché the body adds. */
function pocheSize(m: ModelState): readonly [number, number] {
  const kept = new Set(prims(without(m, ["body"])).map((p) => JSON.stringify(p)));
  const pts = prims(m).flatMap((p) => (p.kind === "fill" && !kept.has(JSON.stringify(p)) ? p.points : []));
  const span = (vs: number[]) => Math.round((Math.max(...vs) - Math.min(...vs)) * 12);
  return [span(pts.map((q) => q.x)), span(pts.map((q) => q.y))];
}

/** An island 40 ft by 60 ft; its curb starts and ends on the west side. */
const ISLAND: readonly Pt[] = [[0, 0], [40, 0], [40, 60], [0, 60]];
const HALF_ROUND: readonly Pt[] = Array.from({ length: 33 }, (_, i): Pt => [30 * Math.cos((Math.PI * i) / 32), 30 * Math.sin((Math.PI * i) / 32)]);

describe("a curb between two floors is cut and filled wherever a section crosses it", () => {
  const cases: readonly (readonly [string, readonly Pt[], boolean, Pt, Pt])[] = [
    ["straight", [[0, 0], [0, 60]], false, [0, 30], [1, 0]],
    ["turns a corner: the island's east side", ISLAND, true, [40, 30], [1, 0]],
    ["turns a corner: the island's south side", ISLAND, true, [20, 0], [0, 1]],
    ["turns a corner: the middle of a U", [[0, 0], [0, 60], [40, 60], [40, 0]], false, [20, 60], [0, 1]],
    ["turns a corner: the crown of a half circle", HALF_ROUND, false, [0, 30], [0, 1]],
  ];
  it.each(cases)("%s", (_, points, closed, at, axis) => {
    const m = run([...LEVELS, ...paving(at), sweep(points, { closed }), section(at, axis)]);
    // The control: both floors are cut and filled with or without the curb.
    if (axis[0] === 1) expect(ink(m, "left", "right").fills).toBeGreaterThan(0);
    expect(ink(m, "body").fills).toBeGreaterThan(0);
    expect(ink(m, "body").lines).toBeGreaterThanOrEqual(4);
    const [w, h] = pocheSize(m);
    expect(Math.abs(w - 6 * IN)).toBeLessThanOrEqual(3);
    expect(Math.abs(h - 12 * IN)).toBeLessThanOrEqual(3);
  });

  it("crossed at 45 degrees, it is cut 1.41 times as wide", () => {
    const m = run([...LEVELS, sweep(ISLAND, { closed: true }), section([40, 30], [Math.SQRT1_2, Math.SQRT1_2])]);
    const [w, h] = pocheSize(m);
    expect(Math.abs(w - 6 * IN * Math.SQRT2)).toBeLessThanOrEqual(3);
    expect(Math.abs(h - 12 * IN)).toBeLessThanOrEqual(3);
  });

  it("draws the same cut on the far side as on the near side, with a stated material or without", () => {
    const at = (x: number, material: string | null) => run([...LEVELS, sweep(ISLAND, { closed: true, material }), section([x, 30])]);
    const near = at(0, null);
    for (const material of [null, "civil.concrete_sidewalk"]) {
      const far = at(40, material);
      expect(pocheSize(far)).toEqual(pocheSize(near));
      expect(ink(far, "body")).toEqual(ink(near, "body"));
    }
  });

  it("adds nothing to a section inside the island, clear of every side", () => {
    expect(ink(run([...LEVELS, sweep(ISLAND, { closed: true }), section([20, 30])]), "body")).toEqual({ fills: 0, lines: 0 });
  });
});

describe("other views and other bodies that turn a corner", () => {
  it("a room's base and crown are cut at the far wall, and seen beyond the cut in its elevation", () => {
    for (const [base, trim] of [[0, trimProfileSection("band", 1 * IN, 6 * IN)], [9 * FT, trimProfileSection("cornice", 4 * IN, 4 * IN)]] as const) {
      const room = sweep(ISLAND, { closed: true, section: trim, base, material: null });
      expect(ink(run([...LEVELS, room, section([40, 30])]), "body").fills).toBeGreaterThan(0);
      // Looking east at the far wall from a foot off it: outline only, nothing cut.
      const elevation = ink(run([...LEVELS, room, section([39, 30], [0, -1], "elevation")]), "body");
      expect(elevation.lines).toBeGreaterThan(0);
      expect(elevation.fills).toBe(0);
    }
  });

  it("a plan window over the far side shows the curb there, as the plan's own report says", () => {
    const far = run([...LEVELS, sweep(ISLAND, { closed: true }), plan([40, 30])]);
    expect(ink(far, "body").lines).toBeGreaterThan(0);
    expect(inPack(() => explainPlanVisibility(far, "v"))).toMatchObject({ elements: [{ id: "body", drawn: true }] });
    expect(ink(run([...LEVELS, sweep(ISLAND, { closed: true }), plan([20, 30])]), "body").lines).toBe(0);
  });

  // The U starts and ends on the south side, 60 ft from its far leg.
  const U: readonly Pt[] = [[0, 0], [0, 60], [40, 60], [40, 0]];
  const iso = (at: Pt, half = 2) => run([...LEVELS, sweep(U), { type: "create_view", viewId: "v", name: "Isometric", viewType: "three_d", crop: { min: ft([at[0] - half, at[1] - half]), max: ft([at[0] + half, at[1] + half]) }, props: { level: "Level 1", scale: 48 } }]);
  /** As saved before 3D views had cameras: it prints as an isometric of the whole elements in its crop. */
  const noCamera = (m: ModelState): ModelState => {
    const view = m.elements.v as unknown as { props: Record<string, unknown> };
    const { camera3d, ...props } = view.props;
    expect(camera3d).toBeDefined();
    return { ...m, elements: { ...m.elements, v: { ...view, props } } } as unknown as ModelState;
  };

  it("an older isometric with no camera keeps a sweep with only its far leg in the crop, and drops one with every leg outside", () => {
    // The control: an end in the crop kept it before, too.
    expect(ink(noCamera(iso([0, 0])), "body").lines).toBeGreaterThan(0);
    // The far leg, with a corner in the crop and without one.
    expect(ink(noCamera(iso([0, 60])), "body").lines).toBeGreaterThan(0);
    expect(ink(noCamera(iso([20, 60])), "body").lines).toBeGreaterThan(0);
    // Clear of every leg: in the middle of the U, inside the box round it, and beyond it.
    expect(ink(noCamera(iso([20, 30], 10)), "body")).toEqual({ fills: 0, lines: 0 });
    expect(ink(noCamera(iso([20, 80])), "body")).toEqual({ fills: 0, lines: 0 });
  });

  it("an older isometric uses the swept body even when the placement line itself is in the crop", () => {
    // The path starts in a crop extending 2 ft either side of it. Its section is entirely 3–4 ft to one side.
    const profile = [{ x: 3 * FT, y: 0 }, { x: 4 * FT, y: 0 }, { x: 4 * FT, y: FT }, { x: 3 * FT, y: FT }];
    const test = run([...LEVELS, sweep([[0, 0], [0, 60]], { section: profile })]);
    const at = (half: number) => {
      const m = noCamera(iso([0, 0], half));
      return ink({ ...m, elements: { ...m.elements, body: test.elements.body! } }, "body");
    };
    expect(at(2)).toEqual({ fills: 0, lines: 0 });
    expect(at(5).lines).toBeGreaterThan(0);
  });

  it("a 3D view with a camera shows the far leg cut to its box, and nothing inside the U", () => {
    expect(ink(iso([20, 60]), "body").lines).toBeGreaterThan(0);
    expect(ink(iso([20, 30], 10), "body")).toEqual({ fills: 0, lines: 0 });
  });

  it("a railing round the same path", () => {
    const railing = { type: "create_element", elementId: "body", levelId: "L1", kind: "architecture.railing", placement: path(ISLAND, true), size: { heightMm: 42 * IN } };
    expect(ink(run([...LEVELS, railing, section([40, 30])]), "body").lines).toBeGreaterThan(0);
    expect(ink(run([...LEVELS, railing, plan([40, 30])]), "body").lines).toBeGreaterThan(0);
  });

  it("a stair past its landing, and follows its storey when a level moves", () => {
    const stair = { type: "create_element", elementId: "body", levelId: "L1", kind: "architecture.stair", placement: { kind: "line", start: ft([0, 0]), end: ft([0, 14]) }, values: { "architecture.stair_form": "l_shape", "architecture.flight1_risers": 6 } };
    // The first flight runs 6 risers north; the second runs 18 east, past 14 ft.
    const tall = run([...LEVELS, stair, section([15, 7], [0, 1])]);
    expect(ink(tall, "body").fills).toBeGreaterThan(0);
    // A storey half as tall has a second flight that stops short of the cut; raising it back brings the cut back.
    const low = run([{ type: "update_level", levelId: "L2", elevationMm: 7 * FT }], tall);
    expect(ink(low, "body")).toEqual({ fills: 0, lines: 0 });
    expect(ink(run([{ type: "update_level", levelId: "L2", elevationMm: 14 * FT }], low), "body")).toEqual(ink(tall, "body"));
  });

  it("a profile far to the side of its path", () => {
    const far = [{ x: 0, y: 0 }, { x: 19 * FT, y: 0 }, { x: 19 * FT, y: 6 * IN }, { x: 0, y: 6 * IN }];
    expect(ink(run([...LEVELS, sweep([[0, 0], [0, 60]], { section: far }), section([-16, 30])]), "body").fills).toBeGreaterThan(0);
  });

  it("an outside add-on's body placed by one point", () => {
    const m = run([...LEVELS, section([0, 30])]);
    const canopy = { id: "body", kind: "acme.canopy", position: ft([0, 0]), version: 0, authoredRev: {}, partition: { level: "Level 1", zone: "*", discipline: "architecture" } };
    expect(ink({ ...m, elements: { ...m.elements, body: canopy } } as unknown as ModelState, "body").fills).toBeGreaterThan(0);
  });
});
