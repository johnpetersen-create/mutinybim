/**
 * @jest-environment node
 *
 * Wave 7 (#1063): Graphic-level TitleBlockDefinition primitives in bim-kernel.
 * Verifies schema v1 backwards compatibility, bottom-edge horizontal strip
 * geometry, composable "graphic" slot rendering (rects, lines, polygons,
 * dynamic field-bound & interpolated text), monochrome plot safety, and the
 * shared preview scene helper.
 */
import {
  DEFAULT_SETTINGS,
  DEFAULT_SITE, TITLE_BLOCK_BINDINGS_FEATURE, siteFieldValue, projectFieldsEdit, titleBlockProjectFields,
  asElementId,
  asRevision,
  buildSheetSceneFor,
  buildTitleBlockPreviewScene,
  commandSchema,
  drawTitleBlock,
  drawingSetupOf,
  TITLE_BLOCK_BORDERS_FEATURE,
  executeCommand,
  withUpgradePolicy,
  withoutUpgrades,
  sceneToSvg,
  sheetDrawingArea,
  titleBlockDefinitionSchema,
  titleBlockDrawingArea,
  titleBlockFieldMap,
  titleBlockOrientationOf,
  titleBlockStripFrame,
  type ModelState,
  type Primitive,
  type Sheet,
  type TitleBlockDefinition,
  type TitleBlockRow,
} from "../src";
import { Log } from "./a13a-fixtures";

const IN = 25.4;
const font = (weight: number) => ({
  family: "Liberation Sans",
  weight,
  file: `/mutinybim/fonts/LiberationSans-${weight >= 600 ? "Bold" : "Regular"}.ttf`,
  capHeight: 0.716,
});

function emptyModel(): ModelState {
  return {
    modelId: "wave7-tb-1063",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const r = executeCommand(model, commandSchema.parse(command));
  if (!r.ok) throw new Error("error" in r ? r.error.message : "command failed");
  return { ...r.model, revision: asRevision(model.revision + 1) };
}

function sheetOf(model: ModelState, id = "s1"): Sheet {
  const el = model.elements[id];
  if (el?.kind !== "sheet") throw new Error(`Missing sheet ${id}`);
  return el;
}

describe("wave7-title-block-graphic-1063", () => {
  it.each(["right", "bottom"] as const)("omits zero-width strokes on a %s title strip without losing fills or explicit lines", (orientation) => {
    const def = titleBlockDefinitionSchema.parse({
      schema: 1, paperName: "A4", paperMm: { x: 297, y: 210 },
      marginsMm: { top: 10, right: 10, bottom: 10, left: 10 },
      orientation, ...(orientation === "bottom" ? { stripHeightMm: 50 } : { stripWidthMm: 60 }),
      colors: { ink: "#111111", label: "#444444", accent: "#0055AA" },
      fonts: { display: font(500), displayBold: font(700), body: font(400) },
      lines: { borderMm: 0, dividerMm: 0, ruleMm: 0 },
      slots: [
        { kind: "graphic", widthMm: 40, heightMm: 40,
          rects: [{ x: 1, y: 1, width: 10, height: 10, stroke: "#111111", fill: "#CCCCCC" }],
          polygons: [{ points: [{ x: 1, y: 1 }, { x: 9, y: 1 }, { x: 1, y: 9 }] }],
          lines: [{ x1: 1, x2: 10, y1: 12, y2: 12 }, { x1: 1, x2: 10, y1: 15, y2: 15, weightMm: 0.3, dashed: true }],
        },
        { kind: "graphic", texts: [{ field: "sheet_number", x: 2, y: 8, capMm: 3 }] },
      ],
    });
    const expected = [
      expect.objectContaining({ kind: "fill" }),
      expect.objectContaining({ kind: "line", widthMm: 0.3, dash: [2, 1.5] }),
      expect.objectContaining({ kind: "text", text: "G-101" }),
    ];
    expect(buildTitleBlockPreviewScene(def).primitives).toEqual(expected);
    expect(buildTitleBlockPreviewScene({ ...def, borderStyles: { left: "dashed", strip: "dashed" } }).primitives).toEqual(expected);
    const framed = buildTitleBlockPreviewScene({ ...def, lines: { ...def.lines, borderMm: 0.5, dividerMm: 0.2 } });
    expect(framed.primitives.flatMap(p => p.kind === "line" || p.kind === "rect" ? [p.widthMm] : [])).toEqual([0.5, 0.5, 0.3, 0.2]);
  });

  it("omits negative and NaN stroke widths across title block lines, graphic slot weights, and SVG output", () => {
    const base = titleBlockDefinitionSchema.parse({
      schema: 1, paperName: "A4", paperMm: { x: 297, y: 210 },
      marginsMm: { top: 10, right: 10, bottom: 10, left: 10 },
      orientation: "right", stripWidthMm: 60,
      colors: { ink: "#111111", label: "#444444", accent: "#0055AA" },
      fonts: { display: font(500), displayBold: font(700), body: font(400) },
      lines: { borderMm: 0.5, dividerMm: 0.3, ruleMm: 0.2 },
      slots: [
        {
          kind: "graphic", heightMm: 60,
          rects: [
            { x: 1, y: 1, width: 10, height: 10, fill: "#CCCCCC", stroke: "#111111", weightMm: 0.25 },
            { x: 14, y: 1, width: 10, height: 10, fill: "#DDDDDD", stroke: "#111111", weightMm: 0.25 },
          ],
          polygons: [
            { points: [{ x: 1, y: 14 }, { x: 9, y: 14 }, { x: 1, y: 22 }], fill: "#EEEEEE", stroke: "#111111", weightMm: 0.25 },
          ],
          lines: [
            { x1: 1, x2: 10, y1: 26, y2: 26, weightMm: 0.25 },
            { x1: 1, x2: 10, y1: 30, y2: 30, weightMm: 0.3 },
          ],
        },
        { kind: "graphic", texts: [{ field: "sheet_number", x: 2, y: 8, capMm: 3 }] },
      ],
    });
    // Non-positive and NaN widths on lines (borderMm, dividerMm, ruleMm, accentRuleMm) and graphic slot weightMm.
    const invalidDef: TitleBlockDefinition = {
      ...base,
      lines: { borderMm: -0.5, dividerMm: Number.NaN, ruleMm: -0.1, accentRuleMm: Number.NaN },
      slots: [
        {
          kind: "graphic", heightMm: 60,
          rects: [
            { x: 1, y: 1, width: 10, height: 10, fill: "#CCCCCC", stroke: "#111111", weightMm: -0.2 },
            { x: 14, y: 1, width: 10, height: 10, fill: "#DDDDDD", stroke: "#111111", weightMm: Number.NaN },
          ],
          polygons: [
            { points: [{ x: 1, y: 14 }, { x: 9, y: 14 }, { x: 1, y: 22 }], fill: "#EEEEEE", stroke: "#111111", weightMm: -0.4 },
          ],
          lines: [
            { x1: 1, x2: 10, y1: 26, y2: 26, weightMm: Number.NaN },
            { x1: 1, x2: 10, y1: 30, y2: 30, weightMm: 0.3 },
          ],
        },
        { kind: "graphic", texts: [{ field: "sheet_number", x: 2, y: 8, capMm: 3 }] },
      ],
    };
    const preview = buildTitleBlockPreviewScene(invalidDef);
    expect(preview.primitives).toEqual([
      expect.objectContaining({ kind: "fill", color: "#CCCCCC" }),
      expect.objectContaining({ kind: "fill", color: "#DDDDDD" }),
      expect.objectContaining({ kind: "fill", color: "#EEEEEE" }),
      expect.objectContaining({ kind: "line", widthMm: 0.3 }),
      expect.objectContaining({ kind: "text", text: "G-101" }),
    ]);

    // Graphic slot zero/negative/NaN weightMm is also omitted even when borderMm/dividerMm/ruleMm are all positive.
    const positiveFrameWithBadGraphic: TitleBlockDefinition = {
      ...base,
      slots: invalidDef.slots,
    };
    const positivePreview = buildTitleBlockPreviewScene(positiveFrameWithBadGraphic);
    expect(positivePreview.primitives.flatMap((p) => (p.kind === "line" || p.kind === "rect" ? [p.widthMm] : []))).toEqual([0.5, 0.5, 0.3, 0.3]);

    // Direct sceneToSvg check for zero, negative, and NaN stroke widths across line/rect/circle/stroke primitives.
    const svg = sceneToSvg({
      paper: { x: 100, y: 100 },
      revision: 1,
      primitives: [
        { kind: "line", a: { x: 5, y: 5 }, b: { x: 40, y: 5 }, pen: "thin", widthMm: 0 },
        { kind: "line", a: { x: 5, y: 10 }, b: { x: 40, y: 10 }, pen: "thin", widthMm: -1 },
        { kind: "line", a: { x: 5, y: 15 }, b: { x: 40, y: 15 }, pen: "thin", widthMm: Number.NaN },
        { kind: "rect", at: { x: 5, y: 20 }, size: { x: 20, y: 10 }, pen: "medium", widthMm: -0.5 },
        { kind: "circle", at: { x: 50, y: 50 }, r: 10, pen: "heavy", widthMm: Number.NaN },
        { kind: "stroke", points: [{ x: 5, y: 70 }, { x: 30, y: 70 }], widthMm: -0.3 },
        { kind: "stroke", points: [{ x: 5, y: 75 }], widthMm: Number.NaN },
        { kind: "fill", points: [{ x: 10, y: 80 }, { x: 30, y: 80 }, { x: 30, y: 90 }, { x: 10, y: 90 }], grey: 0.5 },
      ],
      tags: [],
      dimensions: [],
      details: [],
      schedule: [],
    });
    expect(svg).not.toContain("<line ");
    expect(svg).not.toContain("<circle ");
    expect(svg).not.toContain("<path ");
    expect(svg).not.toContain("NaN");
    expect(svg).not.toContain('stroke-width="0"');
    expect(svg).not.toContain('stroke-width="-');
    // Only the white paper backdrop rect and the preserved fill polygon are emitted.
    expect(svg.match(/<rect /g)).toHaveLength(1);
    expect(svg.match(/<polygon /g)).toHaveLength(1);
  });

  it("preserves 100% schema v1 backwards compatibility for right-edge rows and existing slot kinds", () => {
    const legacyV1: TitleBlockDefinition = titleBlockDefinitionSchema.parse({
      schema: 1,
      paperName: "ARCH D",
      paperMm: { x: 36 * IN, y: 24 * IN },
      marginsMm: { top: 0.5 * IN, right: 0.5 * IN, bottom: 0.5 * IN, left: 1.5 * IN },
      stripWidthMm: 3.5 * IN,
      colors: { ink: "#111111", label: "#444444", accent: "#0055AA", tint: "#EEF2F6" },
      fonts: { display: font(500), displayBold: font(700), body: font(400) },
      lines: { borderMm: 0.7, dividerMm: 0.35, ruleMm: 0.18, accentRuleMm: 0.5 },
      slots: [
        { kind: "firm", heightMm: 28, lines: ["Example Studio", "Suite 200"] },
        { kind: "project", heightMm: 40 },
        { kind: "revisions" },
        { kind: "sheet_data", heightMm: 24 },
        { kind: "qr", heightMm: 26 },
        { kind: "sheet_id", heightMm: 44, titleCapMm: 4, numberCapMm: 11 },
        { kind: "footer", heightMm: 10, text: "Do not scale drawings." },
      ],
    });

    expect(titleBlockOrientationOf(legacyV1)).toBe("right");
    const strip = titleBlockStripFrame(legacyV1);
    expect(strip.right).toBeCloseTo(36 * IN - 0.5 * IN, 5);
    expect(strip.left).toBeCloseTo(36 * IN - 0.5 * IN - 3.5 * IN, 5);
    expect(strip.top).toBeCloseTo(0.5 * IN, 5);
    expect(strip.bottom).toBeCloseTo(24 * IN - 0.5 * IN, 5);

    const area = titleBlockDrawingArea(legacyV1);
    expect(area).toEqual({
      min: { x: 1.5 * IN, y: 0.5 * IN },
      max: { x: strip.left, y: strip.bottom },
    });

    const row: TitleBlockRow = { id: "example:tb:v1", revision: 1, name: "Example ARCH D", definition: legacyV1 };
    const m = run(emptyModel(), {
      type: "create_sheet",
      sheetId: "s1",
      number: "G-101",
      name: "General Plan",
      titleBlockRow: row,
      fields: { drawn_by: "AB", checked_by: "CD", date: "2026-12-14" },
    });
    const drawn = drawTitleBlock(m, sheetOf(m), legacyV1, { projectName: "Civic Center", projectNumber: "2026-010" });
    expect(drawn.primitives[0]?.kind).toBe("rect");
    const styled = titleBlockDefinitionSchema.parse({
      ...legacyV1, borderStyles: { left: "dashed", top: "hidden", right: "hidden", bottom: "hidden", strip: "dashed" },
    });
    const apply = () => run(m, {
      type: "set_sheet_properties", sheetId: "s1", titleBlockRow: { ...row, definition: styled },
    });
    expect(() => withUpgradePolicy(feature => feature !== TITLE_BLOCK_BORDERS_FEATURE, apply)).toThrow(/border styles/);
    expect(sheetOf(m).props?.titleBlockRow?.definition.borderStyles).toBeUndefined();
    const updated = withUpgradePolicy(() => true, apply);
    expect(sheetOf(updated).props?.titleBlockRow?.definition.borderStyles).toEqual(styled.borderStyles);

    // A page too old for custom borders can join after they have been cleared.
    // Undo must recheck the live peers before it restores the exact styled row.
    const log = new Log(updated);
    log.ok({ type: "set_sheet_properties", sheetId: "s1", titleBlockRow: row });
    const undo = { type: "undo", revision: log.head.revision } as const;
    expect(withoutUpgrades(() => log.submit(undo, feature => feature !== TITLE_BLOCK_BORDERS_FEATURE)))
      .toMatchObject({ ok: false, message: expect.stringContaining("border styles") });
    expect(sheetOf(log.head).props?.titleBlockRow?.definition.borderStyles).toBeUndefined();
    withoutUpgrades(() => log.ok(undo));
    expect(sheetOf(log.head).props?.titleBlockRow).toEqual(sheetOf(updated).props?.titleBlockRow);

    const printed = drawTitleBlock(m, sheetOf(m), styled, { projectName: "Civic Center", projectNumber: "2026-010" });
    expect(titleBlockDrawingArea(styled)).toEqual(area);
    expect(printed.slots).toEqual(drawn.slots);
    expect(printed.primitives.slice(0, 2)).toEqual([area.min.x, strip.left].map((x) =>
      expect.objectContaining({ kind: "line", a: { x, y: strip.top }, b: { x, y: strip.bottom }, dash: [2, 1.5], widthMm: legacyV1.lines.borderMm }),
    ));
    expect(printed.primitives.slice(2)).toEqual(drawn.primitives.slice(2));
    expect(titleBlockDefinitionSchema.safeParse({ ...legacyV1, borderStyles: { left: "typo" } }).success).toBe(false);
    expect(drawn.slots).toHaveLength(7);
    expect(drawn.codeSlot).toBeDefined();
    expect(drawn.codeSlot!.left).toBeGreaterThan(strip.left);
    const texts = drawn.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    expect(texts).toEqual(expect.arrayContaining(["EXAMPLE STUDIO", "CIVIC CENTER", "2026-010", "G-101", "GENERAL PLAN", "AB", "CD"]));
  });

  it("rejects unusable drawing areas and slot overflow while retaining old schema-1 rows", () => {
    const common = {
      schema: 1, paperName: "A4", paperMm: { x: 297, y: 210 },
      marginsMm: { top: 10, right: 10, bottom: 10, left: 10 },
      colors: { ink: "#111111", label: "#444444", accent: "#0055AA" },
      fonts: { display: font(500), displayBold: font(700), body: font(400) },
      lines: { borderMm: 0.7, dividerMm: 0.35, ruleMm: 0.18 },
    };
    const fits = (layout: object) => titleBlockDefinitionSchema.safeParse({ ...common, ...layout }).success;
    const flex = { kind: "graphic" };
    const bottom = { orientation: "bottom", stripHeightMm: 50, slots: [flex] };
    const right = { orientation: "right", stripWidthMm: 60, slots: [flex] };
    expect(fits({ ...bottom, stripHeightMm: 300 })).toBe(false);
    expect(fits({ ...bottom, stripHeightMm: 178 })).toBe(false);
    expect(fits({ ...right, stripWidthMm: 280 })).toBe(false);
    expect(fits({ ...right, paperMm: { x: 297, y: 20 } })).toBe(false);
    expect(fits({ ...bottom, slots: [{ ...flex, widthMm: 200 }, { ...flex, widthMm: 78 }] })).toBe(false);
    expect(fits({ ...right, slots: [{ ...flex, heightMm: 100 }, { ...flex, heightMm: 91 }] })).toBe(false);
    expect(fits({ ...bottom, slots: [{ ...flex, widthMm: 277 }, flex] })).toBe(false);
    expect(fits({ ...bottom, slots: [{ ...flex, widthMm: 277 }] })).toBe(true);
    expect(fits({ ...right, slots: [{ ...flex, heightMm: 100, widthMm: 300 }, flex] })).toBe(true);
    expect(fits({ ...bottom, slots: [{ ...flex, heightMm: 300, widthMm: 100 }, flex] })).toBe(true);
    // Replay an old row whose fixed slots used the whole strip before the revisions slot.
    expect(fits({ stripWidthMm: 60, slots: [{ kind: "project", heightMm: 190 }, { kind: "revisions" }] })).toBe(true);
  });

  it("supports bottom-edge horizontal orientation with accurate strip frame, drawing area, and validation", () => {
    // Missing stripHeightMm on bottom-edge is rejected.
    expect(
      titleBlockDefinitionSchema.safeParse({
        schema: 1,
        paperName: "ARCH D",
        paperMm: { x: 914.4, y: 609.6 },
        marginsMm: { top: 12.7, right: 12.7, bottom: 12.7, left: 38.1 },
        orientation: "bottom",
        colors: { ink: "#1C1E1B", label: "#5B6157", accent: "#9DB01C" },
        fonts: { display: font(700), displayBold: font(700), body: font(400) },
        lines: { borderMm: 0.7, dividerMm: 0.35, ruleMm: 0.18 },
        slots: [{ kind: "graphic", texts: [{ field: "sheet_number", x: 10, y: 20, capMm: 8 }] }],
      }).success,
    ).toBe(false);

    const bottomDef: TitleBlockDefinition = titleBlockDefinitionSchema.parse({
      schema: 1,
      paperName: "ARCH D",
      paperMm: { x: 914.4, y: 609.6 },
      marginsMm: { top: 12.7, right: 12.7, bottom: 12.7, left: 38.1 },
      orientation: "bottom",
      stripHeightMm: 55,
      colors: { ink: "#1C1E1B", label: "#5B6157", accent: "#9DB01C", tint: "#F4F7E1" },
      fonts: { display: font(700), displayBold: font(700), body: font(400) },
      lines: { borderMm: 0.7, dividerMm: 0.35, ruleMm: 0.18 },
      slots: [
        { kind: "graphic", widthMm: 180, label: "Firm", texts: [{ field: "firm_name", x: 6, y: 14, capMm: 4 }] },
        { kind: "graphic", label: "Project flex", texts: [{ field: "project_name", x: 6, y: 18, capMm: 5 }] },
        { kind: "graphic", widthMm: 120, label: "Sheet ID", texts: [{ field: "sheet_number", x: 60, y: 34, capMm: 12, anchor: "middle" }] },
      ],
    });

    expect(titleBlockOrientationOf(bottomDef)).toBe("bottom");
    const strip = titleBlockStripFrame(bottomDef);
    expect(strip).toEqual({
      left: 38.1,
      right: 914.4 - 12.7,
      top: 609.6 - 12.7 - 55,
      bottom: 609.6 - 12.7,
    });

    const area = titleBlockDrawingArea(bottomDef);
    expect(area).toEqual({
      min: { x: 38.1, y: 12.7 },
      max: { x: 914.4 - 12.7, y: 609.6 - 12.7 - 55 },
    });

    const row: TitleBlockRow = { id: "studio:tb:bottom", revision: 1, name: "Studio Bottom", definition: bottomDef };
    const m = run(emptyModel(), {
      type: "create_sheet",
      sheetId: "s1",
      number: "G-201",
      name: "Site Overview",
      titleBlockRow: row,
    });
    const padded = sheetDrawingArea(sheetOf(m));
    expect(padded.min.x).toBeCloseTo(38.1 + 6, 5);
    expect(padded.max.x).toBeCloseTo(914.4 - 12.7 - 6, 5);
    expect(padded.max.y).toBeCloseTo(609.6 - 12.7 - 55 - 6, 5);

    const drawn = drawTitleBlock(m, sheetOf(m), bottomDef, { projectName: "North Annex", firmName: "North Studio" });
    const styled = drawTitleBlock(m, sheetOf(m), { ...bottomDef, borderStyles: { strip: "dashed" } }, { projectName: "North Annex", firmName: "North Studio" });
    expect(styled.primitives[0]).toEqual(drawn.primitives[0]);
    expect(styled.primitives[1]).toMatchObject({
      kind: "line", a: { x: strip.left, y: strip.top }, b: { x: strip.right, y: strip.top }, dash: [2, 1.5],
    });
    const hidden = drawTitleBlock(m, sheetOf(m), { ...bottomDef, borderStyles: { strip: "hidden" } }, { projectName: "North Annex", firmName: "North Studio" });
    expect(hidden.primitives.slice(1)).toEqual(drawn.primitives.slice(2));
    expect(drawn.slots).toHaveLength(3);
    const totalW = strip.right - strip.left;
    expect(drawn.slots[0]!.right - drawn.slots[0]!.left).toBeCloseTo(180, 5);
    expect(drawn.slots[1]!.right - drawn.slots[1]!.left).toBeCloseTo(totalW - 300, 5);
    expect(drawn.slots[2]!.right - drawn.slots[2]!.left).toBeCloseTo(120, 5);
    // Vertical dividers between bottom-edge slots.
    const dividers = drawn.primitives.filter(
      (p): p is Extract<Primitive, { kind: "line" }> =>
        p.kind === "line" && p.widthMm === 0.35 && Math.abs(p.a.x - p.b.x) < 1e-6 && Math.abs(p.a.y - strip.top) < 1e-6 && Math.abs(p.b.y - strip.bottom) < 1e-6,
    );
    expect(dividers).toHaveLength(2);
  });

  it("renders composable graphic slots (rects, lines, polygons, field-bound & interpolated text) cleanly and monochrome-safely", () => {
    const graphicDef: TitleBlockDefinition = titleBlockDefinitionSchema.parse({
      schema: 1,
      paperName: "ARCH D",
      paperMm: { x: 914.4, y: 609.6 },
      marginsMm: { top: 12.7, right: 12.7, bottom: 12.7, left: 38.1 },
      orientation: "right",
      stripWidthMm: 100,
      colors: { ink: "#1C1E1B", label: "#5B6157", accent: "#2255AA", tint: "#F4F7E1" },
      fonts: { display: font(700), displayBold: font(700), body: font(400) },
      lines: { borderMm: 0.7, dividerMm: 0.35, ruleMm: 0.18 },
      slots: [
        {
          kind: "graphic",
          heightMm: 120,
          label: "Custom graphic block",
          rects: [
            { x: 0, y: 0, width: 100, height: 18, fill: "#F4F7E1" },
            { x: 4, y: 24, width: 92, height: 34, fill: "#E8EEF5", stroke: "#2255AA", weightMm: 0.4 },
            { x: 4, y: 64, width: 92, height: 48, stroke: "#1C1E1B", weightMm: 0.25 },
          ],
          polygons: [
            {
              points: [
                { x: 8, y: 4 },
                { x: 18, y: 4 },
                { x: 13, y: 14 },
              ],
              fill: "#2255AA",
              stroke: "#1C1E1B",
              weightMm: 0.3,
            },
          ],
          lines: [
            { x1: 4, y1: 18, x2: 96, y2: 18, weightMm: 0.5, color: "#2255AA" },
            { x1: 4, y1: 88, x2: 96, y2: 88, weightMm: 0.2, dashed: true },
          ],
          texts: [
            { field: "project_name", x: 24, y: 12, capMm: 4, font: "displayBold", maxWidthMm: 72 },
            { field: "sheet_number", x: 50, y: 48, capMm: 11, anchor: "middle", font: "displayBold" },
            { field: "sheet_title", x: 8, y: 74, capMm: 3.5, font: "display", maxWidthMm: 84 },
            { template: "CHK: {checked_by} | {date} | {scale}", x: 8, y: 83, capMm: 2.2, font: "body", maxWidthMm: 84 },
            { field: "permit_code", x: 8, y: 98, capMm: 2.4, uppercase: true },
            { text: "REV {latest_revision} - {custom_zone}", x: 8, y: 106, capMm: 2.2, color: "#5B6157" },
          ],
        },
        { kind: "revisions" },
      ],
    });

    const row: TitleBlockRow = { id: "studio:tb:graphic", revision: 1, name: "Studio Graphic", definition: graphicDef };
    let m = run(emptyModel(), { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 });
    m = run(m, {
      type: "create_sheet",
      sheetId: "s1",
      number: "A-101",
      name: "Level 1 Plan",
      titleBlockRow: row,
      fields: {
        checked_by: "EF",
        date: "2026-12-14",
        permit_code: "prm-404",
        custom_zone: "WEST WING",
      },
      revisions: [{ number: "2", date: "2026-12-10", description: "Addendum 2" }],
    });
    m = run(m, {
      type: "create_view",
      viewId: "v1",
      name: "L1",
      viewType: "floor_plan",
      props: { level: "Level 1" },
      crop: { min: { x: 0, y: 0 }, max: { x: 10000, y: 8000 } },
    });
    m = run(m, {
      type: "place_viewport",
      viewportId: "vp1",
      sheetId: "s1",
      viewId: "v1",
      center: { x: 400, y: 300 },
      scale: 48,
    });

    const sheet = sheetOf(m);
    const inputs = { projectName: "Harbor Pavilion", projectNumber: "2026-77" };
    const fieldMap = titleBlockFieldMap(m, sheet, graphicDef, inputs);
    expect(fieldMap.sheet_number).toBe("A-101");
    expect(fieldMap.permit_code).toBe("prm-404");
    expect(fieldMap.scale).toBe('1/4" = 1\'-0"');

    const drawn = drawTitleBlock(m, sheet, graphicDef, inputs);
    const strip = titleBlockStripFrame(graphicDef);

    // Rect fills & polygon fills translate into paper space and compute monochrome-safe grey luminance.
    const fills = drawn.primitives.filter((p): p is Extract<Primitive, { kind: "fill" }> => p.kind === "fill");
    expect(fills.length).toBeGreaterThanOrEqual(3);
    const lightTintFill = fills.find((f) => f.color === "#F4F7E1");
    expect(lightTintFill).toBeDefined();
    expect(lightTintFill!.grey).toBeGreaterThan(0.85);
    expect(lightTintFill!.points[0]!.x).toBeCloseTo(strip.left, 5);
    expect(lightTintFill!.points[0]!.y).toBeCloseTo(strip.top, 5);

    // Dashed line is emitted with dash array.
    const dashed = drawn.primitives.filter((p): p is Extract<Primitive, { kind: "line" }> => p.kind === "line" && Array.isArray(p.dash));
    expect(dashed).toHaveLength(1);
    expect(dashed[0]!.a.y).toBeCloseTo(strip.top + 88, 5);

    // Polygon stroke emits 3 closed edges.
    const polyEdges = drawn.primitives.filter(
      (p): p is Extract<Primitive, { kind: "line" }> => p.kind === "line" && p.widthMm === 0.3 && Math.abs(p.a.x - (strip.left + 8)) < 15,
    );
    expect(polyEdges.length).toBeGreaterThanOrEqual(3);

    // All dynamic field bindings & template interpolations resolve cleanly.
    const texts = drawn.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    expect(texts).toEqual(
      expect.arrayContaining([
        "HARBOR PAVILION",
        "A-101",
        "LEVEL 1 PLAN",
        'CHK: EF | 12/14/2026 | 1/4" = 1\'-0"',
        "PRM-404",
        "REV 2 - WEST WING",
      ]),
    );

    // Full sheet scene + monochrome SVG output drops all non-grey colors while retaining every graphic primitive.
    const scene = buildSheetSceneFor(m, "s1", inputs);
    const colorSvg = sceneToSvg(scene);
    expect(colorSvg).toContain("#2255AA");
    expect(colorSvg).toContain("PRM-404");

    const monoSvg = sceneToSvg(scene, { monochrome: true });
    expect(monoSvg).not.toContain("#2255AA");
    expect(monoSvg).not.toContain("#F4F7E1");
    expect(monoSvg).toContain("PRM-404");
    expect(monoSvg).toContain('stroke-dasharray="2 1.5"');

    // Preview helper uses the same kernel drawer with optional drawing-area guide.
    const preview = buildTitleBlockPreviewScene(graphicDef, { showDrawingArea: true, sheetNumber: "G-999" });
    expect(preview.paper).toEqual(graphicDef.paperMm);
    const previewSvg = sceneToSvg(preview, { monochrome: true });
    expect(previewSvg).toContain("G-999");
    expect(previewSvg).toContain("DRAWING AREA");
    // Ensure dummy element id helper is consistent.
    expect(asElementId("preview-sheet")).toBe("preview-sheet");
  });
});

it("changes the graphic when a discipline changes, retaining shared fields and refusing older peers", () => {
  const definition = titleBlockDefinitionSchema.parse({
    schema: 1, paperName: "A4", paperMm: { x: 297, y: 210 }, stripWidthMm: 60,
    marginsMm: { top: 10, right: 10, bottom: 10, left: 10 },
    colors: { ink: "#111111", label: "#444444", accent: "#0055AA" },
    fonts: { display: font(500), displayBold: font(700), body: font(400) },
    lines: { borderMm: 0, dividerMm: 0, ruleMm: 0 },
    projectFields: [{ key: "access_type", label: "Access", choices: ["Private", "Public"] }],
    slots: [{ kind: "graphic", texts: [{ text: "Default", x: 3, y: 10, capMm: 3 }],
      variants: [
        { discipline: "architecture", numberPrefix: "A", texts: [{ text: "Plan", x: 3, y: 10, capMm: 3 }] },
        { discipline: "structure", numberPrefix: "S", texts: [{ text: "Frame", x: 3, y: 10, capMm: 3 }] },
      ],
    }, { kind: "graphic", heightMm: 20, texts: [{ field: "access_type", text: "Unset", x: 3, y: 10, capMm: 3 }] }],
  });
  const create = () => run(emptyModel(), { type: "create_sheet", sheetId: "s1", number: "A101", name: "Drawing",
    titleBlockRow: { id: "sample:panel", revision: 2, name: "Panel", definition } });
  expect(() => withUpgradePolicy(f => f !== TITLE_BLOCK_BINDINGS_FEATURE, create)).toThrow(/title block bindings/);
  const printed = (model: ModelState) => drawTitleBlock(model, sheetOf(model), definition, { projectName: "" })
    .primitives.flatMap(p => p.kind === "text" ? [p.text] : []);
  withUpgradePolicy(() => true, () => {
    const base = create();
    expect(printed(base)).toEqual(["Plan", "Unset"]);
    const fields = titleBlockProjectFields(base, [sheetOf(base)]);
    expect(() => run(base, projectFieldsEdit(fields, { access_type: "Maybe" }))).toThrow(/Private, Public/);
    const filled = run(base, projectFieldsEdit(fields, { access_type: "private" }));
    const replace = (props: Record<string, unknown>) => run(filled, { type: "set_sheet_properties", sheetId: "s1", ...props });
    withUpgradePolicy(f => f !== TITLE_BLOCK_BINDINGS_FEATURE, () => {
      const saved = sheetOf(filled).props?.titleBlockRow!;
      const stripped = { ...definition, projectFields: undefined, slots: definition.slots.map(s =>
        s.kind === "graphic" ? { ...s, variants: undefined } : s) };
      expect(() => replace({ titleBlockRow: { ...saved, definition: stripped } })).toThrow(/title block bindings/);
      expect(() => replace({ titleBlockRow: null })).toThrow(/title block bindings/);
      expect(sheetOf(replace({ number: "A102" })).props?.titleBlockRow).toEqual(saved);
    });
    expect(printed(replace({ discipline: "structure" }))).toEqual(["Frame", "Private"]);
    expect(printed(replace({ discipline: "general" }))).toEqual(["Default", "Private"]);
    expect(printed(replace({ number: "AA-1" }))).toEqual(["Default", "Private"]);
    const overridden = replace({ fields: { access_type: "Public" } });
    expect(printed(overridden)).toEqual(["Plan", "Public"]);
    // Reusing drawing setup keeps bindings, without the previous project's values or sheet overrides.
    const next = drawingSetupOf(overridden, "another-model");
    expect(sheetOf(next).props?.titleBlockRow?.definition).toEqual(definition);
    expect(printed(next)).toEqual(["Plan", "Unset"]);
    expect(printed(filled)).toEqual(["Plan", "Private"]);
    expect(printed(base)).toEqual(["Plan", "Unset"]);
  });
});

it("uses only authored site facts and unambiguous sizing days", () => {
  const summer = { id: "day", label: "Day", season: "summer", dryBulbC: 35, wetBulbC: 25 };
  const site = { ...DEFAULT_SITE, location: { latitudeDeg: -32.123, longitudeDeg: 15, elevationMm: 304800 },
    climate: { climateZone: "3A" }, designConditions: [summer, { ...summer, id: "cold", season: "winter", dryBulbC: -10 }] };
  expect(siteFieldValue(site, "latitude")).toBe("32.12° S");
  expect(siteFieldValue(site, "elevation_ft")).toBe("1000 FT");
  expect(siteFieldValue(site, "climate_zone")).toBe("3A");
  expect(siteFieldValue(site, "summer_db_wb_f")).toBe("95°F / 77°F");
  expect(siteFieldValue(site, "winter_db_f")).toBe("14°F");
  expect(siteFieldValue(DEFAULT_SITE, "elevation_ft")).toBeUndefined();
  expect(siteFieldValue({ ...site, designConditions: [summer, { ...summer, id: "other" }] }, "summer_db_wb_f")).toBeUndefined();
});
