import { strToU8, zipSync } from "fflate";

type Cell = string | number;

/** Reproducible, one-file transport for prepared local artifacts. */
export function artifactZip(files: Readonly<Record<string, Uint8Array>>): Uint8Array {
  const mtime = new Date(2000, 0, 1, 0, 0, 0);
  return zipSync(files, { level: 6, mtime });
}

function xml(value: string): string {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(value) || !value.isWellFormed()) {
    throw new Error("A workbook cell contains invalid XML text.");
  }
  // SpreadsheetML treats these sequences as escapes even in inline text.
  return value
    .replace(/_x[\dA-F]{4}_/gi, (s) => "_x005F_" + s.slice(1))
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&apos;").replaceAll("\r", "&#13;");
}

function columnName(col: number): string {
  let name = "";
  for (let i = col + 1; i > 0; i = Math.floor((i - 1) / 26)) {
    name = String.fromCharCode(65 + (i - 1) % 26) + name;
  }
  return name;
}

const SS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const DOC = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml";

/** Static worksheets. A string is always data, including formula-like input. */
export function staticWorkbook(sheets: readonly { readonly name: string; readonly cells: readonly (readonly Cell[])[] }[]): Uint8Array {
  const parts: Record<string, Uint8Array> = {};
  const add = (path: string, value: string) => { parts[path] = strToU8('<?xml version="1.0" encoding="UTF-8"?>' + value); };
  add("[Content_Types].xml", `<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${XLSX}.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${XLSX}.worksheet+xml"/>`).join("")}</Types>`);
  add("_rels/.rels", `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${DOC}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  add("xl/workbook.xml", `<workbook xmlns="${SS}" xmlns:r="${DOC}"><sheets>${sheets.map(({ name }, i) => `<sheet name="${xml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`);
  add("xl/_rels/workbook.xml.rels", `<Relationships xmlns="${PKG}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${DOC}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`);
  for (const [i, sheet] of sheets.entries()) {
    if (sheet.cells.length > 1_048_576) throw new Error("The workbook exceeds the Excel row limit.");
    const data = sheet.cells.map((row, r) => {
      if (row.length > 16_384) throw new Error("The workbook exceeds the Excel column limit.");
      const cells = row.map((value, c) => {
        const ref = `${columnName(c)}${r + 1}`;
        if (typeof value === "number") {
          if (!Number.isFinite(value)) throw new Error("A workbook cell is not a finite number.");
          return `<c r="${ref}"><v>${value}</v></c>`;
        }
        if (value.length > 32_767) throw new Error("A workbook cell exceeds the Excel text limit.");
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
      }).join("");
      return `<row r="${r + 1}">${cells}</row>`;
    }).join("");
    add(`xl/worksheets/sheet${i + 1}.xml`, `<worksheet xmlns="${SS}"><sheetData>${data}</sheetData></worksheet>`);
  }
  return artifactZip(parts);
}
