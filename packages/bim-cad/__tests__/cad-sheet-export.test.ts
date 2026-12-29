/** @jest-environment node */
/** A sheet or view keeps its structure in a DWG or DXF: a layout, viewports to scale, notes, dimensions, fills, dashes and layers. */
import {
  asElementId, asRevision, buildSheetSceneFor, buildViewScene, commandSchema, DEFAULT_SETTINGS, executeCommand, textWidth, withUpgradePolicy,
  type Command, type DimensionSpan, type ModelState, type Primitive, type SceneFont, type Vec2,
} from "@permitzip/bim-kernel";
import {
  ACadVersion, Circle, DimensionAligned, DimensionAngular3Pt, DimensionArc, DimensionDiameter, DimensionRadius, DimensionLinear, ExtendedDataInteger32, Insert, XYZ, DwgReader, DxfReader, Hatch, HatchBoundaryPathPolyline, Line, LwPolyline, MeasurementUnits, MText, TextEntity, Viewport, Wipeout,
  type CadDocument, type Entity,
} from "@node-projects/acad-ts";
import { exportCadWithReferences, exportDwg, exportDxf, parseCadFile, type ExportCadOptions } from "../src";
import { union } from "../src/cad-box";
import { cadDimension, dimensionText } from "../src/cad-dimensions";
import { CadDrawing } from "../src/cad-drawing";
import { writeDwgBytes } from "../src/dxf-file";
import { cadPaper } from "../src/cad-papers";
import { noCounts, SceneWriter } from "../src/cad-scene";

const FORMATS = ["dwg", "dxf"] as const;
type Format = (typeof FORMATS)[number];
const STAMP = "2026-12-24T12:00:00.000Z";
const FT = 304.8;
const INCH = 25.4;

function build(commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let m: ModelState = { modelId: "cad-sheet", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    for (const command of commands) {
      const done = executeCommand(m, command);
      if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
      m = { ...done.model, revision: asRevision(m.revision + 1) };
    }
    return m;
  });
}

const wall = (elementId: string, start: Vec2, end: Vec2): Command => ({ type: "create_element", elementId, kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { thicknessMm: 200, heightMm: 3000 } });
const plan = (viewId: string, props: object = {}): Command => ({ type: "create_view", viewId, name: viewId, viewType: "floor_plan", crop: { min: { x: -2000, y: -2000 }, max: { x: 9000, y: 7000 } }, props: { level: "Level 1", scale: 48, ...props } });

/** A sheet with two plans of the same room and a section through it, notes, dimensions and a pipe labelled on its line. */
function sheetModel(planProps: object = {}): ModelState {
  const dim = (itemId: string, to: Vec2, dimSpec: object): Command => ({ type: "add_drawing_item", itemId, ownerId: "v-plan", shape: "dimension", points: [{ x: 0, y: 0 }, to], dim: { kind: "linear", offsetMm: -8, ...dimSpec } });
  return build([
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    wall("w-south", { x: 0, y: 0 }, { x: 20 * FT, y: 0 }),
    wall("w-east", { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 12 * FT }),
    { type: "route_run", idPrefix: "cw", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 50, material: "copper" }, elevationMm: 2700, system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW" }, points: [{ x: 0, y: 2000 }, { x: 5000, y: 2000 }] },
    { type: "set_system_graphics", systemId: "sys-cw", lineCode: "CW" },
    plan("v-plan", { detailLevel: "medium", showLineCodes: true, ...planProps }),
    plan("v-plan-2"),
    { type: "create_view", viewId: "v-sec", name: "Section", viewType: "section", props: { scale: 24, section: { start: { x: -500, y: 1500 }, end: { x: 7000, y: 1500 }, direction: 1, depthMm: 4000 } } },
    { type: "create_text_note", itemId: "note", ownerId: "v-plan", at: { x: 500, y: 6500 }, width: 60, paragraphs: [
      { runs: [{ text: "GENERAL", bold: true }] },
      { runs: [{ text: "Slope " }, { text: "all", underline: true }, { text: " drains {1/4\"} per foot; see 1\\M-501, and keep every Ø2 run clear of the wall." }] },
    ] },
    { type: "add_drawing_item", itemId: "line", ownerId: "v-plan", shape: "line", points: [{ x: 500, y: 4000 }, { x: 4500, y: 4000 }], lineStyle: { weight: "wide", pattern: "dashed" } },
    dim("d-width", { x: 20 * FT, y: 0 }, { direction: "horizontal" }),
    dim("d-height", { x: 0, y: 12 * FT }, { direction: "vertical" }),
    dim("d-words", { x: 10 * FT, y: 0 }, { direction: "horizontal", offsetMm: -16, suffix: " CLEAR" }),
    { type: "create_sheet", sheetId: "s", number: "A/101", name: "PLAN & SECTION" },
    { type: "place_viewport", viewportId: "vp-1", sheetId: "s", viewId: "v-plan", center: { x: 200, y: 200 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-2", sheetId: "s", viewId: "v-plan-2", center: { x: 520, y: 200 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-3", sheetId: "s", viewId: "v-sec", center: { x: 300, y: 450 }, scale: 24 },
  ]);
}

const write = (m: ModelState, format: Format, scope: "sheet" | "view", options: ExportCadOptions = {}) =>
  (format === "dwg" ? exportDwg : exportDxf)(m, scope === "sheet" ? { kind: "sheet", sheetId: asElementId("s") } : { kind: "view", viewId: asElementId("v-plan") }, options, STAMP);
const read = (bytes: Uint8Array, format: Format): CadDocument => (format === "dxf" ? DxfReader.readFromStream(bytes) : DwgReader.readFromStream(new Uint8Array(bytes).buffer));

type Class<T> = abstract new (...args: never[]) => T;
const only = <T extends Entity>(entities: Iterable<Entity> | undefined, type: Class<T>): T[] => [...(entities ?? [])].filter((e): e is T => e instanceof type);

let model: ModelState;
beforeAll(() => { model = sheetModel(); });

describe.each(FORMATS)("a sheet in %s", (format) => {
  let doc: CadDocument;
  let viewports: Viewport[];
  beforeAll(() => {
    doc = read(write(model, format, "sheet").bytes, format);
    viewports = only(doc.paperSpace?.entities, Viewport).filter((v) => !v.representsPaper);
  });

  it("is a layout named for the sheet, on its paper, at full size and in black", () => {
    const layout = [...(doc.layouts ?? [])].find((l) => l.name !== "Model");
    if (!layout) throw new Error("Missing paper layout");
    expect(doc.header?.measurementUnits).toBe(MeasurementUnits.English);
    expect(layout.name).toBe("A-101");
    expect([layout.paperSize, layout.paperWidth, layout.paperHeight]).toEqual(["ARCH_full_bleed_D_(36.00_x_24.00_Inches)", expect.closeTo(914.4, 6), expect.closeTo(609.6, 6)]);
    expect([layout.styleSheet, layout.standardScale, Number(layout.plotType), Number(layout.scaledFit)]).toEqual(["monochrome.ctb", 1, 5, 16]);
  });

  it("shows each view through a viewport at its scale", () => {
    expect(viewports.map((v) => Math.round(v.viewHeight / v.height)).sort()).toEqual([24, 48, 48]);
    expect(new Set(viewports.map((v) => v.layer.name))).toEqual(new Set(["G-ANNO-NPLT"]));
    // The paper itself comes first, and only "0" is a valid layer for it.
    expect(only(doc.paperSpace?.entities, Viewport).filter((v) => v.representsPaper).map((v) => v.layer.name)).toEqual(["0"]);
  });

  it("keeps the first plan where the building is, and stands the others clear by whole steps", () => {
    const walls = only(doc.modelSpace?.entities, Line).filter((l) => l.layer.name === "A-WALL");
    // The south wall's outer face, 20 ft long, a hundred millimetres below its centreline.
    const face = (dx: number) => walls.some((l) => Math.abs(l.startPoint.y + 100 / INCH) < 1e-3 && Math.abs(l.endPoint.y + 100 / INCH) < 1e-3 && Math.min(l.startPoint.x, l.endPoint.x) < dx + 1 && Math.min(l.startPoint.x, l.endPoint.x) > dx - 10);
    expect(face(0)).toBe(true);
    const boxes = viewports.map((v) => ({ left: v.viewCenter.x - (v.width / v.height) * v.viewHeight / 2, right: v.viewCenter.x + (v.width / v.height) * v.viewHeight / 2 })).sort((a, b) => a.left - b.left);
    boxes.forEach((box, i) => {
      const next = boxes[i + 1];
      if (next) expect(next.left).toBeGreaterThan(box.right + 119);
    });
    // The second plan is the first one, moved by a multiple of ten feet.
    const moved = Array.from({ length: 20 }, (_, i) => (i + 1) * 120).filter(face);
    expect(moved).toHaveLength(1);
  });

  it("puts the title block on the sheet and the drawing in model space", () => {
    // Not its number: the plans' section markers name this sheet too.
    expect(only(doc.paperSpace?.entities, TextEntity).map((t) => t.value)).toContain("PLAN & SECTION");
    expect(only(doc.modelSpace?.entities, TextEntity).map((t) => t.value)).not.toContain("PLAN & SECTION");
    expect(new Set([...(doc.paperSpace?.entities ?? [])].map((e) => e.layer.name))).not.toContain("A-WALL");
  });
});

describe.each(FORMATS)("a view in %s", (format) => {
  let doc: CadDocument;
  beforeAll(() => { doc = read(write(model, format, "view").bytes, format); });

  it("writes notes as paragraphs that wrap, with their words and formatting", () => {
    const notes = only(doc.modelSpace?.entities, MText).filter((t) => t.layer.name === "G-ANNO-NOTE");
    expect(notes).toHaveLength(1);
    const [note] = notes;
    if (!note) throw new Error("Missing paragraph note");
    const { value, height, rectangleWidth } = note;
    expect(value).toContain("b1|i0;GENERAL}\\P");
    // Braces and backslashes are typed words here, not CAD codes.
    expect(value).toContain("SLOPE \\LALL\\l DRAINS \\{1/4\"\\} PER FOOT; SEE 1\\\\M-501, AND KEEP EVERY Ø2 RUN CLEAR OF THE WALL.");
    expect(rectangleWidth).toBeCloseTo((60.2 * 48) / INCH, 1);
    // By font size, so its lines are as long as the print's.
    const block = buildViewScene(model, "v-plan").scene.textBlocks?.find((b) => b.itemId === "note");
    const first = block?.layout.lines[0]?.pieces[0];
    if (!first) throw new Error("Missing the first word in the source note");
    expect(height).toBeCloseTo((first.em * 0.716 * 48) / INCH, 4);
  });

  it("writes dimensions that measure the building, with the print's words", () => {
    const dims = only(doc.modelSpace?.entities, DimensionLinear);
    expect(dims.map((d) => [Math.round(d.measurement), d.text ?? ""]).sort()).toEqual([[120, "<> CLEAR"], [144, ""], [240, ""]]);
    for (const d of dims) {
      expect([d.style.scaleFactor, d.style.linearScaleFactor, d.layer.name]).toEqual([48, expect.closeTo(1, 9), "G-ANNO-DIMS"]);
      expect(only(d.block?.entities, TextEntity)).toHaveLength(1);
    }
  });

  it("fills what prints shaded, masks what prints blank, and hides the lines under a pipe's code", () => {
    expect(only(doc.modelSpace?.entities, Hatch).some((h) => h.isSolid && h.layer.name === "A-WALL-PATT")).toBe(true);
    const code = only(doc.modelSpace?.entities, MText).find((t) => t.value === "CW");
    expect(code?.backgroundFillFlags).toBe(3);
    // Both of the pipe's labels go with it.
    const labels = [...only(doc.modelSpace?.entities, MText), ...only(doc.modelSpace?.entities, TextEntity)].filter((t) => /^CW$|copper/i.test(t.value));
    expect([labels.length > 1, ...new Set(labels.map((t) => t.layer.name))]).toEqual([true, "M-ANNO-TEXT"]);
  });

  it("keeps lineweights and dashes, with each line on its element's layer", () => {
    const lines = only(doc.modelSpace?.entities, Line);
    const drafted = lines.find((l) => l.layer.name === "G-DETL");
    if (!drafted) throw new Error("Missing detail line");
    const dashes = drafted.lineType.segments.map((s) => s.length);
    expect(dashes.some((d) => d > 0) && dashes.some((d) => d < 0)).toBe(true);
    expect(doc.header?.lineTypeScale).toBe(48);
    expect(new Set(lines.map((l) => Number(l.lineWeight))).size).toBeGreaterThan(2);
    expect([...(doc.layers ?? [])].map((l) => l.name)).toEqual(expect.arrayContaining(["A-WALL", "M-RUNS", "G-DETL", "G-ANNO-NOTE", "G-ANNO-DIMS"]));
  });

  it("links back in with its dimensions drawn and its labels where they print", () => {
    const back = parseCadFile(write(model, format, "view", { unit: "mm" }).bytes, { fileName: `plan.${format}` });
    const words = (back.vectors.texts ?? []).map((t) => t.text);
    expect(words).toEqual(expect.arrayContaining(["20'-0\"", "12'-0\"", "10'-0\" CLEAR"]));
    expect(words.some((w) => w.startsWith("GENERAL SLOPE ALL DRAINS {1/4\"} PER FOOT; SEE 1\\M-501, AND KEEP EVERY Ø2 RUN CLEAR"))).toBe(true);
    // The walls' shading, which has no lines of its own in the file.
    const shaded = back.vectors.layers.findIndex((l) => l.name === "A-WALL-PATT");
    expect(back.vectors.segments.some((s) => s.at(-1) === shaded)).toBe(true);
    expect(back.annotationCoverage).toContainEqual(expect.objectContaining({ kind: "dimension", status: "block-graphics-only", occurrences: 3 }));
  });
});

it.each(FORMATS)("frames a standalone %s plan in model axes even when north turns it a quarter turn", (format) => {
  const m = build([
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "set_true_north", angleDeg: 90 },
    wall("long", { x: 1000, y: 500 }, { x: 1000, y: 19500 }),
    { type: "create_view", viewId: "v-plan", name: "Long plan", viewType: "floor_plan",
      crop: { min: { x: 0, y: 0 }, max: { x: 2000, y: 20000 } },
      props: { level: "Level 1", scale: 50, orientation: "true_north" } },
  ]);
  const { bytes } = write(m, format, "view", { unit: "mm" });
  const doc = read(bytes, format);
  const walls = only(doc.modelSpace?.entities, Line).filter((line) => line.layer.name === "A-WALL");
  expect(walls.some((line) => Math.abs(line.startPoint.y - line.endPoint.y) > 18000)).toBe(true);
  // A missing DXF header variable reads back as zero. Check the actual group 20 values.
  const lines = format === "dxf" ? new TextDecoder().decode(bytes).split(/\r?\n/).map(s => s.trim()) : [];
  const yExtent = (key: string) => {
    const index = lines.indexOf(key);
    expect(index).toBeGreaterThan(0);
    expect(lines[index + 3]).toBe("20");
    return Number(lines[index + 4]);
  };
  const low = format === "dxf" ? yExtent("$EXTMIN") : doc.header?.modelSpaceExtMin.y;
  const high = format === "dxf" ? yExtent("$EXTMAX") : doc.header?.modelSpaceExtMax.y;
  expect(low).toBeLessThanOrEqual(500);
  expect(high).toBeGreaterThanOrEqual(19500);
});

it.each(FORMATS)("draws a %s line in its own color, and a screened one in grey, as they print", (format) => {
  const item = (itemId: string, shape: "line" | "rect", y: number, lineStyle: object): Command =>
    ({ type: "add_drawing_item", itemId, ownerId: "s", shape, points: [{ x: 20, y }, { x: 60, y: y + 5 }], lineStyle: { colour: "#ff0000", ...lineStyle } });
  const m = after(model, item("red", "line", 500, {}), item("grey", "line", 520, { tone: "halftone" }), item("red-box", "rect", 540, {}), item("grey-box", "rect", 560, { tone: "halftone" }));
  const drawn = [...(read(write(m, format, "sheet", { version: "AC1032", unit: "mm" }).bytes, format).paperSpace?.entities ?? [])]
    .filter((e): e is Line | LwPolyline => (e instanceof Line || e instanceof LwPolyline) && e.color.isTrueColor)
    .map((e) => [e instanceof Line ? "line" : "box", e.color.r, e.color.g, e.color.b] as const);
  for (const kind of ["line", "box"]) {
    const colors = drawn.filter(([k, r, g, b]) => k === kind && (r !== g || g !== b));
    expect(colors).toEqual([[kind, 255, 0, 0]]);
    expect(drawn.some(([k, r, g, b]) => k === kind && r === g && g === b && r > 0)).toBe(true);
  }
});

it.each(FORMATS)("opens a %s sheet on its layout, and a view or a 3D model on the drawing", (format) => {
  const opensOnModel = (bytes: Uint8Array) => {
    if (format === "dwg") return read(bytes, format).header?.showModelSpace;
    // A missing DXF variable reads back as the library's default. Check the written value.
    const lines = new TextDecoder().decode(bytes).split(/\r?\n/).map((line) => line.trim());
    const at = lines.indexOf("$TILEMODE");
    expect(at).toBeGreaterThan(0);
    return lines[at + 2] === "1";
  };
  expect(opensOnModel(write(model, format, "sheet").bytes)).toBe(false);
  expect(opensOnModel(write(model, format, "view").bytes)).toBe(true);
  expect(opensOnModel((format === "dwg" ? exportDwg : exportDxf)(model, { kind: "model" }, {}, STAMP).bytes)).toBe(true);
});

it.each(FORMATS)("centres each editable %s dimension on the text in its picture", (format) => {
  const m = after(model, ...[-1, 1].map((sign): Command => ({
    type: "add_drawing_item", itemId: "radius" + sign, ownerId: "v-plan", shape: "dimension",
    points: [{ x: 2000, y: 3000 }, { x: 2000 + 1000 * sign, y: 3000 }],
    dim: { kind: "radial", offsetMm: 12, textOverride: "SEE PLAN" },
  })));
  const entities = read(write(m, format, "view", { unit: "mm" }).bytes, format).modelSpace?.entities;
  const dimensions = [...only(entities, DimensionRadius), ...only(entities, DimensionLinear)];
  expect(dimensions).toHaveLength(5);
  for (const dimension of dimensions) {
    const [label] = only(dimension.block?.entities, TextEntity);
    if (!label) throw new Error("Missing dimension label");
    const width = textWidth("regular", label.value, label.height / 0.716);
    expect(dimension.textMiddlePoint.x).toBeCloseTo(label.insertPoint.x + width / 2, 3);
    expect(dimension.textMiddlePoint.y).toBeCloseTo(label.insertPoint.y + label.height / 2, 3);
  }
});

it.each(FORMATS)("a turned plan in %s keeps true coordinates, and its viewport turns instead", (format) => {
  const turned = sheetModel({ orientation: "working_angle", workingAngleDeg: 30 });
  const bytes = write(turned, format, "sheet").bytes;
  const doc = read(bytes, format);
  const walls = only(doc.modelSpace?.entities, Line).filter((l) => l.layer.name === "A-WALL");
  expect(walls.some((l) => Math.abs(l.startPoint.y - l.endPoint.y) < 1e-6 && Math.abs(l.startPoint.y + 100 / INCH) < 1e-3)).toBe(true);
  if (format === "dwg") expect(only(doc.paperSpace?.entities, Viewport).map((v) => Math.round((v.twistAngle * 180) / Math.PI))).toContain(-30);
  // The library reads a DXF's turn from the wrong code too, so read the file itself.
  else {
    const viewports = new TextDecoder().decode(bytes).split(/\r?\n  0\r?\n/).filter(record => record.startsWith("VIEWPORT"));
    expect(viewports.some(record => /\n 51\r?\n-(30|29\.99)/.test(record))).toBe(true);
  }
  for (const d of only(doc.modelSpace?.entities, DimensionLinear)) {
    expect(d.horizontalDirection).toBeCloseTo(format === "dwg" ? -Math.PI / 6 : -30);
    // The saved picture must span the measured distance even before CAD redraws it.
    const lines = only(d.block?.entities, Line);
    expect(lines.some(l => Math.abs(Math.hypot(l.endPoint.x - l.startPoint.x, l.endPoint.y - l.startPoint.y) - d.measurement) < 1e-4)).toBe(true);
  }
  // Dimensions measure along the walls, though the print runs them along the page.
  expect(only(doc.modelSpace?.entities, DimensionLinear).map((d) => [Math.round(d.measurement), d.text ?? ""]).sort()).toEqual([[120, "<> CLEAR"], [144, ""], [240, ""]]);
});

/** `sheetModel` with more commands run on it. */
const after = (m: ModelState, ...commands: Command[]): ModelState => withUpgradePolicy(() => true, () => commands.reduce<ModelState>((now, command) => {
  const done = executeCommand(now, command);
  if (!done.ok) throw new Error(done.error.message);
  return { ...done.model, revision: asRevision(now.revision + 1) };
}, m));

it.each(FORMATS)("a %s aligned dimension still measures between its endpoints after editing", format => {
  const m = after(model, { type: "add_drawing_item", itemId: "diagonal", ownerId: "v-plan", shape: "dimension",
    points: [{ x: 0, y: 0 }, { x: 3000, y: 4000 }], dim: { kind: "aligned", offsetMm: -8 } });
  const doc = read(write(m, format, "view", { unit: "mm" }).bytes, format);
  const aligned = only(doc.modelSpace?.entities, DimensionAligned).find(d => !(d instanceof DimensionLinear));
  if (!aligned) throw new Error("Missing aligned dimension");
  expect(aligned.measurement).toBeCloseTo(5000);
  aligned.secondPoint = new XYZ(3000, 0, 0);
  expect(aligned.measurement).toBeCloseTo(3000);
});

it.each(FORMATS)("keeps a section's material fills and hatching on the cut element's own layers in %s", (format) => {
  const save = (entry: object): Command => commandSchema.parse({ type: "save_catalog_entry", entry });
  const section = (cutFill: "solid" | "material") => {
    const m = build([
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      save({ type: "material", id: "project.plaster", name: "Plaster", category: "sample", color: "#999999", planCutFill: 0.7 }),
      save({ type: "material", id: "project.board", name: "Board", category: "sample", color: "#999999", planCutFill: 0.6, planCutHatch: "diagonal" }),
      save({ type: "material_layer_set", id: "project.set", name: "Set", layers: [{ materialId: "project.plaster", thicknessMm: 80 }, { materialId: "project.board", thicknessMm: 120 }] }),
      wall("w", { x: 0, y: 0 }, { x: 6000, y: 0 }),
      { type: "set_element_values", elementIds: ["w"], values: { "material.layer_set": "project.set", "material.exterior_side": "left" } },
      { type: "create_view", viewId: "v-sec", name: "Section", viewType: "section", props: { scale: 10, detailLevel: "fine", cutFill, section: { start: { x: 3000, y: -1000 }, end: { x: 3000, y: 1000 }, direction: 1, depthMm: 100 } } },
    ]);
    const { bytes } = (format === "dwg" ? exportDwg : exportDxf)(m, { kind: "view", viewId: asElementId("v-sec") }, {}, STAMP);
    const entities = [...(read(bytes, format).modelSpace?.entities ?? [])];
    const on = (name: string) => entities.filter((e) => e.layer.name === name).length;
    return { fills: on("A-WALL-PATT"), lines: on("A-WALL"), looseFills: on("G-LINE-PATT"), looseLines: on("G-LINE") };
  };
  const plain = section("solid"), material = section("material");
  // One more shade for each layer, and the board's strokes.
  expect(material.fills).toBe(plain.fills + 2);
  expect(material.lines).toBeGreaterThan(plain.lines + 5);
  expect([material.looseFills, material.looseLines]).toEqual([plain.looseFills, plain.looseLines]);
});

it("keeps every word and break of a note, at each word's own size", () => {
  const note = (itemId: string, y: number, width: number, texts: { text: string; bold?: boolean; underline?: boolean; size?: number }[][]): Command => ({ type: "create_text_note", itemId, ownerId: "v-plan", at: { x: 5000, y }, width, paragraphs: texts.map((runs) => ({ runs })) });
  const m = after(model,
    note("n-blank", 6500, 60, [[{ text: "" }], [{ text: "AFTER A BLANK" }]]),
    note("n-long", 5500, 30, [[{ text: "SUPERCALIFRAGILISTICEXPIALIDOCIOUS" }]]),
    note("n-break", 4500, 60, [[{ text: "One \ntwo that is long enough to wrap onto one more line of the note" }]]),
    note("n-sizes", 3500, 60, [[{ text: "Normal then " }, { text: "tiny", size: 1.2 }]]),
    note("n-under", 2500, 30, [[{ text: "WATER UNDER FLOOR PIPE WORK", underline: true }]]),
    { type: "create_text_note", itemId: "n-right", ownerId: "v-plan", at: { x: 5000, y: 1500 }, width: 30, paragraphs: [{ align: "right", runs: [{ text: "TYP. TYP. \nTYP. TYP." }] }] },
    note("n-both", 1500, 33, [[{ text: "UPPER LEVEL \nBASEMENT BELOW" }]]),
    note("n-word", 1000, 60, [[{ text: "WATER", underline: true }, { text: " " }, { text: "pipe", bold: true }]]),
    { type: "create_text_note", itemId: "n-list", ownerId: "v-plan", at: { x: 5000, y: 500 }, width: 60, paragraphs: [{ list: { kind: "numbered", level: 0 }, runs: [{ text: "" }] }, { runs: [{ text: "AFTER A NUMBER" }] }] },
  );
  const doc = read(write(m, "dwg", "view").bytes, "dwg");
  const values = only(doc.modelSpace?.entities, MText).map((t) => t.value);
  expect(values.filter((v) => /Infinity|NaN/.test(v))).toEqual([]);
  const words = values.map((v) => v.replace(/\\p[^;]*;/g, ""));
  expect(words.find((w) => w.includes("FLOOR"))?.replace(/\\[Ll]/g, (c) => (c === "\\L" ? "<" : ">"))).toMatch(/^(<[^<>]+>)+$/);
  expect(words).toContain("TYP. TYP.\\PTYP. TYP.");
  // A break someone typed where the line would have wrapped anyway.
  expect(words).toContain("UPPER LEVEL\\PBASEMENT BELOW");
  expect(words.some((w) => w.startsWith("\\LWATER\\l {"))).toBe(true);
  expect(words).toContain("AFTER A BLANK");
  const long = words.find((w) => w.startsWith("SUPERCALI"));
  if (!long) throw new Error("Missing wrapped word");
  expect(long.split("\\P").length).toBeGreaterThan(1);
  expect(long.replaceAll("\\P", "")).toBe("SUPERCALIFRAGILISTICEXPIALIDOCIOUS");
  expect(words).toContain("ONE\\PTWO THAT IS LONG ENOUGH TO WRAP ONTO ONE MORE LINE OF THE NOTE");
  expect(words.some((w) => /^NORMAL THEN \{\\H0\.\d+x;TINY\}$/.test(w))).toBe(true);
});

it("reserves room for a plan that runs off the sheet, so no other view shows it", () => {
  const m = after(model,
    { type: "add_drawing_item", itemId: "far", ownerId: "v-plan", shape: "line", points: [{ x: 8000, y: 1000 }, { x: 8900, y: 1000 }] },
    { type: "move_viewport", viewportId: "vp-1", center: { x: 905, y: 200 } },
  );
  const doc = read(write(m, "dwg", "sheet").bytes, "dwg");
  const views = only(doc.paperSpace?.entities, Viewport).filter((v) => !v.representsPaper).map((v) => ({ left: v.viewCenter.x - v.viewWidth / 2, right: v.viewCenter.x + v.viewWidth / 2 })).sort((a, b) => a.left - b.left);
  // The page cuts the first plan short of a line that is still drawn there.
  const end = 8900 / INCH;
  expect(views[0]?.right).toBeLessThan(end);
  expect(only(doc.modelSpace?.entities, Line).some((l) => Math.abs(Math.max(l.startPoint.x, l.endPoint.x) - end) < 1e-3)).toBe(true);
  for (const v of views.slice(1)) expect(v.left).toBeGreaterThan(end);
});

it.each(FORMATS)("links a %s sheet of notes back in at its printed size, shading and all, and says so", (format) => {
  const m = after(model,
    { type: "create_sheet", sheetId: "g", number: "Δ-001", name: "NOTES" },
    { type: "create_text_note", itemId: "g-note", ownerId: "g", at: { x: 100, y: 100 }, width: 100, paragraphs: [{ runs: [{ text: "Ø25 ".repeat(80) }] }, { runs: [{ text: "FINAL" }] }] },
  );
  const { bytes } = (format === "dwg" ? exportDwg : exportDxf)(m, { kind: "sheet", sheetId: asElementId("g") }, {}, STAMP);
  const back = parseCadFile(bytes, { fileName: `g.${format}` });
  // Every word of a note longer than one label holds, down the page in the note's own lines.
  const lines = (back.vectors.texts ?? []).filter((t) => /^Ø25|FINAL/.test(t.text));
  expect(lines.map((t) => t.text).join(" ")).toBe(`${"Ø25 ".repeat(80)}FINAL`);
  expect(lines.map((t) => t.y)).toEqual([...lines.map((t) => t.y)].sort((a, b) => b - a));
  expect([back.cadUnit, back.warnings]).toEqual(["in", [expect.stringContaining("at its printed size")]]);
  // Neither the layout's name nor a long line of numbered characters is one an older file can't hold.
  expect([...(read(bytes, format).layouts ?? [])].map((l) => l.name)).toContain("--001");
  if (format === "dxf") expect(Math.max(...new TextDecoder().decode(bytes).split(/\r?\n/).map((l) => l.length))).toBeLessThanOrEqual(250);
});

it("puts a table typed as a note inside a view with that view", () => {
  const m = after(model, { type: "create_text_note", itemId: "table", ownerId: "v-plan", at: { x: 5000, y: 6500 }, width: 80, paragraphs: ["MARK | SIZE | FLOW", "D-1 | 8x8 | 200", "D-2 | 10x8 | 300"].map((text) => ({ runs: [{ text }] })) });
  const doc = read(write(m, "dwg", "sheet").bytes, "dwg");
  const has = (space: typeof doc.modelSpace) => [...only(space?.entities, TextEntity), ...only(space?.entities, MText)].some((t) => t.value.includes("D-2"));
  expect([has(doc.modelSpace), has(doc.paperSpace)]).toEqual([true, false]);
});

it.each(FORMATS)("fills a shaded 3D view in its surfaces' colors in %s, with the glass see-through", (format) => {
  const screen = build([
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    {
      type: "place_part", partId: "rack", typeId: "t.rack", levelId: "L1", position: { x: 0, y: 0 },
      partType: {
        familyName: "Rack", typeName: "Panel and screen", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
        materials: [{ id: "part.red", name: "Red", color: "#c03020" }, { id: "part.screen", name: "Screen", color: "#7ba9c4", opacity: 0.4 }],
        geometry: [
          { kind: "box", center: [0, 0, 1000], size: [1000, 100, 2000], material: "part.red" },
          { kind: "box", center: [0, -500, 700], size: [1000, 20, 1000], material: "part.screen" },
        ],
        symbol: [{ kind: "rect", center: [0, 0], size: [1000, 1000] }], tagFields: ["mark"], source: { kind: "script" },
      },
    },
    {
      type: "create_3d_view", viewId: "v-3d", name: "Rack",
      camera: { eye: { x: 0, y: -9000, z: 1000 }, target: { x: 0, y: 0, z: 1000 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 45, orthoHeightMm: 4000 },
      cropBox: { center: { x: 0, y: 0, z: 1000 }, halfSize: { x: 2000, y: 1000, z: 1200 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId: "v-3d", props: { visualStyle: "shaded_edges" } },
  ]);
  const { bytes } = (format === "dwg" ? exportDwg : exportDxf)(screen, { kind: "view", viewId: asElementId("v-3d") }, {}, STAMP);
  const fills = only(read(bytes, format).modelSpace?.entities, Hatch);
  const glass = fills.filter((h) => h.transparency.value > 0);
  expect(glass.length).toBeGreaterThan(0);
  for (const h of glass) {
    expect(h.transparency.value).toBeCloseTo(60, 0);
    expect(h.color.b).toBeGreaterThan(h.color.r);
  }
  expect(fills.some((h) => !glass.includes(h) && h.color.r > 2 * h.color.b)).toBe(true);
});

it.each(FORMATS)("turns on Plot transparency in a %s sheet's page setup, so AutoCAD doesn't plot its glass solid", (format) => {
  for (const version of ["AC1015", "AC1018", "AC1024", "AC1032"] as const) {
    const doc = read(write(model, format, "sheet", { version }).bytes, format);
    const layout = [...(doc.layouts ?? [])].find((l) => l.name === "A-101");
    expect([...(layout?.extendedData ?? [])].map(([app, { records }]) => [app.name, records])).toEqual([["PLOTTRANSPARENCY", [new ExtendedDataInteger32(1)]]]);
    expect([...(doc.appIds ?? [])].map((app) => app.name)).toContain("PLOTTRANSPARENCY");
  }
});

it("draws an AC1015 DWG's views on the sheet itself, in colors that plot as printed", () => {
  const { bytes, warnings } = write(model, "dwg", "sheet", { version: "AC1015" });
  const doc = read(bytes, "dwg");
  expect(warnings).toEqual([expect.stringContaining("drawn on the sheet at their printed size")]);
  expect(only(doc.paperSpace?.entities, Viewport).filter((v) => !v.representsPaper)).toEqual([]);
  expect([...(doc.layouts ?? [])].find((l) => l.name !== "Model")?.styleSheet).toBe("acad.ctb");
  // Printed size on the sheet, and still the building's distances.
  expect(only(doc.paperSpace?.entities, DimensionLinear).map((d) => [Math.round(d.measurement * d.style.linearScaleFactor), d.text ?? ""]).sort()).toEqual([[120, "<> CLEAR"], [144, ""], [240, ""]]);
});

it.each<[DimensionSpan["style"]["units"], number, number, number]>([
  ["ft_in", 0.5, 0.5, 1], ["ft_in", 3, 3, 0], ["in", 0.75, 0.75, 2], ["ft", 5, 0.01, 2], ["ft", 0.1, 0.1, 1], ["mm", 0.5, 0.5, 1], ["mm", 5, 5, 0], ["m", 10, 0.01, 3],
])("rounds a live %s dimension to %s as the print does", (units, roundTo, rounding, places) => {
  const drawing = new CadDrawing({ version: ACadVersion.AC1018, unit: "mm", timeStamp: STAMP, seed: "t", trueColor: true });
  const style: DimensionSpan["style"] = { units, roundTo, terminator: "tick", textSizeMm: 2 };
  const span = { a: { x: 0, y: 0 }, b: { x: 50, y: 0 }, lineAt: { x: 50, y: 8 }, axis: { x: 1, y: 0 }, label: "", textAt: { x: 25, y: 8 }, style };
  const made = cadDimension(span, [], (p) => p, { unitsPerMm: 1, paperUnitsPerMm: 1, scale: 48 }, drawing).style;
  expect([made.rounding, made.decimalPlaces]).toEqual([rounding, places]);
});

it("warns when a picture is omitted or could obscure a plotted view", () => {
  const figure: Command = { type: "add_drawing_item", itemId: "photo", ownerId: "s", shape: "figure", points: [{ x: 150, y: 150 }, { x: 250, y: 250 }], figure: { kind: "image", image: { name: "site.png", mime: "image/png", uri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" } } };
  const done = withUpgradePolicy(() => true, () => executeCommand(model, figure));
  if (!done.ok) throw new Error(done.error.message);
  const withPicture = { ...done.model, revision: asRevision(99) };
  const packed = exportCadWithReferences("dwg", { model: withPicture, project: { id: "p", name: "Site" }, scope: { kind: "sheet", sheetId: asElementId("s") }, timeStamp: STAMP });
  expect(packed.warnings).toEqual([expect.stringContaining('"site.png" overlaps a viewport')]);
  expect(write(withPicture, "dwg", "sheet").warnings).toEqual(["1 picture or linked PDF is not in the file. Attach it in your CAD program."]);
  expect(write(model, "dwg", "sheet").warnings).toEqual([]);
});

it("names the plotter's paper for a sheet, and turns onto one it only has upright", () => {
  expect(cadPaper({ x: 24 * INCH, y: 36 * INCH })).toMatchObject({ name: "ARCH_full_bleed_D_(24.00_x_36.00_Inches)", turned: false });
  expect(cadPaper({ x: 48 * INCH, y: 36 * INCH })).toMatchObject({ name: "ARCH_full_bleed_E_(36.00_x_48.00_Inches)", widthMm: 36 * INCH, turned: true });
  expect(cadPaper({ x: 1189, y: 841 })).toMatchObject({ name: "ISO_full_bleed_A0_(841.00_x_1189.00_MM)", turned: true });
  expect(cadPaper({ x: 420, y: 297 })).toMatchObject({ name: "ISO_full_bleed_A3_(420.00_x_297.00_MM)", turned: false });
  expect(cadPaper({ x: 500, y: 500 })).toBeNull();
});

it("keeps a dimension's number live unless someone typed over it or CAD would write it another way", () => {
  const style: DimensionSpan["style"] = { units: "ft_in", roundTo: 0.125, terminator: "tick", textSizeMm: 2 };
  const text = (label: string, around?: { before: string; after: string }, more: Partial<DimensionSpan["style"]> = {}, mm = 10 * FT) => dimensionText({ label, style: { ...style, ...more }, ...(around ? { around } : {}) }, mm);
  expect(text("10'-0\"", { before: "", after: "" })).toBe("");
  expect(text("10'-0\" 10'-0\" {EXISTING}", { before: "10'-0\" ", after: " {EXISTING}" })).toBe("10'-0\" <> \\{EXISTING\\}");
  // Typed over, even with the same number, and blanked out.
  expect(text("10'-0\" EXISTING")).toBe("10'-0\" EXISTING");
  expect(text("")).toBe(" ");
  // Steps CAD can't print as MutinyBIM does, and a distance halfway between two steps.
  const alone = { before: "", after: "" };
  expect(text("120\"", alone, { units: "in", roundTo: 0.75 })).toBe("120\"");
  expect(text("120 1/512\"", alone, { units: "in", roundTo: 1 / 512 }, (120 + 1 / 512) * INCH)).toBe("120 1/512\"");
  expect(text("1001", alone, { units: "mm", roundTo: 1 }, 1000.5)).toBe("1001");
  expect(text("1001", alone, { units: "mm", roundTo: 1 }, 1000.6)).toBe("");
  // The print shows its own leftover decimals here, and a third place meters don't have.
  expect(text("1000.3000000000001", alone, { units: "mm", roundTo: 0.1 }, 1000.3)).toBe("1000.3000000000001");
  expect(text("1.000", alone, { units: "m", roundTo: 0.5 }, 1000.3)).toBe("1.000");
});

describe("primitives", () => {
  const region = { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } };
  const put = (prims: readonly Primitive[], version: "AC1015" | "AC1018" = "AC1018", fonts: readonly SceneFont[] = []) => {
    const drawing = new CadDrawing({ version: ACadVersion[version], unit: "mm", timeStamp: STAMP, seed: "t", trueColor: version !== "AC1015" });
    const { doc } = drawing;
    new SceneWriter(model, drawing, { crop: region }, noCounts(), fonts).write(prims, [], { space: doc.modelSpace, mapPt: (p) => ({ x: p.x, y: -p.y }), unitsPerMm: 1, paperUnitsPerMm: 1, dashUnitsPerMm: 1, scale: 1, unclaimed: "view" });
    return [...(doc.modelSpace?.entities ?? [])];
  };

  it("shares a block between translated symbols but keeps a cropped or restyled copy separate", () => {
    const symbol = (x: number, elementId: string, color = "#112233"): Primitive[] => {
      const props = { pen: "thin", source: { elementId }, color, clipId: "crop" } as const;
      const at = { x, y: 5 };
      return [{ ...props, kind: "circle", at, r: 1 }, { ...props, kind: "line", a: at, b: { x: x + 1, y: 5 } }];
    };
    const entities = put([...symbol(2, "a"), ...symbol(5, "b"), ...symbol(8, "c", "#445566"), ...symbol(10, "d")]);
    const inserts = only(entities, Insert);
    expect(inserts.map((e) => [e.insertPoint.x, e.insertPoint.y])).toEqual([[2, -5], [5, -5]]);
    expect(inserts[0]?.block).toBe(inserts[1]?.block);
    expect(inserts[0]?.block?.entities.count).toBe(2);
    expect(only(entities, Line).length).toBeGreaterThan(1);
  });

  it("cuts lines, circles and fills at the edge of the view, as they print", () => {
    const [line] = only(put([{ kind: "line", a: { x: -5, y: 5 }, b: { x: 20, y: 5 }, pen: "thin", clipId: "crop" }]), Line);
    expect([line?.startPoint.x, line?.endPoint.x]).toEqual([0, 10]);
    expect(put([{ kind: "line", a: { x: 20, y: 5 }, b: { x: 30, y: 5 }, pen: "thin", clipId: "crop" }])).toEqual([]);
    const arc = only(put([{ kind: "circle", at: { x: 10, y: 5 }, r: 3, pen: "thin", clipId: "crop" }]), Line);
    expect(arc.length).toBeGreaterThan(10);
    expect(Math.max(...arc.flatMap((l) => [l.startPoint.x, l.endPoint.x]))).toBeLessThanOrEqual(10 + 1e-9);
    const [fill] = only(put([{ kind: "fill", points: [{ x: -5, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 4 }, { x: -5, y: 4 }], grey: 0.5, clipId: "crop" }]), Hatch);
    expect(fill?.isSolid).toBe(true);
    const edge = fill?.paths[0]?.edges[0];
    if (!(edge instanceof HatchBoundaryPathPolyline)) throw new Error("Missing fill outline");
    expect(Math.min(...edge.vertices.map((v) => v.x))).toBe(0);
  });

  it("cuts outlines at the edge of the view too, and leaves out words beyond it", () => {
    const xs = (e: Entity | undefined) => {
      if (!(e instanceof LwPolyline)) throw new Error("Expected a polyline");
      return e.vertices.map((v) => v.location.x);
    };
    const [box] = put([{ kind: "rect", at: { x: 5, y: 2 }, size: { x: 20, y: 3 }, pen: "thin", clipId: "crop" }]);
    expect([Math.min(...xs(box)), Math.max(...xs(box))]).toEqual([5, 10]);
    const strokes = put([{ kind: "stroke", points: [{ x: 5, y: 2 }, { x: 15, y: 2 }, { x: 15, y: 6 }, { x: 5, y: 6 }], widthMm: 1, color: "#ff0000", clipId: "crop" }]);
    expect(strokes.map(xs)).toEqual([[5, 10], [10, 5]]);
    expect(put([{ kind: "text", at: { x: 40, y: 5 }, text: "FAR", size: 2, anchor: "start", clipId: "crop" }])).toEqual([]);
  });

  it("takes in a sheet of more primitives than a call takes arguments", () => {
    const point = { min: { x: 1, y: 2 }, max: { x: 1, y: 2 } };
    expect(union([...Array.from({ length: 200_000 }, () => point), { min: { x: 0, y: 0 }, max: { x: 9, y: 9 } }])).toEqual({ min: { x: 0, y: 0 }, max: { x: 9, y: 9 } });
  });

  it("masks with the paper for a white area, and shades the rest in RGB so a black plot keeps the grey", () => {
    const square = [{ x: 1, y: 1 }, { x: 4, y: 1 }, { x: 4, y: 3 }, { x: 1, y: 3 }];
    const [mask, shade] = put([{ kind: "fill", points: square, grey: 1 }, { kind: "fill", points: square, grey: 0.5 }]);
    expect(mask).toBeInstanceOf(Wipeout);
    expect(mask?.layer.name).toBe("G-ANNO-MASK");
    expect(shade).toBeInstanceOf(Hatch);
    expect([shade?.color.isTrueColor, shade?.color.r]).toEqual([true, 128]);
    // R2000 has no RGB colors, so the grey that plots nearest.
    expect(put([{ kind: "fill", points: square, grey: 0.5 }, { kind: "fill", points: square, grey: 0.85 }], "AC1015").map((e) => e.color.index)).toEqual([8, 254]);
  });

  it("keeps glass see-through, so what stands behind it still shows", () => {
    const square = [{ x: 1, y: 1 }, { x: 4, y: 1 }, { x: 4, y: 3 }, { x: 1, y: 3 }];
    const fills: Primitive[] = [{ kind: "fill", points: square, grey: 0.7, color: "#7ba9c4", opacity: 0.4 }, { kind: "fill", points: square, grey: 1, opacity: 0.4 }, { kind: "fill", points: square, grey: 0.7, color: "#7ba9c4" }];
    const [tinted, white, solid] = only(put(fills), Hatch);
    expect([tinted, white].map((h) => h?.transparency.value)).toEqual([60, 60]);
    expect(tinted?.color.r).toBe(0x7b);
    expect(solid?.transparency.isByLayer).toBe(true);
    // R2000 has no transparency. Solid glass would hide what is behind it, so its outline stands alone.
    expect(only(put(fills, "AC1015"), Hatch)).toHaveLength(1);
  });

  it("takes a title block's weight from its font, not from the text", () => {
    const text = { kind: "text", at: { x: 1, y: 1 }, text: "BIM", size: 3, anchor: "start" } as const;
    const font = (id: string, weight: number): SceneFont => ({ id, family: "Firm Sans", weight, file: "firm.ttf", capHeight: 0.7 });
    const styles = only(put([{ ...text, font: "light", bold: true }, { ...text, font: "heavy" }, { ...text, bold: true }], "AC1018", [font("light", 400), font("heavy", 700)]), TextEntity).map((t) => t.style.name);
    expect(styles).toEqual(["ARIAL", "ARIAL-BOLD", "ARIAL-BOLD"]);
  });
});

it("draws the screen and the PDF from a scene that never mentions its sources", () => {
  // A polygon forces the painter to clip model lines while leaving grid bubbles alone.
  const cropPolygon = [{ x: -2000, y: -2000 }, { x: 9000, y: -2000 }, { x: 9000, y: 7000 }, { x: -2000, y: 7000 }];
  const gridded = after(sheetModel({ cropPolygon }),
    { type: "create_element", elementId: "grid-A", kind: "grid", levelId: "L1", placement: { kind: "line", start: { x: 0, y: -3000 }, end: { x: 0, y: 9000 } } },
  );
  const traced = buildSheetSceneFor(gridded, "s", { projectName: "P", traceSources: true });
  const plain = buildSheetSceneFor(gridded, "s", { projectName: "P" });
  const grid = traced.primitives.filter(p => p.source?.elementId === "grid-A" && p.source.viewportId === "vp-1");
  expect(grid.length).toBeGreaterThan(0);
  expect(grid.filter(p => p.clipId)).toEqual([]);
  expect(traced.primitives.some(p => p.source?.viewportId === "vp-1" && p.kind === "line" && p.clipId)).toBe(true);
  expect(traced.primitives.some((p) => p.source?.dimension)).toBe(true);
  expect(plain.primitives.some((p) => "source" in p)).toBe(false);
  // Same drawing, in the same order.
  const bare = ({ primitives, textBlocks, ...rest }: typeof plain) => ({ ...rest, primitives: primitives.map(({ source: _s, ...p }) => p), textBlocks: textBlocks?.map(({ viewportId: _v, ...b }) => b) });
  expect(bare(traced)).toEqual(bare(plain));
});

it.each(FORMATS)("draws curved grid lines on the grid layer of a %s sheet", (format) => {
  const ring = (elementId: string, radiusMm: number, startAngleDeg: number, sweepDeg: number): Command => ({
    type: "create_element", elementId, kind: "grid", levelId: "L1", placement: { kind: "arc", center: { x: 3000, y: 2000 }, radiusMm, startAngleDeg, sweepDeg },
  });
  const straight = { type: "create_element", elementId: "g-line", kind: "grid", levelId: "L1", placement: { kind: "line", start: { x: 0, y: -1000 }, end: { x: 0, y: 5000 } } } as const;
  const gridLayers = (...grids: Command[]) => {
    const doc = read(write(after(sheetModel(), ...grids), format, "sheet", { version: "AC1032", unit: "mm" }).bytes, format);
    const before = read(write(sheetModel(), format, "sheet", { version: "AC1032", unit: "mm" }).bytes, format);
    const count = (d: CadDocument) => {
      const byLayer = new Map<string, number>();
      for (const e of d.modelSpace?.entities ?? []) byLayer.set(e.layer.name, (byLayer.get(e.layer.name) ?? 0) + 1);
      return byLayer;
    };
    const was = count(before);
    return { doc, layers: [...count(doc)].flatMap(([name, n]) => (n > (was.get(name) ?? 0) ? [name] : [])).sort() };
  };
  const line = gridLayers(straight).layers;
  expect(line.length).toBeGreaterThan(0);
  expect(gridLayers(ring("g-arc", 1500, 30, 120)).layers).toEqual(line);
  const full = gridLayers(ring("g-ring", 1500, 0, 360));
  expect(full.layers).toEqual(line);
  // The whole ring stays one circle, dashed like a straight grid line.
  const circles = only(full.doc.modelSpace?.entities, Circle).filter((c) => line.includes(c.layer.name)).sort((p, q) => q.radius - p.radius);
  expect(circles[0]?.radius).toBeCloseTo(1500, 3);
  expect(circles[0]?.lineType.name).not.toMatch(/bylayer|continuous/i);
});

it.each(FORMATS)("keeps left-facing labels and the opposite arrow tail inside the %s viewport", (format) => {
  const dims = (["radial", "diameter"] as const).map((kind, i): Command => ({
    type: "add_drawing_item", itemId: kind, ownerId: "v-plan", shape: "dimension",
    points: [{ x: 1000, y: i * 1500 }, { x: 0, y: i * 1500 }],
    dim: { kind, offsetMm: 12, style: { units: "mm", roundTo: 1 } },
  }));
  const m = build([
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    plan("v-plan"), ...dims,
    { type: "create_sheet", sheetId: "s", number: "A101", name: "CURVES" },
    { type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v-plan", center: { x: 200, y: 200 }, scale: 48 },
  ]);
  const doc = read(write(m, format, "sheet", { version: "AC1032", unit: "mm" }).bytes, format);
  const vp = only(doc.paperSpace?.entities, Viewport).find(v => !v.representsPaper);
  if (!vp) throw new Error("Missing plan viewport");
  const halfWidth = vp.viewHeight * vp.width / vp.height / 2;
  const entities = doc.modelSpace?.entities;
  const labels = [...only(entities, DimensionRadius), ...only(entities, DimensionDiameter)];
  expect(labels).toHaveLength(2);
  for (const d of labels) {
    expect(d.textMiddlePoint.x).toBeLessThan(0);
    expect(d.textMiddlePoint.x).toBeGreaterThan(vp.viewCenter.x - halfWidth);
  }
  // A redraw adds an outside tail two arrow lengths long beyond the opposite rim.
  expect((vp.viewCenter.x + halfWidth - 2000) / 48).toBeGreaterThan(4.8);
});

it.each(FORMATS)("measures a radius, diameter and angle on a turned plan in %s", (format) => {
  const center = { x: 1000, y: 1500 };
  const rim = { x: 2000, y: 1500 };
  // Clockwise. Only the first ray sets the radius, even when CAD reverses the two rays.
  const end = { x: 1000, y: -500 };
  const dims = (["radial", "diameter", "angular", "arc_length"] as const).map((kind): Command => ({
    type: "add_drawing_item", itemId: kind, ownerId: "v-plan", shape: "dimension",
    points: kind === "angular" || kind === "arc_length" ? [center, rim, end] : [center, rim],
    dim: { kind, offsetMm: 12, style: { units: "mm", roundTo: 1 } },
  }));
  const m = build([
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    plan("v-plan", { orientation: "working_angle", workingAngleDeg: 30 }),
    ...dims,
    { type: "add_drawing_item", itemId: "typical", ownerId: "v-plan", shape: "dimension", points: [center, rim],
      dim: { kind: "radial", offsetMm: 18, prefix: "MIN ", suffix: " TYP", style: { units: "mm", roundTo: 1 } } },
    { type: "add_drawing_item", itemId: "typed", ownerId: "v-plan", shape: "dimension", points: [center, rim],
      dim: { kind: "diameter", offsetMm: 24, textOverride: "SEE PLAN", style: { units: "mm", roundTo: 1 } } },
  ]);
  const metric = { ...m, settings: { ...m.settings, unitSystem: "metric" as const } };
  const entities = read(write(metric, format, "view", { version: "AC1032", unit: "mm" }).bytes, format).modelSpace?.entities;
  // When CAD redraws a dimension, the measurement includes its style prefix.
  expect(only(entities, DimensionRadius).map(d => [d.style.prefix, d.text ?? ""])).toEqual([["R ", ""], ["R ", "MIN <> TYP"]]);
  expect(only(entities, DimensionDiameter).map(d => [d.style.prefix, d.text ?? ""])).toEqual([["Ø ", ""], ["Ø ", "SEE PLAN"]]);
  // The reader returns group 51 in file units (degrees for DXF and radians for DWG).
  const horizontal = format === "dwg" ? -Math.PI / 6 : -30;
  for (const d of [...only(entities, DimensionRadius), ...only(entities, DimensionDiameter)]) {
    expect(d.style.tickSize).toBe(0);
    expect(d.style.arrowSize).toBeCloseTo(2.4);
    expect(d.style.centerMarkSize).toBe(0);
    expect(d.style.textOutsideExtensions).toBe(true);
    expect(d.horizontalDirection).toBeCloseTo(horizontal);
  }
  expect(only(entities, DimensionArc)[0]?.horizontalDirection).toBeCloseTo(horizontal);
  expect(only(entities, DimensionRadius)[0]?.measurement).toBeCloseTo(1000);
  expect(only(entities, DimensionDiameter)[0]?.measurement).toBeCloseTo(2000);
  expect(only(entities, DimensionAngular3Pt)[0]?.measurement).toBeCloseTo(Math.PI / 2);
  expect(only(entities, DimensionArc)[0]?.measurement).toBeCloseTo(500 * Math.PI);
  expect(only(entities, DimensionArc)[0]?.text ?? "").toBe("");
  const older = read(write(metric, format, "view", { version: "AC1018", unit: "mm" }).bytes, format).modelSpace?.entities;
  expect(only(older, DimensionArc)).toHaveLength(0);
  expect(only(older, TextEntity).map((e) => e.value)).toContain("1571");
});

it("keeps dense DWG geometry in order, with its layers intact and text directly editable", () => {
  const drawing = new CadDrawing({ format: "dwg", version: ACadVersion.AC1018, unit: "mm", timeStamp: STAMP, seed: "test", trueColor: true });
  const space = drawing.doc.modelSpace;
  for (let i = 0; i < 4200; i++) {
    if (i === 3500) drawing.add(space, new TextEntity("A"), drawing.layer("NOTES"));
    const line = new Line();
    line.startPoint = new XYZ(i, 0, 0);
    line.endPoint = new XYZ(i, 1, 0);
    drawing.add(space, line, drawing.layer(i % 2 ? "ODD" : "EVEN"));
  }
  const entities = [...(read(writeDwgBytes(drawing.doc), "dwg").modelSpace?.entities ?? [])];
  expect(entities.length).toBeLessThan(2100);
  expect(only(entities, TextEntity).map((e) => e.value)).toEqual(["A"]);
  const flat = entities.flatMap((e) => e instanceof Insert ? [...(e.block?.entities ?? [])] : [e]);
  expect(flat[3500]).toBeInstanceOf(TextEntity);
  expect(only(flat, Line).map((l) => [l.startPoint.x, l.layer.name])).toEqual(Array.from({ length: 4200 }, (_, i) => [i, i % 2 ? "ODD" : "EVEN"]));
});
