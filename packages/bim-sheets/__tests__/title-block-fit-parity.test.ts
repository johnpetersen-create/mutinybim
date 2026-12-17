/**
 * @jest-environment node
 *
 * Title block fit-to-slot (`bim-kernel/src/drawing/title-block-fit.ts`) is decided once, in the sheet scene:
 * the browser SVG and the PDF print the same wrapped lines at the same cap height, and the PDF's own
 * Helvetica-Bold advances agree that every line stays inside the built-in 36x24 block's 94 mm of room.
 */
import { PDFDocument, PDFRawStream, StandardFonts, decodePDFRawStream } from "pdf-lib";
import { DEFAULT_SETTINGS, STANDARD_SHEET_CAP_RATIO, asRevision, buildSheetSceneFor, commandSchema, executeCommand, sceneToSvg, type ModelState, type Primitive } from "@permitzip/bim-kernel";
import { renderSheetPdfWith } from "../src/pdf-core";

const META = { title: "S-601", modelRevision: 1, snapshotSha256: "0".repeat(64), renderer: "test" } as const;
const MM_TO_PT = 72 / 25.4;
const PROJECT = "MULTI-MODAL TRANSPORTATION FACILITY (PARKING GARAGE)";
const TITLE = "SCHEDULES - FOUNDATIONS, COLUMNS & PRECAST PIECES";

function model(number = "S-601", titleBlock: "arch_d_mutinybim" | "iso_a3_mutinybim" = "arch_d_mutinybim"): ModelState {
  const m: ModelState = { modelId: "tb-fit-parity", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const r = executeCommand(m, commandSchema.parse({ type: "create_sheet", sheetId: "s1", number, titleBlock, name: TITLE, fields: { project_name: PROJECT } }));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

/** Each standard-font string on the page with the size (pt) it was set at, in drawing order. */
async function pdfTexts(bytes: Uint8Array): Promise<Array<{ text: string; sizePt: number }>> {
  const doc = await PDFDocument.load(bytes);
  const contents = doc.getPage(0).node.Contents();
  const refs = contents && "asArray" in contents ? contents.asArray() : contents ? [contents] : [];
  const out: Array<{ text: string; sizePt: number }> = [];
  for (const r of refs) {
    const stream = r instanceof PDFRawStream ? r : doc.context.lookup(r);
    if (!(stream instanceof PDFRawStream)) continue;
    const text = new TextDecoder("latin1").decode(decodePDFRawStream(stream).decode());
    for (const m of text.matchAll(/\/\S+ ([\d.]+) Tf[^<]*?<([0-9A-Fa-f]*)> Tj/g)) {
      out.push({ sizePt: Number(m[1]), text: String.fromCharCode(...(m[2]!.match(/../g) ?? []).map((h) => parseInt(h, 16))) });
    }
  }
  return out;
}

describe("title block fit: SVG and PDF print the same lines", () => {
  it.each([
    ["imperial", "arch_d_mutinybim", 94],
    ["metric", "iso_a3_mutinybim", 64],
  ] as const)("keeps a long %s sheet number on paper in SVG and PDF", async (unitSystem, titleBlock, room) => {
    const number = "S-PARKING-LEVEL-0102";
    const original = model(number, titleBlock);
    const scene = buildSheetSceneFor({ ...original, settings: { ...original.settings, unitSystem } }, "s1", { projectName: "Test" });
    const fit = scene.titleBlockFits?.find((row) => row.field === "sheet_number");
    expect(fit).toMatchObject({ fits: true, widthMm: room, lines: [number] });
    expect(sceneToSvg(scene)).toContain(number);
    const pdf = await renderSheetPdfWith(scene, META, null);
    const hits = (await pdfTexts(pdf.bytes)).filter((row) => row.text === number);
    expect(hits).toHaveLength(1);
    const font = await (await PDFDocument.create()).embedFont(StandardFonts.HelveticaBold);
    expect(font.widthOfTextAtSize(number, hits[0]!.sizePt) / MM_TO_PT).toBeLessThanOrEqual(room);
  });

  it("wrapped project name and sheet title: same lines, same size, inside the strip by the PDF font's own widths", async () => {
    const scene = buildSheetSceneFor(model(), "s1", { projectName: "Test" });
    const fits = scene.titleBlockFits ?? [];
    expect(fits.map((f) => f.field).sort()).toEqual(["project_name", "sheet_title"]);
    const lines = fits.flatMap((f) => f.lines);
    expect(lines).toEqual(["MULTI-MODAL TRANSPORTATION FACILITY", "(PARKING GARAGE)", "SCHEDULES - FOUNDATIONS, COLUMNS &", "PRECAST PIECES"]);
    const prims = scene.primitives.filter((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text" && lines.includes(p.text));
    expect(prims.map((p) => p.text).sort()).toEqual([...lines].sort());

    // SVG: each line once, at the scene's cap height (font-size is the em: cap / 0.72).
    const svg = sceneToSvg(scene);
    for (const p of prims) {
      const at = [...svg.matchAll(/<text [^>]*font-size="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].filter((m) => m[2]!.replace(/&amp;/g, "&") === p.text);
      expect([p.text, at.length]).toEqual([p.text, 1]);
      expect(Number(at[0]![1])).toBeCloseTo(p.size / 0.72, 2);
    }

    // PDF: the same strings once each, at the same cap height (em: cap / STANDARD_SHEET_CAP_RATIO).
    const pdf = await renderSheetPdfWith(scene, META, null);
    const printed = await pdfTexts(pdf.bytes);
    const doc = await PDFDocument.create();
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    for (const p of prims) {
      const hits = printed.filter((t) => t.text === p.text);
      expect([p.text, hits.length]).toEqual([p.text, 1]);
      const sizePt = (p.size / STANDARD_SHEET_CAP_RATIO) * MM_TO_PT;
      expect(hits[0]!.sizePt).toBeCloseTo(sizePt, 2);
      // The strip's room: 100 mm less 3 mm each side, measured with Helvetica-Bold itself.
      expect(bold.widthOfTextAtSize(p.text, sizePt) / MM_TO_PT).toBeLessThanOrEqual(94 + 1e-6);
    }
    // Nothing prints the clipped single line any more.
    expect(printed.some((t) => t.text.startsWith("MULTI-MODAL TRANSPORTATION FACILITY (PARKING"))).toBe(false);
    expect(svg).not.toContain("MULTI-MODAL TRANSPORTATION FACILITY (PARKING");
  });
});
