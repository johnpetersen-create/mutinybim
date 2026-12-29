/**
 * @jest-environment node
 *
 * Per-view hatched elements (#2288): `ViewProps.hatchedElementIds` crosses the
 * seen faces of named elements with the drafting diagonal in one view, so they
 * read on a black and white print. Install sheets hatch each step's own
 * elements. Stored only when peers read `views:hatched_elements`; the strokes
 * are hidden where a nearer face covers them; a hidden element stays hidden; a
 * deleted element leaves the list.
 */
import {
  DEFAULT_SETTINGS,
  VIEW_HATCHED_ELEMENTS_FEATURE,
  VIEW_HIDDEN_ELEMENTS_FEATURE,
  asRevision,
  buildViewScene,
  commandSchema,
  executeCommand,
  withUpgradePolicy,
  type ModelState,
  type PartTypeDefinition,
  type ViewElement,
} from "../src";

const FEATURES = new Set([VIEW_HATCHED_ELEMENTS_FEATURE, VIEW_HIDDEN_ELEMENTS_FEATURE]);

function run(model: ModelState, raw: Record<string, unknown>, features: (f: string) => boolean = (f) => FEATURES.has(f)): ModelState {
  const res = withUpgradePolicy(features, () => executeCommand(model, commandSchema.parse(raw)));
  if (!res.ok) throw new Error(`Command ${String(raw.type)} failed: ${res.error.message}`);
  return res.model;
}

const boxType: PartTypeDefinition = {
  familyName: "Box",
  typeName: "1 m",
  category: "mechanical_equipment",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 1000, 1000] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [1000, 1000], pen: "medium" }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "1.0.0" },
};

/** Box A, and box B half a box nearer the south-west viewer, so B covers part of A in the isometric. */
function twoBoxes(): ModelState {
  let model: ModelState = { modelId: "hatched-elements", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  model = run(model, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  model = run(model, { type: "place_part", partId: "box-a", typeId: "pt-box", partType: boxType, position: { x: 600, y: 600 }, levelId: "lvl-1", mark: "A" });
  model = run(model, { type: "place_part", partId: "box-b", typeId: "pt-box", position: { x: 0, y: 0 }, levelId: "lvl-1", mark: "B" });
  return run(model, {
    type: "create_3d_view", viewId: "v3", name: "Two boxes",
    cropBox: { center: { x: 300, y: 300, z: 500 }, halfSize: { x: 2000, y: 2000, z: 1000 }, rotationDeg: 0 },
    lookFrom: "south_west", projection: "orthographic", showCropBox: false,
  });
}

const view = (m: ModelState) => m.elements["v3"] as ViewElement;
const setView = (m: ModelState, props: Record<string, unknown>, features?: (f: string) => boolean) => run(m, { type: "set_view_properties", viewId: "v3", props }, features);

/** An element's strokes at 45° on paper (the drafting diagonal; no edge of an isometric box runs at 45°), and their length. */
function hatchOf(m: ModelState, id: string): { readonly count: number; readonly length: number; readonly tones: ReadonlySet<string> } {
  let count = 0;
  let length = 0;
  const tones = new Set<string>();
  for (const prim of buildViewScene(m, "v3", [], { traceSources: true }).scene.primitives) {
    if (prim.kind !== "line" || prim.source?.elementId !== id) continue;
    const dx = prim.b.x - prim.a.x;
    const dy = prim.b.y - prim.a.y;
    const long = Math.hypot(dx, dy);
    if (long < 1e-6 || Math.abs(Math.abs(dx) - Math.abs(dy)) > 1e-6 * long) continue;
    count += 1;
    length += long;
    tones.add(prim.tone ?? "ink");
  }
  return { count, length, tones };
}

describe("hatched elements in one view (#2288)", () => {
  it("is refused while a peer can't store it, then stored without repeats, and [] clears it", () => {
    const model = twoBoxes();
    expect(() => setView(model, { hatchedElementIds: ["box-a"] }, (f) => f !== VIEW_HATCHED_ELEMENTS_FEATURE)).toThrow(/Hatching individual elements in a view can't be saved yet/);
    const hatched = setView(model, { hatchedElementIds: ["box-a", "box-a"] });
    expect(view(hatched).props?.hatchedElementIds).toEqual(["box-a"]);
    const cleared = setView(hatched, { hatchedElementIds: [] });
    expect(view(cleared).props).not.toHaveProperty("hatchedElementIds");
  });

  it("hatches only the named element's faces, in its own tone; without the list nothing is hatched", () => {
    expect(hatchOf(twoBoxes(), "box-a").count).toBe(0);
    const model = setView(twoBoxes(), { hatchedElementIds: ["box-a"] });
    const a = hatchOf(model, "box-a");
    expect(a.count).toBeGreaterThan(10);
    expect([...a.tones]).toEqual(["ink"]);
    expect(hatchOf(model, "box-b").count).toBe(0);
  });

  it("hides the strokes where a nearer element covers the face", () => {
    const model = setView(twoBoxes(), { hatchedElementIds: ["box-a"] });
    const behind = hatchOf(model, "box-a").length;
    const clear = hatchOf(setView(model, { hiddenElementIds: ["box-b"] }), "box-a").length;
    expect(behind).toBeLessThan(clear * 0.95);
  });

  it("keeps a hidden element hidden, hatched or not", () => {
    const model = setView(twoBoxes(), { hatchedElementIds: ["box-a"], hiddenElementIds: ["box-a"] });
    expect(hatchOf(model, "box-a").count).toBe(0);
  });

  it("drops a deleted element from the list, so a new element with that id is not hatched", () => {
    const model = setView(twoBoxes(), { hatchedElementIds: ["box-a", "box-b"] });
    const after = run(model, { type: "delete_elements", ids: ["box-a"], policy: "disconnect" });
    expect(view(after).props?.hatchedElementIds).toEqual(["box-b"]);
  });
});

it("does not duplicate a hatched list onto a peer that cannot preserve it", () => {
  const m = setView(twoBoxes(), { hatchedElementIds: ["box-a"] });
  const copy = { type: "duplicate_view", viewId: "v3", newViewId: "copy" };
  expect(() => run(m, copy, (f) => f !== VIEW_HATCHED_ELEMENTS_FEATURE)).toThrow(/Hatching individual/);
  expect(run(m, copy, () => true).elements.copy).toMatchObject({ props: { hatchedElementIds: ["box-a"] } });
});

it("hatches a see-through element in a shaded view as in hidden line", () => {
  // Box A made of glass: in a style that fills, glass hides nothing behind it, but its own faces still show.
  const glassType: PartTypeDefinition = {
    ...boxType,
    typeName: "1 m glass",
    materials: [{ id: "part.glass", name: "Glass", color: "#88aacc", opacity: 0.4 }],
    geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 1000, 1000], material: "part.glass" }],
  };
  const all = () => true;
  let model: ModelState = { modelId: "hatched-glass", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  model = run(model, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  model = run(model, { type: "place_part", partId: "box-a", typeId: "pt-glass", partType: glassType, position: { x: 0, y: 0 }, levelId: "lvl-1", mark: "A" }, all);
  model = run(model, {
    type: "create_3d_view", viewId: "v3", name: "Glass box",
    cropBox: { center: { x: 0, y: 0, z: 500 }, halfSize: { x: 2000, y: 2000, z: 1000 }, rotationDeg: 0 },
    lookFrom: "south_west", projection: "orthographic", showCropBox: false,
  });
  model = setView(model, { hatchedElementIds: ["box-a"] });
  const line = hatchOf(model, "box-a").count;
  expect(line).toBeGreaterThan(10);
  for (const visualStyle of ["shaded", "shaded_edges", "realistic"]) {
    expect(hatchOf(setView(model, { visualStyle }), "box-a").count).toBeGreaterThan(10);
  }
});
