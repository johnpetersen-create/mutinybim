/**
 * A DWG or DXF file and its PDF sheet, both linked in two revisions:
 * crossCheckUnderlayPair compares each file with its own earlier revision
 * (compareUnderlayLinework) and then the two sets of changes with each other,
 * naming a CAD change the sheet does not show and the reverse.
 *
 * Fails on main: there is no cross-check of a CAD file against its sheet.
 */
import { describe, expect, it } from "@jest/globals";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import {
  asRevision,
  crossCheckUnderlayPair,
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type UnderlayVectorData,
} from "@permitzip/bim-kernel";
import { parseCadFile } from "../src/read-cad";
import { extractPdfVectorsFromOps } from "../src/read-pdf";

/** [x1, y1, x2, y2, layer] in model millimetres. */
type Line = readonly [number, number, number, number, string];

const ROOM: readonly Line[] = [
  [1000, 1000, 7000, 1000, "A-WALL"],
  [7000, 1000, 7000, 5000, "A-WALL"],
  [7000, 5000, 1000, 5000, "A-WALL"],
  [1000, 5000, 1000, 1000, "A-WALL"],
  [4000, 1000, 4000, 5000, "A-GRID"],
];

/** `insunits`: 4 millimetres, 6 metres. */
function dxfOf(lines: readonly Line[], insunits = 4): Uint8Array {
  const pairs: (string | number)[][] = [[0, "SECTION"], [2, "HEADER"], [9, "$ACADVER"], [1, "AC1015"], [9, "$INSUNITS"], [70, insunits], [0, "ENDSEC"], [0, "SECTION"], [2, "ENTITIES"]];
  for (const [x1, y1, x2, y2, layer] of lines) pairs.push([0, "LINE"], [8, layer], [10, x1], [20, y1], [30, 0], [11, x2], [21, y2], [31, 0]);
  pairs.push([0, "ENDSEC"], [0, "EOF"]);
  return Buffer.from(pairs.map((p) => p.join("\n")).join("\n") + "\n");
}

// pdfjs OPS constants, as in cad-link-and-export.test.ts.
const OPS = { save: 10, restore: 11, transform: 12, moveTo: 13, lineTo: 14, curveTo: 15, curveTo2: 16, curveTo3: 17, closePath: 18, rectangle: 19, stroke: 20, constructPath: 91, setStrokeRGBColor: 59 };

/** The page operators of an A3 sheet drawn at 1:100. Like most PDF writers, it strokes each line as two pieces. */
function sheet(lines: readonly Line[]): UnderlayVectorData {
  const pt = (mm: number) => ((mm / 100) * 72) / 25.4;
  const fnArray: number[] = [];
  const argsArray: unknown[] = [];
  for (const [x1, y1, x2, y2] of lines) {
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    fnArray.push(OPS.moveTo, OPS.lineTo, OPS.lineTo, OPS.stroke);
    argsArray.push([pt(x1), pt(y1)], [pt(mx), pt(my)], [pt(x2), pt(y2)], []);
  }
  return extractPdfVectorsFromOps({ fnArray, argsArray }, OPS, [], 1191, 842).vectors;
}

function place(id: string, name: string, format: "dxf" | "pdf", vectors: UnderlayVectorData, hidden = false): Command[] {
  const commands: Command[] = [{
    type: "place_underlay",
    underlayId: id,
    levelId: "L1",
    source: { format, provider: "local.cad", ref: name, name, ...(format === "pdf" ? { page: 1 } : {}) },
    placement: { kind: "level", levelId: "L1" },
    calibration: format === "pdf" ? { method: "stated_scale", scale: "1:100" } : { method: "cad_units", unit: "mm" },
    vectors,
  }];
  if (hidden) commands.push({ type: "edit_underlay", underlayId: id, hidden: true });
  return commands;
}

function modelOf(commands: readonly Command[]): ModelState {
  const start: ModelState = { modelId: "revision-compare", revision: asRevision(0), elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
  return withUpgradePolicy(() => true, () => {
    let m = start;
    for (const cmd of [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command, ...commands]) {
      const res = executeCommand(m, cmd);
      if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.message}`);
      m = { ...res.model, revision: asRevision(m.revision + 1) };
    }
    return m;
  });
}

const cad = (lines: readonly Line[]) => parseCadFile(dxfOf(lines), { fileName: "A-101.dxf" }).vectors;

// Revision B: the east wall moves 600 mm east, a partition is added, and the grid line moves to another layer.
const MOVED_EAST: readonly Line[] = [
  [1000, 1000, 7600, 1000, "A-WALL"],
  [7600, 1000, 7600, 5000, "A-WALL"],
  [7600, 5000, 1000, 5000, "A-WALL"],
  [1000, 5000, 1000, 1000, "A-WALL"],
];
const REV_B_CAD: readonly Line[] = [...MOVED_EAST, [4000, 1000, 4000, 5000, "S-GRID"], [2500, 1000, 2500, 3000, "A-WALL"]];

describe("crossCheckUnderlayPair", () => {
  const ids = { before: { cad: "cad-a", sheet: "pdf-a" }, after: { cad: "cad-b", sheet: "pdf-b" } };

  it("reads both revisions of a DXF and its PDF sheet and calls out a change the sheet does not show", () => {
    // The reissued sheet shows the moved east wall and adds a north arrow line, but leaves out the new partition.
    const revBSheet: readonly Line[] = [...MOVED_EAST, [4000, 1000, 4000, 5000, "x"], [6500, 6000, 6500, 6500, "x"]];
    const model = modelOf([
      ...place("cad-a", "A-101 rev A.dxf", "dxf", cad(ROOM), true),
      ...place("pdf-a", "A-101 rev A.pdf", "pdf", sheet(ROOM), true),
      ...place("cad-b", "A-101 rev B.dxf", "dxf", cad(REV_B_CAD)),
      ...place("pdf-b", "A-101 rev B.pdf", "pdf", sheet(revBSheet)),
    ]);
    const result = crossCheckUnderlayPair(model, ids, 1, 50);
    // compareUnderlayLinework counts the grid line moved to S-GRID as one removal and one addition.
    expect(result.cad).toMatchObject({ unchanged: 1, addedCount: 5, removedCount: 4 });
    expect(result.cadLayerOnly).toBe(1);
    // Each sheet line is two pieces: the west wall and grid stay, the other walls and the north arrow change.
    expect(result.sheet).toMatchObject({ unchanged: 4, addedCount: 8, removedCount: 6 });
    expect(result.sheetLayerOnly).toBe(0);
    expect(result.agreedCount).toBe(6);
    expect(result.cadOnlyCount).toBe(1);
    expect(result.cadOnly).toEqual([expect.objectContaining({ change: "added", layer: "A-WALL", startMm: { x: 2500, y: 1000, z: 0 }, endMm: { x: 2500, y: 3000, z: 0 }, count: 1 })]);
    // The north arrow line, drawn on the sheet as two pieces.
    expect(result.sheetOnlyCount).toBe(2);
    expect(result.sheetOnly.map((c) => c.change)).toEqual(["added", "added"]);
    for (const c of result.sheetOnly) expect(c.startMm.x).toBeCloseTo(6500, 0);
    expect(result.summary).toBe(
      "1 CAD change in A-101 rev B.dxf is not fully shown on the sheet A-101 rev B.pdf. 2 sheet changes in A-101 rev B.pdf are not fully shown in the CAD file A-101 rev B.dxf. Ask the author which file is current and for a matching reissue before replacing the earlier pair.",
    );
    expect(result.scope).toBe("stored_segments_only");
  });

  it("says the pair agrees when the reissued sheet shows every CAD change, and caps the lists but not the counts", () => {
    const model = modelOf([
      ...place("cad-a", "a.dxf", "dxf", cad(ROOM)),
      ...place("pdf-a", "a.pdf", "pdf", sheet(ROOM)),
      ...place("cad-b", "b.dxf", "dxf", cad(REV_B_CAD)),
      ...place("pdf-b", "b.pdf", "pdf", sheet(REV_B_CAD)),
    ]);
    const result = crossCheckUnderlayPair(model, ids, 1, 50);
    expect(result).toMatchObject({ agreedCount: 7, cadOnlyCount: 0, sheetOnlyCount: 0, truncated: false });
    expect(result.summary).toBe("b.dxf and b.pdf agree: every added or removed line in one shows in the other.");
    // A sheet reissued without any of the changes: every CAD change is missing from it.
    const stale = modelOf([
      ...place("cad-a", "a.dxf", "dxf", cad(ROOM)),
      ...place("pdf-a", "a.pdf", "pdf", sheet(ROOM)),
      ...place("cad-b", "b.dxf", "dxf", cad(REV_B_CAD)),
      ...place("pdf-b", "b.pdf", "pdf", sheet(ROOM)),
    ]);
    const capped = crossCheckUnderlayPair(stale, ids, 1, 50, 2);
    expect(capped).toMatchObject({ agreedCount: 0, cadOnlyCount: 7, sheetOnlyCount: 0, truncated: true });
    expect(capped.cadOnly).toHaveLength(2);
  });

  it("rejects removed drawings and host levels even if their vectors still exist", () => {
    const model = modelOf([
      ...place("cad-a", "a.dxf", "dxf", cad(ROOM)),
      ...place("pdf-a", "a.pdf", "pdf", sheet(ROOM)),
      ...place("cad-b", "b.dxf", "dxf", cad(REV_B_CAD)),
      ...place("pdf-b", "b.pdf", "pdf", sheet(REV_B_CAD)),
    ]);
    for (const id of ["pdf-b", "L1"]) {
      const saved = model.elements[id];
      if (!saved) throw new Error(`Missing test record ${id}`);
      const removed = { ...model, elements: { ...model.elements, [id]: { ...saved, deleted: true } } };
      expect(() => crossCheckUnderlayPair(removed, ids, 1, 50)).toThrow(id === "L1" ? /host level/ : /linked vector drawing/);
    }
  });

  it("does not bridge a missing span between printed pieces", () => {
    const model = modelOf([
      ...place("cad-a", "a.dxf", "dxf", cad(ROOM)),
      ...place("pdf-a", "a.pdf", "pdf", sheet(ROOM)),
      ...place("cad-b", "b.dxf", "dxf", cad([...ROOM, [2000, 2000, 6000, 2000, "A-WALL"]])),
      ...place("pdf-b", "b.pdf", "pdf", sheet([...ROOM, [2000, 2000, 3950, 2000, "x"], [4050, 2000, 6000, 2000, "x"]])),
    ]);
    expect(crossCheckUnderlayPair(model, ids, 1, 50)).toMatchObject({ agreedCount: 0, cadOnlyCount: 1, sheetOnlyCount: 0 });
    expect(crossCheckUnderlayPair(model, ids, 1, 100)).toMatchObject({ agreedCount: 1, cadOnlyCount: 0, sheetOnlyCount: 0 });
  });

  it("does not mistake a short printed stub for a complete line, using reopened DXF and PDF bytes", async () => {
    const full: Line = [2000, 2000, 6000, 2000, "A-WALL"];
    const stub: Line = [3900, 2000, 4100, 2000, "A-WALL"];
    const exactPdf = async (rows: readonly Line[]) => {
      const file = await PDFDocument.create();
      const page = file.addPage([1191, 842]);
      const pt = (mm: number) => mm * 72 / 2540;
      for (const [x1, y1, x2, y2] of rows) {
        page.drawLine({ start: { x: pt(x1), y: pt(y1) }, end: { x: pt(x2), y: pt(y2) }, thickness: 1 });
      }
      return Buffer.from(await file.save()).toString("base64");
    };
    // Exercise the real PDF ESM loader, not a CommonJS transform of pdfjs.
    const inputBytes = await Promise.all([exactPdf(ROOM), exactPdf([...ROOM, stub])]);
    const parser = `
      import { readFileSync } from "node:fs";
      import { parseVectorPdf } from "./packages/bim-cad/src/read-pdf.ts";
      const result = [];
      for (const pdf of JSON.parse(readFileSync(0, "utf8"))) {
        result.push((await parseVectorPdf(Buffer.from(pdf, "base64"))).vectors);
      }
      console.log(JSON.stringify(result));
    `;
    const [beforePdf, afterPdf] = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", parser], {
      cwd: resolve(__dirname, "../../.."), input: JSON.stringify(inputBytes), encoding: "utf8", timeout: 60_000,
    })) as [UnderlayVectorData, UnderlayVectorData];
    const input = modelOf([
      ...place("cad-a", "before.dxf", "dxf", cad(ROOM)),
      ...place("pdf-a", "before.pdf", "pdf", beforePdf),
      ...place("cad-b", "after.dxf", "dxf", cad([...ROOM, full])),
      ...place("pdf-b", "after.pdf", "pdf", afterPdf),
    ]);
    const result = crossCheckUnderlayPair(input, ids, 1, 50);
    expect(result).toMatchObject({ agreedCount: 0, cadOnlyCount: 1, sheetOnlyCount: 0 });
  }, 90_000);

  it("refuses a swapped pair, a repeated drawing and a sheet on another plane, in plain words", () => {
    const onL2 = (commands: Command[]) => commands.map((c) => ({ ...c, levelId: "L2", placement: { kind: "level", levelId: "L2" } }) as Command);
    const model = modelOf([
      { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3000 } as Command,
      ...place("cad-a", "a.dxf", "dxf", cad(ROOM)),
      ...place("pdf-a", "a.pdf", "pdf", sheet(ROOM)),
      ...place("cad-b", "b.dxf", "dxf", cad(REV_B_CAD)),
      ...place("pdf-b", "b.pdf", "pdf", sheet(REV_B_CAD)),
      ...onL2(place("pdf-a2", "a2.pdf", "pdf", sheet(ROOM))),
      ...onL2(place("pdf-b2", "b2.pdf", "pdf", sheet(REV_B_CAD))),
    ]);
    expect(() => crossCheckUnderlayPair(model, { before: { cad: "pdf-a", sheet: "cad-a" }, after: ids.after }, 1, 50))
      .toThrow("a.pdf is a PDF file. Put each DWG or DXF file on the CAD side and its PDF on the sheet side.");
    expect(() => crossCheckUnderlayPair(model, { before: ids.before, after: { cad: "cad-a", sheet: "pdf-b" } }, 1, 50)).toThrow("Choose four different drawings");
    expect(() => crossCheckUnderlayPair(model, { before: { cad: "cad-a", sheet: "pdf-a2" }, after: { cad: "cad-b", sheet: "pdf-b2" } }, 1, 50))
      .toThrow("b.dxf and b2.pdf sit on different planes.");
    expect(() => crossCheckUnderlayPair(model, ids, 1, 0)).toThrow("positive distance");
  });
});
