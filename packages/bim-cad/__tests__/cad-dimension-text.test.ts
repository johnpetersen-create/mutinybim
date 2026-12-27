/** @jest-environment node */
/** A dimension's text lands in CAD where it prints: centred on its anchor, moved by hand, and hiding what is behind it when it is masked. */
import { asElementId, asRevision, buildViewScene, DEFAULT_SETTINGS, executeCommand, paperTextWidth, withUpgradePolicy, type Command, type ModelState, type Primitive } from "@permitzip/bim-kernel";
import { ACadVersion, CadDocument, DwgReader, DxfReader, DxfWriter, MText, TextEntity, XYZ } from "@node-projects/acad-ts";
import { exportDwg, exportDxf, parseCadFile } from "../src";

const STAMP = "2026-12-24T12:00:00.000Z";

function model(dim: Partial<Extract<Command, { type: "add_drawing_item" }>["dim"]>): ModelState {
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_view", viewId: "v", name: "Plan", viewType: "floor_plan", crop: { min: { x: -1000, y: -3000 }, max: { x: 7000, y: 3000 } }, props: { level: "Level 1", scale: 50 } },
    { type: "add_drawing_item", itemId: "d", ownerId: "v", shape: "dimension", points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }], dim: { kind: "linear", direction: "horizontal", offsetMm: -8, textOverride: "20 FT {A}", ...dim } },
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

/** The dimension's text as another CAD program would read it. */
function cadText(m: ModelState, format: "dxf" | "dwg"): TextEntity | MText {
  const scope = { kind: "view", viewId: asElementId("v") } as const;
  const { bytes } = format === "dxf" ? exportDxf(m, scope, { unit: "mm" }, STAMP) : exportDwg(m, scope, { unit: "mm" }, STAMP);
  const doc = format === "dxf" ? DxfReader.readFromStream(bytes) : DwgReader.readFromStream(new Uint8Array(bytes).buffer);
  for (const e of doc.entities ?? []) if ((e instanceof TextEntity || e instanceof MText) && e.value.includes("20 FT")) return e;
  throw new Error("no dimension text in the file");
}

describe.each(["dxf", "dwg"] as const)("dimension text in %s", (format) => {
  it("is centred on the point it prints centred on, and moves with it", () => {
    const [still, moved] = [model({}), model({ textMoves: [{ along: 20 }] })].map((m) => {
      const text = cadText(m, format);
      if (!(text instanceof TextEntity)) throw new Error("plain text should stay plain CAD text");
      expect(text.horizontalAlignment).toBe(1);
      return text.alignmentPoint;
    });
    // 20 mm on paper at 1:50.
    expect(moved!.x - still!.x).toBeCloseTo(1000, 3);
    expect(moved!.y - still!.y).toBeCloseTo(0, 3);
  });

  it("is filled with the drawing's background when it is masked", () => {
    const text = cadText(model({ mask: true }), format);
    if (!(text instanceof MText)) throw new Error("masked text should carry a background");
    expect([text.backgroundFillFlags, text.attachmentPoint]).toEqual([2, 8]);
    expect(text.plainText).toBe("20 FT {A}");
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
  expect(linked[0]!.x).toBeCloseTo(frame.modelCenter.x + (number.at.x - paperTextWidth(number.text, number.size) / 2 - frame.center.x) * frame.scale, 1);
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
