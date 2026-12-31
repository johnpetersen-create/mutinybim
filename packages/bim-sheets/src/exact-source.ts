// SPDX-License-Identifier: Apache-2.0
import type { DocumentEvidenceAnchor, RecordEvidenceRow } from "@permitzip/bim-kernel";
import {
  contentDigestOf,
  ganttCellAddress,
  ganttRangeBounds,
  parseContentDigest,
} from "@permitzip/bim-kernel/received-files";
import { PDFArray, PDFDocument, PDFName, PDFRawStream, type PDFObject } from "pdf-lib";
import { pdfPointsToMm } from "./external-plot-page";
import { formatXlsxCellValue, inflateRawBounded, readXlsxCellRange, type XlsxCellValue } from "./xlsx-workbook";

const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
const MAX_CSV_EXCERPT_CELLS = 1_000;
const MAX_PDF_STREAM_BYTES = 512 * 1024;
const MAX_PDF_PAGE_TEXT_CHARS = 2_000;
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true });

export type ExactSourceTarget = Pick<RecordEvidenceRow, "assetRef" | "digest" | "locator"> & {
  readonly where?: string;
  readonly reading?: DocumentEvidenceAnchor["reading"];
};

export interface OpenExactSourceOptions {
  /** Optional local filename hint; magic bytes take precedence when deciding XLSX vs CSV. */
  readonly fileName?: string;
  /** Optional Web Crypto subtle provider (defaults to globalThis.crypto?.subtle). */
  readonly subtle?: Pick<SubtleCrypto, "digest"> | null;
}

export interface ExactSourcePdfExcerpt {
  readonly kind: "pdf_page";
  readonly page: number;
  readonly pageCount: number;
  readonly widthPt: number;
  readonly heightPt: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly rotationDeg: number;
  readonly region?: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
  readonly pageText?: string;
}

export interface ExactSourceWorksheetCell {
  readonly cell: string;
  readonly row: number;
  readonly column: number;
  readonly value: XlsxCellValue;
  readonly display: string;
}

export interface ExactSourceWorksheetExcerpt {
  readonly kind: "worksheet_cells";
  readonly format: "xlsx" | "csv";
  readonly sheet: string;
  readonly range: string;
  readonly cells: readonly ExactSourceWorksheetCell[];
}

export interface ExactSourceImageExcerpt {
  readonly kind: "image_region";
  readonly mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  readonly widthPx?: number;
  readonly heightPx?: number;
  readonly region: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
}

export type ExactSourceExcerpt = ExactSourcePdfExcerpt | ExactSourceWorksheetExcerpt | ExactSourceImageExcerpt;

export type ExactSourceUnreadableCode =
  | "missing_file"
  | "empty_file"
  | "file_too_large"
  | "unsupported_digest"
  | "digest_mismatch"
  | "invalid_locator"
  | "out_of_range"
  | "parse_error";

export type OpenExactSourceResult =
  | {
      readonly status: "verified";
      readonly assetRef: string;
      readonly digest: string;
      readonly byteLength: number;
      readonly excerpt: ExactSourceExcerpt;
    }
  | {
      readonly status: "unreadable";
      readonly label: "Unreadable";
      readonly code: ExactSourceUnreadableCode;
      readonly assetRef: string;
      readonly expectedDigest: string;
      readonly actualDigest?: string;
      readonly reason: string;
    };

function unreadable(
  target: ExactSourceTarget,
  code: ExactSourceUnreadableCode,
  reason: string,
  actualDigest?: string,
): Extract<OpenExactSourceResult, { readonly status: "unreadable" }> {
  return {
    status: "unreadable",
    label: "Unreadable",
    code,
    assetRef: target.assetRef,
    expectedDigest: target.digest,
    ...(actualDigest !== undefined ? { actualDigest } : {}),
    reason,
  };
}

function isZipHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

// ---------------------------------------------------------------------------
// Minimal single-page PDF text extractor (reads ONLY the cited page's content stream).

function decodeZlibStream(raw: Uint8Array, limit: number): Uint8Array | null {
  if (raw.length < 6) return null;
  const cmf = raw[0] ?? 0;
  const flg = raw[1] ?? 0;
  if ((cmf & 0x0f) !== 8 || ((cmf << 8) | flg) % 31 !== 0) return null;
  // Reject preset dictionary (FDICT) to keep decoding minimal and safe.
  if (flg & 0x20) return null;
  try {
    return inflateRawBounded(raw.subarray(2, raw.length - 4), limit);
  } catch {
    return null;
  }
}

function decodePdfLiteralString(src: string, start: number): { readonly text: string; readonly end: number } {
  let out = "";
  let depth = 1;
  let i = start;
  while (i < src.length && depth > 0) {
    const ch = src[i++] ?? "";
    if (ch === "\\") {
      const next = src[i++] ?? "";
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else if (next === "b") out += "\b";
      else if (next === "f") out += "\f";
      else if (next === "\r") { if (src[i] === "\n") i++; }
      else if (next === "\n") { /* line continuation */ }
      else if (next >= "0" && next <= "7") {
        let oct = next;
        for (let k = 0; k < 2 && i < src.length; k++) {
          const d = src[i] ?? "";
          if (d >= "0" && d <= "7") { oct += d; i++; }
          else break;
        }
        out += String.fromCharCode(Number.parseInt(oct, 8) & 0xff);
      } else {
        out += next;
      }
    } else if (ch === "(") {
      depth++;
      out += ch;
    } else if (ch === ")") {
      depth--;
      if (depth > 0) out += ch;
    } else {
      out += ch;
    }
  }
  return { text: out, end: i };
}

function extractReadablePdfStreamText(streamText: string): string {
  const parts: string[] = [];
  let inText = false;
  let i = 0;
  while (i < streamText.length && parts.join(" ").length < MAX_PDF_PAGE_TEXT_CHARS) {
    const ch = streamText[i] ?? "";
    if (ch === "%") {
      const nl = streamText.indexOf("\n", i);
      i = nl === -1 ? streamText.length : nl + 1;
      continue;
    }
    if (!inText) {
      if (ch === "B" && streamText[i + 1] === "T" && (i === 0 || /[\s\]>)]/.test(streamText[i - 1] ?? "")) && /[\s/(<[]/.test(streamText[i + 2] ?? " ")) {
        inText = true;
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (ch === "E" && streamText[i + 1] === "T" && /[\s\]>)]/.test(streamText[i - 1] ?? " ") && (i + 2 >= streamText.length || /[\s%/(<[]/.test(streamText[i + 2] ?? ""))) {
      inText = false;
      i += 2;
      continue;
    }
    if (ch === "(") {
      const decoded = decodePdfLiteralString(streamText, i + 1);
      i = decoded.end;
      const cleaned = decoded.text.replace(/[^\x20-\x7e\u00a0-\u00ff]+/g, " ").trim();
      if (cleaned) parts.push(cleaned);
      continue;
    }
    i++;
  }
  return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, MAX_PDF_PAGE_TEXT_CHARS);
}

function readSinglePdfPageText(doc: PDFDocument, pageIndex: number): string | undefined {
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  const streams: PDFRawStream[] = [];
  const pushStream = (obj: PDFObject | undefined) => {
    const resolved = obj instanceof PDFRawStream ? obj : doc.context.lookup(obj);
    if (resolved instanceof PDFRawStream) streams.push(resolved);
  };
  if (contents instanceof PDFArray) {
    for (const item of contents.asArray()) pushStream(item);
  } else if (contents) {
    pushStream(contents);
  }

  const chunks: string[] = [];
  for (const stream of streams) {
    const filter = stream.dict.lookup(PDFName.of("Filter"));
    let decoded: Uint8Array | null = null;
    if (!filter) {
      decoded = stream.contents.length <= MAX_PDF_STREAM_BYTES ? stream.contents : null;
    } else if (filter instanceof PDFName && filter.decodeText() === "FlateDecode") {
      decoded = decodeZlibStream(stream.contents, MAX_PDF_STREAM_BYTES);
    }
    if (!decoded) continue;
    let latin1 = "";
    for (let i = 0; i < decoded.length; i++) latin1 += String.fromCharCode(decoded[i] ?? 0);
    const text = extractReadablePdfStreamText(latin1);
    if (text) chunks.push(text);
  }
  const combined = chunks.join(" ").trim();
  return combined.length > 0 ? combined.slice(0, MAX_PDF_PAGE_TEXT_CHARS) : undefined;
}

// ---------------------------------------------------------------------------
// Minimal RFC 4180 CSV parser returning ONLY the cited cell range.

function parseCsvRows(text: string): readonly (readonly string[])[] {
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  if (source.includes("\0")) throw new Error("The CSV file contains binary NUL bytes.");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let afterQuote = false;
  let fieldStarted = false;
  let i = 0;

  while (i < source.length) {
    const ch = source[i] ?? "";
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          afterQuote = true;
          i++;
        }
      } else {
        field += ch;
        i++;
      }
      continue;
    }
    if (afterQuote) {
      if (ch === ",") {
        row.push(field);
        field = "";
        afterQuote = false;
        fieldStarted = false;
        i++;
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && source[i + 1] === "\n") i += 2;
        else i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
        afterQuote = false;
        fieldStarted = false;
      } else {
        throw new Error("The CSV file has unexpected characters after a closing quote.");
      }
      continue;
    }
    if (ch === '"') {
      if (fieldStarted) {
        throw new Error("The CSV file has an unescaped quote inside an unquoted field.");
      }
      inQuotes = true;
      fieldStarted = true;
      i++;
    } else if (ch === ",") {
      row.push(field);
      field = "";
      fieldStarted = false;
      i++;
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && source[i + 1] === "\n") i += 2;
      else i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      fieldStarted = false;
    } else {
      field += ch;
      fieldStarted = true;
      i++;
    }
  }
  if (inQuotes) throw new Error("The CSV file has an unterminated quoted field.");
  if (fieldStarted || afterQuote || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function readCsvCellRange(bytes: Uint8Array, sheet: string, range: string): ExactSourceWorksheetExcerpt {
  const bounds = ganttRangeBounds(range.trim());
  if (!bounds) throw new Error(`Invalid worksheet range "${range}".`);
  const { firstColumn, lastColumn, firstRow, lastRow } = bounds;
  if ((lastColumn - firstColumn + 1) * (lastRow - firstRow + 1) > MAX_CSV_EXCERPT_CELLS) {
    throw new Error(`Cited range "${range}" exceeds the ${MAX_CSV_EXCERPT_CELLS}-cell excerpt limit.`);
  }
  const text = UTF8_FATAL.decode(bytes);
  const rows = parseCsvRows(text);
  const maxCols = rows.reduce((max, r) => Math.max(max, r.length), 0);
  if (lastRow > rows.length || lastColumn > maxCols) {
    throw new RangeError(`Cited range "${range}" is outside this CSV (${rows.length} rows × ${maxCols} columns).`);
  }

  const cells: ExactSourceWorksheetCell[] = [];
  for (let r = firstRow; r <= lastRow; r++) {
    const line = rows[r - 1] ?? [];
    for (let c = firstColumn; c <= lastColumn; c++) {
      const raw = line[c - 1] ?? "";
      const trimmed = raw.trim();
      const value: XlsxCellValue =
        trimmed === ""
          ? { kind: "blank" }
          : /^-?\d+(?:\.\d+)?$/.test(trimmed)
            ? { kind: "number", raw: trimmed }
            : { kind: "text", raw };
      cells.push({ cell: ganttCellAddress(c, r), row: r, column: c, value, display: formatXlsxCellValue(value) });
    }
  }

  const startAddr = ganttCellAddress(firstColumn, firstRow);
  const endAddr = ganttCellAddress(lastColumn, lastRow);
  const normalizedRange = startAddr === endAddr ? startAddr : `${startAddr}:${endAddr}`;
  return { kind: "worksheet_cells", format: "csv", sheet, range: normalizedRange, cells };
}

// ---------------------------------------------------------------------------
// Minimal image header sniff (dimensions only, never decodes full pixel buffers).

function isValidRegion(region: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }): boolean {
  const { left, top, right, bottom } = region;
  return (
    Number.isFinite(left) &&
    Number.isFinite(top) &&
    Number.isFinite(right) &&
    Number.isFinite(bottom) &&
    left >= 0 &&
    left <= 1 &&
    top >= 0 &&
    top <= 1 &&
    right >= 0 &&
    right <= 1 &&
    bottom >= 0 &&
    bottom <= 1 &&
    right > left &&
    bottom > top
  );
}

function sniffJpegDimensions(bytes: Uint8Array): { readonly widthPx: number; readonly heightPx: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) return null;
    const marker = bytes[offset++] ?? 0;
    if (marker === 0xd9 || marker === 0xda) return null; // EOI / SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue; // standalone markers
    if (offset + 2 > bytes.length) return null;
    const segLen = view.getUint16(offset, false);
    if (segLen < 2 || offset + segLen > bytes.length) return null;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segLen >= 7) {
      const heightPx = view.getUint16(offset + 3, false);
      const widthPx = view.getUint16(offset + 5, false);
      return widthPx > 0 && heightPx > 0 ? { widthPx, heightPx } : null;
    }
    offset += segLen;
  }
  return null;
}

function sniffImage(bytes: Uint8Array): { readonly mimeType: ExactSourceImageExcerpt["mimeType"]; readonly widthPx?: number; readonly heightPx?: number } | null {
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a &&
    bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const widthPx = view.getUint32(16, false);
    const heightPx = view.getUint32(20, false);
    if (widthPx === 0 || heightPx === 0) return null;
    return { mimeType: "image/png", widthPx, heightPx };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    const dims = sniffJpegDimensions(bytes);
    return dims ? { mimeType: "image/jpeg", ...dims } : { mimeType: "image/jpeg" };
  }
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return { mimeType: "image/webp" };
  }
  if (
    bytes.length >= 10 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const widthPx = view.getUint16(6, true);
    const heightPx = view.getUint16(8, true);
    if (widthPx === 0 || heightPx === 0) return null;
    return { mimeType: "image/gif", widthPx, heightPx };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Public digest-verified exact-source opener (pure, read-only, browser + Node).

/**
 * Verify caller-supplied local file bytes against a cited evidence anchor's digest and extract ONLY
 * the cited page/region or worksheet cell range. Fail-closed: if the digest does not match, returns
 * `{ status: "unreadable", label: "Unreadable", code: "digest_mismatch" }` without inspecting or
 * leaking any file contents. Strictly read-only: never mutates model state or claim status.
 */
export async function openExactSourceEvidence(
  target: ExactSourceTarget,
  bytes: Uint8Array,
  options?: OpenExactSourceOptions,
): Promise<OpenExactSourceResult> {
  if (!bytes || bytes.byteLength === 0) {
    return unreadable(target, "empty_file", "Unreadable: the selected file is empty.");
  }
  if (bytes.byteLength > MAX_SOURCE_BYTES) {
    return unreadable(target, "file_too_large", `Unreadable: the selected file exceeds the ${MAX_SOURCE_BYTES / (1024 * 1024)} MB limit.`);
  }

  const parsedDigest = parseContentDigest(target.digest);
  if (!parsedDigest) {
    return unreadable(target, "unsupported_digest", "Unreadable: the cited anchor does not carry a supported sha256, sha384, or sha512 digest.");
  }

  let actualDigest: string;
  try {
    actualDigest = await contentDigestOf(bytes, parsedDigest.alg, options?.subtle);
  } catch (err) {
    return unreadable(
      target,
      "unsupported_digest",
      `Unreadable: ${err instanceof Error ? err.message : "could not compute file digest."}`,
    );
  }

  if (actualDigest !== target.digest) {
    return unreadable(
      target,
      "digest_mismatch",
      "Unreadable: the selected file's bytes do not match the cited digest.",
      actualDigest,
    );
  }

  const { locator } = target;
  if (locator.kind === "pdf_page") {
    if (!Number.isInteger(locator.page) || locator.page < 1) {
      return unreadable(target, "invalid_locator", "Unreadable: the cited PDF page number is invalid.");
    }
    if (locator.region !== undefined && !isValidRegion(locator.region)) {
      return unreadable(target, "invalid_locator", "Unreadable: the cited PDF region bounds are invalid.");
    }
    try {
      const pdf = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: false });
      const pageCount = pdf.getPageCount();
      if (locator.page > pageCount) {
        return unreadable(
          target,
          "out_of_range",
          `Unreadable: cited page ${locator.page} does not exist in this PDF (${pageCount} page${pageCount === 1 ? "" : "s"}).`,
        );
      }
      const page = pdf.getPage(locator.page - 1);
      const box = page.getMediaBox();
      const rotationDeg = page.getRotation().angle;
      const pageText = readSinglePdfPageText(pdf, locator.page - 1);
      return {
        status: "verified",
        assetRef: target.assetRef,
        digest: target.digest,
        byteLength: bytes.byteLength,
        excerpt: {
          kind: "pdf_page",
          page: locator.page,
          pageCount,
          widthPt: box.width,
          heightPt: box.height,
          widthMm: Number(pdfPointsToMm(box.width).toFixed(1)),
          heightMm: Number(pdfPointsToMm(box.height).toFixed(1)),
          rotationDeg,
          ...(locator.region ? { region: locator.region } : {}),
          ...(pageText ? { pageText } : {}),
        },
      };
    } catch (err) {
      return unreadable(
        target,
        "parse_error",
        `Unreadable: could not read the cited PDF page (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
  }

  if (locator.kind === "worksheet_cells") {
    if (!locator.sheet.trim() || !ganttRangeBounds(locator.range.trim())) {
      return unreadable(target, "invalid_locator", `Unreadable: invalid worksheet locator "${locator.sheet}!${locator.range}".`);
    }
    const looksXlsx = isZipHeader(bytes) || /\.xlsx$/i.test(options?.fileName ?? "") || /\.xlsx$/i.test(target.assetRef);
    try {
      if (looksXlsx) {
        const xlsx = readXlsxCellRange(bytes, locator.sheet, locator.range);
        return {
          status: "verified",
          assetRef: target.assetRef,
          digest: target.digest,
          byteLength: bytes.byteLength,
          excerpt: {
            kind: "worksheet_cells",
            format: "xlsx",
            sheet: xlsx.sheet,
            range: xlsx.range,
            cells: xlsx.cells,
          },
        };
      }
      const csv = readCsvCellRange(bytes, locator.sheet, locator.range);
      return {
        status: "verified",
        assetRef: target.assetRef,
        digest: target.digest,
        byteLength: bytes.byteLength,
        excerpt: csv,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code: ExactSourceUnreadableCode =
        err instanceof RangeError || msg.includes("no unique worksheet") ? "out_of_range" : "parse_error";
      return unreadable(target, code, `Unreadable: ${msg}`);
    }
  }

  if (locator.kind === "image_region") {
    if (!isValidRegion(locator.region)) {
      return unreadable(target, "invalid_locator", "Unreadable: the cited image region bounds are invalid.");
    }
    const img = sniffImage(bytes);
    if (!img) {
      return unreadable(target, "parse_error", "Unreadable: the selected file is not a supported PNG, JPEG, WebP, or GIF image.");
    }
    return {
      status: "verified",
      assetRef: target.assetRef,
      digest: target.digest,
      byteLength: bytes.byteLength,
      excerpt: {
        kind: "image_region",
        mimeType: img.mimeType,
        ...(img.widthPx !== undefined ? { widthPx: img.widthPx } : {}),
        ...(img.heightPx !== undefined ? { heightPx: img.heightPx } : {}),
        region: locator.region,
      },
    };
  }

  return unreadable(target, "invalid_locator", "Unreadable: unsupported evidence locator kind.");
}
