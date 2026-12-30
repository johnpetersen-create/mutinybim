/**
 * @jest-environment node
 *
 * The structural graphics profile: the default for new structural detail views, widths only. What decides a width, what stays as it was,
 * and that the screen, SVG and PDF agree.
 */
import { inflateSync } from "node:zlib";
import { asElementId, asRevision, buildSheetSceneFor, buildViewScene, commandSchema, DEFAULT_SETTINGS, executeCommand, graphicsProfileRowProblems, GRAPHICS_PROFILE_POINT, sceneToSvg, sheetProof, withUpgradePolicy, type ModelState, type Primitive, type SheetScene } from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, setModelStateBinder, withPackSet } from "@permitzip/bim-kernel/packs";
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { STRUCTURAL_GRAPHICS_PROFILE, STRUCTURAL_GRAPHICS_PROFILE_ID as ID } from "@permitzip/bim-pack-structural";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";

import { showcaseStructuralGraphics, STRUCTURAL_GRAPHICS_SHEET } from "../../bim-first-party/src/seed/showcase-structural-graphics";

beforeAll(() => installFirstPartyAddOns());

const attempt = (model: ModelState, command: unknown, upgraded = true) =>
  withUpgradePolicy(() => upgraded, () => executeCommand(model, commandSchema.parse(command)));
function run(model: ModelState, command: unknown): ModelState {
  const r = attempt(model, command);
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

const EMPTY: ModelState = { modelId: "gp", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

/** One detail with a line of each sort the width rules tell apart. */
function detail(graphicsProfile?: string): ModelState {
  let m = run(EMPTY, { type: "create_view", viewId: "v", name: "DETAIL", viewType: "detail", props: { scale: 16, discipline: "structure", graphicsProfile: graphicsProfile ?? null } });
  m = run(m, { type: "create_graphic_style", styleId: "gs-bar", name: "Bar", projectionPen: "wide", lineRole: "reinforcement" });
  m = run(m, { type: "create_graphic_style", styleId: "gs-cut", name: "Cut", fill: "opaque", cutPen: "heavy", lineRole: "cut_outline" });
  m = run(m, { type: "create_graphic_style", styleId: "gs-plain", name: "Plain", projectionPen: "wide" });
  const add = (itemId: string, shape: string, points: ReadonlyArray<readonly [number, number]>, extra: Record<string, unknown> = {}) => {
    m = run(m, { type: "add_drawing_item", itemId, ownerId: "v", shape, points: points.map(([x, y]) => ({ x, y })), ...extra });
  };
  for (const [i, weight] of ["thin", "medium", "wide", "heavy"].entries()) add(`ln-${weight}`, "line", [[0, i * 100], [900, i * 100]], { lineStyle: { weight } });
  add("bar", "line", [[0, 400], [900, 400]], { styleRef: "gs-bar" });
  add("bar-own", "line", [[0, 500], [900, 500]], { styleRef: "gs-bar", lineStyle: { weight: "thin" } });
  add("plain", "line", [[0, 600], [900, 600]], { styleRef: "gs-plain" });
  add("half", "line", [[0, 700], [900, 700]], { lineStyle: { weight: "wide", tone: "halftone" } });
  add("cut", "region", [[1500, 0], [2000, 0], [2000, 500], [1500, 500]], { styleRef: "gs-cut" });
  add("earth", "region", [[1500, 600], [2000, 600], [2000, 900], [1500, 900]], { fill: { pattern: "earth" } });
  add("dim", "dimension", [[0, 0], [900, 0]], { dim: { kind: "linear", direction: "horizontal", offsetMm: -200 } });
  return run(m, { type: "create_text_note", itemId: "note", ownerId: "v", at: { x: 2700, y: 800 }, width: 40, textSize: 2.38, paragraphs: [{ runs: [{ text: "ANCHOR PLATE" }] }], leaders: [{ to: { x: 2000, y: 250 }, arrow: "filled_arrow" }] });
}

const scene = (m: ModelState): SheetScene => buildViewScene(m, asElementId("v")).scene;
type Stroke = Extract<Primitive, { kind: "line" | "rect" | "circle" }>;
const strokes = (m: ModelState): Stroke[] => scene(m).primitives.filter((p): p is Stroke => p.kind === "line" || p.kind === "rect" || p.kind === "circle");
/** The view with one item only, so its strokes can be told apart (a primitive names no item). */
const only = (m: ModelState, itemId: string): ModelState => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([id, e]) => e.kind !== "drawing_item" || id === itemId)) as ModelState["elements"] });
const widths = (m: ModelState, itemId: string): number[] => [...new Set(strokes(only(m, itemId)).map((p) => p.widthMm as number))].sort();
/** Everything but the widths the profile writes. */
const shapeOnly = (s: SheetScene): string => JSON.stringify({ ...s, revision: 0, primitives: s.primitives.map((p) => ({ ...p, widthMm: undefined })) });

describe("the structural graphics profile", () => {
  it("refuses incomplete sizes or misplaced switches before laying out a detail", () => {
    const profile = STRUCTURAL_GRAPHICS_PROFILE;
    expect(graphicsProfileRowProblems([profile, { ...profile, symbols: undefined, viewTitle: undefined }])).toEqual([]);
    const broken = {
      ...profile,
      symbols: { ...profile.symbols, tickLengthMm: false, arrowLengthMm: undefined, inchesUnderOneFoot: 1 },
      viewTitle: { ...profile.viewTitle, scaleCapMm: NaN, ruleMm: false, bold: 1 },
    } as unknown as typeof profile;
    const problems = graphicsProfileRowProblems([broken]);
    for (const key of ["symbols.tickLengthMm", "symbols.arrowLengthMm", "symbols.inchesUnderOneFoot", "viewTitle.scaleCapMm", "viewTitle.ruleMm", "viewTitle.bold"]) {
      expect(problems).toContainEqual(expect.stringContaining(key));
    }
  });

  it("measures authored pens, named roles, annotation and hatch", () => {
    const m = detail(ID);
    expect(["ln-thin", "ln-medium", "ln-wide", "ln-heavy"].map((id) => widths(m, id))).toEqual([[0.25], [0.35], [0.5], [0.5]]);
    expect(widths(m, "bar")).toEqual([0.5]);
    expect(widths(m, "plain")).toEqual([0.5]);
    expect(widths(m, "cut")).toEqual([0.35]);
    expect(widths(m, "half")).toEqual([0.5]);
    expect(widths(m, "note")).toEqual([0.13]);
    expect(widths(m, "dim")).toEqual([0.13, 0.35]);
    expect(widths(m, "earth")).toContain(0.09);
  });

  it("lets a weight set on the item win over its style's role", () => {
    expect(widths(detail(ID), "bar-own")).toEqual([0.25]);
  });

  it("leaves a view without a profile, and its roles, as they were", () => {
    const m = detail();
    for (const id of ["bar", "note", "cut", "dim"]) expect(strokes(only(m, id)).every((p) => p.widthMm === undefined)).toBe(true);
    expect(strokes(only(m, "cut")).map((p) => p.pen)).toContain("heavy");
  });

  it("changes widths and the ends of dimensions and leaders only: same linework, words and stored items", () => {
    const off = detail();
    const on = run(off, { type: "set_view_properties", viewId: "v", props: { graphicsProfile: ID } });
    // A dimension's ticks and extension lines and a leader's arrowhead take the profile's sizes (bim-script's structural-vocabulary.test.ts).
    const linework = (m: ModelState): ModelState => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([id, e]) => id !== "dim" && id !== "note" && !(e.kind === "drawing_item" && e.fill?.pattern === "earth"))) as ModelState["elements"] });
    expect(shapeOnly(scene(linework(on)))).toBe(shapeOnly(scene(linework(off))));
    const words = (m: ModelState) => scene(m).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    expect(words(on)).toEqual(words(off));
    const items = (m: ModelState) => Object.values(m.elements).filter((e) => e.kind !== "view");
    expect(items(on)).toEqual(items(off));
    const cleared = run(on, { type: "set_view_properties", viewId: "v", props: { graphicsProfile: null } });
    expect(JSON.stringify(scene(cleared).primitives)).toBe(JSON.stringify(scene(off).primitives));
  });

  it("draws the same widths in SVG and PDF", async () => {
    const s = scene(detail(ID));
    const want = [...new Set(s.primitives.flatMap((p) => ((p.kind === "line" || p.kind === "rect" || p.kind === "circle") && p.widthMm !== undefined ? [p.widthMm] : [])))].sort();
    expect(want).toEqual([0.09, 0.13, 0.25, 0.35, 0.5]);
    const svg = sceneToSvg(s);
    for (const mm of want) expect(svg).toContain(`stroke-width="${mm}"`);
    const { bytes } = await renderSheetPdf(s, { title: "gp", snapshotSha256: "0".repeat(64), modelRevision: 1, renderer: "gp" });
    const points = new Set<number>();
    for (const [, body] of Buffer.from(bytes).toString("latin1").matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
      let text: string;
      try { text = inflateSync(Buffer.from(body ?? "", "latin1")).toString("latin1"); } catch { continue; }
      for (const [, w] of text.matchAll(/(?:^|\s)([\d.]+) w(?=\s|$)/g)) points.add(Math.round((Number(w) * 25.4) / 72 * 100) / 100);
    }
    for (const mm of want) expect(points).toContain(mm);
  });

  it("is chosen on detail views only, by a name an add-on provides", () => {
    const m = run(detail(), { type: "create_view", viewId: "p", name: "PLAN", viewType: "floor_plan", props: { scale: 48, level: "1" } });
    expect(attempt(m, { type: "set_view_properties", viewId: "p", props: { graphicsProfile: ID } })).toMatchObject({ ok: false, error: { message: expect.stringContaining("detail views only") } });
    expect(attempt(m, { type: "set_view_properties", viewId: "v", props: { graphicsProfile: "struct.nope" } })).toMatchObject({ ok: false, error: { message: expect.stringContaining(ID) } });
    expect(attempt(m, { type: "create_graphic_style", styleId: "gs-x", name: "X", projectionPen: "thin", lineRole: "nope" })).toMatchObject({ ok: false });
  });

  it("is stored on a new structural detail view unless the view declines it", () => {
    const stored = (props: Record<string, unknown>, viewType = "detail", upgraded = true): unknown => {
      const r = attempt(EMPTY, { type: "create_view", viewId: "n", name: "N", viewType, props }, upgraded);
      if (!r.ok) throw new Error(r.error.message);
      const view = r.model.elements[asElementId("n")];
      return view?.kind === "view" ? view.props?.graphicsProfile : "no view";
    };
    expect(stored({ discipline: "structure" })).toBe(ID);
    expect(stored({ discipline: "structure", graphicsProfile: null })).toBeUndefined();
    expect(stored({ discipline: "mechanical" })).toBeUndefined();
    expect(stored({})).toBeUndefined();
    expect(stored({ discipline: "structure", level: "1" }, "floor_plan")).toBeUndefined();
    // An older peer would drop the field, so creating the view still works and stores none.
    expect(stored({ discipline: "structure" }, "detail", false)).toBeUndefined();
  });

  it("never gives an existing view the profile", () => {
    const m = run(detail(), { type: "set_view_properties", viewId: "v", props: { discipline: "structure", scale: 12 } });
    const view = m.elements[asElementId("v")];
    expect(view?.kind === "view" ? view.props?.graphicsProfile : "no view").toBeUndefined();
  });

  it("is refused while a peer can't read it", () => {
    const m = detail();
    expect(attempt(m, { type: "set_view_properties", viewId: "v", props: { graphicsProfile: ID } }, false).ok).toBe(false);
    expect(attempt(m, { type: "create_graphic_style", styleId: "gs-y", name: "Y", projectionPen: "thin", lineRole: "annotation" }, false).ok).toBe(false);
  });

  it("refuses to print a view whose profile no add-on provides", () => {
    let m = run(detail(ID), { type: "create_sheet", sheetId: "s", number: "S-1", name: "S" });
    m = run(m, { type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v", center: { x: 300, y: 250 } });
    const view = m.elements[asElementId("v")];
    if (view?.kind !== "view") throw new Error("no view");
    const gone: ModelState = { ...m, elements: { ...m.elements, [view.id]: { ...view, props: { ...view.props, graphicsProfile: "gone.profile" } } } };
    expect(buildSheetSceneFor(gone, "s", { projectName: "p" }).graphicsProfileProblems?.[0]).toContain("gone.profile");
    expect(buildSheetSceneFor(m, "s", { projectName: "p" }).graphicsProfileProblems).toBeUndefined();
  });

  it("checks print availability against the sheet's add-ons, not another open model's", async () => {
    const profile = { ...STRUCTURAL_GRAPHICS_PROFILE, id: "proof.ink", annotationMm: 0.47 };
    const packs = PackSet.create([definePack(
      { id: "proof", name: "Ink", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` },
      [contribute(GRAPHICS_PROFILE_POINT, [profile])],
    )]);
    let m = run(detail(ID), { type: "create_sheet", sheetId: "s", number: "S-1", name: "S" });
    m = run(m, { type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v", center: { x: 300, y: 250 } });
    const view = m.elements[asElementId("v")];
    if (view?.kind !== "view") throw new Error("no view");
    const saved = { ...m, elements: { ...m.elements, [view.id]: { ...view, props: { ...view.props, graphicsProfile: profile.id } } } };
    const draw = () => buildSheetSceneFor(saved, "s", { projectName: "p" });
    let selected = packs;
    const restore = setModelStateBinder(() => selected);
    try {
      const supported = draw();
      expect(supported.graphicsProfileProblems).toBeUndefined();
      expect(supported.primitives.some((p) => p.kind === "line" && p.widthMm === 0.47)).toBe(true);
      // A null binding would explicitly inherit the caller's scope, so bind an independent set.
      selected = PackSet.create([]);
      const unavailable = withPackSet(packs, draw);
      expect(unavailable.graphicsProfileProblems?.[0]).toContain(profile.id);
      await expect(renderSheetPdf(unavailable, { title: "gp", snapshotSha256: "0".repeat(64), modelRevision: 1, renderer: "gp" })).rejects.toThrow(profile.id);
    } finally {
      restore();
    }
  });

  it("is one set of values", () => {
    expect(STRUCTURAL_GRAPHICS_PROFILE).toMatchObject({ penMm: { thin: 0.25, medium: 0.35, wide: 0.5, heavy: 0.5 }, annotationMm: 0.13, patternMm: 0.09 });
  });
});

it("prints the stated height in the model units on both S-543 details and preserves an edited spot", () => {
  const base = showcaseStructuralGraphics().reduce<ModelState>(run, EMPTY);
  const metric = run(base, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });
  const opts = { projectName: "Showcase" };
  const captions = (model: ModelState) => buildSheetSceneFor(model, STRUCTURAL_GRAPHICS_SHEET, opts).primitives
    .flatMap(p => p.kind === "text" && /T\.O\. PEDESTAL|^EL\. |^SEE PLAN/.test(p.text) ? [p.text.replace(/\s/g, " ")] : [])
    .sort();
  // The profiled detail draws the datum as two rows, description over value; the plain one as a single caption.
  const rows = (value: string) => ["T.O. PEDESTAL", value, `T.O. PEDESTAL ${value}`].sort();
  const feet = "EL. 102'-6\"";
  const mm = "EL. 31 242 mm";
  expect(captions(base)).toEqual(rows(feet));
  expect(captions(metric)).toEqual(rows(mm));
  expect(sheetProof(metric, STRUCTURAL_GRAPHICS_SHEET, opts).findings).toEqual([]);
  const dim = { kind: "spot_elevation", offsetMm: 0, textOverride: "T.O. PEDESTAL SEE PLAN" };
  const edited = run(metric, { type: "update_drawing_item", itemId: "it-s543-spot", dim });
  // The edited datum keeps the typed words; the other detail keeps its measured value.
  expect(captions(edited)).toEqual(["T.O. PEDESTAL", "SEE PLAN", `T.O. PEDESTAL ${mm}`].sort());
  const spot = showcaseStructuralGraphics().find(c => c.type === "add_drawing_item" && c.itemId === "it-s543-spot");
  expect(attempt(metric, { ...spot, itemId: "mismatched", dim }).ok).toBe(false);
});
