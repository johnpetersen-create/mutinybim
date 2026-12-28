/**
 * @jest-environment node
 *
 * Steel cast in concrete, in a section that cuts the concrete. The concrete's one gray fill covered it: a bar, rod or
 * tie the cut goes through didn't show, and nothing past the cut could.
 *
 * The section runs west to east along y = 0 and looks north, 600 mm deep. A 125 mm slab (top at 0) is cast on a 1500 mm
 * footing 475 mm thick, so the two touch at -125.
 */
import { DEFAULT_GROUP_ID, buildViewPickIndex, buildViewScene, elementsAabb, measureElement, paperToModel, pickAt, resolveViewElement, resolveViewProps, tagLeaderTarget, VIEW_TEMPLATE_LOCK_KEYS, VIEW_EMBEDDED_BEYOND_FEATURE, type BimElement, type ModelState, type Vec2, type ViewElement, type ViewPickIndex } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { exportIfc } from "@permitzip/bim-ifc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { coveredInSection } from "../../bim-kernel/src/drawing/section-covered";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ANCHOR_ASSEMBLY_CLASS, ANCHOR_KEYS, CAST_IN_PART_CLASS_ID, encodeRods, FRAMING_PART_CLASS_ID } from "@permitzip/bim-pack-structural";
import { clashesOf } from "../../bim-pack-structural/__tests__/masonry-model-kit";

beforeAll(() => installFirstPartyAddOns());

const component = (elementId: string, category: string, classId: string, x: number, y: number, more: object) =>
  ({ type: "create_element", elementId, levelId: "L1", kind: "component", category, classId, placement: { kind: "point", position: { x, y } }, ...more });
/** A 16 mm bar 1200 long with its axis at `z`, running north when `across`, else east. */
const bar = (id: string, x: number, y: number, z: number, across = false) => ({
  ...component(id, "rebar", "struct.rebar", x, y, { baseOffsetMm: z, size: { widthMm: 1200, depthMm: 16 } }),
  placement: { kind: "point", position: { x, y }, ...(across ? { rotationDeg: 90 } : {}) },
});
const box = (center: readonly number[], size: readonly number[]) => ({ kind: "box", center, size });
/** A closed tie, 300 wide, from 50 below the slab's top to 400 below it: through the slab and into the footing. */
const TIE = {
  familyName: "Tie", typeName: "300 x 350", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: [], source: { kind: "script", key: "test" },
  symbol: [{ kind: "polyline", closed: false, points: [[0, 0], [100, 0]] }],
  geometry: [box([-150, 0, -225], [10, 10, 350]), box([150, 0, -225], [10, 10, 350]), box([0, 0, -55], [290, 10, 10]), box([0, 0, -395], [290, 10, 10])],
};
/** A plate 1400 wide and 60 high, its middle 500 below the slab's top. */
const EMBED = { ...TIE, familyName: "Embedded plate", typeName: "1400 x 60", geometry: [box([0, 0, -500], [1400, 10, 60])] };
const part = (partId: string, x: number, y: number, classId: string | null = CAST_IN_PART_CLASS_ID, partType: object = TIE) => [
  { type: "place_part", partId, typeId: `type-${partId}`, partType, levelId: "L1", position: { x, y }, offsetMm: 0, mark: partId },
  ...(classId ? [{ type: "set_element_class", elementIds: [partId], classId }] : []),
];
const plate = (id: string, y: number) => component(id, "anchor_assembly", ANCHOR_ASSEMBLY_CLASS, 0, y, {
  baseOffsetMm: 0, size: { widthMm: 400, depthMm: 300 },
  values: { [ANCHOR_KEYS.plateThickness]: 25, [ANCHOR_KEYS.holeDiameter]: 22, [ANCHOR_KEYS.rodDiameter]: 20, [ANCHOR_KEYS.rodLength]: 450, [ANCHOR_KEYS.rodEmbedment]: 300, [ANCHOR_KEYS.rods]: encodeRods([{ x: -125, y: 0 }, { x: 125, y: 0 }]), [ANCHOR_KEYS.rodCount]: 2 },
});

function model(commands: readonly object[], props: object = {}): Log {
  const m = twoLevels("embedded-steel");
  m.ok({ type: "create_element", elementId: "slab", kind: "slab", levelId: "L1", size: { thicknessMm: 125 }, placement: { kind: "area", outline: [{ x: -2000, y: -1500 }, { x: 2000, y: -1500 }, { x: 2000, y: 1500 }, { x: -2000, y: 1500 }] } });
  m.ok(component("ftg", "footing", "struct.footing", 0, 0, { baseOffsetMm: -125, size: { widthMm: 1500, depthMm: 1500 }, values: { "struct.footing_thickness_mm": 475 } }));
  for (const c of commands) m.ok(c as { type: string });
  m.ok({ type: "create_view", viewId: "cut", name: "Cut", viewType: "section", crop: { min: { x: 0, y: -900 }, max: { x: 4000, y: 600 } }, props: { scale: 16, detailLevel: "medium", section: { start: { x: -2000, y: 0 }, end: { x: 2000, y: 0 }, direction: 1, depthMm: 600 }, ...props } });
  return m;
}

const beyond = { embeddedBeyond: true };
const resolvedCut = (m: ModelState) => resolveViewElement(m.elements, m.elements.cut as ViewElement);

interface Range { readonly x: readonly [number, number]; readonly z: readonly [number, number] }
/** What a reader sees of one element: its solid black cuts and the lines no later fill covers, in mm along the cut from x = 0 and above Level 1. */
function drawn(m: Log, id: string): { solid: Range[]; lines: Range[] } {
  return withModelStatePacks(m.head, () => {
    const { scene, frame } = buildViewScene(m.head, "cut", [], { traceSources: true });
    const range = (points: readonly Vec2[]): Range => {
      const at = points.map((q) => paperToModel(frame, q));
      const span = (of: (q: Vec2) => number) => [Math.round(Math.min(...at.map(of))), Math.round(Math.max(...at.map(of)))] as const;
      return { x: span((q) => q.x - 2000), z: span((q) => q.y) };
    };
    const inside = (at: Vec2, ring: readonly Vec2[]) => ring.reduce((odd, a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      return a.y > at.y !== b.y > at.y && at.x < ((b.x - a.x) * (at.y - a.y)) / (b.y - a.y) + a.x ? !odd : odd;
    }, false);
    const under = (p: { readonly a: Vec2; readonly b: Vec2 }, index: number) =>
      scene.primitives.some((f, i) => i > index && f.kind === "fill" && f.source?.elementId !== id && inside({ x: (p.a.x + p.b.x) / 2, y: (p.a.y + p.b.y) / 2 }, f.points));
    const own = scene.primitives.filter((p, i) => p.source?.elementId === id && !(p.kind === "line" && under(p, i)));
    return {
      solid: own.flatMap((p) => (p.kind === "fill" && p.grey < 0.3 ? [range(p.points)] : [])),
      lines: own.flatMap((p) => (p.kind === "line" ? [range([p.a, p.b])] : [])),
    };
  });
}
/** The one range over all of these: a round fill prints as strips. */
const whole = (ranges: readonly Range[]): Range => ({ x: [Math.min(...ranges.map((r) => r.x[0])), Math.max(...ranges.map((r) => r.x[1]))], z: [Math.min(...ranges.map((r) => r.z[0])), Math.max(...ranges.map((r) => r.z[1]))] });
const lowest = (ranges: readonly Range[]) => Math.min(...ranges.map((r) => r.z[0]));
/** Whose each primitive is, in the order they print. */
const order = (m: Log) => withModelStatePacks(m.head, () => buildViewScene(m.head, "cut", [], { traceSources: true }).scene.primitives.map((p) => p.source?.elementId));

describe("steel the cut goes through", () => {
  it("prints a bar solid, over the footing's fill", () => {
    const m = model([bar("b", 300, 0, -500, true)]);
    expect(whole(drawn(m, "b").solid)).toEqual({ x: [292, 308], z: [-508, -492] });
    const printed = order(m);
    expect(printed.lastIndexOf("b")).toBeGreaterThan(printed.lastIndexOf("ftg"));
  });

  it("prints a rod alike above, inside and under two bodies cast together, and its plate as before", () => {
    const m = model([plate("bp", 0)]);
    // Each rod runs from 150 above the slab, through it, 175 into the footing.
    expect(drawn(m, "bp").solid).toEqual([{ x: [-135, -115], z: [-300, 150] }, { x: [115, 135], z: [-300, 150] }]);
  });

  it("prints a placed part once it is classed as cast in, whole", () => {
    expect(drawn(model(part("t", 0, 0)), "t").solid).toHaveLength(4);
    expect(drawn(model(part("t", 0, 0, null)), "t").solid).toEqual([]);
  });

  it.each([[{ detailLevel: "coarse" }], [{ scale: 48 }], [{ hiddenCategories: ["structure"] }], [{ hiddenElementIds: ["b"] }], [{ categoryOverrides: { "struct.rebar": { visible: false } } }]])("leaves it out with %j", (props) => {
    expect(drawn(model([bar("b", 300, 0, -500, true)], props), "b").solid).toEqual([]);
  });

  it("leaves steel in the open as any cut is drawn", () => {
    const m = model([bar("b", 300, 0, 200, true)]);
    expect(drawn(m, "b").solid).toEqual([]);
    expect(drawn(m, "b").lines.length).toBeGreaterThan(0);
  });
});

describe("steel past the cut", () => {


  it("is outlined inside the concrete only when the view asks", () => {
    const commands = [bar("b", 0, 200, -500)];
    expect(drawn(model(commands), "b").lines).toEqual([]);
    const { lines } = drawn(model(commands, beyond), "b");
    expect(lines.some((l) => l.x[0] === -600 && l.x[1] === 600)).toBe(true);
    expect(lines.every((l) => l.z[0] >= -508 && l.z[1] <= -492)).toBe(true);
  });

  it("shows through a slab and the footing it touches, and above them as before", () => {
    const rods = [plate("bp", 200)];
    expect(lowest(drawn(model(rods), "bp").lines)).toBeGreaterThanOrEqual(-1);
    const { lines, solid } = drawn(model(rods, beyond), "bp");
    expect(solid).toEqual([]);
    expect(lowest(lines)).toBe(-300);
    expect(Math.max(...lines.map((l) => l.z[1]))).toBe(150);
    expect(lowest(drawn(model(part("t", 0, 200), beyond), "t").lines)).toBe(-400);
  });

  it("stays hidden behind concrete it isn't in, past a gap and past the view's depth", () => {
    const wall = (id: string, y: number) => ({ type: "create_elements", idPrefix: id, kind: "wall", levelId: "L1", points: [{ x: -1500, y }, { x: 1500, y }], closed: false, size: { thicknessMm: 200, heightMm: 500 } });
    // A bar in the open behind the cut wall, then one in a second wall past a gap.
    expect(drawn(model([wall("w", 0), bar("b", 0, 300, 250)], beyond), "b").lines).toEqual([]);
    expect(drawn(model([wall("w", 0), wall("far", 400), bar("b", 0, 400, 250)], beyond), "b").lines).toEqual([]);
    expect(drawn(model([wall("w", 0), bar("b", 0, 50, 250)], beyond), "b").lines).not.toEqual([]);
    expect(drawn(model([bar("b", 0, 650, -500)], beyond), "b").lines).toEqual([]);
  });

  it("stops where the bar leaves the concrete, where the open part shows as before", () => {
    // From 300 inside the footing's east side (x = 750) to 300 past it, under the slab's edge.
    const { lines } = drawn(model([bar("b", 750, 200, -500)], beyond), "b");
    expect(Math.min(...lines.map((l) => l.x[0]))).toBe(150);
    expect(Math.max(...lines.map((l) => l.x[1]))).toBe(1350);
  });

  it("hides behind nearer steel", () => {
    const m = model([...part("front", 0, 100, CAST_IN_PART_CLASS_ID, EMBED), bar("back", 0, 200, -500)], beyond);
    expect(drawn(m, "back").lines).toEqual([]);
    expect(drawn(m, "front").lines).not.toEqual([]);
  });
});

describe("tags on it", () => {
  const cut = (m: ModelState) => m.elements.cut as ViewElement;
  const target = (m: Log, id: string) => withModelStatePacks(m.head, () => tagLeaderTarget(m.head, cut(m.head), { elementId: id, template: "mark", leader: true }, { x: 3500, y: 400 }));

  it("end their leaders on the steel, cut or past the cut", () => {
    const at = target(model([bar("b", 300, 0, -500, true)]), "b");
    expect(Math.abs((at?.x ?? 0) - 2300)).toBeLessThanOrEqual(8);
    expect(Math.abs((at?.y ?? 0) + 500)).toBeLessThanOrEqual(8);
    const past = target(model([bar("b", 0, 200, -500)], { embeddedBeyond: true }), "b");
    expect(Math.abs((past?.y ?? 0) + 500)).toBeLessThanOrEqual(8);
  });

  it("and a keynote list read steel past the cut as in sight only where the view shows it", () => {
    const covered = (props: object) => {
      const m = model([bar("b", 0, 200, -500)], props).head;
      const b = m.elements.b as BimElement;
      return withModelStatePacks(m, () => coveredInSection(m, cut(m), [b])(b));
    };
    expect(covered({})).toBe(true);
    expect(covered({ embeddedBeyond: true })).toBe(false);
  });
});

describe("the view setting", () => {
  it("is a section's own or its template's, and waits for a server that reads it", () => {
    const m = model([]);
    expect(m.refused({ type: "set_view_properties", viewId: "cut", props: { embeddedBeyond: true } }, (f) => f !== VIEW_EMBEDDED_BEYOND_FEATURE)).toMatch(/older version/);
    m.ok({ type: "create_view_template", viewTemplateId: "t", name: "Details", locks: ["detail_level"], props: { embeddedBeyond: true } });
    m.ok({ type: "set_view_properties", viewId: "cut", props: { viewTemplateId: "t" } });
    expect(resolveViewProps(m.head.elements, m.head.elements.cut as ViewElement).props.embeddedBeyond).toBe(true);
  });
});

describe("everything else reads it as before", () => {
  const all = (classId: string) => model([plate("bp", 0), bar("b", 300, 0, -500, true), ...part("t", 0, 0, classId)]).head;

  it("counts, clashes and exports a cast-in part as a framing part", async () => {
    const [cast, frame] = [all(CAST_IN_PART_CLASS_ID), all(FRAMING_PART_CLASS_ID)];
    const read = (m: ModelState) => withModelStatePacks(m, () => {
      return {
        quantities: ["t", "b", "bp", "ftg"].map((id) => measureElement(m.elements, m.elements[id] as BimElement)?.values),
        box: ["t", "b", "bp"].map((id) => elementsAabb(m, [id])),
        ifc: exportIfc({ model: m, project: { id: "0b7f4c52-6a1e-4d2b-9a43-5d2f0c9e7a11", name: "Sample", number: "1" }, timeStamp: "2026-11-04T00:00:00" }).text.replaceAll(CAST_IN_PART_CLASS_ID, FRAMING_PART_CLASS_ID),
      };
    });
    const [a, b] = [read(cast), read(frame)];
    expect(a.quantities).toEqual(b.quantities);
    expect(a.quantities.every((q) => q !== undefined)).toBe(true);
    for (const id of ["t", "b", "bp"]) expect(await clashesOf(cast, [id])).toEqual(await clashesOf(frame, [id]));
    expect(a.box).toEqual(b.box);
    expect(a.ifc).toBe(b.ifc);
  });

  it("reads no clash between a tie or a block and the footing and slab they are cast in, and still finds a duct through the block", async () => {
    const BLOCK = { ...TIE, familyName: "Embedded block", typeName: "100", geometry: [box([0, 0, -225], [100, 100, 300])] };
    const m = model([...part("t", 0, 0), ...part("k", 400, 0, CAST_IN_PART_CLASS_ID, BLOCK)]);
    expect(await clashesOf(m.head, [])).toEqual([]);
    m.ok({ type: "route_run", idPrefix: "d", levelId: "L1", domain: "duct", size: { shape: "rect", width: 200, height: 200 }, elevationMm: -225, system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: -600, y: 0 }, { x: 600, y: 0 }] });
    expect(await clashesOf(m.head, ["d-s1", "k"])).toHaveLength(1);
    expect(await clashesOf(m.head, ["d-s1", "ftg"])).toHaveLength(1);
  });

  it("reads a dowel through an exterior wall as cast in it, where framing there is reported", async () => {
    const DOWEL = { ...TIE, familyName: "Dowel", typeName: "3200", geometry: [box([0, 0, 900], [20, 3200, 20])] };
    const wall = { type: "create_element", kind: "wall", elementId: "w", levelId: "L1", placement: { kind: "line", start: { x: -2000, y: -1600 }, end: { x: 2000, y: -1600 } }, size: { thicknessMm: 200, heightMm: 2000 } };
    // From 500 mm past the wall's outside face to 2500 mm inside the other.
    const dowel = (classId: string | null) => model([wall, ...part("d", 0, -600, classId, DOWEL)]).head;
    expect(await clashesOf(dowel(FRAMING_PART_CLASS_ID), ["d", "w"])).toHaveLength(1);
    // With no class it is read as a service through the wall.
    expect(await clashesOf(dowel(null), ["d", "w"])).not.toEqual([]);
    expect(await clashesOf(dowel(CAST_IN_PART_CLASS_ID), ["d"])).toEqual([]);
  });

  const index = (m: Log, previous?: ViewPickIndex) => withModelStatePacks(m.head, () => buildViewPickIndex(m.head, m.head.elements.cut as ViewElement, previous));
  const first = (m: Log, x: number, y: number, from = index(m)) => withModelStatePacks(m.head, () => pickAt(from, { x: x + 2000, y }, 2)[0]);

  it("picks steel first where the section shows it, and the concrete round it elsewhere", () => {
    const cut = [bar("b", 300, 0, -500, true)];
    expect(first(model(cut), 300, -500)).toBe("b");
    expect(first(model(cut), 200, -500)).toBe("ftg");
    expect(first(model(cut, { scale: 48 }), 300, -500)).toBe("ftg");
    // Between two rods, the concrete is what is there.
    expect(first(model([plate("bp", 0)]), 125, -250)).toBe("bp");
    expect(first(model([plate("bp", 0)]), 0, -250)).toBe("ftg");
    const past = [bar("b", 0, 200, -500)];
    expect(first(model(past), 0, -500)).toBe("ftg");
    expect(first(model(past, { embeddedBeyond: true }), 0, -500)).toBe("b");
  });

  it("picks past the cut only what the drawing outlines there", () => {
    const wall = (id: string, y: number) => ({ type: "create_elements", idPrefix: id, kind: "wall", levelId: "L1", points: [{ x: -1500, y }, { x: 1500, y }], closed: false, size: { thicknessMm: 200, heightMm: 500 } });
    const at = (...commands: readonly object[]) => {
      const m = model(commands, beyond);
      return m.head.elements[first(m, 0, 250) ?? ""]?.kind;
    };
    // In the open behind the wall, and in a second wall past a gap, the drawing leaves the bar out.
    expect(at(wall("w", 0), bar("b", 0, 300, 250))).toBe("wall");
    expect(at(wall("w", 0), wall("far", 400), bar("b", 0, 400, 250))).toBe("wall");
    expect(at(wall("w", 0), bar("b", 0, 50, 250))).toBe("component");
    // Behind nearer steel, the steel in front is what is there.
    const m = model([...part("front", 0, 100, CAST_IN_PART_CLASS_ID, EMBED), bar("back", 0, 200, -500)], beyond);
    expect(first(m, 0, -500)).toBe("front");
  });

  it("leaves a cut bar that is in no concrete where it was", () => {
    // Above the slab, in a long part the cut also goes through.
    const sleeve = { ...TIE, familyName: "Sleeve", typeName: "200", geometry: [box([0, 0, 400], [200, 3000, 200])] };
    const m = model([bar("b", 0, 0, 400, true), ...part("s", 0, 0, null, sleeve)]);
    const plain = model([bar("b", 0, 0, 400, true), ...part("s", 0, 0, null, sleeve)], { scale: 48 });
    expect(first(m, 0, 400)).toBe(first(plain, 0, 400));
  });

  /** Every view setting that can change what a section draws inside its concrete. The bar at x = -600 is in the cut; the one at z = -300 is 200 past it. */
  const steel = [bar("c", -600, 0, -500, true), bar("p", 0, 200, -300)];
  const SETTINGS: readonly (readonly [string, object])[] = [
    ["as it is", {}],
    ...["wireframe", "hidden_line", "shaded", "shaded_edges", "realistic"].map((visualStyle) => [`visual style ${visualStyle}`, { visualStyle }] as const),
    ["gray surfaces", { visualStyle: "shaded", surfaceColors: "gray" }],
    ["hidden lines", { showHiddenLines: true }],
    ["hidden lines, shaded", { showHiddenLines: true, visualStyle: "shaded" }],
    ["hidden lines of structure", { hiddenLineCategories: ["structure"] }],
    ...[8, 32, 33, 48].map((scale) => [`scale 1:${scale}`, { scale }] as const),
    ...["coarse", "fine"].map((detailLevel) => [`${detailLevel} detail`, { detailLevel }] as const),
    ["coarse bars", { categoryOverrides: { "struct.rebar": { detailLevel: "coarse" } } }],
    ["fine bars in a coarse view", { detailLevel: "coarse", categoryOverrides: { "struct.rebar": { detailLevel: "fine" } } }],
    ["bars off", { categoryOverrides: { "struct.rebar": { visible: false } } }],
    ["footings off", { categoryOverrides: { "struct.footing": { visible: false } } }],
    ["halftone, transparent bars", { categoryOverrides: { "struct.rebar": { halftone: true, transparency: 0.5, lineWeights: { cut: "thin", projection: "thin" } } } }],
    ["transparent footings", { categoryOverrides: { "struct.footing": { transparency: 1 } } }],
    ["structure off", { hiddenCategories: ["structure"] }],
    ["one bar hidden", { hiddenElementIds: ["p"] }],
    ["the footing hidden", { hiddenElementIds: ["ftg"] }],
    ["cuts by material", { cutFill: "material", detailLevel: "fine" }],
    ["solid pipe cuts", { cutPattern: "solid" }],
    ["another discipline", { discipline: "mechanical" }],
    ["its phase's filter", { phaseFilterId: "no-new" }],
    ["its group in halftone", { groupDisplay: { [DEFAULT_GROUP_ID]: "halftone" } }],
    ["no crop", { cropView: false }],
    ["a shallow view", { section: { start: { x: -2000, y: 0 }, end: { x: 2000, y: 0 }, direction: 1, depthMm: 150 } }],
    ["the other way", { section: { start: { x: -2000, y: 0 }, end: { x: 2000, y: 0 }, direction: -1, depthMm: 600 } }],
  ];
  const cases = SETTINGS.flatMap(([name, props]) => [false, true].flatMap((embeddedBeyond) => (["the view's own", ...("section" in props ? [] : ["a template's"])]).map((from) => [name, embeddedBeyond ? "on" : "off", from, { ...props, embeddedBeyond }] as const)));

  it.each(cases)("finds what the drawing has on top: %s, outlines %s, %s", (_name, _beyond, from, props) => {
    const m = model(steel);
    m.ok({ type: "create_phase_filter", filterId: "no-new", name: "No new work", statuses: { existing: "show", new: "hide", demolished: "show", temporary: "show" } });
    const templated = from === "a template's";
    if (templated) {
      m.ok({ type: "create_view_template", viewTemplateId: "t", name: "Details", locks: [...VIEW_TEMPLATE_LOCK_KEYS], props: { scale: 16, detailLevel: "medium" } });
      m.ok({ type: "set_view_properties", viewId: "cut", props: { viewTemplateId: "t" } });
    }
    // An index from before the setting, brought up to date, has to read as a new one does.
    const reused = index(m);
    if (templated) m.ok({ type: "update_view_template", viewTemplateId: "t", props });
    else m.ok({ type: "set_view_properties", viewId: "cut", props });
    const mirrored = "section" in props && (props.section as { direction: number }).direction === -1;
    const has = (id: string, x: number, z: number) => {
      const { solid, lines } = drawn(m, id);
      const at = [...solid, ...(lines.length > 0 ? [whole(lines)] : [])];
      return at.some((r) => x >= r.x[0] - 1 && x <= r.x[1] + 1 && z >= r.z[0] - 1 && z <= r.z[1] + 1);
    };
    const view = resolvedCut(m.head);
    for (const [x, z] of [[-600, -500], [0, -300], [0, -450]] as const) {
      const u = mirrored ? -x : x;
      const shown = ["c", "p"].find((id) => has(id, u, z));
      for (const from of [index(m), index(m, reused)]) expect([x, z, ["c", "p"].find((id) => id === first(m, u, z, from))]).toEqual([x, z, shown]);
    }
    // Views that keep hidden lines call nothing covered, whatever it is.
    if (view.props?.visualStyle === "wireframe" || view.props?.showHiddenLines || view.props?.hiddenLineCategories?.length) return;
    for (const id of ["c", "p"] as const) {
      const { solid, lines } = drawn(m, id);
      const el = m.head.elements[id] as BimElement;
      if (solid.length + lines.length > 0) expect([id, withModelStatePacks(m.head, () => coveredInSection(m.head, view, [el])(el))]).toEqual([id, false]);
    }
  });

  it("goes by the scale a sheet prints the section at, where that isn't the view's own", () => {
    const m = model(steel, { scale: 48, ...beyond });
    const at = (scale?: number) => withModelStatePacks(m.head, () => [[1400, -500], [2000, -300]].map(([x, y]) => pickAt(index(m), { x: x!, y: y! }, 2, scale)[0]));
    expect(at()).toEqual(["ftg", "ftg"]);
    expect(at(16)).toEqual(["c", "p"]);
    const p = m.head.elements.p as BimElement;
    const covered = (scale?: number) => withModelStatePacks(m.head, () => coveredInSection(m.head, resolvedCut(m.head), [p], scale)(p));
    expect([covered(), covered(16)]).toEqual([true, false]);
  });

  it("reads a reused index as a fresh one after its template, or the concrete, changes", () => {
    const m = model([bar("b", 0, 200, -500)]);
    m.ok({ type: "create_view_template", viewTemplateId: "t", name: "Details", locks: ["detail_level"], props: { embeddedBeyond: true } });
    m.ok({ type: "set_view_properties", viewId: "cut", props: { viewTemplateId: "t" } });
    const shown = index(m);
    expect(first(m, 0, -500, shown)).toBe("b");
    m.ok({ type: "update_view_template", viewTemplateId: "t", props: { embeddedBeyond: false } });
    const off = index(m, shown);
    expect(first(m, 0, -500, off)).toBe("ftg");
    expect(first(m, 0, -500)).toBe("ftg");
    m.ok({ type: "update_view_template", viewTemplateId: "t", props: { embeddedBeyond: true } });
    const on = index(m, off);
    expect(first(m, 0, -500, on)).toBe("b");
    // The footing moves toward the reader, so it ends short of the bar and the drawing no longer shows the bar.
    m.ok({ type: "move_elements", ids: ["ftg"], delta: { x: 0, y: -650 } });
    expect(drawn(m, "b").lines).toEqual([]);
    expect(first(m, 0, -500, index(m, on))).toBe(first(m, 0, -500));
    expect(first(m, 0, -500)).toBe("ftg");
  });
});
