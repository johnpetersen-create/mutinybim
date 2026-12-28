/** @jest-environment node */
/**
 * Solids marked `support: true` hold a part up (hanger wires, rods) and don't count toward the body its clearance
 * zones measure from. Sections draw the zones of such a part, dashed, where they stand; plans drew them already.
 *
 * Fails on the previous code: the mark was dropped, every zone started at the wire tops and no section drew one.
 */
import {
  buildViewScene, clearanceBounds, executeCommand, isKind, localBounds, partClearances, partTypeDefinitionSchema, partTypeIssues, partTypeProtocolFeatures,
  PARTS_SUPPORT_SOLIDS_FEATURE, resolveGeometry, withUpgradePolicy, type PartTypeDefinition, type Primitive, type Vec2,
} from "../src";
import { element, twoLevels, type Log } from "./a13a-fixtures";

const WIRE = 3000;
const BASE = 2700;
type Mark = { readonly support?: true };
const SUPPORT: Mark = { support: true };

/** A 1200 x 600 x 80 housing on four wires as tall as the `wire` parameter, with 150 mm to keep clear above it. */
function panel(mark: Mark): PartTypeDefinition {
  return {
    familyName: "Hung panel", typeName: "1200 x 600", category: "mechanical_equipment", typeParams: [], typeValues: {},
    instanceParams: [{ name: "wire", label: "Wire height", kind: "length", unit: "mm", default: 1000, min: 0 }],
    geometry: [
      { kind: "box", center: [0, 0, 40], size: [1200, 600, 80] },
      ...[-550, 550].flatMap((x) => [-250, 250].map((y) => ({
        kind: "cylinder" as const, axis: "z" as const, center: [x, y, { param: "wire", scale: 0.5, add: 80 }] as [number, number, { param: string; scale: number; add: number }],
        radius: 3, height: { param: "wire" }, ...mark,
      }))),
    ],
    symbol: [{ kind: "rect", center: [0, 0], size: [1200, 600] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1" },
    connectors: [],
    clearances: [{ id: "wiring", name: "Wiring space", purpose: "service_access", face: "top", depth: 150 }],
  };
}

/** The same panel as sketched features: one wire, mirrored across both axes. */
function modelled(mark: Mark): PartTypeDefinition {
  const { geometry: _simple, ...rest } = panel({});
  return partTypeDefinitionSchema.parse({
    ...rest, geometry: [], symbol: [], model: {
      schema: 2, id: "panel_model", referencePlanes: [], types: [], symbols: [], planDisplay: "model",
      sketches: [
        { id: "s1", name: "Housing", plane: "base", constraints: [], points: [{ id: "a", u: -600, v: -300 }, { id: "b", u: 600, v: -300 }, { id: "c", u: 600, v: 300 }, { id: "d", u: -600, v: 300 }], entities: [{ kind: "rectangle", id: "r", corners: ["a", "b", "c", "d"] }] },
        { id: "s2", name: "Wire", plane: "base", constraints: [], points: [{ id: "o", u: 550, v: 250 }], entities: [{ kind: "circle", id: "r", center: "o", radius: 3 }] },
      ],
      profiles: [{ id: "p1", name: "Housing", sketch: "s1", outer: { edges: ["r"] } }, { id: "p2", name: "Wire", sketch: "s2", outer: { edges: ["r"] } }],
      features: [
        { kind: "extrude", id: "housing", name: "Housing", operation: "join", profile: "p1", start: 0, end: 80 },
        { kind: "extrude", id: "wires", name: "Wires", operation: "join", profile: "p2", start: 80, end: { param: "wire", add: 80 }, ...mark },
        { kind: "pattern", id: "pairs", name: "Pairs", features: ["wires"], arrangement: { kind: "linear", axis: "x", count: 2, spacing: -1100 } },
      ],
    },
  });
}

const values = { wire: WIRE };

it("a marked solid with no id that an older app changed counts as a lost mark, since nothing says it is the same one", () => {
  const m = twoLevels("part-supports-moved");
  withUpgradePolicy(() => true, () => m.ok({ type: "save_part_types", types: [{ typeId: "t", definition: panel(SUPPORT) }] }));
  const moved = { ...panel(SUPPORT), geometry: panel(SUPPORT).geometry.map((g, i) => (i === 1 && g.kind === "cylinder" ? { ...g, radius: 4 } : g)) };
  const save = (writer: (f: string) => boolean) => withUpgradePolicy(() => true, () => executeCommand(m.head, { type: "save_part_types", types: [{ typeId: "t", definition: moved }] }), writer);
  const older = save((f) => f !== PARTS_SUPPORT_SOLIDS_FEATURE);
  expect(older.ok).toBe(false);
  if (!older.ok) expect(older.error.message).toMatch(/drop the mark saying which solids are supports \(1\)/);
  expect(save(() => true).ok).toBe(true);
});

describe.each([["simple shapes", panel], ["sketched features and their pattern copies", modelled]] as const)("a part built from %s", (_how, build) => {
  it("measures clearance from everything but its supports, and still measures all of it for everything else", () => {
    const def = build(SUPPORT);
    expect(partTypeIssues(def)).toEqual([]);
    const solids = resolveGeometry(def, values);
    expect(clearanceBounds(solids)).toEqual({ min: [-600, -300, 0], max: [600, 300, 80] });
    expect(localBounds(solids).max[2]).toBeCloseTo(WIRE + 80);
  });

  it("changes nothing for a part with no support marked", () => {
    const solids = resolveGeometry(build({}), values);
    expect(solids.some((s) => "support" in s)).toBe(false);
    expect(clearanceBounds(solids)).toEqual(localBounds(solids));
    expect(partTypeProtocolFeatures(build({}))).not.toContain(PARTS_SUPPORT_SOLIDS_FEATURE);
  });

  it("protects existing support marks from a whole replacement by an older peer", () => {
    const m = twoLevels("part-supports");
    withUpgradePolicy(() => true, () => m.ok({ type: "save_part_types", types: [{ typeId: "t", definition: build(SUPPORT) }] }));
    const remove = () => executeCommand(m.head, { type: "save_part_types", types: [{ typeId: "t", definition: build({}) }] });
    const legacy = withUpgradePolicy((f) => f !== PARTS_SUPPORT_SOLIDS_FEATURE, remove);
    expect(legacy.ok).toBe(false);
    if (!legacy.ok) expect(legacy.error.message).toMatch(/which solids are supports/);
    expect(withUpgradePolicy(() => true, remove).ok).toBe(true);
  });

  it("asks the app that wrote the save about a mark it leaves out, and everyone about one it writes", () => {
    const m = twoLevels("part-supports");
    const all = () => true, older = (f: string) => f !== PARTS_SUPPORT_SOLIDS_FEATURE;
    const save = (definition: PartTypeDefinition, everyone: (f: string) => boolean, writer: (f: string) => boolean) =>
      withUpgradePolicy(everyone, () => executeCommand(m.head, { type: "save_part_types", types: [{ typeId: "t", definition }] }), writer);
    withUpgradePolicy(all, () => m.ok({ type: "save_part_types", types: [{ typeId: "t", definition: build(SUPPORT) }] }));
    // The older app has left: everyone still connected reads the marks, and its save would have dropped them.
    const dropped = save(build({}), all, older);
    expect(dropped.ok).toBe(false);
    if (!dropped.ok) expect(dropped.error.message).toMatch(/can't be saved from this older version, because it would drop the marks? saying which solids are supports \(\d\)\. Nothing was saved/);
    expect(save({ ...build(SUPPORT), description: "Renamed" }, all, older).ok).toBe(true);
    expect(save(build({}), older, all).ok).toBe(true);
    const written = save({ ...build(SUPPORT), clearances: [], geometry: [...build(SUPPORT).geometry, { kind: "box", center: [0, 0, 500], size: [5, 5, 5], support: true }] }, older, all);
    expect(written.ok).toBe(false);
    if (!written.ok) expect(written.error.message).toMatch(/older version that doesn't store which solids are supports/);
  });

  it("is refused by an older model server, which would drop the mark", () => {
    expect(partTypeProtocolFeatures(build(SUPPORT))).toContain(PARTS_SUPPORT_SOLIDS_FEATURE);
    const m = twoLevels("part-supports");
    const save = withUpgradePolicy((f) => f !== PARTS_SUPPORT_SOLIDS_FEATURE, () => executeCommand(m.head, { type: "save_part_types", types: [{ typeId: "t", definition: build(SUPPORT) }] }));
    expect(save.ok).toBe(false);
    if (!save.ok) expect(save.error.message).toMatch(/older version that doesn't store which solids are supports/);
  });

  it("says when every solid is a support", () => {
    const def = build(SUPPORT);
    const all = def.model
      ? { ...def, model: { ...def.model, features: def.model.features.map((f) => ("operation" in f ? { ...f, support: true } : f)) } } as PartTypeDefinition
      : { ...def, geometry: def.geometry.map((g) => ({ ...g, support: true })) };
    expect(partTypeIssues(all).map((i) => i.message).join()).toMatch(/Every solid is marked as a support/);
  });
});

it("refuses a cut marked as a support", () => {
  const def = modelled({});
  const cut = { ...def, model: { ...def.model, features: def.model?.features.map((f) => (f.id === "wires" ? { ...f, operation: "cut", support: true } : f)) } } as PartTypeDefinition;
  expect(partTypeIssues(cut).map((i) => i.message).join()).toMatch(/"Wires" removes material, so it can't be a support/);
});

/** The panel hung 2700 up and turned, with a plan and a section through it. */
function hung(def: PartTypeDefinition, over: { rotationDeg?: number; section?: object; props?: object } = {}): Log {
  const m = twoLevels("part-supports");
  withUpgradePolicy(() => true, () => m.ok({ type: "place_part", partId: "cp", typeId: "t", partType: def, levelId: "L1", position: { x: 2000, y: 0 }, offsetMm: BASE, rotationDeg: over.rotationDeg ?? 0, mark: "CP-1", values }));
  m.ok({ type: "create_view", viewId: "sec", name: "Section", viewType: "section", crop: { min: { x: 0, y: 2000 }, max: { x: 4000, y: 6500 } },
    props: { scale: 20, section: { start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, depthMm: 1500, direction: 1, ...over.section }, ...over.props } });
  m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: 0, y: -1500 }, max: { x: 4000, y: 1500 } }, props: { level: "Level 1", scale: 20, cutHeightMm: 3500 } });
  return m;
}

const partOf = (m: Log) => {
  const el = element(m.head, "cp");
  if (!isKind(el, "part")) throw new Error("not a part");
  return el;
};

/** The box around the clearance linework of a view (its own dash), in model millimetres, and what its text says. */
function dashed(m: Log, viewId: string): { box: { min: Vec2; max: Vec2 } | null; words: string } {
  const { frame, scene } = buildViewScene(m.head, viewId);
  const at = (q: Vec2) => ({ x: Math.round((q.x - frame.center.x) * frame.scale + frame.modelCenter.x), y: Math.round((frame.center.y - q.y) * frame.scale + frame.modelCenter.y) });
  const prims = scene.primitives as Primitive[];
  const pts = prims.flatMap((p) => (p.kind === "line" && String(p.dash) === "2.2,1.2" ? [at(p.a), at(p.b)] : []));
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return {
    box: pts.length === 0 ? null : { min: { x: Math.min(...xs), y: Math.min(...ys) }, max: { x: Math.max(...xs), y: Math.max(...ys) } },
    words: prims.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join(" "),
  };
}

describe("a hung panel in a model", () => {
  it("starts its zone at the housing, whatever the wire height", () => {
    const m = hung(panel(SUPPORT));
    expect(partClearances(m.head, partOf(m)).map((z) => [z.bottomMm, z.topMm])).toEqual([[BASE + 80, BASE + 230]]);
    const before = hung(panel({}));
    expect(partClearances(before.head, partOf(before)).map((z) => [z.bottomMm, z.topMm])).toEqual([[BASE + WIRE + 80, BASE + WIRE + 230]]);
  });

  it("draws the zone at the housing in section and plan", () => {
    const m = hung(panel(SUPPORT));
    expect(dashed(m, "sec")).toMatchObject({ box: { min: { x: 1400, y: BASE + 80 }, max: { x: 2600, y: BASE + 230 } }, words: expect.stringContaining("WIRING SPACE") });
    expect(dashed(m, "plan")).toMatchObject({ box: { min: { x: 1400, y: -300 }, max: { x: 2600, y: 300 } } });
  });

  it("draws it turned, seen from the other side, and without its name when the view hides clearance labels", () => {
    const m = hung(panel(SUPPORT), { rotationDeg: 90, section: { start: { x: 4000, y: 0 }, end: { x: 0, y: 0 } }, props: { showClearanceLabels: false } });
    const seen = dashed(m, "sec");
    expect(seen.box).toEqual({ min: { x: 1700, y: BASE + 80 }, max: { x: 2300, y: BASE + 230 } });
    expect(seen.words).not.toContain("WIRING");
  });

  it("clips a rotated clearance to the section before measuring the visible width", () => {
    // The leftmost corner is behind the viewer. At y = 0 the 600 mm short side limits x to 2000 - 300√2.
    const m = hung(panel(SUPPORT), { rotationDeg: 45 });
    expect(dashed(m, "sec").box).toEqual({ min: { x: 1576, y: BASE + 80 }, max: { x: 2636, y: BASE + 230 } });
  });

  it("leaves it out of a section that looks away from it or stops short of it", () => {
    expect(dashed(hung(panel(SUPPORT), { section: { start: { x: 0, y: 400 }, end: { x: 4000, y: 400 } } }), "sec").box).toBeNull();
    expect(dashed(hung(panel(SUPPORT), { section: { start: { x: 0, y: -900 }, end: { x: 4000, y: -900 }, depthMm: 500 } }), "sec").box).toBeNull();
  });

  it("hides it behind a nearer wall", () => {
    const m = hung(panel(SUPPORT), { section: { start: { x: 0, y: -900 }, end: { x: 4000, y: -900 }, depthMm: 2000 } });
    expect(dashed(m, "sec").box).not.toBeNull();
    m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: -600 }, end: { x: 4000, y: -600 } }, size: { heightMm: 3500, thicknessMm: 100 } });
    expect(dashed(m, "sec").box).toBeNull();
  });

  it("draws no zone in the section of a part with no support marked, as before", () => {
    expect(dashed(hung(panel({})), "sec").box).toBeNull();
  });
});
