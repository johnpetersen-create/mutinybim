/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { deflateRawSync, gzipSync } from "node:zlib";
import { asElementId, asRevision, DEFAULT_SETTINGS, type DeterminationElement, type ModelState } from "@permitzip/bim-kernel";
import { runMutiny, type MutinyIo } from "../src/cli";
import { modelFileText } from "../src/model-file";

const fixtures = path.resolve(__dirname, "../../bim-script/examples/fixtures");
const pdfBytes = readFileSync(path.join(fixtures, "g19-synthetic-drawing.pdf"));
const csvBytes = readFileSync(path.join(fixtures, "g19-synthetic-clearance-schedule.csv"));

const PDF_DIGEST = "sha256:3aa0540e0bc814c2abc5cba1f3f72d05ce1331b209602f7cffd44862d17d3b35";
const CSV_DIGEST = "sha384:b5f91f51b4a9d1876c6d4c4bd533a36d0867304719b26ea4eba3a532ffd22020c202a2bbb38f45506b0847a9b98dae2f";

function crc32(bytes: Uint8Array): number {
  let state = -1;
  for (const byte of bytes) {
    state ^= byte;
    for (let bit = 0; bit < 8; bit++) state = (state >>> 1) ^ (state & 1 ? 0xedb88320 : 0);
  }
  return (state ^ -1) >>> 0;
}

function makeSimpleXlsx(): Uint8Array {
  const SPREADSHEET = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const OPC_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
  const CONTENT_TYPES = "http://schemas.openxmlformats.org/package/2006/content-types";
  const parts: Record<string, string> = {
    "[Content_Types].xml": `<Types xmlns="${CONTENT_TYPES}"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="${OPC_REL}"><Relationship Id="r1" Type="${OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${SPREADSHEET}" xmlns:r="${OFFICE}"><sheets><sheet name="Clearances" sheetId="1" r:id="s1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${OPC_REL}"><Relationship Id="s1" Type="${OFFICE}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${SPREADSHEET}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>HIDDEN_HEADER</t></is></c></row><row r="2"><c r="B2"><v>915</v></c></row></sheetData></worksheet>`,
  };
  const contents: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  let dirLen = 0;
  for (const [k, v] of Object.entries(parts)) {
    const name = Buffer.from(k), bytes = Buffer.from(v), compressed = deflateRawSync(bytes), hash = crc32(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(hash, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(hash, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(bytes.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    contents.push(local, name, compressed);
    directory.push(central, name);
    offset += local.length + name.length + compressed.length;
    dirLen += central.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(directory.length / 2, 8); end.writeUInt16LE(directory.length / 2, 10); end.writeUInt32LE(dirLen, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...contents, ...directory, end]);
}

function makeSeededModel(xlsxBytes?: Uint8Array): Uint8Array {
  const xlsxDigest = xlsxBytes ? `sha256:${createHash("sha256").update(xlsxBytes).digest("hex")}` : undefined;
  const det: DeterminationElement = {
    id: asElementId("det-g019-clearance"),
    kind: "determination",
    version: 1,
    authoredRev: {},
    determination: {
      subject: { kind: "model" },
      key: "demo.g019_clearance",
      title: "Synthetic clearance, with its sources",
      value: 950,
      unit: "mm",
      inputs: [
        {
          key: "drawing.clearance", value: 950, unit: "mm",
          evidence: { assetRef: "g19-synthetic-drawing.pdf", digest: PDF_DIGEST, reading: "direct", locator: { kind: "pdf_page", page: 2, region: { left: 0.1, top: 0.2, right: 0.7, bottom: 0.32 } } },
        },
        {
          key: "schedule.clearance", value: 900, unit: "mm",
          evidence: { assetRef: "g19-synthetic-clearance-schedule.csv", digest: CSV_DIGEST, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B2" } },
        },
        {
          key: "schedule.clearance", value: 925, unit: "mm",
          evidence: { assetRef: "g19-synthetic-clearance-schedule.csv", digest: CSV_DIGEST, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B3" } },
        },
        ...(xlsxDigest ? [{
          key: "workbook.clearance", value: 915, unit: "mm",
          evidence: { assetRef: "clearances.xlsx", digest: xlsxDigest, reading: "direct" as const, locator: { kind: "worksheet_cells" as const, sheet: "Clearances", range: "B2" } },
        }] : []),
      ],
      evidence: [{ assetRef: "g19-synthetic-drawing.pdf", digest: PDF_DIGEST, reading: "direct", locator: { kind: "pdf_page", page: 2 } }],
      reasoning: "Synthetic test fixture.",
      decidedBy: "Test",
      status: "recorded",
      confidence: "medium",
    },
  };
  const state: ModelState = { modelId: "evidence-cli-test", revision: asRevision(1), elements: { [det.id]: det }, connections: [], settings: DEFAULT_SETTINGS };
  return new TextEncoder().encode(modelFileText(state));
}

function makeIo(files: Map<string, Uint8Array>) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const writes: string[] = [];
  const io: MutinyIo = {
    repoRoot: ".",
    readFile: async (p) => {
      const b = files.get(p);
      if (!b) throw new Error(`Missing ${p}`);
      return b;
    },
    readFileIfExists: async (p) => files.get(p) ?? null,
    writeFile: async (p, b) => { writes.push(p); files.set(p, b); },
    stdout: (t) => stdout.push(t),
    stderr: (t) => stderr.push(t),
  };
  return { io, stdout, stderr, writes };
}

test("mutiny evidence lists citations without opening any local files", async () => {
  const modelBytes = makeSeededModel();
  const files = new Map<string, Uint8Array>([["model.json", modelBytes]]);
  const { io, stdout, stderr, writes } = makeIo(files);

  expect(await runMutiny(["evidence", "model.json", "det-g019-clearance", "--json"], io)).toBe(0);
  expect(stderr).toEqual([]);
  expect(writes).toEqual([]);
  const parsed = JSON.parse(stdout.join(""));
  expect(parsed).toMatchObject({ recordId: "det-g019-clearance", sourceBytes: "not_opened", openedCount: 0, unreadableOpenedCount: 0 });
  expect(parsed.rows).toHaveLength(4);
  expect(parsed.rows.every((r: { source: { status: string } }) => r.source.status === "not_opened")).toBe(true);
});

test("mutiny evidence verifies local PDF, CSV, and XLSX assets and prints ONLY cited page/cells without editing model", async () => {
  const xlsxBytes = makeSimpleXlsx();
  const modelBytes = makeSeededModel(xlsxBytes);
  const files = new Map<string, Uint8Array>([
    ["model.json", modelBytes],
    ["/local/drawing.pdf", pdfBytes],
    ["/local/schedule.csv", csvBytes],
    ["/local/clearances.xlsx", xlsxBytes],
  ]);

  const jsonRun = makeIo(files);
  expect(await runMutiny([
    "evidence", "model.json", "det-g019-clearance",
    "--asset", "g19-synthetic-drawing.pdf=/local/drawing.pdf",
    "--asset", "g19-synthetic-clearance-schedule.csv=/local/schedule.csv",
    "--asset", "clearances.xlsx=/local/clearances.xlsx",
    "--json",
  ], jsonRun.io)).toBe(0);
  expect(jsonRun.stderr).toEqual([]);
  expect(jsonRun.writes).toEqual([]);
  expect(files.get("model.json")).toBe(modelBytes);

  const report = JSON.parse(jsonRun.stdout.join(""));
  expect(report).toMatchObject({ sourceBytes: "local_verified", openedCount: 5, unreadableOpenedCount: 0 });
  expect(report.rows[0].source).toMatchObject({ status: "verified", excerpt: { kind: "pdf_page", page: 2, pageCount: 2, pageText: "Clearance 950 mm" } });
  expect(report.rows[1].source).toMatchObject({ status: "verified", excerpt: { kind: "worksheet_cells", format: "csv", range: "B2", cells: [{ cell: "B2", display: "900" }] } });
  expect(report.rows[2].source).toMatchObject({ status: "verified", excerpt: { kind: "worksheet_cells", format: "csv", range: "B3", cells: [{ cell: "B3", display: "925" }] } });
  expect(report.rows[3].source).toMatchObject({ status: "verified", excerpt: { kind: "worksheet_cells", format: "xlsx", range: "B2", cells: [{ cell: "B2", display: "915" }] } });
  expect(jsonRun.stdout.join("")).not.toContain("HIDDEN_HEADER");
  expect(jsonRun.stdout.join("")).not.toContain("Synthetic sheet cover");

  const humanRun = makeIo(files);
  expect(await runMutiny([
    "evidence", "model.json", "det-g019-clearance",
    "--asset", "g19-synthetic-drawing.pdf=/local/drawing.pdf",
    "--asset", "g19-synthetic-clearance-schedule.csv=/local/schedule.csv",
  ], humanRun.io)).toBe(0);
  const text = humanRun.stdout.join("");
  expect(text).toContain("Record det-g019-clearance");
  expect(text).toContain("Clearance 950 mm");
  expect(text).toContain("B2 = 900");
  expect(text).toContain("B3 = 925");
});

test("mutiny evidence reports Unreadable and exits 1 when a local file's digest does not match", async () => {
  const modelBytes = makeSeededModel();
  const wrongSchedule = new TextEncoder().encode("Source,Clearance mm\nTAMPERED_SECRET,777\nRow B,888\n");
  const files = new Map<string, Uint8Array>([
    ["model.json", modelBytes],
    ["/local/wrong.csv", wrongSchedule],
  ]);

  const human = makeIo(files);
  expect(await runMutiny([
    "evidence", "model.json", "det-g019-clearance",
    "--asset", "g19-synthetic-clearance-schedule.csv=/local/wrong.csv",
  ], human.io)).toBe(1);
  const outText = human.stdout.join("");
  expect(outText).toContain("Unreadable");
  expect(outText).not.toContain("TAMPERED_SECRET");
  expect(outText).not.toContain("777");

  const jsonRun = makeIo(files);
  expect(await runMutiny([
    "evidence", "model.json", "det-g019-clearance",
    "--asset", "g19-synthetic-clearance-schedule.csv=/local/wrong.csv",
    "--json",
  ], jsonRun.io)).toBe(1);
  const report = JSON.parse(jsonRun.stdout.join(""));
  expect(report).toMatchObject({ sourceBytes: "local_unreadable", openedCount: 2, unreadableOpenedCount: 2 });
  expect(report.rows[1].source).toMatchObject({ status: "unreadable", label: "Unreadable", code: "digest_mismatch" });
  expect(jsonRun.stdout.join("")).not.toContain("TAMPERED_SECRET");
});

test("mutiny evidence refuses unknown record, missing model, and malformed --asset flags", async () => {
  const modelBytes = makeSeededModel();
  const files = new Map<string, Uint8Array>([["model.json", modelBytes]]);

  const badRec = makeIo(files);
  expect(await runMutiny(["evidence", "model.json", "no-such-record"], badRec.io)).toBe(1);
  expect(badRec.stderr.join("")).toContain('No record "no-such-record"');

  const badAsset = makeIo(files);
  expect(await runMutiny(["evidence", "model.json", "det-g019-clearance", "--asset", "no-equals"], badAsset.io)).toBe(2);
  expect(badAsset.stderr.join("")).toContain("--asset must be <ref>=<file>");
});

test("mutiny evidence supports .json.gz models, reports missing local files, partial --asset, unused refs, and malformed CSV fail-closed", async () => {
  const modelBytes = makeSeededModel();
  const gzModelBytes = new Uint8Array(gzipSync(modelBytes));
  const files = new Map<string, Uint8Array>([
    ["model.json.gz", gzModelBytes],
    ["/local/drawing.pdf", pdfBytes],
  ]);

  // Gzipped model + partial --asset + unused --asset
  const partialRun = makeIo(files);
  expect(await runMutiny([
    "evidence", "model.json.gz", "det-g019-clearance",
    "--asset", "g19-synthetic-drawing.pdf=/local/drawing.pdf",
    "--asset", "unused-ref.pdf=/local/drawing.pdf",
    "--json",
  ], partialRun.io)).toBe(0);
  const partialReport = JSON.parse(partialRun.stdout.join(""));
  expect(partialReport).toMatchObject({
    sourceBytes: "local_verified",
    openedCount: 2,
    unreadableOpenedCount: 0,
    unusedAssets: ["unused-ref.pdf"],
  });
  expect(partialReport.rows[0].source.status).toBe("verified");
  expect(partialReport.rows[1].source.status).toBe("not_opened");
  expect(partialReport.rows[2].source.status).toBe("not_opened");

  // Missing local file exits 1 with code: "missing_file"
  const missingFileRun = makeIo(files);
  expect(await runMutiny([
    "evidence", "model.json.gz", "det-g019-clearance",
    "--asset", "g19-synthetic-clearance-schedule.csv=/local/does-not-exist.csv",
    "--json",
  ], missingFileRun.io)).toBe(1);
  const missingReport = JSON.parse(missingFileRun.stdout.join(""));
  expect(missingReport.rows[1].source).toMatchObject({
    status: "unreadable",
    label: "Unreadable",
    code: "missing_file",
  });

  // Digest-matched malformed CSV ("A"B) fails closed as parse_error and exits 1
  const badCsv = new TextEncoder().encode('"A"B,900\n');
  const badCsvDigest = `sha384:${createHash("sha384").update(badCsv).digest("hex")}`;
  const badCsvDet: DeterminationElement = {
    id: asElementId("det-malformed-csv"),
    kind: "determination",
    version: 1,
    authoredRev: {},
    determination: {
      subject: { kind: "model" },
      key: "demo.malformed_csv",
      title: "Malformed CSV test",
      value: 900,
      unit: "mm",
      inputs: [
        {
          key: "schedule.clearance",
          value: 900,
          unit: "mm",
          evidence: {
            assetRef: "malformed.csv",
            digest: badCsvDigest,
            reading: "direct",
            locator: { kind: "worksheet_cells", sheet: "Clearances", range: "A1" },
          },
        },
      ],
      reasoning: "Dot QA malformed CSV control.",
      decidedBy: "Test",
      status: "recorded",
      confidence: "medium",
    },
  };
  const badCsvModel: ModelState = {
    modelId: "malformed-csv-test",
    revision: asRevision(1),
    elements: { [badCsvDet.id]: badCsvDet },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const csvFiles = new Map<string, Uint8Array>([
    ["bad-csv.model.json", new TextEncoder().encode(modelFileText(badCsvModel))],
    ["/local/malformed.csv", badCsv],
  ]);
  const badCsvRun = makeIo(csvFiles);
  expect(await runMutiny([
    "evidence", "bad-csv.model.json", "det-malformed-csv",
    "--asset", "malformed.csv=/local/malformed.csv",
    "--json",
  ], badCsvRun.io)).toBe(1);
  const badCsvReport = JSON.parse(badCsvRun.stdout.join(""));
  expect(badCsvReport.rows[0].source).toMatchObject({
    status: "unreadable",
    label: "Unreadable",
    code: "parse_error",
  });
  expect(badCsvRun.stdout.join("")).not.toContain('"display":"AB"');
});
