import {
  UNDERLAY_MAX_SEGMENTS,
  UNDERLAY_MAX_TEXTS,
  type UnderlayLayer,
  type UnderlayVectorData,
  type UnderlayVectorSegment,
  type UnderlayVectorText,
} from "@permitzip/bim-kernel/spaces";

export interface ReadVectorPdfOptions {
  /** 1-based page number to extract (default 1). */
  readonly page?: number;
  readonly maxSegments?: number;
  readonly maxTexts?: number;
}

export interface ReadVectorPdfResult {
  readonly page: number;
  readonly pageCount: number;
  /** Page width in PDF points (1/72 inch). */
  readonly pageWidthPt: number;
  /** Page height in PDF points (1/72 inch). */
  readonly pageHeightPt: number;
  readonly vectors: UnderlayVectorData;
  readonly warnings: readonly string[];
}

type Matrix6 = readonly [number, number, number, number, number, number];

const ID6: Matrix6 = [1, 0, 0, 1, 0, 0];

function mul6(a: Matrix6, b: Matrix6): Matrix6 {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function apply6(m: Matrix6, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export interface PdfOpsTable {
  readonly save: number;
  readonly restore: number;
  readonly transform: number;
  readonly constructPath: number;
  readonly moveTo: number;
  readonly lineTo: number;
  readonly curveTo: number;
  readonly curveTo2: number;
  readonly curveTo3: number;
  readonly closePath: number;
  readonly rectangle: number;
  readonly setStrokeRGBColor?: number;
  readonly setStrokeGray?: number;
}

export interface PdfOperatorListLike {
  readonly fnArray: readonly number[];
  readonly argsArray: readonly unknown[];
}

export interface PdfTextItemLike {
  /** Set on a marked-content item, which has no text. */
  readonly type?: string;
  readonly str?: string;
  readonly transform?: readonly number[];
  readonly height?: number;
}

/** A plain or typed array. Its entries are still unchecked. */
function isArrayLike(value: unknown): value is ArrayLike<unknown> {
  return typeof value === "object" && value !== null && "length" in value && typeof value.length === "number";
}

function rgbHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => {
    const scaled = v <= 1 ? v * 255 : v;
    return Math.max(0, Math.min(255, Math.round(scaled))).toString(16).padStart(2, "0");
  };
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

/**
 * Pure extraction from a PDF.js operator list + text content into `UnderlayVectorData`
 * in PDF page points (1/72 inch, origin bottom-left, Y up).
 */
export function extractPdfVectorsFromOps(
  opList: PdfOperatorListLike,
  OPS: PdfOpsTable,
  textItems: readonly PdfTextItemLike[],
  pageWidthPt: number,
  pageHeightPt: number,
  opts: { readonly maxSegments?: number; readonly maxTexts?: number } = {},
): { readonly vectors: UnderlayVectorData; readonly warnings: readonly string[] } {
  const maxSegments = Math.min(UNDERLAY_MAX_SEGMENTS, Math.max(100, opts.maxSegments ?? UNDERLAY_MAX_SEGMENTS));
  const maxTexts = Math.min(UNDERLAY_MAX_TEXTS, Math.max(50, opts.maxTexts ?? UNDERLAY_MAX_TEXTS));
  const warnings: string[] = [];

  const layers: UnderlayLayer[] = [
    { name: "PDF-VECTOR", color: "#334155" },
    { name: "PDF-TEXT", color: "#475569" },
  ];
  const colorLayerMap = new Map<string, number>();
  const layerForColor = (hex: string | null): number => {
    if (!hex || hex === "#000000" || hex === "#ffffff") return 0;
    const key = hex.toLowerCase();
    const existing = colorLayerMap.get(key);
    if (existing !== undefined) return existing;
    if (layers.length >= 64) return 0;
    const idx = layers.length;
    colorLayerMap.set(key, idx);
    layers.push({ name: `PDF-${key.slice(1).toUpperCase()}`, color: hex });
    return idx;
  };

  const segments: UnderlayVectorSegment[] = [];
  const texts: UnderlayVectorText[] = [];
  let droppedSegments = 0;
  let droppedTexts = 0;

  let ctm: Matrix6 = ID6;
  let strokeColor: string | null = null;
  const stack: Array<{ ctm: Matrix6; strokeColor: string | null }> = [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const track = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  const pushSeg = (ax: number, ay: number, bx: number, by: number, layerIdx: number) => {
    const a = apply6(ctm, ax, ay);
    const b = apply6(ctm, bx, by);
    if (!Number.isFinite(a.x + a.y + b.x + b.y)) return;
    if (Math.hypot(b.x - a.x, b.y - a.y) < 0.05) return;
    if (segments.length >= maxSegments) {
      droppedSegments++;
      return;
    }
    track(a.x, a.y);
    track(b.x, b.y);
    segments.push([r3(a.x), r3(a.y), r3(b.x), r3(b.y), layerIdx]);
  };

  const emitCubic = (x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, layerIdx: number) => {
    const steps = 8;
    let px = x0;
    let py = y0;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const mt = 1 - t;
      const nx = mt * mt * mt * x0 + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x3;
      const ny = mt * mt * mt * y0 + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y3;
      pushSeg(px, py, nx, ny, layerIdx);
      px = nx;
      py = ny;
    }
  };

  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;

  const walkPath = (subOps: readonly number[], coords: readonly number[], layerIdx: number) => {
    let ci = 0;
    for (const op of subOps) {
      if (op === OPS.moveTo) {
        curX = Number(coords[ci++] ?? 0);
        curY = Number(coords[ci++] ?? 0);
        startX = curX;
        startY = curY;
      } else if (op === OPS.lineTo) {
        const nx = Number(coords[ci++] ?? 0);
        const ny = Number(coords[ci++] ?? 0);
        pushSeg(curX, curY, nx, ny, layerIdx);
        curX = nx;
        curY = ny;
      } else if (op === OPS.curveTo) {
        const x1 = Number(coords[ci++] ?? 0);
        const y1 = Number(coords[ci++] ?? 0);
        const x2 = Number(coords[ci++] ?? 0);
        const y2 = Number(coords[ci++] ?? 0);
        const x3 = Number(coords[ci++] ?? 0);
        const y3 = Number(coords[ci++] ?? 0);
        emitCubic(curX, curY, x1, y1, x2, y2, x3, y3, layerIdx);
        curX = x3;
        curY = y3;
      } else if (op === OPS.curveTo2) {
        const x2 = Number(coords[ci++] ?? 0);
        const y2 = Number(coords[ci++] ?? 0);
        const x3 = Number(coords[ci++] ?? 0);
        const y3 = Number(coords[ci++] ?? 0);
        emitCubic(curX, curY, curX, curY, x2, y2, x3, y3, layerIdx);
        curX = x3;
        curY = y3;
      } else if (op === OPS.curveTo3) {
        const x1 = Number(coords[ci++] ?? 0);
        const y1 = Number(coords[ci++] ?? 0);
        const x3 = Number(coords[ci++] ?? 0);
        const y3 = Number(coords[ci++] ?? 0);
        emitCubic(curX, curY, x1, y1, x3, y3, x3, y3, layerIdx);
        curX = x3;
        curY = y3;
      } else if (op === OPS.closePath) {
        pushSeg(curX, curY, startX, startY, layerIdx);
        curX = startX;
        curY = startY;
      } else if (op === OPS.rectangle) {
        const rx = Number(coords[ci++] ?? 0);
        const ry = Number(coords[ci++] ?? 0);
        const rw = Number(coords[ci++] ?? 0);
        const rh = Number(coords[ci++] ?? 0);
        pushSeg(rx, ry, rx + rw, ry, layerIdx);
        pushSeg(rx + rw, ry, rx + rw, ry + rh, layerIdx);
        pushSeg(rx + rw, ry + rh, rx, ry + rh, layerIdx);
        pushSeg(rx, ry + rh, rx, ry, layerIdx);
        curX = rx;
        curY = ry;
        startX = rx;
        startY = ry;
      }
    }
  };

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    if (fn === OPS.save) {
      stack.push({ ctm, strokeColor });
    } else if (fn === OPS.restore) {
      const prev = stack.pop();
      if (prev) {
        ctm = prev.ctm;
        strokeColor = prev.strokeColor;
      }
    } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
      ctm = mul6(ctm, [Number(args[0]), Number(args[1]), Number(args[2]), Number(args[3]), Number(args[4]), Number(args[5])]);
    } else if (OPS.setStrokeRGBColor !== undefined && fn === OPS.setStrokeRGBColor && Array.isArray(args)) {
      if (typeof args[0] === "string" && /^#[0-9a-fA-F]{6}$/.test(args[0])) {
        strokeColor = args[0].toLowerCase();
      } else if (args.length >= 3) {
        strokeColor = rgbHex(Number(args[0]), Number(args[1]), Number(args[2]));
      }
    } else if (OPS.setStrokeGray !== undefined && fn === OPS.setStrokeGray && Array.isArray(args) && args.length >= 1) {
      const g = Number(args[0]);
      strokeColor = rgbHex(g, g, g);
    } else if (fn === OPS.constructPath && Array.isArray(args)) {
      const layerIdx = layerForColor(strokeColor);
      // pdfjs-dist v5/v6 constructPath: args = [paintOp, [Float32Array], minMax] or legacy [[subOps...], [coords...]]
      if (Array.isArray(args[0]) && Array.isArray(args[1])) {
        walkPath(args[0] as number[], args[1] as number[], layerIdx);
      } else if (typeof args[0] === "number" && Array.isArray(args[1]) && args[1].length > 0) {
        // pdfjs-dist v6 DrawOPS flat path buffer: 0=moveTo(x,y), 1=lineTo(x,y), 2=curveTo(x1,y1,x2,y2,x3,y3), 3=quadraticCurveTo(x1,y1,x2,y2), 4=closePath
        const flat: unknown = args[1][0];
        if (isArrayLike(flat)) {
          const arr = Array.from(flat);
          let k = 0;
          while (k < arr.length) {
            const sub = arr[k++];
            if (sub === 0 || sub === OPS.moveTo) {
              curX = Number(arr[k++] ?? 0);
              curY = Number(arr[k++] ?? 0);
              startX = curX;
              startY = curY;
            } else if (sub === 1 || sub === OPS.lineTo) {
              const nx = Number(arr[k++] ?? 0);
              const ny = Number(arr[k++] ?? 0);
              pushSeg(curX, curY, nx, ny, layerIdx);
              curX = nx;
              curY = ny;
            } else if (sub === 2 || sub === OPS.curveTo) {
              const x1 = Number(arr[k++] ?? 0);
              const y1 = Number(arr[k++] ?? 0);
              const x2 = Number(arr[k++] ?? 0);
              const y2 = Number(arr[k++] ?? 0);
              const x3 = Number(arr[k++] ?? 0);
              const y3 = Number(arr[k++] ?? 0);
              emitCubic(curX, curY, x1, y1, x2, y2, x3, y3, layerIdx);
              curX = x3;
              curY = y3;
            } else if (sub === 3) {
              const qx = Number(arr[k++] ?? 0);
              const qy = Number(arr[k++] ?? 0);
              const ex = Number(arr[k++] ?? 0);
              const ey = Number(arr[k++] ?? 0);
              // Promote quadratic Bezier to cubic for uniform sampling
              emitCubic(curX, curY, curX + (2 / 3) * (qx - curX), curY + (2 / 3) * (qy - curY), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey, layerIdx);
              curX = ex;
              curY = ey;
            } else if (sub === 4 || sub === OPS.closePath) {
              pushSeg(curX, curY, startX, startY, layerIdx);
              curX = startX;
              curY = startY;
            } else if (sub === OPS.curveTo2) {
              const x2 = Number(arr[k++] ?? 0);
              const y2 = Number(arr[k++] ?? 0);
              const x3 = Number(arr[k++] ?? 0);
              const y3 = Number(arr[k++] ?? 0);
              emitCubic(curX, curY, curX, curY, x2, y2, x3, y3, layerIdx);
              curX = x3;
              curY = y3;
            } else if (sub === OPS.curveTo3) {
              const x1 = Number(arr[k++] ?? 0);
              const y1 = Number(arr[k++] ?? 0);
              const x3 = Number(arr[k++] ?? 0);
              const y3 = Number(arr[k++] ?? 0);
              emitCubic(curX, curY, x1, y1, x3, y3, x3, y3, layerIdx);
              curX = x3;
              curY = y3;
            } else if (sub === OPS.rectangle) {
              const rx = Number(arr[k++] ?? 0);
              const ry = Number(arr[k++] ?? 0);
              const rw = Number(arr[k++] ?? 0);
              const rh = Number(arr[k++] ?? 0);
              pushSeg(rx, ry, rx + rw, ry, layerIdx);
              pushSeg(rx + rw, ry, rx + rw, ry + rh, layerIdx);
              pushSeg(rx + rw, ry + rh, rx, ry + rh, layerIdx);
              pushSeg(rx, ry + rh, rx, ry, layerIdx);
              curX = rx;
              curY = ry;
              startX = rx;
              startY = ry;
            } else {
              break;
            }
          }
        }
      }
    } else if (fn === OPS.moveTo && Array.isArray(args) && args.length >= 2) {
      walkPath([OPS.moveTo], args.map(Number), layerForColor(strokeColor));
    } else if (fn === OPS.lineTo && Array.isArray(args) && args.length >= 2) {
      walkPath([OPS.lineTo], args.map(Number), layerForColor(strokeColor));
    } else if ((fn === OPS.curveTo || fn === OPS.curveTo2 || fn === OPS.curveTo3) && Array.isArray(args)) {
      walkPath([fn], args.map(Number), layerForColor(strokeColor));
    } else if (fn === OPS.closePath) {
      walkPath([OPS.closePath], [], layerForColor(strokeColor));
    } else if (fn === OPS.rectangle && Array.isArray(args) && args.length >= 4) {
      walkPath([OPS.rectangle], args.map(Number), layerForColor(strokeColor));
    }
  }

  for (const item of textItems) {
    const str = (item.str ?? "").trim().slice(0, 200);
    if (!str) continue;
    const tf = item.transform;
    if (!tf || tf.length < 6) continue;
    if (texts.length >= maxTexts) {
      droppedTexts++;
      continue;
    }
    const x = Number(tf[4] ?? 0);
    const y = Number(tf[5] ?? 0);
    const h = Math.max(1, Number(item.height ?? Math.hypot(Number(tf[2] ?? 0), Number(tf[3] ?? 0))) || 8);
    const rotDeg = (Math.atan2(Number(tf[1] ?? 0), Number(tf[0] ?? 1)) * 180) / Math.PI;
    track(x, y);
    texts.push({
      x: r3(x),
      y: r3(y),
      text: str,
      height: r3(h),
      ...(Math.abs(rotDeg) > 0.1 ? { rotationDeg: Math.round(rotDeg * 10) / 10 } : {}),
      layerIndex: 1,
    });
  }

  if (droppedSegments > 0) warnings.push(`PDF page exceeded ${maxSegments.toLocaleString("en-US")} vector segments; ${droppedSegments.toLocaleString("en-US")} remaining ${droppedSegments === 1 ? "segment was" : "segments were"} truncated.`);
  if (droppedTexts > 0) warnings.push(`PDF page exceeded ${maxTexts.toLocaleString("en-US")} text items; ${droppedTexts.toLocaleString("en-US")} remaining ${droppedTexts === 1 ? "text item was" : "text items were"} truncated.`);
  if (segments.length === 0) warnings.push("No vector linework was found on this PDF page (it may be a raster scan).");
  else if (texts.length === 0 && opts.maxTexts !== 0) {
    warnings.push("Vector linework was extracted from this PDF page, but no usable text was found on it; room labels and other text were not imported.");
  }

  const bounds = Number.isFinite(minX)
    ? { minX: r3(minX), minY: r3(minY), maxX: r3(maxX), maxY: r3(maxY) }
    : { minX: 0, minY: 0, maxX: r3(pageWidthPt), maxY: r3(pageHeightPt) };

  return {
    vectors: {
      layers,
      segments,
      ...(texts.length > 0 ? { texts } : {}),
      bounds,
      sourceVersion: "PDF",
      ...(droppedSegments > 0 ? { droppedSegments } : {}),
      ...(droppedTexts > 0 ? { droppedTexts } : {}),
    },
    warnings,
  };
}

interface PdfJsLike {
  readonly OPS: PdfOpsTable;
  getDocument(params: { readonly data: Uint8Array; readonly useSystemFonts?: boolean; readonly isEvalSupported?: boolean }): {
    readonly promise: Promise<{
      readonly numPages: number;
      getPage(n: number): Promise<{
        getViewport(opts: { readonly scale: number }): { readonly width: number; readonly height: number };
        getOperatorList(): Promise<PdfOperatorListLike>;
        getTextContent(): Promise<{ readonly items: readonly PdfTextItemLike[] }>;
      }>;
    }>;
    destroy(): Promise<void>;
  };
}

async function loadPdfJs(): Promise<PdfJsLike> {
  if (typeof window !== "undefined") {
    return await import("pdfjs-dist");
  }
  const g = globalThis as Record<string, unknown>;
  if (!g.pdfjsWorker) {
    try {
      // @ts-expect-error pdfjs-dist worker entry ships without .d.ts declarations
      g.pdfjsWorker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
    } catch {
      // Fall through if worker import is already configured
    }
  }
  return await import("pdfjs-dist/legacy/build/pdf.mjs");
}

/**
 * Parse a vector PDF buffer (`Uint8Array`) at the chosen 1-based page into
 * scaled `UnderlayVectorData` (PDF points, 1/72 inch, origin bottom-left, Y up).
 */
export async function parseVectorPdf(bytes: Uint8Array, opts: ReadVectorPdfOptions = {}): Promise<ReadVectorPdfResult> {
  if (bytes.byteLength === 0) throw new Error("The PDF file is empty.");
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, isEvalSupported: false });
  try {
    const doc = await task.promise;
    const pageNo = Math.max(1, Math.min(doc.numPages, Math.floor(opts.page ?? 1)));
    const page = await doc.getPage(pageNo);
    const vp = page.getViewport({ scale: 1 });
    const [opList, textContent] = await Promise.all([page.getOperatorList(), page.getTextContent()]);
    const { vectors, warnings } = extractPdfVectorsFromOps(opList, pdfjs.OPS, textContent.items, vp.width, vp.height, opts);
    return {
      page: pageNo,
      pageCount: doc.numPages,
      pageWidthPt: vp.width,
      pageHeightPt: vp.height,
      vectors,
      warnings,
    };
  } finally {
    await task.destroy().catch(() => {});
  }
}
