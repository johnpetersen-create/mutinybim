/**
 * @jest-environment node
 *
 * Wave 8 (#835.3): verifies the trade-neutral multi-column CSI specification /
 * general notes sheet primitive (`spec_sheet`), 2/3/4-column wrapping, CSI
 * section headings, column breaks & overflow metadata, and identical
 * deterministic `DrawingItem[]` output.
 */
import {
  DEFAULT_SETTINGS,
  asElementId,
  asRevision,
  executeCommand,
  type DrawingItem,
  type ModelState,
  type Sheet,
} from "../src";
import {
  blockTableInputSchema,
  blockTableProblem,
  blockTableScopeId,
  blockTableSpec,
  specSheetTableInputSchema,
  type SpecSheetTableSpec,
} from "../src/blocks/table-spec";
import {
  layoutSpecSheet,
  renderSpecSheetBlock,
  renderSpecSheetBlockPrimitives,
  renderSpecSheetItems,
} from "../src/drawing/spec-sheet";
import { buildSheetBaseScene } from "../src/drawing/views";

function sampleSections(count = 6) {
  return Array.from({ length: count }, (_, idx) => ({
    code: `0${idx + 1} 10 00`,
    heading: `Section ${idx + 1} General Execution Requirements`,
    paragraphs: [
      `Paragraph ${idx + 1}.A: Coordinate all field routing, hanger spacing, access clearances, and submittals prior to fabrication and installation on site.`,
      `Paragraph ${idx + 1}.B: Verify existing building dimensions, structural framing elevations, and equipment rough-in locations before ordering materials.`,
    ],
  }));
}

function makeSpec(overrides: Partial<SpecSheetTableSpec> = {}): SpecSheetTableSpec {
  return {
    kind: "spec_sheet",
    title: "General Project Specifications",
    columns: 3,
    columnGapMm: 6,
    widthMm: 420,
    sections: sampleSections(6),
    ...overrides,
  };
}

describe("multi-column spec_sheet primitive (#835.3)", () => {
  it("validates spec_sheet via Zod schema and normalizes through blockTableSpec", () => {
    const raw = makeSpec({ columns: 4 });
    expect(specSheetTableInputSchema.safeParse(raw).success).toBe(true);
    expect(blockTableInputSchema.safeParse(raw).success).toBe(true);

    const parsed = blockTableSpec(blockTableInputSchema.parse(raw));
    expect(parsed.kind).toBe("spec_sheet");
    expect(blockTableScopeId(parsed)).toBeNull();
    expect(blockTableProblem({ find: () => undefined }, parsed)).toBeNull();

    // Reject unsupported column counts and empty sections.
    expect(specSheetTableInputSchema.safeParse({ ...raw, columns: 1 }).success).toBe(false);
    expect(specSheetTableInputSchema.safeParse({ ...raw, columns: 5 }).success).toBe(false);
    expect(specSheetTableInputSchema.safeParse({ ...raw, sections: [] }).success).toBe(false);
  });

  it("wraps and balances sections cleanly across 2, 3, and 4 columns with CSI headings and column rules", () => {
    for (const columns of [2, 3, 4] as const) {
      const spec = makeSpec({ columns, widthMm: columns * 120 });
      const layout = layoutSpecSheet(spec);

      expect(layout.columns).toBe(columns);
      expect(layout.columnBoxes).toHaveLength(columns);
      expect(layout.columnRuleXs).toHaveLength(columns - 1);
      expect(layout.overflow.truncated).toBe(false);
      expect(layout.overflow.hiddenLineCount).toBe(0);

      // Every column receives laid-out lines in auto-balanced mode.
      const usedCols = new Set(layout.lines.map((l) => l.colIndex));
      expect(usedCols.size).toBe(columns);

      // CSI section codes appear in bold uppercase headings with underlines.
      const headings = layout.lines.filter((l) => l.kind === "heading");
      expect(headings.some((h) => h.text.includes("01 10 00") && h.bold)).toBe(true);
      expect(headings.some((h) => h.underlineY !== undefined)).toBe(true);

      // Column X positions are strictly increasing left-to-right.
      for (let c = 1; c < layout.columnBoxes.length; c++) {
        expect(layout.columnBoxes[c]!.xMm).toBeGreaterThan(layout.columnBoxes[c - 1]!.xMm);
      }
    }
  });

  it.each([
    ["A.\nB.", ["A.", "B."]],
    ["A.\r\n\r\nB.\r\n", ["A.", "", "B."]],
    ["A.\n", ["A."]],
    ["A.  B.\nC.", ["A.  B.", "C."]],
  ])("prints the short paragraph %j on the lines its author typed", (paragraph, expected) => {
    const layout = (paragraphs: string[]) => layoutSpecSheet(makeSpec({ maxHeightMm: 200, sections: [{ heading: "Notes", paragraphs }] }));
    const typed = layout([paragraph]);
    const lines = typed.lines.filter((l) => l.kind === "paragraph");
    expect(lines.map((l) => l.text)).toEqual(expected);
    // Each line takes a row of its own, and the block grows to hold it.
    const rowMm = typed.textSizeMm * 1.45;
    lines.forEach((l, i) => expect(l.baselineMm - lines[0]!.baselineMm).toBeCloseTo(i * rowMm, 6));
    expect(typed.heightMm - layout(["A."]).heightMm).toBeCloseTo((expected.length - 1) * rowMm, 1);
  });

  it("keeps a short heading on one row, so it can't split across columns", () => {
    const { lines } = layoutSpecSheet(makeSpec({ sections: [{ heading: "A.\nB.", paragraphs: ["C."] }] }));
    expect(lines.filter((l) => l.kind === "heading")).toHaveLength(1);
  });

  it.each([6, 40])("fits all four columns inside a narrow frame with a requested %i mm gap", (columnGapMm) => {
    const spec = makeSpec({ columns: 4, columnGapMm, widthMm: 80 });
    expect(specSheetTableInputSchema.safeParse(spec).success).toBe(true);
    const layout = layoutSpecSheet(spec);
    const clamped = layoutSpecSheet({ ...spec, widthMm: 400 }, { originXMm: 50, maxRightXMm: 130 });
    expect(clamped).toEqual(layout);
    expect(layout.columnGapMm).toBeGreaterThanOrEqual(2);
    expect(layout.columnGapMm).toBeLessThanOrEqual(columnGapMm);
    expect(layout.columnWidthMm).toBeGreaterThanOrEqual(12);
    const last = layout.columnBoxes[3]!;
    expect(last.xMm + last.widthMm + layout.padMm).toBeCloseTo(80, 6);
    expect(layout.overflow.truncated).toBe(false);
  });

  it("enforces maxHeightMm column breaks and reports deterministic overflow metadata", () => {
    const spec = makeSpec({
      columns: 2,
      widthMm: 220,
      maxHeightMm: 60,
      sections: sampleSections(8),
    });

    const layout = layoutSpecSheet(spec);
    expect(layout.heightMm).toBeLessThanOrEqual(60);
    expect(layout.overflow.truncated).toBe(true);
    expect(layout.overflow.hiddenLineCount).toBeGreaterThan(0);
    expect(layout.overflow.hiddenSectionIndices.length).toBeGreaterThan(0);
    expect(renderSpecSheetItems(spec).some((item) => item.text?.includes("TRUNCATED"))).toBe(true);

    // Every placed line stays within the hard column height bound.
    for (const line of layout.lines) {
      expect(line.baselineMm).toBeLessThanOrEqual(60);
    }
  });

  it("emits deterministic, identical DrawingItem[] output and matching sheet primitives", () => {
    const spec = makeSpec({ columns: 3, widthMm: 360 });
    const opts = {
      ownerId: asElementId("sheet-001"),
      idPrefix: "spec-notes",
      origin: { x: 20, y: 30 },
    };

    const first = renderSpecSheetItems(spec, opts);
    const second = renderSpecSheetItems(spec, opts);
    expect(first).toEqual(second);

    // Includes outer border lines, column rules, title, CSI headings, and wrapped paragraph texts.
    const lineItems = first.filter((it) => it.shape === "line");
    const textItems = first.filter((it) => it.shape === "text");
    expect(lineItems.some((it) => it.id === "spec-notes:col:rule:0")).toBe(true);
    expect(lineItems.some((it) => it.id === "spec-notes:col:rule:1")).toBe(true);
    expect(textItems.some((it) => it.id === "spec-notes:title" && it.text === "GENERAL PROJECT SPECIFICATIONS")).toBe(true);
    expect(textItems.some((it) => it.text?.includes("01 10 00"))).toBe(true);

    // Sheet block primitives and RenderedBlock snapshot derive from the exact same spec.
    const blockItem: DrawingItem = {
      id: asElementId("spec-notes"),
      version: 1,
      authoredRev: {},
      kind: "drawing_item",
      ownerId: asElementId("sheet-001"),
      shape: "field_block",
      points: [{ x: 20, y: 30 }],
      block: { template: "General specifications", table: spec },
    };
    const renderedPrims = renderSpecSheetBlockPrimitives(blockItem, spec);
    expect(renderedPrims.widthMm).toBeCloseTo(360, 2);
    expect(renderedPrims.primitives.some((p) => p.kind === "text" && p.text === "GENERAL PROJECT SPECIFICATIONS")).toBe(true);

    const snapshot = renderSpecSheetBlock(spec);
    expect(snapshot.unresolved).toEqual([]);
    expect(snapshot.text).toContain("GENERAL PROJECT SPECIFICATIONS");
    expect(snapshot.text).toContain("01 10 00");
  });

  it("forwards item.textSize as textSizeMm during sheet rendering and block primitive emission", () => {
    const spec = makeSpec({
      columns: 2,
      widthMm: 300,
      sections: [
        {
          code: "01 00 00",
          heading: "General Notes",
          paragraphs: ["Verify all field dimensions prior to fabrication."],
        },
      ],
    });
    const sheet: Sheet = {
      id: asElementId("sheet-spec-size"),
      version: 1,
      authoredRev: {},
      kind: "sheet",
      number: "G-001",
      title: "General Notes",
      viewIds: [],
    };
    const blockItem: DrawingItem = {
      id: asElementId("spec-custom-size"),
      version: 1,
      authoredRev: {},
      kind: "drawing_item",
      ownerId: sheet.id,
      shape: "field_block",
      points: [{ x: 25, y: 25 }],
      textSize: 3.4,
      block: { template: "General specifications", table: spec },
    };

    const direct = renderSpecSheetBlockPrimitives(blockItem, spec, { textSizeMm: 3.4 });
    expect(direct.layout.textSizeMm).toBeCloseTo(3.4, 6);
    const bodyTextDirect = direct.primitives.find(
      (p) => p.kind === "text" && p.text.includes("Verify all field dimensions"),
    );
    expect(bodyTextDirect?.kind === "text" ? bodyTextDirect.size : null).toBeCloseTo(3.4, 6);

    let model: ModelState = {
      modelId: "wave8-spec-size",
      revision: asRevision(0),
      elements: {},
      connections: [],
      settings: { ...DEFAULT_SETTINGS },
    };
    const r1 = executeCommand(model, {
      type: "create_sheet",
      sheetId: "sheet-spec-size",
      number: "G-001",
      name: "General Notes",
    });
    if (!r1.ok) throw new Error(r1.error.message);
    model = r1.model;
    const r2 = executeCommand(model, {
      type: "add_field_block",
      itemId: "spec-custom-size",
      sheetId: "sheet-spec-size",
      at: { x: 25, y: 25 },
      textSize: 3.4,
      block: { template: "General specifications", table: spec },
    });
    if (!r2.ok) throw new Error(r2.error.message);
    model = r2.model;
    const scene = buildSheetBaseScene(model, asElementId("sheet-spec-size"), { projectName: "Spec Size Test" });
    const bodyTextScene = scene.primitives.find(
      (p) => p.kind === "text" && p.text.includes("Verify all field dimensions"),
    );
    expect(bodyTextScene).toBeDefined();
    expect(bodyTextScene?.kind === "text" ? bodyTextScene.size : null).toBeCloseTo(3.4, 6);

    const snapshot = renderSpecSheetBlock(spec);
    const issued = (text: string) => buildSheetBaseScene(model, sheet.id, {
      projectName: "Spec Size Test",
      frozenBlocks: { [blockItem.id]: { ...snapshot, text } },
    });
    const unchanged = issued(snapshot.text);
    expect(unchanged.primitives).toEqual(scene.primitives);
    expect(unchanged.itemBounds).toEqual(scene.itemBounds);
    const previous = issued("Earlier issued wording");
    expect(previous.primitives).not.toContainEqual(bodyTextScene);
    const frozen = previous.textBlocks?.find((b) => b.itemId === blockItem.id);
    expect(frozen?.layout.lines.map((l) => l.pieces.map((p) => p.text).join(""))).toContain("Earlier issued wording");
  });

  it("latches hard-limit overflow in the final column so zero orphaned paragraph lines appear after a skipped heading", () => {
    // Column budget (~14.1 mm) fits one section (heading + 1 short line = ~8.07 mm) per column,
    // leaving ~6.01 mm at the bottom of column 2: too small for Section 3's heading+keepWithNext (~11.04 mm),
    // yet tall enough for a bare paragraph line (~3.19 mm) if overflow were not latched.
    const spec = makeSpec({
      columns: 2,
      widthMm: 300,
      maxHeightMm: 29.5,
      sections: [
        { code: "01 00 00", heading: "Alpha", paragraphs: ["First section note."] },
        { code: "02 00 00", heading: "Beta", paragraphs: ["Second section note."] },
        { code: "03 00 00", heading: "Gamma", paragraphs: ["Orphaned paragraph must not render."] },
        { code: "04 00 00", heading: "Delta", paragraphs: ["Fourth section note."] },
      ],
    });

    const layout = layoutSpecSheet(spec);
    expect(layout.overflow.truncated).toBe(true);
    expect(layout.overflow.hiddenSectionIndices).toEqual([2, 3]);
    expect(layout.overflow.hiddenLineCount).toBe(4);

    // Sections 0 and 1 placed cleanly; sections 2 and 3 have zero placed lines (no orphaned paragraphs).
    const placedHeadings = new Set(layout.lines.filter((l) => l.kind === "heading").map((l) => l.sectionIndex));
    expect([...placedHeadings]).toEqual([0, 1]);
    for (const line of layout.lines) {
      expect(line.sectionIndex).toBeLessThan(2);
      if (line.kind === "paragraph") {
        expect(placedHeadings.has(line.sectionIndex)).toBe(true);
      }
    }
    expect(layout.lines.some((l) => l.text.includes("Orphaned paragraph"))).toBe(false);
  });
});
