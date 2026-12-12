/**
 * @jest-environment node
 *
 * Wave 4 Slice 1 tests:
 * - (A) PDF text emission & visibility: explicit dark non-stroking colors (`rg`) and
 *   `BT ... Tf ... Tm ... Tj ... ET` operators across title blocks, schedules, panelboards,
 *   legends, and grid bubbles; CSS/hex/currentColor/var(--...) parsing; degenerate clip &
 *   non-finite coordinate guards; and ISO 32000-1 §9.6.4 subset `/BaseFont` disambiguation
 *   across multi-sheet `mergeSheetPdfs`.
 * - (D) Issue #826: `delete_elements` on a level refuses under `refuse` and `disconnect`
 *   when walls, slabs, top-tied walls, or rooms reference that level, and deletes them plus
 *   all hosted children (openings/doors) cleanly under `cascade`.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import {
  DEFAULT_SETTINGS,
  buildSheetSceneFor,
  commandSchema,
  planCommit,
  validateModel,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type SheetScene,
} from "../src";
import {
  mergeSheetPdfs,
  nodeNoteFonts,
  parsePdfColor,
  pdfSubsetTag,
  renderSheetPdfWith,
} from "../../bim-sheets/src";

const NOW = () => "2026-12-11T00:00:00.000Z";
const ACTOR = { id: "tester", name: "Tester", kind: "human" as const };
let seq = 0;

function emptyModel(): ModelState {
  return {
    modelId: "wave4-kernel-test",
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function submit(head: ModelState, raw: Record<string, unknown>) {
  seq += 1;
  const command: Command = commandSchema.parse(raw);
  return withUpgradePolicy(() => true, () =>
    planCommit(head, [], { idempotencyKey: `w4-${seq}`, baseRevision: head.revision, actor: ACTOR, command }, NOW),
  );
}

function ok(head: ModelState, raw: Record<string, unknown>): ModelState {
  const res = submit(head, raw);
  if (!res.ok) throw new Error(`${String(raw.type)} refused: ${res.error.message}`);
  return res.model;
}

async function pageStreamText(bytes: Uint8Array, pageIndex = 0): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  const streams: PDFRawStream[] = [];
  if (contents instanceof PDFRawStream) streams.push(contents);
  else if (contents instanceof PDFArray) {
    for (const ref of contents.asArray()) {
      const resolved = doc.context.lookup(ref);
      if (resolved instanceof PDFRawStream) streams.push(resolved);
    }
  }
  return streams.map((s) => new TextDecoder().decode(decodePDFRawStream(s).decode())).join("\n");
}

function decodeHexTjStrings(stream: string): string[] {
  const out: string[] = [];
  for (const m of stream.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) {
    const hex = m[1] ?? "";
    if (hex.length % 2 !== 0) continue;
    let s = "";
    for (let i = 0; i < hex.length; i += 2) {
      s += String.fromCharCode(Number.parseInt(hex.slice(i, i + 2), 16));
    }
    out.push(s);
  }
  return out;
}

describe("Wave 4 (A): PDF writer text visibility, colors, clip hygiene, and multi-sheet subset fonts", () => {
  it("parses 3/4/6/8-digit hex, rgb/rgba, and falls back safely to black ink for CSS variables and currentColor", () => {
    const c6 = parsePdfColor("#111827");
    expect(c6.red).toBeCloseTo(0x11 / 255, 5);
    expect(c6.green).toBeCloseTo(0x18 / 255, 5);
    expect(c6.blue).toBeCloseTo(0x27 / 255, 5);

    const c3 = parsePdfColor("#333");
    expect(c3.red).toBeCloseTo(0x33 / 255, 5);
    expect(c3.green).toBeCloseTo(0x33 / 255, 5);
    expect(c3.blue).toBeCloseTo(0x33 / 255, 5);

    const c8 = parsePdfColor("#111827ff");
    expect(c8.red).toBeCloseTo(0x11 / 255, 5);
    expect(c8.green).toBeCloseTo(0x18 / 255, 5);
    expect(c8.blue).toBeCloseTo(0x27 / 255, 5);

    const cRgb = parsePdfColor("rgb(15, 23, 42)");
    expect(cRgb.red).toBeCloseTo(15 / 255, 5);
    expect(cRgb.green).toBeCloseTo(23 / 255, 5);
    expect(cRgb.blue).toBeCloseTo(42 / 255, 5);

    for (const fallback of ["currentColor", "var(--ink)", "none", "", null, undefined]) {
      const ink = parsePdfColor(fallback);
      expect(ink.red).toBe(0);
      expect(ink.green).toBe(0);
      expect(ink.blue).toBe(0);
    }
  });

  it("emits visible BT...Tj...ET operators with dark non-stroking rg color for title blocks, schedules, panelboards, legends, and grid bubbles", async () => {
    const scene: SheetScene = {
      paper: { x: 609.6, y: 457.2 },
      revision: 3,
      clipRegions: {
        // Degenerate zero-area clip must not push an empty clip path that hides text.
        "degenerate-clip": { min: { x: 100, y: 100 }, max: { x: 100, y: 100 } },
        "valid-clip": { min: { x: 10, y: 10 }, max: { x: 580, y: 440 } },
      },
      primitives: [
        // Malformed NaN text must be skipped cleanly instead of emitting NaN into the PDF stream.
        { kind: "text", at: { x: Number.NaN, y: 50 }, text: "CORRUPT", size: 3, anchor: "start" },
        // Title block text
        { kind: "text", at: { x: 540, y: 420 }, text: "A-101", size: 5.0, bold: true, anchor: "middle", color: "#111" },
        { kind: "text", at: { x: 540, y: 390 }, text: "FLOOR PLAN", size: 3.2, bold: true, anchor: "middle", color: "currentColor" },
        // Schedule & panelboard headers/cells (including 8-digit hex and CSS var fallback)
        { kind: "text", at: { x: 40, y: 80 }, text: "EQUIPMENT SCHEDULE", size: 3.0, bold: true, anchor: "start", color: "#111827ff" },
        { kind: "text", at: { x: 40, y: 110 }, text: "PANEL LP-1", size: 3.0, bold: true, anchor: "start", color: "var(--sheet-ink)" },
        // Legend entry inside degenerate clip guard
        { kind: "text", at: { x: 40, y: 160 }, text: "SYMBOL LEGEND", size: 2.8, bold: true, anchor: "start", clipId: "degenerate-clip" },
        // Grid bubble inside valid clip with vertical middle alignment
        { kind: "circle", at: { x: 120, y: 60 }, r: 4.5, pen: "medium", clipId: "valid-clip" },
        { kind: "text", at: { x: 120, y: 60 }, text: "A1", size: 3.0, bold: true, anchor: "middle", vAlign: "middle", clipId: "valid-clip" },
      ],
      details: [],
      tags: [],
      dimensions: [],
      schedule: [],
    };

    const rendered = await renderSheetPdfWith(
      scene,
      { title: "A-101 Test", modelRevision: 3, snapshotSha256: "0".repeat(64), renderer: "test" },
      null,
    );
    const stream = await pageStreamText(rendered.bytes, 0);

    expect(stream).not.toContain("NaN");
    expect(stream).toMatch(/\b0 0 0 rg\b/);
    expect(stream).toMatch(/BT[\s\S]*?Tf[\s\S]*?Tm[\s\S]*?Tj[\s\S]*?ET/);

    const strings = decodeHexTjStrings(stream);
    expect(strings).toEqual(
      expect.arrayContaining(["A-101", "FLOOR PLAN", "EQUIPMENT SCHEDULE", "PANEL LP-1", "SYMBOL LEGEND", "A1"]),
    );
    expect(strings).not.toContain("CORRUPT");
  });

  it("assigns distinct ISO 32000-1 subset BaseFont prefixes across merged sheets in a drawing set", async () => {
    let m = emptyModel();
    m = ok(m, { type: "create_sheet", sheetId: "s-1", number: "A-101", name: "First Sheet" });
    m = ok(m, { type: "create_sheet", sheetId: "s-2", number: "A-102", name: "Second Sheet" });
    m = ok(m, {
      type: "create_text_note",
      itemId: "note-1",
      ownerId: "s-1",
      at: { x: 50, y: 50 },
      width: 90,
      textSize: 2.5,
      paragraphs: [{ runs: [{ text: "GENERAL NOTES ALPHA ONE" }] }],
    });
    m = ok(m, {
      type: "create_text_note",
      itemId: "note-2",
      ownerId: "s-2",
      at: { x: 50, y: 50 },
      width: 90,
      textSize: 2.5,
      paragraphs: [{ runs: [{ text: "GENERAL NOTES ZULU NINE" }] }],
    });

    const fonts = nodeNoteFonts();
    const meta = { title: "Set", modelRevision: m.revision, snapshotSha256: "0".repeat(64), renderer: "test" };
    const pdf1 = await renderSheetPdfWith(buildSheetSceneFor(m, "s-1", { projectName: "Sample" }), { ...meta, title: "A-101" }, null, fonts);
    const pdf2 = await renderSheetPdfWith(buildSheetSceneFor(m, "s-2", { projectName: "Sample" }), { ...meta, title: "A-102" }, null, fonts);
    const merged = await mergeSheetPdfs(
      [
        { number: "A-101", title: "First Sheet", bytes: pdf1.bytes },
        { number: "A-102", title: "Second Sheet", bytes: pdf2.bytes },
        // Even duplicating identical sheet bytes must never leave two distinct subset font objects sharing one BaseFont.
        { number: "A-103", title: "Duplicate Sheet", bytes: pdf1.bytes },
      ],
      meta,
    );

    const doc = await PDFDocument.load(merged.bytes);
    expect(doc.getPageCount()).toBe(3);

    const noteBaseFonts: string[] = [];
    for (let i = 0; i < doc.getPageCount(); i++) {
      const fontDict = doc.getPage(i).node.Resources()?.lookup(PDFName.of("Font"), PDFDict);
      for (const [, ref] of fontDict?.entries() ?? []) {
        if (!(ref instanceof PDFRef)) continue;
        const f = doc.context.lookup(ref, PDFDict);
        const base = f?.lookup(PDFName.of("BaseFont"))?.toString() ?? "";
        if (base.includes("MutinyBIMNotes")) noteBaseFonts.push(base);
      }
    }
    expect(noteBaseFonts.length).toBeGreaterThanOrEqual(3);
    for (const bf of noteBaseFonts) {
      expect(bf).toMatch(/^\/[A-Z]{6}\+MutinyBIMNotes-/);
    }
    expect(new Set(noteBaseFonts).size).toBe(noteBaseFonts.length);
    expect(pdfSubsetTag("alpha")).toMatch(/^[A-Z]{6}$/);
    expect(pdfSubsetTag("alpha")).toBe(pdfSubsetTag("alpha"));
  });
});

describe("Wave 4 (D) Issue #826: deleting a level tracks walls, slabs, top-tied walls, and hosted children", () => {
  function modelWithTwoLevelsAndArchitecture(): ModelState {
    let m = emptyModel();
    m = ok(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = ok(m, { type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 3600 });
    m = ok(m, {
      type: "create_element",
      elementId: "wall-1",
      kind: "wall",
      levelId: "lvl-1",
      size: { thicknessMm: 200, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    });
    m = ok(m, {
      type: "create_element",
      elementId: "slab-1",
      kind: "slab",
      levelId: "lvl-1",
      size: { thicknessMm: 200 },
      placement: {
        kind: "area",
        outline: [
          { x: 0, y: 0 },
          { x: 6000, y: 0 },
          { x: 6000, y: 4000 },
          { x: 0, y: 4000 },
        ],
      },
    });
    m = ok(m, {
      type: "create_hosted",
      elementId: "opening-1",
      kind: "opening",
      openingType: "door",
      mark: "D-1",
      hostId: "wall-1",
      s: 3000,
      side: 1,
      size: { widthMm: 900, heightMm: 2100 },
    });
    return m;
  }

  it("refuses deleting a level under refuse and disconnect while walls or slabs stand on it", () => {
    const m = modelWithTwoLevelsAndArchitecture();
    for (const policy of ["refuse", "disconnect"] as const) {
      const res = submit(m, { type: "delete_elements", ids: ["lvl-1"], policy });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("has_dependents");
        expect(res.error.elementIds).toEqual(expect.arrayContaining(["wall-1", "slab-1"]));
      }
    }
  });

  it("deletes walls, slabs, and their hosted openings cleanly under cascade leaving zero orphaned references", () => {
    const m = modelWithTwoLevelsAndArchitecture();
    const after = ok(m, { type: "delete_elements", ids: ["lvl-1"], policy: "cascade" });
    expect(after.elements["lvl-1"]).toBeUndefined();
    expect(after.elements["wall-1"]).toBeUndefined();
    expect(after.elements["slab-1"]).toBeUndefined();
    expect(after.elements["opening-1"]).toBeUndefined();
    expect(after.elements["lvl-2"]).toBeDefined();

    // No remaining element may reference the deleted level.
    for (const el of Object.values(after.elements)) {
      if (!el) continue;
      const placedLevel =
        "placement" in el && el.placement && typeof el.placement === "object"
          ? (el.placement as { levelId?: string; topLevelId?: string }).levelId
          : undefined;
      expect(placedLevel).not.toBe("lvl-1");
    }
    expect(validateModel(after)).toHaveLength(0);
  });

  it("also blocks deleting a level when a wall on a lower level ties its top to that level", () => {
    let m = modelWithTwoLevelsAndArchitecture();
    m = ok(m, {
      type: "create_element",
      elementId: "wall-tied",
      kind: "wall",
      levelId: "lvl-1",
      topLevelId: "lvl-2",
      size: { thicknessMm: 200 },
      placement: { kind: "line", start: { x: 0, y: 4000 }, end: { x: 6000, y: 4000 } },
    });
    const res = submit(m, { type: "delete_elements", ids: ["lvl-2"], policy: "refuse" });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("has_dependents");
      expect(res.error.elementIds).toContain("wall-tied");
    }
  });

  it("keeps walls and columns based downstairs unless the cascade explicitly removes them or both floors", () => {
    const withWall = ok(modelWithTwoLevelsAndArchitecture(), {
      type: "create_element", elementId: "tie", kind: "wall", levelId: "lvl-1", topLevelId: "lvl-2",
      size: { thicknessMm: 200 }, placement: { kind: "line", start: { x: 0, y: 4000 }, end: { x: 6000, y: 4000 } },
    });
    const m = ok(withWall, {
      type: "create_element", elementId: "column-tie", kind: "column", levelId: "lvl-1", topLevelId: "lvl-2",
      size: { widthMm: 300, depthMm: 400 }, placement: { kind: "point", position: { x: 1500, y: 1500 } },
    });
    const denied = submit(m, { type: "delete_elements", ids: ["lvl-2"], policy: "cascade" });
    expect(denied).toMatchObject({ ok: false, error: { code: "has_dependents", elementIds: expect.arrayContaining(["tie", "column-tie"]) } });
    const explicit = ok(m, { type: "delete_elements", ids: ["lvl-2", "tie", "column-tie"], policy: "cascade" });
    expect(explicit.elements["tie"]).toBeUndefined();
    expect(explicit.elements["column-tie"]).toBeUndefined();
    expect(explicit.elements["wall-1"]).toEqual(m.elements["wall-1"]);
    expect(explicit.elements["slab-1"]).toEqual(m.elements["slab-1"]);
    const both = ok(m, { type: "delete_elements", ids: ["lvl-1", "lvl-2"], policy: "cascade" });
    expect(both.elements["tie"]).toBeUndefined();
    expect(both.elements["column-tie"]).toBeUndefined();
    expect(validateModel(both)).toHaveLength(0);
  });
});
