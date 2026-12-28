/** @jest-environment node */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { reviewStyledGantt, type StyledGanttEvidence, type StyledGanttLayout } from "@permitzip/bim-kernel/schedules";
import { documents, kitExample } from "@permitzip/bim-script";
import { runMutiny } from "../src/cli";
import { runStyledGanttCommand } from "../src/styled-gantt";
import { readXlsxGanttEvidence } from "../src/xlsx-gantt-workbook";

const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRelationships = "http://schemas.openxmlformats.org/package/2006/relationships";
const contentTypes = "http://schemas.openxmlformats.org/package/2006/content-types";
const types = `<Types xmlns="${contentTypes}"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`;

function checksum(bytes: Uint8Array): number {
  let state = -1;
  for (const byte of bytes) {
    state ^= byte;
    for (let bit = 0; bit < 8; bit++) state = (state >>> 1) ^ ((state & 1) ? 0xedb88320 : 0);
  }
  return (state ^ -1) >>> 0;
}

function zip(parts: Readonly<Record<string, string>>, invalidChecksum?: string): Uint8Array {
  const contents: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0, directoryLength = 0;
  for (const [part, source] of Object.entries(parts)) {
    const name = Buffer.from(part), bytes = Buffer.from(source), compressed = deflateRawSync(bytes);
    const hash = (checksum(bytes) + (invalidChecksum === part ? 1 : 0)) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(hash, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(hash, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    contents.push(local, name, compressed); directory.push(central, name);
    offset += local.length + name.length + compressed.length;
    directoryLength += central.length + name.length;
  }
  const end = Buffer.alloc(22), count = directory.length / 2;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(directoryLength, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...contents, ...directory, end]);
}

type FixtureOptions = { readonly axis1904?: boolean; readonly extraSheetXml?: string; readonly worksheetTarget?: string; readonly invalidChecksum?: string; readonly dtd?: boolean };

function workbook(sheetData: string, options: FixtureOptions = {}) {
  const rels = (rows: string) => `<Relationships xmlns="${packageRelationships}">${rows}</Relationships>`;
  const target = options.worksheetTarget ?? "worksheets/task-grid.xml";
  const relation = (kind: string, id: string, href: string, external = false) => `<Relationship Id="${id}" Type="${office}/${kind}" Target="${href}"${external ? ' TargetMode="External"' : ""}/>`;
  const solid = (fg: string) => `<fill><patternFill patternType="solid"><fgColor ${fg}/></patternFill></fill>`;
  return zip({
    "[Content_Types].xml": types,
    "_rels/.rels": rels(relation("officeDocument", "r1", "xl/workbook.xml")),
    "xl/workbook.xml": `${options.dtd ? '<!DOCTYPE workbook SYSTEM "file:///not-read">' : ""}<workbook xmlns="${spreadsheet}" xmlns:r="${office}"><workbookPr date1904="${options.axis1904 ? "true" : "false"}"/><sheets><sheet name="Program" sheetId="1" r:id="grid"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": rels(relation("worksheet", "grid", target, Boolean(options.worksheetTarget)) + relation("styles", "st", "styles.xml") + relation("sharedStrings", "ss", "sharedStrings.xml")),
    "xl/worksheets/task-grid.xml": `<worksheet xmlns="${spreadsheet}"><sheetData>${sheetData}</sheetData>${options.extraSheetXml ?? ""}</worksheet>`,
    "xl/styles.xml": `<styleSheet xmlns="${spreadsheet}"><fills><fill><patternFill patternType="none"/></fill>${solid('rgb="FF1D66B1"')}${solid('rgb="00FCC42D"')}${solid('theme="4"')}${solid('rgb="FF889199"')}${solid('rgb="FF1D66B1" tint="0.25"')}</fills><cellStyleXfs><xf fillId="0"/><xf fillId="1"/></cellStyleXfs><cellXfs>${[0, 1, 2, 3, 4, 5].map((id) => `<xf fillId="${id}" xfId="0"/>`).join("")}<xf fillId="0" xfId="1"/></cellXfs></styleSheet>`,
    "xl/sharedStrings.xml": `<sst xmlns="${spreadsheet}"><si><r><t>Rough </t></r><r><t>services</t></r></si></sst>`,
  }, options.invalidChecksum);
}

const legend = [{ rgb: "#1d66b1", label: "Installation" }, { rgb: "FCC42D", label: "Procurement" }];
const monthly: StyledGanttLayout = { sheet: "Program", range: "B5:H6", labelColumn: "A", dateRow: 2, period: "month", legend, stageByRow: { 5: "stage-rough" } };
const weeks: StyledGanttLayout = { sheet: "Program", range: "B5:E5", labelColumn: "A", dateRow: 2, period: "week", legend };

const inline = (ref: string, value: string) => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
const fill = (ref: string, style = 1) => `<c r="${ref}" s="${style}"/>`;
const serial1900 = (year: number, zeroBasedMonth: number, day: number) => (Date.UTC(year, zeroBasedMonth, day) - Date.UTC(1899, 11, 30)) / 86_400_000;
const serial1904 = (year: number, zeroBasedMonth: number, day: number) => (Date.UTC(year, zeroBasedMonth, day) - Date.UTC(1904, 0, 1)) / 86_400_000;
const number = (ref: string, value: number) => `<c r="${ref}"><v>${value}</v></c>`;

function monthFixture(options?: FixtureOptions) {
  const axis = "BCDEFGH".split("").map((col, i) => number(`${col}2`, serial1900(2026, i, 1))).join("");
  return workbook(`<row r="2">${axis}</row><row r="5"><c r="A5" t="s"><v>0</v></c>${fill("B5")}${fill("C5")}${fill("E5")}${fill("F5", 2)}${fill("G5", 3)}${fill("H5", 4)}</row><row r="6" s="1">${inline("A6", "Cutover")}${fill("C6", 6)}${fill("D6", 5)}${fill("H6", 2)}</row>`, options);
}

test("monthly native cell fills yield separate planned bands with exact workbook and cell citations", () => {
  const bytes = monthFixture();
  const evidence = readXlsxGanttEvidence(bytes, monthly);
  const review = reviewStyledGantt(evidence, monthly);
  expect(review.workbook).toEqual({ format: "mutiny-styled-gantt-cells-v1", workbookSha256: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, byteLength: bytes.length,
    sheet: "Program", sheetPart: "xl/worksheets/task-grid.xml", dateSystem: "1900", scope: { range: "B5:H6", labelColumn: 1, dateRow: 2 } });
  expect(evidence.cells.F5?.fill).toEqual({ kind: "solid", argb: "00FCC42D", rgb: "FCC42D", style: 2 });
  expect(review.rows[0]).toMatchObject({ label: "Rough services", labelCell: "A5", stageId: "stage-rough", bands: [
    { start: "2026-01-01", endExclusive: "2026-03-01", label: "Installation", sourceCells: ["B5", "C5"], confidence: "explicit_fill_and_period" },
    { start: "2026-04-01", endExclusive: "2026-05-01", label: "Installation", sourceCells: ["E5"] },
    { start: "2026-05-01", endExclusive: "2026-06-01", label: "Procurement", sourceCells: ["F5"] },
  ] });
  expect(review.rows[0]!.periods.filter((c) => c.confidence === "unknown").map(({ cell, reason }) => [cell, reason])).toEqual([["D5", "unfilled"], ["G5", "unsupported_fill"], ["H5", "unknown_color"]]);
  expect(review.rows[1]).toMatchObject({ label: "Cutover", bands: [{ sourceCells: ["H6"] }] });
  expect(review.rows[1]!.periods.slice(0, 3)).toMatchObject([{ reason: "inherited_fill" }, { reason: "inherited_fill" }, { reason: "unsupported_fill" }]);
});

test("weekly 1904 serials cross New Year and merged or conditional cells stay unknown", () => {
  const headers = [serial1904(2026, 11, 21), serial1904(2026, 11, 28), serial1904(2027, 0, 4), serial1904(2027, 0, 11)];
  const axis = "BCDE".split("").map((col, i) => number(`${col}2`, headers[i]!)).join("");
  const bytes = workbook(`<row r="2">${axis}</row><row r="5">${inline("A5", "Finish")}${fill("B5")}${fill("C5")}${fill("D5")}${fill("E5")}</row>`, {
    axis1904: true, extraSheetXml: '<mergeCells><mergeCell ref="E5:E6"/></mergeCells><conditionalFormatting sqref="D5"/>',
  });
  const review = reviewStyledGantt(readXlsxGanttEvidence(bytes, weeks), weeks);
  expect(review.workbook.dateSystem).toBe("1904");
  expect(review.rows[0]!.bands).toMatchObject([{ start: "2026-12-21", endExclusive: "2027-01-04", sourceCells: ["B5", "C5"] }]);
  expect(review.rows[0]!.periods.slice(2)).toMatchObject([{ reason: "conditional_fill" }, { reason: "merged_cell" }]);
});

test("a formula cache, the Excel phantom day and an inconsistent weekly axis do not become field observations", () => {
  const bytes = workbook(`<row r="2">${number("B2", 60)}<c r="C2"><f>1+2</f><v>46000</v></c>${inline("D2", "2026-01-05")}${inline("E2", "2026-01-13")}</row><row r="5">${fill("B5")}${fill("C5")}${fill("D5")}${fill("E5")}</row>`);
  const review = reviewStyledGantt(readXlsxGanttEvidence(bytes, weeks), weeks);
  expect(review.rows[0]!.bands).toEqual([]);
  expect(review.rows[0]!.periods).toMatchObject(["unsupported_date", "unsupported_date", "conflicting_date", "conflicting_date"].map((reason) => ({ confidence: "unknown", reason: "unknown_period", period: { reason } })));
});

test("rejects unverifiable package parts and ambiguous review inputs without opening outside the archive", () => {
  expect(() => readXlsxGanttEvidence(monthFixture({ invalidChecksum: "xl/styles.xml" }), monthly)).toThrow("checksum");
  expect(() => readXlsxGanttEvidence(monthFixture({ worksheetTarget: "https://invalid.example/sheet.xml" }), monthly)).toThrow("internal XLSX");
  expect(() => readXlsxGanttEvidence(monthFixture({ dtd: true }), monthly)).toThrow("DTD");
  expect(() => readXlsxGanttEvidence(monthFixture(), { ...monthly, sheet: "Other" })).toThrow("no unique worksheet");
  expect(() => readXlsxGanttEvidence(monthFixture(), { ...monthly, legend: [...legend, { rgb: "1D66B1", label: "Other" }] })).toThrow("exactly one");
  expect(() => reviewStyledGantt(readXlsxGanttEvidence(monthFixture(), monthly), { ...monthly, range: "B5:I6" })).toThrow("retained workbook cell range");
});

test("the CLI handler writes separate review and replay evidence and never changes inputs", async () => {
  const bytes = monthFixture(), layoutBytes = Buffer.from(JSON.stringify(monthly)), out: string[] = [], err: string[] = [], writes: string[] = [];
  const files = new Map<string, Uint8Array>([["program.xlsx", bytes], ["layout.json", layoutBytes]]);
  const io = { repoRoot: ".", readFile: async (path: string) => files.get(path)!, readFileIfExists: async (path: string) => files.get(path) ?? null,
    writeFile: async (path: string, value: Uint8Array) => { writes.push(path); files.set(path, value); },
    stdout: (text: string) => { out.push(text); }, stderr: (text: string) => { err.push(text); } };
  const json = (path: string) => JSON.parse(new TextDecoder().decode(files.get(path)!));
  expect(await runMutiny(["schedule", "gantt", "program.xlsx", "--layout", "layout.json", "--out", "review.json", "--evidence", "cells.json", "--json"], io)).toBe(0);
  expect(writes).toEqual(["review.json", "cells.json"]);
  expect(reviewStyledGantt(json("cells.json") as StyledGanttEvidence, monthly)).toEqual(json("review.json"));
  expect(JSON.parse(out[0]!)).toEqual(json("review.json"));
  expect(await runStyledGanttCommand(["program.xlsx", "--layout", "layout.json", "--out", "program.xlsx"], io)).toBe(1);
  expect(await runStyledGanttCommand(["program.xlsx", "--layout", "layout.json", "--out", "collision.json", "--evidence", "collision.json"], io)).toBe(1);
  expect(err.every((s) => s.startsWith("Will not replace"))).toBe(true);
  expect(writes).toEqual(["review.json", "cells.json"]);
  expect(files.get("program.xlsx")).toBe(bytes);
  expect(files.get("layout.json")).toBe(layoutBytes);
});

test("the actual synthetic workbook agrees with the script kit and its reference's default evidence", () => {
  const dir = join(__dirname, "fixtures");
  const bytes = readFileSync(join(dir, "styled-gantt-program.xlsx"));
  const layout = JSON.parse(readFileSync(join(dir, "styled-gantt-layout.json"), "utf8")) as StyledGanttLayout;
  const cells = readXlsxGanttEvidence(bytes, layout);
  expect(kitExample("styled-gantt-review")?.source).toContain(cells.workbookSha256);
  const report = documents.reviewStyledGantt(JSON.parse(JSON.stringify(cells)), layout);
  expect(report).toEqual(reviewStyledGantt(cells, layout));
  expect(report.rows[0]!.bands.map((band) => band.sourceCells)).toEqual([["B5", "C5"], ["E5"]]);
  expect(() => documents.reviewStyledGantt(report, layout)).toThrow("workbook cell evidence JSON");
});

test("uses source-bound manual header dates without promoting formula caches, merged fills or blank columns", () => {
  const formulas = '<c r="C2"><f>DATE(2030,1,1)</f><v>47484</v></c>';
  const bytes = workbook(`<row r="2">${inline("B2", "2026-01-05")}${formulas}${inline("D2", "2026-01-19")}</row><row r="5">${fill("B5")}${fill("C5")}${fill("D5")}${fill("E5")}</row>`,
    { extraSheetXml: '<mergeCells><mergeCell ref="D2:E2"/></mergeCells>' });
  const retained = readXlsxGanttEvidence(bytes, weeks);
  const review = reviewStyledGantt(retained, weeks);
  expect(review.rows[0]!.bands.map((band) => band.sourceCells)).toEqual([["B5"]]);
  expect(retained.cells.C2?.value).toEqual({ kind: "formula" });
  expect(retained.cells.D2?.fill).toEqual({ kind: "merged" });
  const confirmedDates = { workbookSha256: retained.workbookSha256, sheet: weeks.sheet, period: weeks.period, headers: [
    { header: "C2", start: "2026-01-12", reviewRef: "axis-review-formula" },
    { header: "D2", start: "2026-01-19", reviewRef: "axis-review-merged" },
  ] };
  const reviewed: StyledGanttLayout = { ...weeks, confirmedDates };
  const result = documents.reviewStyledGantt(JSON.parse(JSON.stringify(retained)), JSON.parse(JSON.stringify(reviewed)));
  expect(result.rows[0]!.bands).toMatchObject([
    { sourceCells: ["B5"], confidence: "explicit_fill_and_period", start: "2026-01-05", endExclusive: "2026-01-12" },
    { sourceCells: ["C5", "D5"], confidence: "explicit_fill_and_confirmed_period", start: "2026-01-12", endExclusive: "2026-01-26" },
  ]);
  expect(result.rows[0]!.periods).toMatchObject([
    { period: { header: "B2", status: "known" } },
    { period: { header: "C2", status: "known", reviewRef: "axis-review-formula" } },
    { period: { header: "D2", status: "known", reviewRef: "axis-review-merged" } },
    { period: { header: "E2", status: "unknown", reason: "unsupported_date" } },
  ]);
  const revised = readXlsxGanttEvidence(workbook(`<row r="2">${inline("B2", "2026-01-05")}${formulas}</row><row r="5">${fill("B5", 2)}</row>`), weeks);
  expect(() => reviewStyledGantt(revised, reviewed)).toThrow("exact workbook revision");
  expect(() => reviewStyledGantt(retained, { ...reviewed, confirmedDates: { ...confirmedDates, sheet: "Other" } })).toThrow("exact workbook revision");
  const headers = [{ ...confirmedDates.headers[0]!, header: "B2" }];
  expect(() => reviewStyledGantt(retained, { ...reviewed, confirmedDates: { ...confirmedDates, headers } })).toThrow("cannot be replaced");
  const exact = JSON.parse(JSON.stringify(retained)) as { cells: Record<string, unknown> } & StyledGanttEvidence;
  delete exact.cells.C2;
  expect(() => reviewStyledGantt(exact, reviewed)).toThrow("original header cell evidence");
  const conflicting = [{ ...confirmedDates.headers[0]!, start: "2026-01-14" }];
  const conflict = reviewStyledGantt(retained, { ...reviewed, confirmedDates: { ...confirmedDates, headers: conflicting } });
  expect(conflict.rows[0]!.bands).toEqual([]);
  expect(conflict.rows[0]!.periods[1]).toMatchObject({ period: { reason: "conflicting_date" } });
});

test("a gap in the argument list is refused, never read as the end of it", async () => {
  const says: string[] = [];
  const io = { readFileIfExists: async () => null, writeFile: async () => {}, stdout: (t: string) => says.push(t), stderr: (t: string) => says.push(t) };
  const args: string[] = ["program.xlsx", "--layout", "layout.json"];
  args[4] = "--bad";
  expect(await runStyledGanttCommand(args, io)).not.toBe(0);
  expect(says.join("\n")).toContain("Usage: mutiny schedule gantt");
});
