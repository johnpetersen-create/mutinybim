/** @jest-environment node */
import { strict as assert } from "node:assert";
import { DISCIPLINE_POINT } from "../src/disciplines/types";
import { contribute, definePack, PackSet, withPackSet } from "../src/packs";
import { layoutNote } from "../src/annotation/text-layout";
import { layoutDraft, leaderStart, textBlockMaskRect, textExtent } from "../src/annotation/text-note";
import { withDrawingCapitals } from "../src/annotation/drawing-caps";
import { noteContentProblem, type NoteParagraph } from "../src/annotation/rich-text";

const heading: NoteParagraph = { runs: [{ text: "ELECTRICAL GENERAL NOTES", bold: true, underline: true }], align: "center" };
const body = "Coordinate all equipment clearances and locations with the owner before installation.";
const rows: NoteParagraph[] = [
  heading,
  ...["A.", "AA.", "12.", "•"].map(marker => ({ runs: [{ text: marker + " " + body }] })),
  { runs: [{ text: "B", bold: true, underline: true }, { text: ". " }, { text: body, italic: true }] },
  { runs: [{ text: body }], list: { kind: "numbered", level: 0, start: 100 } },
  { runs: [{ text: body }], list: { kind: "bullet", level: 0 } },
];

test("the heading stays unchanged and every marked paragraph uses the same text column after reflow", () => {
  const original = JSON.stringify(rows);
  let column: number | undefined;
  for (const width of [32, 67, 125]) {
    const opts = { width, height: null, size: 2.38, lineSpacing: 1.2 };
    const layout = layoutNote(rows, opts);
    assert.equal(layout.overflow, false);
    assert.deepEqual(layout.lines.filter(l => !l.paragraph), layoutNote([heading], opts).lines);
    let bottom = 0;
    for (const line of layout.lines) {
      assert(line.top >= bottom - 1e-6);
      bottom = line.top + line.height;
      assert(line.right <= width + 1e-6);
      if (!line.paragraph) continue;
      column ??= line.left;
      assert(column > 0);
      assert.equal(line.pieces.find(p => !p.marker)?.x, column);
      for (const p of line.pieces.filter(p => p.marker)) assert(p.x + p.width < column);
    }
    for (let i = 1; i < rows.length; i++) {
      const lines = layout.lines.filter(l => l.paragraph === i);
      assert(lines.length > 1);
      assert.equal(lines[0]?.pieces[0]?.x, 0);
      assert(lines.slice(1).every(l => l.pieces.every(p => !p.marker)));
      assert.equal(lines.flatMap(l => l.pieces).filter(p => !p.marker).map(p => p.text).join(""), body);
    }
    const split = layout.lines.find(l => l.paragraph === 5);
    assert.equal(split?.pieces[0]?.face, "bold");
    assert.equal(split?.underlines[0]?.x0, 0);
    assert.equal(split?.pieces.find(p => !p.marker)?.face, "italic");
  }
  assert.equal(JSON.stringify(rows), original);
});

test("drafts include the marker in their bounds and report impossible boxes", () => {
  const draft = (text: string, width: number, height: number | null = null) =>
    layoutDraft([heading, { runs: [{ text }] }], { box: { width, height, rotation: 0 }, lineSpacing: 1 }, 2.38);
  const layout = draft("A. " + body, 45);
  const block = { itemId: "a", origin: { x: 0, y: 0 }, rotation: 0, layout: { ...layout, lines: layout.lines.filter(l => l.paragraph === 1) } };
  assert.equal(textExtent(block).left, 0);
  assert((textBlockMaskRect(block)?.x ?? 0) < 0);
  assert.equal(draft("AA. " + body + body, 45).lines.find(l => l.paragraph === 1)?.left, block.layout.lines[0]?.left);
  assert(draft("A. " + body, 45, 8).overflow);
  assert(draft("A. " + body, 5).overflow);
  for (const text of ["1.25 mm", "A.C. SUPPLY", "OUTAGES. COORDINATE"]) {
    assert.equal(draft(text, 45).lines.find(l => l.paragraph === 1)?.left, 0);
  }
  assert.equal(layoutNote([{ runs: [{ text: "A. Other diagram" }] }], { width: 45, height: null }).lines[0]?.left, 0);
});

test("only marked rows within the section move, including prose that ends in general notes", () => {
  const texts = ["A. Before", "Electrical General Notes:", "B. First", "", "C. Refer to general notes", "LEGEND", "D. After", "Refer to general notes", "E. After"];
  const result = layoutDraft(texts.map(text => ({ runs: [{ text }] })), { box: { width: 120, height: null, rotation: 0 }, lineSpacing: 1 }, 2.38);
  assert.deepEqual(result.lines.filter(l => l.left > 0).map(l => l.paragraph), [2, 4]);
  const name = layoutDraft([{ runs: [{ text: "A. Smith, Project Manager" }] }], { box: { width: 40, height: null, rotation: 0 }, lineSpacing: 1 }, 2.38);
  assert(name.lines.every(l => l.left === 0));
});

test("wide parent numbers carry their indent through native sublists", () => {
  const layout = layoutNote([heading,
    { runs: [{ text: "Parent" }], list: { kind: "numbered", level: 0, start: 9999 } },
    { runs: [{ text: "Child" }], list: { kind: "bullet", level: 1 } },
  ], { width: 90, height: null, size: 2.38 });
  const parent = layout.lines.find(l => l.paragraph === 1);
  const child = layout.lines.find(l => l.paragraph === 2);
  assert(parent && child && child.left > parent.left);
  assert.equal(child.pieces[0]?.x, parent.left);
});

test("ordinary list bounds stay unchanged and a second section cannot reflow the first", () => {
  const opts = { width: 35, height: null, size: 2.38 };
  for (const kind of ["bullet", "numbered"] as const) {
    const layout = layoutNote([{ runs: [{ text: body }], list: { kind, level: 0 } }], { ...opts, width: 65 });
    const block = { itemId: "a", origin: { x: 0, y: 0 }, rotation: 0, layout };
    const left = layout.lines[0]?.left;
    const right = Math.max(...layout.lines.map(line => line.right));
    assert(left && left > 0);
    assert.equal(textExtent(block).left, left);
    const mask = textBlockMaskRect(block);
    assert(mask);
    assert.equal(mask.x, left - 0.8);
    assert(Math.abs(mask.x + mask.width - (right + 0.8)) < 1e-6);
    assert.equal(leaderStart(block, { x: -50, y: 0 }, true).x, left - 1);
    assert.equal(leaderStart(block, { x: 100, y: 0 }, true).x, right + 1);
  }
  const first = rows.slice(0, 2);
  const all: NoteParagraph[] = [...first, { runs: [{ text: "MECHANICAL GENERAL NOTES" }] },
    { runs: [{ text: "100000. " + body }] }];
  const alone = layoutNote(first, opts);
  const together = layoutNote(all, opts);
  assert.deepEqual(together.lines.filter(l => l.paragraph < 2), alone.lines);
  const fixed = layoutNote(all, { ...opts, height: alone.contentHeight });
  assert(fixed.overflow);
  assert.deepEqual(fixed.lines, alone.lines);
});

test("drawing subjects come from the active discipline registry, with no cross-model leakage", () => {
  const pack = definePack({ id: "vt", name: "Test lifts", version: "1.0.0", kernel: "^1.5.0" }, [
    contribute(DISCIPLINE_POINT, [{
      id: "vt.lifts", label: "Vertical transportation", display: { colour: "#123456" },
      drawingSubjects: ["Elevator shafts"], group: { id: "transport", label: "Transport" },
    }]),
  ]);
  const indent = (label: string) => layoutNote([
    { runs: [{ text: label + " General Notes:" }] }, { runs: [{ text: "1. Example" }] },
  ], { width: 100, height: null, size: 2.38 }).lines[1]?.left ?? 0;
  assert.equal(indent("Elevator shafts"), 0);
  withPackSet(PackSet.create([pack]), () => {
    for (const subject of ["Vertical transportation", "ELEVATOR   SHAFTS", "Transport", "Structural", "Site"]) {
      assert(indent(subject) > 0, subject);
    }
    assert.equal(indent("REFER TO"), 0);
  });
  assert.equal(indent("Elevator shafts"), 0);
});

test("tabbed notes survive authoring and reflow invalidates only width-independent glyph metrics", () => {
  const runs = [{ text: "17.\tCoordinate equipment", bold: false }];
  const paragraphs = [heading, { runs }];
  const render = (width: number, size: number) => {
    const options = { width, height: null, size };
    const live = layoutNote(paragraphs, options);
    assert.deepEqual(live, layoutNote(structuredClone(paragraphs), options));
    assert.equal(live.lines.find(l => l.paragraph === 1)?.pieces.at(-1)?.text.includes("\t"), false);
    return live;
  };
  assert.equal(noteContentProblem(paragraphs), null);
  assert(noteContentProblem([{ runs: [{ text: "A. 😀" }] }]));
  render(65, 2.38);
  render(34, 2.38);
  runs[0]!.bold = true;
  render(34, 2.38);
  runs[0]!.text = "B.\tSmaller";
  render(34, 3);
  withDrawingCapitals(false, () => render(34, 3));
  assert.equal(runs[0]?.text, "B.\tSmaller");
});
