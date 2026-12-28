/** @jest-environment node */
/** A dimension's text lands in CAD where it prints: centred on its anchor, moved by hand, and hiding what is behind it when it is masked. */
import { asElementId, asRevision, buildViewScene, DEFAULT_SETTINGS, executeCommand, textWidth, withUpgradePolicy, type Command, type ModelState, type Primitive, type Vec2 } from "@permitzip/bim-kernel";
import { ACadVersion, AttachmentPointType, CadDocument, Dimension, DimensionLinear, DimensionTextBackgroundFillMode, DwgReader, DxfReader, DxfWriter, MText, TextEntity, TextMovement, XYZ } from "@node-projects/acad-ts";
import { exportDwg, exportDxf, parseCadFile, type CadDwgVersion } from "../src";
import { CAP_PER_EM } from "../src/cad-text";

const STAMP = "2026-12-24T12:00:00.000Z";

function model(dim: Partial<Extract<Command, { type: "add_drawing_item" }>["dim"]>, points: Vec2[] = [{ x: 0, y: 0 }, { x: 6000, y: 0 }]): ModelState {
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_view", viewId: "v", name: "Plan", viewType: "floor_plan", crop: { min: { x: -1000, y: -3000 }, max: { x: 7000, y: 3000 } }, props: { level: "Level 1", scale: 50 } },
    { type: "add_drawing_item", itemId: "d", ownerId: "v", shape: "dimension", points, dim: { kind: "linear", direction: "horizontal", offsetMm: -8, textOverride: "20 FT {A}", ...dim } },
  ];
  return withUpgradePolicy(() => true, () => {
    let m: ModelState = { modelId: "cad-dimension-text", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    for (const command of commands) {
      const done = executeCommand(m, command);
      if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
      m = { ...done.model, revision: asRevision(m.revision + 1) };
    }
    return m;
  });
}

/** The file's dimensions as another CAD program would read them. */
function cadDimensions(m: ModelState, format: "dxf" | "dwg", version: CadDwgVersion = "AC1018"): Dimension[] {
  const scope = { kind: "view", viewId: asElementId("v") } as const;
  const { bytes } = format === "dxf" ? exportDxf(m, scope, { unit: "mm", version }, STAMP) : exportDwg(m, scope, { unit: "mm", version }, STAMP);
  const doc = format === "dxf" ? DxfReader.readFromStream(bytes) : DwgReader.readFromStream(new Uint8Array(bytes).buffer);
  return [...(doc.entities ?? [])].filter((e) => e instanceof Dimension);
}

function onlyDimension(m: ModelState, format: "dxf" | "dwg", version?: CadDwgVersion): Dimension {
  const [dimension, ...more] = cadDimensions(m, format, version);
  if (!dimension || more.length > 0) throw new Error(`expected one dimension, found ${more.length + (dimension ? 1 : 0)}`);
  return dimension;
}

/** The words in the picture a dimension carries, which CAD shows until someone edits it. */
function words(dimension: Dimension): TextEntity | MText {
  const texts = [...(dimension.block?.entities ?? [])].filter((e) => e instanceof TextEntity || e instanceof MText);
  const [text] = texts;
  if (!text || texts.length > 1) throw new Error(`expected one text in the dimension, found ${texts.length}`);
  return text;
}

describe.each(["dxf", "dwg"] as const)("dimension text in %s", (format) => {
  it("is centred on the point it prints centred on, and moves with it", () => {
    const [still, moved] = [onlyDimension(model({}), format), onlyDimension(model({ textMoves: [{ along: 20 }] }), format)];
    const [from, to] = [still, moved].map((dimension) => {
      const text = words(dimension);
      if (!(text instanceof TextEntity)) throw new Error("plain text should stay plain CAD text");
      expect(text.horizontalAlignment).toBe(1);
      return text.alignmentPoint;
    });
    // 20 mm on paper at 1:50.
    expect(to!.x - from!.x).toBeCloseTo(1000, 3);
    expect(to!.y - from!.y).toBeCloseTo(0, 3);
    // CAD draws a dimension again when it is edited: the text stays where it was put, and the line stays where it was.
    expect(moved.textMiddlePoint.x - still.textMiddlePoint.x).toBeCloseTo(1000, 3);
    expect([still.isTextUserDefinedLocation, moved.isTextUserDefinedLocation]).toEqual([false, true]);
    expect([still.style.textMovement, moved.style.textMovement]).toEqual([TextMovement.MoveLineWithText, TextMovement.FreeTextPosition]);
    expect(moved.measurement).toBeCloseTo(6000, 3);
  });

  it("is filled with the drawing's background when it is masked", () => {
    const dimension = onlyDimension(model({ mask: true }), format);
    const text = words(dimension);
    if (!(text instanceof MText)) throw new Error("masked text should carry a background");
    expect([text.backgroundFillFlags, text.attachmentPoint]).toEqual([3, AttachmentPointType.TopCenter]);
    expect(text.plainText).toBe("20 FT {A}");
    // So does the style CAD draws it again with. A 2004 DWG has nowhere to say so.
    const newer = onlyDimension(model({ mask: true }), format, "AC1024");
    expect(newer.style.textBackgroundFillMode).toBe(DimensionTextBackgroundFillMode.DrawingBackgroundColor);
    expect(dimension.measurement).toBeCloseTo(6000, 3);
  });

  it("has its middle in the same place whether or not it is masked, on every kind of dimension", () => {
    for (const dim of [{ direction: "vertical" }, { kind: "radial" }, { kind: "diameter" }] as const) {
      const at = [false, true].map((mask) => onlyDimension(model({ ...dim, mask }, [{ x: 0, y: 0 }, { x: 0, y: 1500 }]), format).textMiddlePoint);
      expect(at[1]!.x).toBeCloseTo(at[0]!.x, 3);
      expect(at[1]!.y).toBeCloseTo(at[0]!.y, 3);
    }
  });

  it("stays with its own measurement in a masked string, which prints all its words first", () => {
    const string = cadDimensions(model({ chain: "continuous", mask: true, textMoves: [null, { off: 6 }] }, [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 6000, y: 0 }]), format);
    expect(string.map((d) => Math.round(d.measurement)).sort()).toEqual([2000, 4000]);
    for (const d of string) {
      expect(words(d)).toBeInstanceOf(MText);
      // Two extension lines, the dimension line and an end mark at each end, at least.
      expect([...(d.block?.entities ?? [])].length).toBeGreaterThanOrEqual(6);
    }
    expect(string.map((d) => d.isTextUserDefinedLocation).sort()).toEqual([false, true]);
  });

  it("measures the same when its extension lines start at the view's edge instead of a far point", () => {
    const dimension = onlyDimension(model({ offsetMm: -200 }, [{ x: 0, y: -9000 }, { x: 6000, y: 0 }]), format);
    if (!(dimension instanceof DimensionLinear)) throw new Error("expected a linear dimension");
    expect(dimension.measurement).toBeCloseTo(6000, 3);
    // The crop ends at -3000, and CAD leaves a gap of 1.5 mm on paper before the line.
    expect(dimension.firstPoint.y).toBeCloseTo(-3075, 1);
    expect(dimension.secondPoint.y).toBeCloseTo(0, 3);
  });
});

it("the view the CAD file is written from prints the same words", () => {
  const prints = buildViewScene(model({ mask: true }), "v").scene.primitives.filter((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text" && p.noteId === "d");
  expect(prints.map((p) => [p.text, p.anchor, p.mask])).toEqual([["20 FT {A}", "middle", true]]);
});

it.each(["dxf", "dwg"] as const)("a masked number linked back in from %s keeps its words and starts where it printed", (format) => {
  const m = model({ mask: true });
  const { bytes } = (format === "dxf" ? exportDxf : exportDwg)(m, { kind: "view", viewId: asElementId("v") }, { unit: "mm" }, STAMP);
  const { scene, frame } = buildViewScene(m, "v");
  const number = scene.primitives.find((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text" && p.noteId === "d")!;
  const linked = (parseCadFile(bytes, { fileName: `plan.${format}` }).vectors.texts ?? []).filter((t) => t.text === "20 FT {A}");
  expect(linked).toHaveLength(1);
  expect(linked[0]!.x).toBeCloseTo(frame.modelCenter.x + (number.at.x - textWidth("regular", number.text, number.size / CAP_PER_EM) / 2 - frame.center.x) * frame.scale, 1);
  expect(linked[0]!.y).toBeCloseTo(frame.modelCenter.y - (number.at.y - frame.center.y) * frame.scale, 1);
});

it.each([
  ["\\pxqc;GRID PLAN", "GRID PLAN"],
  ["{\\fArial|b0|i0;\\pi0,l0;GRID\\PPLAN}", "GRID PLAN"],
  ["\\H0.7x;\\LGRID PLAN\\l; NTS", "GRID PLAN; NTS"],
])("a linked file's MTEXT %s reads as its words alone", (value, words) => {
  const doc = new CadDocument(ACadVersion.AC1032);
  const label = new MText(value);
  label.insertPoint = new XYZ(10, 20, 0);
  label.height = 3;
  doc.entities!.add(label);
  const chunks: string[] = [];
  DxfWriter.writeToStream({ write: (chunk: string) => chunks.push(chunk) }, doc);
  expect(parseCadFile(new TextEncoder().encode(chunks.join("")), { format: "dxf" }).vectors.texts?.map((t) => t.text)).toEqual([words]);
});
