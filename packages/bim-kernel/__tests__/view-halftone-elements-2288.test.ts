/**
 * @jest-environment node
 *
 * Per-view halftone elements (#2288): `ViewProps.halftoneElementIds` greys
 * named elements in one view, whatever their category or discipline says.
 * Install sheets use it to grey what earlier steps put in. Stored only when
 * peers read `views:halftone_elements`; a hidden element stays hidden; a
 * deleted element leaves the list.
 */
import {
  DEFAULT_SETTINGS,
  VIEW_HALFTONE_ELEMENTS_FEATURE,
  VIEW_HIDDEN_ELEMENTS_FEATURE,
  asRevision,
  buildViewScene,
  commandSchema,
  elementLook,
  executeCommand,
  withUpgradePolicy,
  type ModelState,
  type PartTypeDefinition,
  type ViewElement,
} from "../src";

const FEATURES = new Set([VIEW_HALFTONE_ELEMENTS_FEATURE, VIEW_HIDDEN_ELEMENTS_FEATURE]);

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

function twoBoxes(): ModelState {
  let model: ModelState = { modelId: "halftone-elements", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  model = run(model, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  model = run(model, { type: "place_part", partId: "box-a", typeId: "pt-box", partType: boxType, position: { x: 0, y: 0 }, levelId: "lvl-1", mark: "A" });
  model = run(model, { type: "place_part", partId: "box-b", typeId: "pt-box", position: { x: 2500, y: 0 }, levelId: "lvl-1", mark: "B" });
  return run(model, {
    type: "create_3d_view", viewId: "v3", name: "Two boxes",
    cropBox: { center: { x: 1250, y: 0, z: 500 }, halfSize: { x: 2500, y: 1500, z: 1000 }, rotationDeg: 0 },
    lookFrom: "south_west", projection: "orthographic", showCropBox: false,
  });
}

const view = (m: ModelState) => m.elements["v3"] as ViewElement;
const setView = (m: ModelState, props: Record<string, unknown>, features?: (f: string) => boolean) => run(m, { type: "set_view_properties", viewId: "v3", props }, features);
/** Each element's line tones in the view's drawing. */
function tonesByElement(m: ModelState): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const prim of buildViewScene(m, "v3", [], { traceSources: true }).scene.primitives) {
    const id = prim.source?.elementId;
    if (!id || prim.kind !== "line") continue;
    const tones = out.get(id) ?? new Set<string>();
    tones.add(prim.tone ?? "ink");
    out.set(id, tones);
  }
  return out;
}

describe("halftone elements in one view (#2288)", () => {
  it("is refused while a peer can't store it, then stored without repeats, and [] clears it", () => {
    const model = twoBoxes();
    expect(() => setView(model, { halftoneElementIds: ["box-a"] }, () => false)).toThrow(/Greying individual elements in a view can't be saved yet/);
    const greyed = setView(model, { halftoneElementIds: ["box-a", "box-a"] });
    expect(view(greyed).props?.halftoneElementIds).toEqual(["box-a"]);
    const cleared = setView(greyed, { halftoneElementIds: [] });
    expect(view(cleared).props).not.toHaveProperty("halftoneElementIds");
  });

  it("greys only the named element; a hidden one stays hidden", () => {
    const model = setView(twoBoxes(), { halftoneElementIds: ["box-a"] });
    expect(elementLook(model, view(model), model.elements["box-a"]!).halftone).toBe(true);
    expect(elementLook(model, view(model), model.elements["box-b"]!).halftone).not.toBe(true);
    const both = setView(model, { hiddenElementIds: ["box-a"] });
    expect(elementLook(both, view(both), both.elements["box-a"]!).visible).toBe(false);
  });

  it("draws the named element halftone and leaves the other in ink", () => {
    const plain = tonesByElement(twoBoxes());
    expect([...(plain.get("box-a") ?? [])]).toEqual(["ink"]);
    const greyed = tonesByElement(setView(twoBoxes(), { halftoneElementIds: ["box-a"] }));
    expect([...(greyed.get("box-a") ?? [])]).toEqual(["halftone"]);
    expect([...(greyed.get("box-b") ?? [])]).toEqual(["ink"]);
  });

  it("drops a deleted element from the list, so a new element with that id is drawn in ink", () => {
    const model = setView(twoBoxes(), { halftoneElementIds: ["box-a", "box-b"], hiddenElementIds: ["box-b"] });
    const after = run(model, { type: "delete_elements", ids: ["box-a"], policy: "disconnect" });
    expect(view(after).props?.halftoneElementIds).toEqual(["box-b"]);
    expect(view(after).props?.hiddenElementIds).toEqual(["box-b"]);
  });
});

it("does not duplicate a grey list onto a peer that cannot preserve it", () => {
  const m = setView(twoBoxes(), { halftoneElementIds: ["box-a"] });
  const copy = { type: "duplicate_view", viewId: "v3", newViewId: "copy" };
  expect(() => run(m, copy, (f) => f !== VIEW_HALFTONE_ELEMENTS_FEATURE)).toThrow(/Greying individual/);
  expect(run(m, copy, () => true).elements.copy).toMatchObject({ props: { halftoneElementIds: ["box-a"] } });
});

it("greys an ordinary drafting line in the rendered detail", () => {
  let m = run(twoBoxes(), { type: "create_view", viewType: "detail", viewId: "detail", name: "Detail" });
  m = run(m, { type: "add_drawing_item", itemId: "stroke", ownerId: "detail", shape: "line", points: [{ x: 0, y: 0 }, { x: 200, y: 200 }] });
  const tones = (model: ModelState) => buildViewScene(model, "detail", []).scene.primitives
    .flatMap((p) => p.kind === "line" ? [p.tone ?? "ink"] : []);
  expect(tones(m)).toEqual(["ink"]);
  m = run(m, { type: "set_view_properties", viewId: "detail", props: { halftoneElementIds: ["stroke"] } });
  expect(tones(m)).toEqual(["halftone"]);
});
