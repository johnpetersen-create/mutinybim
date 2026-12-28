/** @jest-environment node */
/** Text lands in a DXF or DWG on the point it prints on: starting there, centred there or ending there, turned or not. */
import { asElementId, asRevision, buildViewScene, DEFAULT_SETTINGS, executeCommand, sceneToSvg, textWidth, withUpgradePolicy, type Command, type ModelState, type Primitive, type Vec2 } from "@permitzip/bim-kernel";
import { ACadVersion, CadDocument, Dimension, DwgReader, DwgWriter, DxfReader, DxfWriter, Hatch, HatchBoundaryPath, HatchBoundaryPathPolyline, HatchPattern, MText, TextEntity, XYZ, type Entity } from "@node-projects/acad-ts";
import { exportDwg, exportDxf, parseCadFile } from "../src";
import { cadText } from "../src/cad-text";
import { writeDwgBytes, writeDxfBytes } from "../src/dxf-file";

type TextPrim = Extract<Primitive, { kind: "text" }>;
const FORMATS = ["dxf", "dwg"] as const;
type Format = (typeof FORMATS)[number];
const STAMP = "2026-12-24T12:00:00.000Z";
/** The width a CAD program draws the text at. `paperTextWidth` is 8% more, to keep labels apart. */
const arialWidth = (text: string, capMm: number) => textWidth("regular", text, capMm / 0.716);
const HORIZONTAL = { start: 0, middle: 1, end: 2 } as const;

/** Every text in the file, by its words, as another CAD program would read it. A dimension's is in the block that draws it. */
function textsIn(bytes: Uint8Array, format: Format): Map<string, TextEntity> {
  const doc = format === "dxf" ? DxfReader.readFromStream(bytes) : DwgReader.readFromStream(new Uint8Array(bytes).buffer);
  const out = new Map<string, TextEntity>();
  for (const e of doc.entities ?? []) for (const t of e instanceof Dimension ? (e.block?.entities ?? []) : [e]) if (t instanceof TextEntity) out.set(t.value, t);
  return out;
}
/** Where CAD puts a text's anchor: its alignment point, except on plain left text, which has only its insertion point. */
const anchorOf = (t: TextEntity) => (t.horizontalAlignment === 0 && t.verticalAlignment === 0 ? t.insertPoint : t.alignmentPoint);
const near = (a: Vec2, b: Vec2) => {
  expect(a.x).toBeCloseTo(b.x, 4);
  expect(a.y).toBeCloseTo(b.y, 4);
};

describe.each(FORMATS)("one text in %s", (format) => {
  const write = (prim: TextPrim) => {
    const doc = new CadDocument(ACadVersion.AC1018);
    doc.entities!.add(cadText(prim, (p) => ({ x: p.x * 50, y: -p.y * 50 }), 50));
    const chunks: Uint8Array[] = [];
    if (format === "dwg") chunks.push(DwgWriter.writeToBuffer(doc));
    else DxfWriter.writeToStream({ write: (d: string | Uint8Array) => void chunks.push(typeof d === "string" ? new TextEncoder().encode(d) : d.slice()) } as unknown as Uint8Array, doc, false);
    const text = textsIn(Buffer.concat(chunks), format).get("12'-6\"");
    if (!text) throw new Error("no text in the file");
    return text;
  };

  it.each((["start", "middle", "end"] as const).flatMap((anchor) => [0, 30, 90, -45].flatMap((rotate) => ([undefined, "middle"] as const).map((vAlign) => [anchor, rotate, vAlign ?? "baseline"] as const))))("anchored at its %s, turned %s degrees, on its %s", (anchor, rotate, v) => {
    const prim: TextPrim = { kind: "text", at: { x: 100, y: 40 }, text: "12'-6\"", size: 2.4, anchor, ...(rotate ? { rotate } : {}), ...(v === "middle" ? { vAlign: "middle" as const } : {}) };
    const text = write(prim);
    expect([text.horizontalAlignment, text.verticalAlignment]).toEqual([HORIZONTAL[anchor], v === "middle" ? 2 : 0]);
    near(anchorOf(text), { x: 5000, y: -2000 });
    // The print turns clockwise with y down, CAD counter-clockwise with y up.
    expect(Math.sin(text.rotation)).toBeCloseTo(-Math.sin((rotate * Math.PI) / 180), 6);
    // Its start and its anchor are the right part of its width apart, measured along the text as CAD turns it.
    const width = arialWidth(prim.text, prim.size) * 50;
    const along = { x: Math.cos(text.rotation), y: Math.sin(text.rotation) };
    const by = { x: 5000 - text.insertPoint.x, y: -2000 - text.insertPoint.y };
    expect(by.x * along.x + by.y * along.y).toBeCloseTo({ start: 0, middle: width / 2, end: width }[anchor], 3);
    expect(-by.x * along.y + by.y * along.x).toBeCloseTo(v === "middle" ? 42 : 0, 3);
  });
});

function build(commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let m: ModelState = { modelId: "cad-text-anchor", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    for (const command of commands) {
      const done = executeCommand(m, command);
      if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
      m = { ...done.model, revision: asRevision(m.revision + 1) };
    }
    return m;
  });
}

function drawing(): ModelState {
  const dim = (itemId: string, points: Vec2[], textOverride: string, more: object): Command => ({ type: "add_drawing_item", itemId, ownerId: "v", shape: "dimension", points, dim: { kind: "linear", offsetMm: -8, textOverride, ...more } });
  return build([
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", kind: "beam", elementId: "B1", levelId: "L1", placement: { kind: "line", start: { x: 3000, y: 500 }, end: { x: 5000, y: 2500 } }, values: { mark: "B-1" } },
    { type: "create_tag_style", styleId: "along", name: "Along", lines: ["{mark}"], orientation: "along" },
    { type: "create_view", viewId: "v", name: "Plan", viewType: "floor_plan", crop: { min: { x: -1000, y: -1000 }, max: { x: 7000, y: 5000 } }, props: { level: "Level 1", scale: 50 } },
    { type: "add_drawing_item", itemId: "note", ownerId: "v", shape: "text", points: [{ x: 500, y: 4500 }], text: "LEFT" },
    { type: "add_drawing_item", itemId: "tag", ownerId: "v", shape: "tag", points: [{ x: 4000, y: 2200 }], tag: { elementId: "B1", template: "mark", styleId: "along", leader: false } },
    dim("d-center", [{ x: 0, y: 0 }, { x: 6000, y: 0 }], "CENTER", { direction: "horizontal" }),
    dim("d-a", [{ x: 0, y: 0 }, { x: 0, y: 4000 }], "SIDE A", { direction: "vertical" }),
    dim("d-b", [{ x: 6000, y: 0 }, { x: 6000, y: 4000 }], "SIDE B", { direction: "vertical", offsetMm: 8 }),
  ]);
}

it.each(FORMATS)("a view's %s puts every text on the point it prints on", (format) => {
  const m = drawing();
  const scope = { kind: "view", viewId: asElementId("v") } as const;
  const { bytes } = (format === "dxf" ? exportDxf : exportDwg)(m, scope, { unit: "mm" }, STAMP);
  const inFile = textsIn(bytes, format);
  const { scene, frame } = buildViewScene(m, "v");
  const printed = scene.primitives.filter((p): p is TextPrim => p.kind === "text");
  // The drawing has text of all three kinds, and a turned one.
  expect(new Set(printed.map((p) => p.anchor))).toEqual(new Set(["start", "middle", "end"]));
  expect(printed.some((p) => p.rotate)).toBe(true);
  for (const p of printed) {
    const text = inFile.get(p.text);
    if (!text) throw new Error(`${p.text} is not in the file`);
    expect([p.text, text.horizontalAlignment]).toEqual([p.text, HORIZONTAL[p.anchor]]);
    near(anchorOf(text), { x: frame.modelCenter.x + (p.at.x - frame.center.x) * frame.scale, y: frame.modelCenter.y - (p.at.y - frame.center.y) * frame.scale });
    expect(text.rotation).toBeCloseTo((-(p.rotate ?? 0) * Math.PI) / 180, 6);
  }
});

/** Three pipes, level, straight up the page and at a slope, each with its service code printed in the middle of its line. */
function pipes(): ModelState {
  const run = (code: string, end: Vec2): Command[] => [
    { type: "route_run", idPrefix: code, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 50, material: "copper" }, elevationMm: 2700, system: { id: `sys-${code}`, kind: "domestic_cold_water", name: code }, points: [{ x: 0, y: 0 }, end] },
    { type: "set_system_graphics", systemId: `sys-${code}`, lineCode: code },
  ];
  return build([
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    ...run("LEVEL", { x: 6000, y: 0 }), ...run("UP", { x: 0, y: 6000 }), ...run("SLOPE", { x: 5000, y: 5000 }),
    { type: "create_view", viewId: "v", name: "Plan", viewType: "floor_plan", crop: { min: { x: -1000, y: -1000 }, max: { x: 7000, y: 7000 } }, props: { level: "Level 1", scale: 50, detailLevel: "medium", showLineCodes: true } },
  ]);
}

it.each(FORMATS)("a %s linked back in shows labels set by their middle where they printed", (format) => {
  const m = pipes();
  const { bytes } = (format === "dxf" ? exportDxf : exportDwg)(m, { kind: "view", viewId: asElementId("v") }, { unit: "mm" }, STAMP);
  const { scene, frame } = buildViewScene(m, "v");
  const labels = scene.primitives.filter((p): p is TextPrim => p.kind === "text" && p.vAlign === "middle");
  expect(new Set(labels.map((p) => p.text))).toEqual(new Set(["LEVEL", "UP", "SLOPE"]));
  expect(new Set(labels.map((p) => Math.round(p.rotate ?? 0)))).toEqual(new Set([0, -90, -45]));
  const linked = parseCadFile(bytes, { fileName: `plan.${format}` }).vectors.texts ?? [];
  const svg = sceneToSvg(scene);
  for (const p of labels) {
    // Where the page itself puts the middle of the label's baseline: the SVG's own numbers, turned as the SVG turns them.
    const drawn = [...svg.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)"[^>]*>([^<]*)</g)].filter((t) => t[3] === p.text && Math.abs(Number(t[1]) - p.at.x) < 0.01 && Math.abs(Number(t[2]) - p.at.y) < p.size);
    expect(drawn).toHaveLength(1);
    const turn = ((p.rotate ?? 0) * Math.PI) / 180;
    const drop = Number(drawn[0]![2]) - p.at.y;
    const back = arialWidth(p.text, p.size) / 2;
    const start = { x: p.at.x - Math.cos(turn) * back - Math.sin(turn) * drop, y: p.at.y - Math.sin(turn) * back + Math.cos(turn) * drop };
    const at = { x: frame.modelCenter.x + (start.x - frame.center.x) * frame.scale, y: frame.modelCenter.y - (start.y - frame.center.y) * frame.scale };
    // The SVG rounds to a hundredth of a millimetre on paper, half a millimetre at 1:50.
    const nearest = Math.min(...linked.filter((t) => t.text === p.text).map((t) => Math.hypot(t.x - at.x, t.y - at.y)));
    expect([p.text, nearest < 1 ? "in place" : `${nearest.toFixed(1)} mm off`]).toEqual([p.text, "in place"]);
  }
});

const linked = (entity: Entity, format: Format = "dwg") => {
  const doc = new CadDocument(ACadVersion.AC1018);
  doc.entities?.add(entity);
  return parseCadFile(format === "dwg" ? writeDwgBytes(doc) : writeDxfBytes(doc), { fileName: `one.${format}` });
};

it.each([
  ["\\LUNDER\\l \\{a\\} b\\\\c\\Pnext\\~word", "UNDER {a} b\\c next word"],
  ["\\U+E000 %%c25 \\U+00B2", "\ue000 Ø25 ²"],
])("reads the paragraph %j as %j", (value, words) => {
  expect(linked(new MText(value)).vectors.texts?.map((t) => t.text)).toEqual([words]);
});

it.each(FORMATS)("warns before a stacked fraction can become a whole number on a linked %s sheet", (format) => {
  const doc = new CadDocument(ACadVersion.AC1018);
  doc.paperSpace?.entities.add(new MText("5{\\H0.7x;\\S1/2;}\" CLEAR"));
  // An escaped backslash in ordinary text must keep the rest of the label.
  doc.paperSpace?.entities.add(new MText("SEE C:\\\\Steel; PLAN"));
  const bytes = format === "dwg" ? writeDwgBytes(doc) : writeDxfBytes(doc);
  const { vectors, warnings, annotationCoverage } = parseCadFile(bytes, { fileName: "sheet." + format });
  expect(vectors.texts?.map(t => t.text)).toEqual(["SEE C:\\Steel; PLAN"]);
  expect(warnings).toContainEqual(expect.stringContaining("Skipped 1 label with stacked text"));
  expect(annotationCoverage).toContainEqual(expect.objectContaining({ kind: "label", status: "not-read", occurrences: 1 }));
});

it("warns instead of drawing a straight chord across a curved fill", () => {
  const hatch = new Hatch();
  hatch.isSolid = true;
  hatch.pattern = HatchPattern.solid;
  const path = new HatchBoundaryPath();
  const loop = new HatchBoundaryPathPolyline();
  loop.isClosed = true;
  loop.vertices.push(new XYZ(5, 10, 1), new XYZ(15, 10, 1));
  path.edges.push(loop);
  hatch.paths.push(path);
  const { vectors, warnings } = linked(hatch);
  expect(vectors.segments).toHaveLength(0);
  expect(warnings).toContainEqual(expect.stringContaining("Skipped 1 solid fill outline"));
});

it.each(FORMATS)("keeps every character of a long note in a %s", (format) => {
  const words = `SEE S:\\Projects\\Plans ${"FOR THE SET ".repeat(20)}`.trim();
  // A cut at 200 characters would fall inside the emoji.
  const long = `${"X".repeat(199)}🛠${"X".repeat(10)}`;
  const note = new MText(`${words.replaceAll("\\", "\\\\")}\\P${long}`);
  const texts = linked(note, format).vectors.texts ?? [];
  expect(texts.map((t) => t.text).slice(-2)).toEqual(["X".repeat(199), `🛠${"X".repeat(10)}`]);
  expect(texts.slice(0, -2).map((t) => t.text).join(" ")).toBe(words);
});

it.each([[1, 0, [-10, -60]], [5, 0.5, [20, -30]], [9, 1, [50, 0]]] as const)("puts a long note hung by corner %i where its box is", (attachmentPoint, back, [top, bottom]) => {
  const lines = ["A".repeat(100), "B".repeat(60), "C".repeat(80), "D".repeat(20)];
  const texts = linked(Object.assign(new MText(lines.join("\\P")), { height: 10, attachmentPoint })).vectors.texts ?? [];
  expect(texts.map((t) => t.text)).toEqual(lines);
  expect([texts[0]?.y, texts[3]?.y]).toEqual([top, bottom]);
  for (const t of texts) expect(t.x).toBeCloseTo(-arialWidth(t.text, 10) * back, 2);
});

it("keeps the height of text in a drawing in meters", () => {
  const text = new TextEntity("NOTE");
  text.height = 0.03;
  expect(linked(text).vectors.texts?.[0]?.height).toBe(0.03);
});
