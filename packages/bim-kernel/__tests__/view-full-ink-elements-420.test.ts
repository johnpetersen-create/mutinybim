/**
 * @jest-environment node
 *
 * One element in full ink in one view (#420): `ViewProps.fullInkElementIds`.
 *
 * An element can print grey because the view lists it, or because of its
 * group, phase, category or discipline. Taking it off the grey list only ends
 * the first. This list outranks them all, never shows a hidden element, and
 * leaves the element and every other view alone.
 */
import {
  DEFAULT_SETTINGS,
  VIEW_FULL_INK_ELEMENTS_FEATURE,
  asRevision,
  buildViewScene,
  commandSchema,
  elementInkIn,
  executeCommand,
  explainPlanVisibility,
  resolveViewElement,
  viewElementDisplay,
  displayContextOf,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type ViewElement,
} from "../src";
import { K15Model, PVC } from "./k15-fixtures";

type Reads = (feature: string) => boolean;
const all: Reads = () => true;
function run(model: ModelState, raw: Record<string, unknown>, features: Reads = all): ModelState {
  const res = withUpgradePolicy(features, () => executeCommand(model, commandSchema.parse(raw)));
  if (!res.ok) throw new Error(res.error.message);
  return res.model;
}

const box = (category: PartTypeDefinition["category"]): PartTypeDefinition => ({
  familyName: "Synthetic device", typeName: `2 ft square, ${category}`, category, typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 300], size: [600, 600, 600] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [600, 600], pen: "medium" }],
  tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1.0.0" },
});

/** The two reported cases: an evacuation device on a fire protection plan and a CO device on a mechanical plan, both electrical work. */
function devices(): ModelState {
  let m: ModelState = { modelId: "full-ink", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const place = (partId: string, discipline: string, x: number, mark: string, category: PartTypeDefinition["category"] = "electrical_equipment") =>
    run(m, { type: "place_part", partId, typeId: `t.${category}`, ...(m.elements[`t.${category}`] ? {} : { partType: box(category) }), levelId: "L1", discipline, position: { x, y: 0 }, mark });
  m = place("evac", "electrical", 0, "EV-B2");
  m = place("co", "electrical", 2000, "CO-1");
  m = place("other", "electrical", 4000, "E-3");
  m = place("fan", "mechanical", 6000, "EF-1", "mechanical_equipment");
  const crop = { min: { x: -1500, y: -1500 }, max: { x: 8000, y: 1500 } };
  for (const [viewId, discipline] of [["fp", "fire_protection"], ["mech", "mechanical"], ["mech2", "mechanical"]] as const)
    m = run(m, { type: "create_view", viewId, name: viewId, viewType: "floor_plan", crop, props: { level: "L1", discipline } });
  return m;
}

const set = (m: ModelState, props: Record<string, unknown>, viewId = "mech", features: Reads = all) => run(m, { type: "set_view_properties", viewId, props }, features);
const props = (m: ModelState, id = "mech") => (m.elements[id] as ViewElement).props;
const ink = (m: ModelState, id = "co", viewId = "mech") => elementInkIn(m, m.elements[viewId] as ViewElement, m.elements[id]!);
/** The tones an element's own lines print in, and the ones the live model gives it. */
function tones(m: ModelState, id = "co", viewId = "mech"): string[] {
  const out = new Set<string>();
  for (const p of buildViewScene(m, viewId, [], { traceSources: true }).scene.primitives) if (p.kind === "line" && p.source?.elementId === id) out.add(p.tone ?? "ink");
  const view = resolveViewElement(m.elements, m.elements[viewId] as ViewElement);
  const live = viewElementDisplay(m, displayContextOf(view), view)(m.elements[id]!);
  expect(live.visible).toBe(out.size > 0);
  if (live.visible) expect([...out]).toEqual([live.halftone ? "halftone" : "ink"]);
  return [...out];
}

describe("the reported cases", () => {
  it.each([["evac", "fp"], ["co", "mech"]])("%s is grey on %s because of the plan's discipline, and clearing the grey list doesn't change that", (id, viewId) => {
    let m = devices();
    expect(ink(m, id, viewId)).toEqual({ tone: "halftone", rule: "discipline" });
    expect(tones(m, id, viewId)).toEqual(["halftone"]);
    m = set(m, { halftoneElementIds: [id] }, viewId);
    expect(ink(m, id, viewId)).toEqual({ tone: "halftone", rule: "halftone_elements" });
    m = set(m, { halftoneElementIds: [] }, viewId);
    expect(tones(m, id, viewId)).toEqual(["halftone"]);
  });

  it.each([["evac", "fp"], ["co", "mech"]])("%s alone goes to full ink on %s, and back", (id, viewId) => {
    const before = devices();
    let m = set(before, { fullInkElementIds: [id] }, viewId);
    expect(ink(m, id, viewId)).toEqual({ tone: "ink", rule: "full_ink" });
    expect(tones(m, id, viewId)).toEqual(["ink"]);
    expect(tones(m, "other", viewId)).toEqual(["halftone"]);
    expect(m.elements[id]).toBe(before.elements[id]);
    m = set(m, { fullInkElementIds: [] }, viewId);
    expect(props(m, viewId)).toEqual(props(before, viewId));
    expect(tones(m, id, viewId)).toEqual(["halftone"]);
  });

  it("leaves other views of the same discipline alone", () => {
    const m = set(devices(), { fullInkElementIds: ["co"] });
    expect(tones(m, "co", "mech2")).toEqual(["halftone"]);
    expect(props(m, "mech2")).not.toHaveProperty("fullInkElementIds");
  });

  it("the plan's own visibility report gives the same tone", () => {
    const m = set(devices(), { fullInkElementIds: ["co"] });
    const tone = (id: string) => explainPlanVisibility(m, "mech")?.elements.find((e) => e.id === id)?.tone;
    expect([tone("co"), tone("other")]).toEqual(["ink", "halftone"]);
  });
});

describe("which rule wins", () => {
  const FULL = { fullInkElementIds: ["co"] };
  const grey = { categoryOverrides: { electrical_equipment: { halftone: true } } };

  it("beats a category halftone and keeps its colour and pens", () => {
    const own = { colour: "#cc0000", lineWeights: { projection: "heavy" } };
    let m = set(devices(), { discipline: null, categoryOverrides: { electrical_equipment: { halftone: true, ...own } } });
    expect(ink(m)).toEqual({ tone: "halftone", rule: "category" });
    m = set(m, FULL);
    expect(tones(m)).toEqual(["ink"]);
    expect(tones(m, "other")).toEqual(["halftone"]);
    // Exactly what it draws where its category was never grey.
    const drawn = (model: ModelState) => buildViewScene(model, "mech", [], { traceSources: true }).scene.primitives.filter((p) => p.source?.elementId === "co");
    expect(drawn(m)).toEqual(drawn(set(devices(), { discipline: null, categoryOverrides: { electrical_equipment: own } })));
    expect(drawn(m).some((p) => p.kind === "line" && p.pen === "heavy")).toBe(true);
  });

  it("beats a category halftone that a view template locks, and the template doesn't carry the list", () => {
    let m = set(devices(), FULL);
    m = run(m, { type: "create_view_template", viewTemplateId: "t", name: "Greys", locks: ["category_overrides"], props: grey });
    m = set(m, { viewTemplateId: "t" });
    m = set(m, { viewTemplateId: "t" }, "mech2");
    expect(tones(m)).toEqual(["ink"]);
    expect(tones(m, "co", "mech2")).toEqual(["halftone"]);
  });

  it("beats a phase filter that greys it, and what the phase dashes stays dashed", () => {
    const statuses = { existing: "show", demolished: "dashed", temporary: "dashed" };
    let m = run(devices(), { type: "create_phase_filter", filterId: "pf", name: "New grey", statuses: { new: "halftone", ...statuses } });
    m = run(m, { type: "create_phase_filter", filterId: "pd", name: "New dashed", statuses: { new: "dashed", ...statuses } });
    m = set(m, { discipline: null, phaseFilterId: "pf" });
    expect(ink(m)).toEqual({ tone: "halftone", rule: "group_or_phase" });
    m = set(m, FULL);
    expect([tones(m), tones(m, "other")]).toEqual([["ink"], ["halftone"]]);
    m = run(m, { type: "create_group", groupId: "g", name: "Devices" });
    m = run(m, { type: "assign_elements_to_group", ids: ["co"], groupId: "g" });
    m = set(m, { phaseFilterId: "pd", groupDisplay: { g: "halftone" } });
    const view = m.elements.mech as ViewElement;
    expect(viewElementDisplay(m, displayContextOf(view), view)(m.elements.co!)).toEqual({ visible: true, halftone: false, dashed: true });
  });

  it("overrides installed-status greys without bringing back hidden work", () => {
    const on = "2027-01-20";
    const grey = set(devices(), { installStatusFilter: { on, other: "halftone" } });
    const full = set(grey, FULL);
    expect(tones(full)).toEqual(["ink"]);
    expect(ink(full)).toEqual({ tone: "ink", rule: "full_ink" });
    expect(tones(grey)).toEqual(["halftone"]);
    expect(ink(grey)).toEqual({ tone: "halftone", rule: "install_status" });
    const hidden = set(full, { installStatusFilter: { on, other: "hide" } });
    expect(tones(hidden)).toEqual([]);
    expect(ink(hidden)).toEqual({ tone: null, rule: "hidden" });
  });

  it("beats a grey group, and a hidden group stays hidden", () => {
    let m = run(devices(), { type: "create_group", groupId: "g", name: "Devices" });
    m = run(m, { type: "assign_elements_to_group", ids: ["co", "other"], groupId: "g" });
    m = set(m, { discipline: null, groupDisplay: { g: "halftone" } });
    expect(ink(m)).toEqual({ tone: "halftone", rule: "group_or_phase" });
    m = set(m, FULL);
    expect([tones(m), tones(m, "other")]).toEqual([["ink"], ["halftone"]]);
    m = set(m, { groupDisplay: { g: "hide" } });
    expect(ink(m)).toEqual({ tone: null, rule: "hidden" });
    expect(tones(m)).toEqual([]);
  });

  it.each([["by its own id", { hiddenElementIds: ["co"] }], ["by its category", { hiddenCategories: ["electrical_equipment"] }]])("never shows an element hidden %s", (_how, hidden) => {
    const m = set(set(devices(), FULL), hidden);
    expect(ink(m)).toEqual({ tone: null, rule: "hidden" });
    expect(tones(m)).toEqual([]);
  });

  it("takes an element from the grey list and gives it back: the later edit wins", () => {
    let m = set(devices(), { halftoneElementIds: ["co", "fan"] });
    m = set(m, FULL);
    expect(props(m)).toMatchObject({ halftoneElementIds: ["fan"], fullInkElementIds: ["co"] });
    m = set(m, { halftoneElementIds: ["co", "fan"] });
    expect(props(m)).toMatchObject({ halftoneElementIds: ["co", "fan"] });
    expect(props(m)).not.toHaveProperty("fullInkElementIds");
    const split = set(m, { halftoneElementIds: ["fan", "fan"], fullInkElementIds: ["co", "co"] });
    expect(props(split)).toMatchObject({ halftoneElementIds: ["fan"], fullInkElementIds: ["co"] });
    expect(() => set(m, { halftoneElementIds: ["co"], fullInkElementIds: ["co"] })).toThrow(/can't be both grey and in full ink/);
  });

  it("doesn't bring another trade's pipe onto a plan that leaves it out, and keeps one a grey category asked for", () => {
    const system = { id: "sys", kind: "domestic_cold_water", name: "CW" };
    let m = run(devices(), { type: "route_run", idPrefix: "cw", levelId: "L1", domain: "pipe", size: PVC(2), system, elevationMm: 500, points: [{ x: 0, y: 900 }, { x: 5000, y: 900 }] });
    const printed = (model: ModelState) => [...new Set(buildViewScene(model, "mech", [], { traceSources: true }).scene.primitives.flatMap((p) => (p.source?.elementId === "cw-s1" && p.kind === "line" ? [p.tone ?? "ink"] : [])))];
    expect(printed(m)).toEqual([]);
    m = set(m, { fullInkElementIds: ["cw-s1"] });
    expect(printed(m)).toEqual([]);
    m = set(m, { categoryOverrides: { pipe: { halftone: true } } });
    expect(printed(m)).toEqual(["ink"]);
    expect(printed(set(m, { fullInkElementIds: [] }))).toEqual(["halftone"]);
  });

  it("inks a building element that a 3D view with no discipline draws as backdrop", () => {
    let m = run(devices(), { type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [{ x: 0, y: 900 }, { x: 5000, y: 900 }], size: { heightMm: 2700, thicknessMm: 150 } });
    m = run(m, { type: "create_3d_view", viewId: "v3", name: "3D", fit: { elementIds: ["w-1", "co"] }, projection: "orthographic" });
    const wall = (model: ModelState) => [...new Set(buildViewScene(model, "v3", [], { traceSources: true }).scene.primitives.flatMap((p) => (p.kind === "line" && p.source?.elementId === "w-1" ? [p.tone ?? "ink"] : [])))];
    expect(wall(m)).toEqual(["halftone"]);
    expect(wall(set(m, { fullInkElementIds: ["w-1"] }, "v3"))).toEqual(["ink"]);
  });

  it("inks a drafting item in a grey category", () => {
    let m = run(devices(), { type: "create_view", viewType: "detail", viewId: "detail", name: "Detail" });
    m = run(m, { type: "add_drawing_item", itemId: "stroke", ownerId: "detail", shape: "line", points: [{ x: 0, y: 0 }, { x: 200, y: 200 }] });
    const stroke = (model: ModelState) => buildViewScene(model, "detail", []).scene.primitives.flatMap((p) => (p.kind === "line" ? [p.tone ?? "ink"] : []));
    m = set(m, { categoryOverrides: { "drafting:detail_lines": { halftone: true } } }, "detail");
    const greyed = stroke(m);
    m = set(m, { fullInkElementIds: ["stroke"] }, "detail");
    expect([greyed, stroke(m)]).toEqual([["halftone"], ["ink"]]);
  });
});

describe("keeping it", () => {
  it("survives save and reopen, and a copy of the view has it too", () => {
    const m = set(devices(), { fullInkElementIds: ["co", "co"] });
    const reopened = JSON.parse(JSON.stringify(m)) as ModelState;
    expect(props(reopened)?.fullInkElementIds).toEqual(["co"]);
    expect(tones(reopened)).toEqual(["ink"]);
    expect(tones(run(m, { type: "duplicate_view", viewId: "mech", newViewId: "copy" }), "co", "copy")).toEqual(["ink"]);
  });

  it("is refused, on a write or a copy, while a peer can't store it, and an old view still saves", () => {
    const old: Reads = (f) => f !== VIEW_FULL_INK_ELEMENTS_FEATURE;
    expect(() => set(devices(), { fullInkElementIds: ["co"] }, "mech", old)).toThrow(/Full ink for individual elements in a view can't be saved yet/);
    const m = set(devices(), { fullInkElementIds: ["co"] });
    expect(() => run(m, { type: "duplicate_view", viewId: "mech", newViewId: "copy" }, old)).toThrow(/Full ink/);
    expect(set(devices(), { halftoneElementIds: ["co"] }, "mech", old)).toBeTruthy();
  });

  it("drops a deleted element", () => {
    const m = run(set(devices(), { fullInkElementIds: ["co", "other"] }), { type: "delete_elements", ids: ["co"], policy: "disconnect" });
    expect(props(m)?.fullInkElementIds).toEqual(["other"]);
  });

  it("undoes and redoes, also when it moved an element off the grey list", () => {
    const m = new K15Model();
    m.ok({ type: "create_view", viewId: "v", name: "V", viewType: "floor_plan", crop: { min: { x: 0, y: 0 }, max: { x: 5000, y: 5000 } }, props: { level: "Level 1", halftoneElementIds: ["a", "b"] } } as Command);
    const before = props(m.head, "v");
    const saved = m.ok({ type: "set_view_properties", viewId: "v", props: { fullInkElementIds: ["a"] } } as Command);
    const after = props(m.head, "v");
    expect(after).toMatchObject({ halftoneElementIds: ["b"], fullInkElementIds: ["a"] });
    const undone = m.ok({ type: "undo", revision: saved.revision });
    expect(props(m.head, "v")).toEqual(before);
    m.ok({ type: "undo", revision: undone.revision });
    expect(props(m.head, "v")).toEqual(after);
  });
});
