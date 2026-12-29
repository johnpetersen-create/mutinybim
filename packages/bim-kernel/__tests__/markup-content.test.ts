/** @jest-environment node */
import {
  buildSheetSceneFor, DEFAULT_SETTINGS, executeCommand, layoutMarkupLabels, sheetProof, withUpgradePolicy,
  type Command, type DrawingItem, type ModelState, type Primitive, type Revision, type SheetScene,
} from "../src";

const paper = { x: 914.4, y: 609.6 };
const points = [{ x: 440, y: 246 }, { x: 424, y: 246 }, { x: 400, y: 262 }];
const note = "Check the existing capacity and confirm each connected load with the field team before claiming spare capacity. Record the source.";
const ink = { tool: "marker", status: "open", markupKind: "callout", note } as const;
const mark = { id: "review", shape: "markup", kind: "drawing_item", markup: ink, points } as unknown as DrawingItem;
function sheet(primitives: Primitive[]): SheetScene {
  return { paper, primitives, revision: 1, tags: [], dimensions: [], details: [], schedule: [] };
}
const table = Array.from({ length: 30 }, (_, row) => ({
  kind: "text", at: { x: 305, y: 170 + row * 6 }, anchor: "start", text: "1234567890 ".repeat(16), size: 4,
} as const));

it("moves a label clear of populated rows without moving the shelf or tip", () => {
  const base = sheet([...table]);
  const [label] = layoutMarkupLabels([mark], paper, { base });
  expect(label!.at.y + label!.height < 166 || label!.at.y > 344 || label!.at.x > 640 || label!.at.x + label!.width < 305).toBe(true);
  expect(label!.lines.join(" ")).toBe(note);
  expect(mark.points.at(-1)).toEqual({ x: 400, y: 262 });
});

it("connects each grouped callout and a distant freehand note to the final mask", () => {
  const base = sheet([...table]);
  const other = { ...mark, id: "other" as DrawingItem["id"], points: points.map(p => ({ x: p.x + 3, y: p.y + 3 })) } as DrawingItem;
  const [shared] = layoutMarkupLabels([mark, other], paper, { base });
  expect(shared!.leaders?.map(l => l.markupId)).toEqual(["review", "other"]);
  for (const l of shared!.leaders!) {
    expect(l.to.y < 166 || l.to.y > 344).toBe(true);
    expect(l.to.y).toBeCloseTo(shared!.at.y > l.from.y ? shared!.at.y : shared!.at.y + shared!.height);
  }
  const free = { ...mark, markup: { ...ink, markupKind: "stroke" } } as unknown as DrawingItem;
  const [moved] = layoutMarkupLabels([free], paper, { base });
  expect(moved!.leaders).toMatchObject([{ markupId: "review", from: points[0] }]);
  const [extension] = moved!.leaders!;
  expect(extension!.to.y).toBeCloseTo(moved!.at.y > extension!.from.y ? moved!.at.y : moved!.at.y + moved!.height);
});

it("keeps a sheet label clear of the last digits in a fixed-pitch text style", () => {
  const [original] = layoutMarkupLabels([mark], paper);
  // The proportional estimate ends before 442 mm. Courier prints through 455.51 mm,
  // so the nominally clear mask at 442 mm used to hide the end of the value.
  const value = { kind: "text", anchor: "start", text: "1 1/2 1 1/4 1 1/8 1", at: { x: 392, y: 241.1 }, size: 4 } as const;
  expect(layoutMarkupLabels([mark], paper, { base: sheet([value]) })[0]!.at).toEqual(original!.at);
  for (const fontFamily of ["Courier New", "ui-monospace"]) {
    const [label] = layoutMarkupLabels([mark], paper, { base: sheet([{ ...value, fontFamily }]) });
    expect(label!.at.y + label!.height < 237.1 || label!.at.y > 241.1 || label!.at.x > 455.51 ||
      label!.at.x + label!.width < value.at.x).toBe(true);
  }
});

it("honours rotated title text, excludes clipped text and reuses the clear shelf", () => {
  const [original] = layoutMarkupLabels([mark], paper);
  const title = { kind: "text", anchor: "start", text: "REVISION", at: { x: 463, y: 250 }, size: 4, rotate: -90 } as const;
  expect(layoutMarkupLabels([mark], paper, { base: sheet([title]) })[0]!.at).not.toEqual(original!.at);
  const clipped = { ...sheet([{ ...title, clipId: "viewport" }]), clipRegions: { viewport: { min: { x: 0, y: 0 }, max: { x: 100, y: 80 } } } };
  expect(layoutMarkupLabels([mark], paper, { base: clipped })).toEqual([original]);
  expect(layoutMarkupLabels([mark], paper, { base: sheet([]) })).toEqual([original]);
});

it("keeps a comment connected in a clear corner when both axes cross printed text", () => {
  const pin: DrawingItem = {
    ...mark, points: [{ x: 450, y: 300 }],
    markup: { ...ink, color: "#d42f48", widthMm: 2.4, markupKind: "comment", note: "Confirm airflow." },
  };
  const base = sheet([
    { kind: "text", at: { x: 450, y: 0 }, size: 4, text: "W".repeat(160), anchor: "start", rotate: 90 },
    { kind: "text", at: { x: 0, y: 301 }, size: 4, text: "W".repeat(240), anchor: "start" },
  ]);
  const [label] = layoutMarkupLabels([pin], paper, { base });
  expect(label!.coversText).toBeUndefined();
  expect(label!.at.x > 454 || label!.at.x + label!.width < 450).toBe(true);
  expect(label!.at.y > 301 || label!.at.y + label!.height < 297).toBe(true);
  expect(label!.leaders).toMatchObject([{ markupId: "review", from: pin.points[0] }]);
});

it("identifies the affected strokes when the paper has no free position", () => {
  const full = sheet(Array.from({ length: 105 }, (_, i) => ({
    kind: "text", at: { x: 0, y: 5 + i * 6 }, text: "W".repeat(300), size: 5, anchor: "start",
  })));
  expect(layoutMarkupLabels([mark], paper, { base: full })).toMatchObject([{ coversText: true, markupIds: ["review"] }]);
});

it("shares the same rich note protection with check sets and leaves clean sheets unmarked", () => {
  let m: ModelState = { modelId: "check", revision: 0 as Revision, connections: [], elements: {}, settings: DEFAULT_SETTINGS };
  function add(command: Command) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, command, { actorId: "test", at: "2026-12-16T00:00:00Z" }));
    if (!r.ok) throw new Error(r.error.message);
    m = r.model;
  }
  add({ type: "create_sheet", sheetId: "s", number: "A-1", name: "Notes" });
  add({ type: "create_text_note", ownerId: "s", itemId: "t", at: { x: 442, y: 231 }, width: 140, paragraphs: [{ runs: [{ text: "Check room numbers before printing" }] }] });
  add({ type: "add_sheet_markup", itemId: "review", sheetId: "s", points, markup: ink });
  const base = buildSheetSceneFor(m, "s", { projectName: "Test" });
  const check = buildSheetSceneFor(m, "s", { projectName: "Test", includeMarkups: true });
  const labels = (s: SheetScene) => s.primitives.flatMap(p => "markupLabel" in p && p.markupLabel ? [p.markupLabel] : []);
  expect(labels(base)).toEqual([]);
  const [placed] = labels(check);
  expect(placed!.at).not.toEqual(layoutMarkupLabels([mark], paper)[0]!.at);
  expect(placed).toEqual(layoutMarkupLabels([m.elements.review as DrawingItem], paper, { base })[0]);
  expect(sheetProof(m, "s").findings.filter(f => f.ids.includes("review"))).toEqual([]);
});
