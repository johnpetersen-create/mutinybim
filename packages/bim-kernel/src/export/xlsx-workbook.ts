// SPDX-License-Identifier: Apache-2.0
import { utf8Bytes } from "@permitzip/bim-authorship";
import { storedZip, type ZipEntry } from "./stored-zip";

/**
 * Deterministic OOXML static workbook writer (`.xlsx`) with zero external
 * dependencies. Every worksheet is written into a stored ZIP archive with
 * fixed timestamps so equal input produces identical bytes.
 *
 * Security:
 * - String cells are always written as `t="inlineStr"` (never `<f>`).
 * - Any string cell whose raw or left-trimmed text begins with a spreadsheet
 *   formula trigger (`=`, `+`, `-`, `@`, tab, CR, LF) is neutralized with a
 *   leading apostrophe (`'`) so downstream spreadsheet tools or CSV exports
 *   never execute it as a formula.
 * - Numeric cells remain native spreadsheet numbers (`<v>`), checked finite.
 */

export type WorkbookCell = string | number;

export interface WorkbookSheet {
  readonly name: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly WorkbookCell[])[];
}

export interface StaticWorkbookResult {
  readonly bytes: Uint8Array;
  readonly protectedCells: number;
  readonly sheetCount: number;
  readonly rowCount: number;
}

const SS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const DOC = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml";

const MAX_EXCEL_ROWS = 1_048_576;
const MAX_EXCEL_COLS = 16_384;
const MAX_EXCEL_TEXT = 32_767;
const MAX_SHEET_NAME = 31;

const INVALID_XML_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u;
const INVALID_SHEET_NAME = /[[\]:*?/\\]/;
const FORMULA_TRIGGER = /^[=+\-@\t\r\n]/;

/** True when a text cell starts (raw or after leading spaces) with a spreadsheet formula trigger. */
export function xlsxRunsAsFormula(text: string): boolean {
  return FORMULA_TRIGGER.test(text) || FORMULA_TRIGGER.test(text.trimStart());
}

/** Neutralize a text cell that begins with a spreadsheet formula trigger by prefixing `'`. */
export function neutralizeXlsxText(text: string): { readonly text: string; readonly protected: boolean } {
  return xlsxRunsAsFormula(text) ? { text: `'${text}`, protected: true } : { text, protected: false };
}

function escapeXmlText(value: string): string {
  if (INVALID_XML_TEXT.test(value) || !value.isWellFormed()) {
    throw new Error("A workbook cell contains invalid XML text.");
  }
  // SpreadsheetML interprets `_xHHHH_` sequences as escapes even in inline text.
  return value
    .replace(/_x[\dA-F]{4}_/gi, (seq) => "_x005F_" + seq.slice(1))
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
    .replaceAll("\r", "&#13;");
}

function columnName(col: number): string {
  let name = "";
  for (let i = col + 1; i > 0; i = Math.floor((i - 1) / 26)) {
    name = String.fromCharCode(65 + ((i - 1) % 26)) + name;
  }
  return name;
}

function validateSheetName(raw: string, seenLower: Set<string>): string {
  const name = raw.trim();
  if (name.length === 0 || name.length > MAX_SHEET_NAME) {
    throw new Error(`Worksheet name "${raw}" must be 1 to ${MAX_SHEET_NAME} characters.`);
  }
  if (INVALID_SHEET_NAME.test(name) || name.startsWith("'") || name.endsWith("'")) {
    throw new Error(`Worksheet name "${name}" contains characters Excel forbids.`);
  }
  const lower = name.toLowerCase();
  if (seenLower.has(lower)) {
    throw new Error(`Duplicate worksheet name "${name}".`);
  }
  seenLower.add(lower);
  return name;
}

/** Write one or more worksheets as a deterministic `.xlsx` workbook. */
export function writeStaticWorkbook(sheets: readonly WorkbookSheet[]): StaticWorkbookResult {
  if (sheets.length === 0) {
    throw new Error("A workbook requires at least one worksheet.");
  }
  const seenNames = new Set<string>();
  const validatedNames = sheets.map((s) => validateSheetName(s.name, seenNames));

  const entries: ZipEntry[] = [];
  const addXml = (path: string, body: string) => {
    entries.push({ name: path, data: utf8Bytes(`<?xml version="1.0" encoding="UTF-8"?>${body}`) });
  };

  addXml(
    "[Content_Types].xml",
    `<Types xmlns="${PKG}/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="${XLSX}.sheet.main+xml"/>` +
      sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${XLSX}.worksheet+xml"/>`).join("") +
      `</Types>`,
  );

  addXml(
    "_rels/.rels",
    `<Relationships xmlns="${PKG}/relationships">` +
      `<Relationship Id="rId1" Type="${DOC}/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`,
  );

  addXml(
    "xl/workbook.xml",
    `<workbook xmlns="${SS}" xmlns:r="${DOC}">` +
      `<sheets>` +
      validatedNames.map((name, i) => `<sheet name="${escapeXmlText(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") +
      `</sheets></workbook>`,
  );

  addXml(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="${PKG}/relationships">` +
      sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${DOC}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
      `</Relationships>`,
  );

  let protectedCells = 0;
  let totalDataRows = 0;

  for (const [sheetIndex, sheet] of sheets.entries()) {
    if (sheet.columns.length === 0) {
      throw new Error(`Worksheet "${validatedNames[sheetIndex]}" requires at least one column.`);
    }
    const allRows: readonly (readonly WorkbookCell[])[] = [sheet.columns, ...sheet.rows];
    if (allRows.length > MAX_EXCEL_ROWS) {
      throw new Error(`Worksheet "${validatedNames[sheetIndex]}" exceeds the Excel row limit (${MAX_EXCEL_ROWS}).`);
    }
    totalDataRows += sheet.rows.length;

    const rowsXml = allRows
      .map((row, rowIndex) => {
        if (row.length > MAX_EXCEL_COLS) {
          throw new Error(`Worksheet "${validatedNames[sheetIndex]}" exceeds the Excel column limit (${MAX_EXCEL_COLS}).`);
        }
        const cellsXml = row
          .map((value, colIndex) => {
            const ref = `${columnName(colIndex)}${rowIndex + 1}`;
            if (typeof value === "number") {
              if (!Number.isFinite(value)) {
                throw new Error(`Worksheet "${validatedNames[sheetIndex]}" cell ${ref} is not a finite number.`);
              }
              return `<c r="${ref}"><v>${value}</v></c>`;
            }
            const safe = neutralizeXlsxText(value);
            if (safe.protected) protectedCells += 1;
            if (safe.text.length > MAX_EXCEL_TEXT) {
              throw new Error(`Worksheet "${validatedNames[sheetIndex]}" cell ${ref} exceeds the Excel text limit (${MAX_EXCEL_TEXT}).`);
            }
            return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXmlText(safe.text)}</t></is></c>`;
          })
          .join("");
        return `<row r="${rowIndex + 1}">${cellsXml}</row>`;
      })
      .join("");

    addXml(`xl/worksheets/sheet${sheetIndex + 1}.xml`, `<worksheet xmlns="${SS}"><sheetData>${rowsXml}</sheetData></worksheet>`);
  }

  return {
    bytes: storedZip(entries),
    protectedCells,
    sheetCount: sheets.length,
    rowCount: totalDataRows,
  };
}
