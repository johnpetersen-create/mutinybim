/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import type { DocumentEvidenceAnchor } from "@permitzip/bim-kernel";
import { openExactSourceEvidence } from "../src/exact-source";
import { readXlsxCellRange } from "../src/xlsx-workbook";

const fixtures = path.resolve(__dirname, "../../bim-script/examples/fixtures");
const subtle = webcrypto.subtle as unknown as Pick<SubtleCrypto, "digest">;

const SPREADSHEET = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const OPC_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const CONTENT_TYPES = "http://schemas.openxmlformats.org/package/2006/content-types";

function crc32(bytes: Uint8Array): number {
  let state = -1;
  for (const byte of bytes) {
    state ^= byte;
    for (let bit = 0; bit < 8; bit++) state = (state >>> 1) ^ (state & 1 ? 0xedb88320 : 0);
  }
  return (state ^ -1) >>> 0;
}

function zip(parts: Readonly<Record<string, string>>): Uint8Array {
  const contents: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  let directoryLength = 0;
  for (const [nameText, source] of Object.entries(parts)) {
    const name = Buffer.from(nameText);
    const bytes = Buffer.from(source);
    const compressed = deflateRawSync(bytes);
    const hash = crc32(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(hash, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(hash, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    contents.push(local, name, compressed);
    directory.push(central, name);
    offset += local.length + name.length + compressed.length;
    directoryLength += central.length + name.length;
  }
  const end = Buffer.alloc(22);
  const count = directory.length / 2;
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directoryLength, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...contents, ...directory, end]);
}

function makeWorkbook(): Uint8Array {
  const rels = (rows: string) => `<Relationships xmlns="${OPC_REL}">${rows}</Relationships>`;
  const rel = (kind: string, id: string, href: string) => `<Relationship Id="${id}" Type="${OFFICE}/${kind}" Target="${href}"/>`;
  const sheetXml = `<worksheet xmlns="${SPREADSHEET}"><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>SECRET_HEADER</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>Schedule rev A</t></is></c><c r="B2"><v>900</v></c><c r="C2"><f>B2+50</f><v>950</v></c></row>
    <row r="3"><c r="A3" t="inlineStr"><is><t>Schedule rev B</t></is></c><c r="B3"><v>925</v></c><c r="C3" t="b"><v>1</v></c></row>
    <row r="4"><c r="A4" t="inlineStr"><is><t>OUTSIDE_ROW_SECRET</t></is></c><c r="B4"><v>9999</v></c></row>
  </sheetData></worksheet>`;
  const otherSheet = `<worksheet xmlns="${SPREADSHEET}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>OTHER_SHEET_SECRET</t></is></c></row></sheetData></worksheet>`;
  return zip({
    "[Content_Types].xml": `<Types xmlns="${CONTENT_TYPES}"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
    "_rels/.rels": rels(rel("officeDocument", "r1", "xl/workbook.xml")),
    "xl/workbook.xml": `<workbook xmlns="${SPREADSHEET}" xmlns:r="${OFFICE}"><sheets><sheet name="Clearances" sheetId="1" r:id="s1"/><sheet name="PrivateNotes" sheetId="2" r:id="s2"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": rels(rel("worksheet", "s1", "worksheets/sheet1.xml") + rel("worksheet", "s2", "worksheets/sheet2.xml") + rel("sharedStrings", "ss", "sharedStrings.xml")),
    "xl/worksheets/sheet1.xml": sheetXml,
    "xl/worksheets/sheet2.xml": otherSheet,
    "xl/sharedStrings.xml": `<sst xmlns="${SPREADSHEET}"><si><t>Source</t></si><si><t>Clearance mm</t></si></sst>`,
  });
}

const sha256 = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const sha384 = (bytes: Uint8Array) => `sha384:${createHash("sha384").update(bytes).digest("hex")}`;

describe("shared bim-sheets XLSX cell range reader", () => {
  test("extracts ONLY the cited cell range without formulas or neighboring/other-sheet leakage", () => {
    const bytes = makeWorkbook();
    const single = readXlsxCellRange(bytes, "Clearances", "B3");
    expect(single.sheet).toBe("Clearances");
    expect(single.range).toBe("B3");
    expect(single.cells).toEqual([{ cell: "B3", row: 3, column: 2, value: { kind: "number", raw: "925" }, display: "925" }]);

    const rect = readXlsxCellRange(bytes, "Clearances", "$A$2:$C$3");
    expect(rect.range).toBe("A2:C3");
    expect(rect.cells.map((c) => [c.cell, c.value.kind, c.display])).toEqual([
      ["A2", "text", "Schedule rev A"],
      ["B2", "number", "900"],
      ["C2", "formula", "(formula)"],
      ["A3", "text", "Schedule rev B"],
      ["B3", "number", "925"],
      ["C3", "boolean", "TRUE"],
    ]);
    const serialized = JSON.stringify(rect);
    expect(serialized).not.toContain("SECRET_HEADER");
    expect(serialized).not.toContain("OUTSIDE_ROW_SECRET");
    expect(serialized).not.toContain("OTHER_SHEET_SECRET");
    expect(serialized).not.toContain("9999");
  });

  test("rejects missing sheet and oversized excerpt range", () => {
    const bytes = makeWorkbook();
    expect(() => readXlsxCellRange(bytes, "NoSuchSheet", "A1")).toThrow("no unique worksheet");
    expect(() => readXlsxCellRange(bytes, "Clearances", "A1:Z100")).toThrow("excerpt limit");
  });
});

describe("openExactSourceEvidence fail-closed digest gate & minimal extraction", () => {
  test("opens G-019 synthetic PDF page 2 only (SHA-256) and refuses mismatched bytes or out-of-range page", async () => {
    const bytes = readFileSync(path.join(fixtures, "g19-synthetic-drawing.pdf"));
    const region = { left: 0.1, top: 0.2, right: 0.7, bottom: 0.32 } as const;
    const anchor: DocumentEvidenceAnchor = {
      assetRef: "g19-synthetic-drawing.pdf",
      digest: "sha256:3aa0540e0bc814c2abc5cba1f3f72d05ce1331b209602f7cffd44862d17d3b35",
      reading: "direct",
      locator: { kind: "pdf_page", page: 2, region },
    };

    const verified = await openExactSourceEvidence(anchor, bytes, { subtle });
    expect(verified).toMatchObject({
      status: "verified",
      assetRef: anchor.assetRef,
      digest: anchor.digest,
      byteLength: bytes.length,
      excerpt: {
        kind: "pdf_page",
        page: 2,
        pageCount: 2,
        region,
        pageText: "Clearance 950 mm",
      },
    });
    expect(JSON.stringify(verified)).not.toContain("Synthetic sheet cover");

    const tampered = Uint8Array.from(bytes);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1]! ^ 0x01) & 0xff;
    const mismatch = await openExactSourceEvidence(anchor, tampered, { subtle });
    expect(mismatch).toMatchObject({ status: "unreadable", label: "Unreadable", code: "digest_mismatch" });
    expect(JSON.stringify(mismatch)).not.toContain("Clearance 950 mm");

    const outOfRange = await openExactSourceEvidence({ ...anchor, locator: { kind: "pdf_page", page: 5 } }, bytes, { subtle });
    expect(outOfRange).toMatchObject({ status: "unreadable", label: "Unreadable", code: "out_of_range" });
  });

  test("opens G-019 synthetic CSV schedule (SHA-384) returning ONLY the cited cell and refusing tampered bytes", async () => {
    const bytes = readFileSync(path.join(fixtures, "g19-synthetic-clearance-schedule.csv"));
    const anchorB2: DocumentEvidenceAnchor = {
      assetRef: "g19-synthetic-clearance-schedule.csv",
      digest: "sha384:b5f91f51b4a9d1876c6d4c4bd533a36d0867304719b26ea4eba3a532ffd22020c202a2bbb38f45506b0847a9b98dae2f",
      reading: "direct",
      locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B2" },
    };

    const resB2 = await openExactSourceEvidence(anchorB2, bytes, { subtle });
    expect(resB2).toMatchObject({
      status: "verified",
      excerpt: {
        kind: "worksheet_cells",
        format: "csv",
        sheet: "Clearances",
        range: "B2",
        cells: [{ cell: "B2", row: 2, column: 2, value: { kind: "number", raw: "900" }, display: "900" }],
      },
    });
    expect(JSON.stringify(resB2)).not.toContain("925");
    expect(JSON.stringify(resB2)).not.toContain("Schedule rev A");

    const resB3 = await openExactSourceEvidence({ ...anchorB2, locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B3" } }, bytes, { subtle });
    expect(resB3).toMatchObject({
      status: "verified",
      excerpt: { cells: [{ cell: "B3", display: "925" }] },
    });

    const tampered = Buffer.from("Source,Clearance mm\nSchedule rev A,999\nSchedule rev B,925\n");
    const bad = await openExactSourceEvidence(anchorB2, tampered, { subtle });
    expect(bad).toMatchObject({ status: "unreadable", label: "Unreadable", code: "digest_mismatch" });
    expect(JSON.stringify(bad)).not.toContain("999");

    const oob = await openExactSourceEvidence({ ...anchorB2, locator: { kind: "worksheet_cells", sheet: "Clearances", range: "Z99" } }, bytes, { subtle });
    expect(oob).toMatchObject({ status: "unreadable", label: "Unreadable", code: "out_of_range" });
  });

  test("opens digest-verified XLSX workbook (SHA-256 and SHA-384) returning ONLY cited cells", async () => {
    const bytes = makeWorkbook();
    for (const digest of [sha256(bytes), sha384(bytes)]) {
      const anchor: DocumentEvidenceAnchor = {
        assetRef: "clearances.xlsx",
        digest,
        reading: "direct",
        locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B2:B3" },
      };
      const verified = await openExactSourceEvidence(anchor, bytes, { subtle });
      expect(verified).toMatchObject({
        status: "verified",
        excerpt: {
          kind: "worksheet_cells",
          format: "xlsx",
          sheet: "Clearances",
          range: "B2:B3",
          cells: [
            { cell: "B2", display: "900" },
            { cell: "B3", display: "925" },
          ],
        },
      });
      expect(JSON.stringify(verified)).not.toContain("SECRET_HEADER");
      expect(JSON.stringify(verified)).not.toContain("OUTSIDE_ROW_SECRET");
      expect(JSON.stringify(verified)).not.toContain("OTHER_SHEET_SECRET");
    }

    const tampered = Uint8Array.from(bytes);
    tampered[0] = 0x00;
    const mismatch = await openExactSourceEvidence(
      { assetRef: "clearances.xlsx", digest: sha256(bytes), reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B2" } },
      tampered,
      { subtle },
    );
    expect(mismatch).toMatchObject({ status: "unreadable", label: "Unreadable", code: "digest_mismatch" });
  });

  test("refuses empty files and invalid digests fail-closed", async () => {
    const anchor: DocumentEvidenceAnchor = {
      assetRef: "empty.pdf",
      digest: `sha256:${"a".repeat(64)}`,
      reading: "direct",
      locator: { kind: "pdf_page", page: 1 },
    };
    expect(await openExactSourceEvidence(anchor, new Uint8Array(), { subtle })).toMatchObject({
      status: "unreadable",
      label: "Unreadable",
      code: "empty_file",
    });
    expect(await openExactSourceEvidence({ ...anchor, digest: "md5:1234" }, new Uint8Array([1, 2, 3]), { subtle })).toMatchObject({
      status: "unreadable",
      label: "Unreadable",
      code: "unsupported_digest",
    });
  });

  test("enforces strict RFC 4180 CSV quote parsing (Dot QA fail-closed controls)", async () => {
    const makeAnchor = (bytes: Uint8Array, range = "A1"): DocumentEvidenceAnchor => ({
      assetRef: "schedule.csv",
      digest: sha384(bytes),
      reading: "direct",
      locator: { kind: "worksheet_cells", sheet: "Clearances", range },
    });

    // Malformed: trailing character after closing quote ("A"B) must fail closed as parse_error, not yield "AB".
    const trailingAfterQuote = Buffer.from('"A"B,900\n');
    const trailingRes = await openExactSourceEvidence(makeAnchor(trailingAfterQuote, "A1"), trailingAfterQuote, { subtle });
    expect(trailingRes).toMatchObject({ status: "unreadable", label: "Unreadable", code: "parse_error" });
    expect(JSON.stringify(trailingRes)).not.toContain("900");

    // Malformed: trailing space after closing quote ("A" ) must fail closed as parse_error.
    const trailingSpace = Buffer.from('"A" ,900\n');
    expect(await openExactSourceEvidence(makeAnchor(trailingSpace, "A1"), trailingSpace, { subtle })).toMatchObject({
      status: "unreadable",
      label: "Unreadable",
      code: "parse_error",
    });

    // Malformed: unescaped quote inside unquoted field (abc"def) must fail closed as parse_error.
    const unescapedQuote = Buffer.from('abc"def,900\n');
    const unescapedRes = await openExactSourceEvidence(makeAnchor(unescapedQuote, "A1"), unescapedQuote, { subtle });
    expect(unescapedRes).toMatchObject({ status: "unreadable", label: "Unreadable", code: "parse_error" });
    expect(JSON.stringify(unescapedRes)).not.toContain("abc");

    // Malformed: unterminated quoted field must fail closed as parse_error.
    const unterminated = Buffer.from('"unclosed,900\n');
    expect(await openExactSourceEvidence(makeAnchor(unterminated, "A1"), unterminated, { subtle })).toMatchObject({
      status: "unreadable",
      label: "Unreadable",
      code: "parse_error",
    });

    // Valid RFC 4180 escaped quotes ("A""B" -> A"B), quoted commas, and empty quoted cells ("").
    const validEscaped = Buffer.from('"A""B","Clearance, min",""\r\n900,925,SECRET\r\n');
    const validRes = await openExactSourceEvidence(makeAnchor(validEscaped, "A1:C1"), validEscaped, { subtle });
    expect(validRes).toMatchObject({
      status: "verified",
      excerpt: {
        kind: "worksheet_cells",
        format: "csv",
        sheet: "Clearances",
        range: "A1:C1",
        cells: [
          { cell: "A1", row: 1, column: 1, value: { kind: "text", raw: 'A"B' }, display: 'A"B' },
          { cell: "B1", row: 1, column: 2, value: { kind: "text", raw: "Clearance, min" }, display: "Clearance, min" },
          { cell: "C1", row: 1, column: 3, value: { kind: "blank" }, display: "" },
        ],
      },
    });
    expect(JSON.stringify(validRes)).not.toContain("SECRET");
  });

  test("verifies image_region (PNG, JPEG, GIF) and refuses tampered bytes, non-image bytes, and invalid regions", async () => {
    const region = { left: 0.1, top: 0.2, right: 0.6, bottom: 0.8 } as const;

    // Minimal valid PNG signature + IHDR chunk (320x240)
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 0);
    const pngView = new DataView(png.buffer);
    pngView.setUint32(16, 320, false);
    pngView.setUint32(20, 240, false);

    for (const digest of [sha256(png), sha384(png)]) {
      const verified = await openExactSourceEvidence(
        { assetRef: "detail.png", digest, reading: "direct", locator: { kind: "image_region", region } },
        png,
        { subtle },
      );
      expect(verified).toMatchObject({
        status: "verified",
        assetRef: "detail.png",
        digest,
        byteLength: png.length,
        excerpt: { kind: "image_region", mimeType: "image/png", widthPx: 320, heightPx: 240, region },
      });
    }

    // Minimal valid JPEG with SOF0 marker (640x480)
    const jpeg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xc0, 0x00, 0x0b, // SOF0, length 11
      0x08, // precision
      0x01, 0xe0, // height = 480
      0x02, 0x80, // width = 640
      0x01, 0x01, 0x11, 0x00,
      0xff, 0xd9, // EOI
    ]);
    expect(
      await openExactSourceEvidence(
        { assetRef: "photo.jpg", digest: sha384(jpeg), reading: "direct", locator: { kind: "image_region", region } },
        jpeg,
        { subtle },
      ),
    ).toMatchObject({
      status: "verified",
      excerpt: { kind: "image_region", mimeType: "image/jpeg", widthPx: 640, heightPx: 480, region },
    });

    // Minimal valid GIF89a (100x50)
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x64, 0x00, 0x32, 0x00]);
    expect(
      await openExactSourceEvidence(
        { assetRef: "diagram.gif", digest: sha256(gif), reading: "direct", locator: { kind: "image_region", region } },
        gif,
        { subtle },
      ),
    ).toMatchObject({
      status: "verified",
      excerpt: { kind: "image_region", mimeType: "image/gif", widthPx: 100, heightPx: 50, region },
    });

    // Tampered PNG refused as digest_mismatch
    const tamperedPng = Uint8Array.from(png);
    tamperedPng[23] = ((tamperedPng[23] ?? 0) ^ 1) & 0xff;
    expect(
      await openExactSourceEvidence(
        { assetRef: "detail.png", digest: sha384(png), reading: "direct", locator: { kind: "image_region", region } },
        tamperedPng,
        { subtle },
      ),
    ).toMatchObject({ status: "unreadable", label: "Unreadable", code: "digest_mismatch" });

    // Non-image bytes with matching digest refused as parse_error
    const notImage = Buffer.from("not an image file");
    expect(
      await openExactSourceEvidence(
        { assetRef: "fake.png", digest: sha384(notImage), reading: "direct", locator: { kind: "image_region", region } },
        notImage,
        { subtle },
      ),
    ).toMatchObject({ status: "unreadable", label: "Unreadable", code: "parse_error" });

    // Invalid region bounds refused as invalid_locator
    expect(
      await openExactSourceEvidence(
        {
          assetRef: "detail.png",
          digest: sha384(png),
          reading: "direct",
          locator: { kind: "image_region", region: { left: 0.8, top: 0.2, right: 0.2, bottom: 0.8 } },
        },
        png,
        { subtle },
      ),
    ).toMatchObject({ status: "unreadable", label: "Unreadable", code: "invalid_locator" });

    // Invalid PDF region bounds and invalid worksheet range refused as invalid_locator
    const pdfBytes = readFileSync(path.join(fixtures, "g19-synthetic-drawing.pdf"));
    expect(
      await openExactSourceEvidence(
        {
          assetRef: "g19-synthetic-drawing.pdf",
          digest: sha256(pdfBytes),
          reading: "direct",
          locator: { kind: "pdf_page", page: 1, region: { left: -0.1, top: 0, right: 0.5, bottom: 0.5 } },
        },
        pdfBytes,
        { subtle },
      ),
    ).toMatchObject({ status: "unreadable", label: "Unreadable", code: "invalid_locator" });

    const csvBytes = Buffer.from("A,B\n1,2\n");
    expect(
      await openExactSourceEvidence(
        {
          assetRef: "bad-range.csv",
          digest: sha384(csvBytes),
          reading: "direct",
          locator: { kind: "worksheet_cells", sheet: "Clearances", range: "NOT_A_RANGE" },
        },
        csvBytes,
        { subtle },
      ),
    ).toMatchObject({ status: "unreadable", label: "Unreadable", code: "invalid_locator" });
  });
});
