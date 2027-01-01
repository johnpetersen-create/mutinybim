import {
  ACadVersion,
  BlockTypeFlags,
  Arc,
  Circle,
  Color,
  Dimension,
  DwgReader,
  DwgReaderConfiguration,
  DxfReader,
  DxfReaderConfiguration,
  Ellipse,
  Face3D,
  Hatch,
  HatchBoundaryPathPolyline,
  Insert,
  Leader,
  Line,
  LwPolyline,
  MText,
  MultiLeader,
  Ole2Frame,
  PlotPaperUnits,
  Polyline2D,
  Polyline3D,
  ProxyEntity,
  Solid,
  Spline,
  TableEntity,
  TextEntity,
  UnknownEntity,
  UnitsType,
  Vertex2D,
  Vertex3D,
  Viewport,
  type CadDocument,
  type Entity,
  type XYZ,
} from "@node-projects/acad-ts";
import {
  UNDERLAY_MAX_LAYERS,
  UNDERLAY_MAX_SEGMENTS,
  UNDERLAY_MAX_TEXTS,
  type CadUnit,
  type UnderlayLayer,
  type UnderlayVectorData,
  type UnderlayVectorSegment,
  type UnderlayVectorSegment3d,
  type UnderlayVectorText,
  affineDeterminant2D, applyAffine2D, applyAffineVector2D, composeAffine2D, type Affine2D,
  textWidth,
} from "@permitzip/bim-kernel";
import { CAD_LINE_PITCH, CAP_PER_EM } from "./cad-text";
import { keepBlockBasePointsApart } from "./dxf-block-base-points";

export interface ReadCadOptions {
  /** Override format auto-detection (`"dwg"` or `"dxf"`). */
  readonly format?: "dwg" | "dxf";
  /** Optional filename used as a hint when magic bytes are ambiguous. */
  readonly fileName?: string;
  /** Maximum number of 2D+3D segments to retain (default kernel cap). */
  readonly maxSegments?: number;
  /** Maximum number of text entities to retain (default kernel cap). */
  readonly maxTexts?: number;
}

export interface ReadCadResult {
  readonly format: "dwg" | "dxf";
  readonly sourceVersion: string;
  readonly cadUnit?: CadUnit;
  readonly has3d: boolean;
  readonly vectors: UnderlayVectorData;
  readonly entityCounts: Readonly<Record<string, number>>;
  /** Occurrences seen in the visible model-space walk, including repeated block inserts. */
  readonly annotationCoverage: readonly CadAnnotationCoverage[];
  readonly warnings: readonly string[];
}

export interface CadAnnotationCoverage {
  readonly kind: "label" | "table" | "dimension" | "leader" | "embedded-object" | "proxy" | "unknown";
  readonly status: "label-only" | "block-graphics-only" | "not-read";
  readonly occurrences: number;
  /** First source handle seen, when available. It is local to this drawing. */
  readonly sampleHandle?: string;
}

interface Transform3 extends Affine2D {
  readonly tz: number;
  readonly sz: number;
}

/** The longest label an underlay keeps. */
const UNDERLAY_TEXT_LENGTH = 200;
/** Words in pieces no longer than a label, never cut inside a character that takes two places, such as an emoji. */
function labelPieces(words: string): string[] {
  const pieces: string[] = [];
  let rest = words;
  while (rest.length > UNDERLAY_TEXT_LENGTH) {
    const cut = /[\ud800-\udbff]/.test(rest.charAt(UNDERLAY_TEXT_LENGTH - 1)) ? UNDERLAY_TEXT_LENGTH - 1 : UNDERLAY_TEXT_LENGTH;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  return [...pieces, rest];
}

const IDENTITY_TRANSFORM: Transform3 = { tx: 0, ty: 0, tz: 0, a: 1, b: 0, c: 0, d: 1, sz: 1 };

function applyTransform(p: { readonly x: number; readonly y: number; readonly z: number }, t: Transform3) {
  const xy = applyAffine2D(t, p);
  return { x: xy.x, y: xy.y, z: t.tz + p.z * t.sz };
}

function detectFormat(bytes: Uint8Array, opts: ReadCadOptions): "dwg" | "dxf" {
  if (opts.format) return opts.format;
  if (bytes.byteLength >= 6) {
    const head = String.fromCharCode(...bytes.subarray(0, 6));
    if (/^(AC10|MC0\.|AC1\.|AC2\.)/.test(head)) return "dwg";
  }
  if (opts.fileName && /\.dwg$/i.test(opts.fileName)) return "dwg";
  return "dxf";
}

function unitsTypeToCadUnit(u: UnitsType | number | undefined): CadUnit | undefined {
  switch (u) {
    case UnitsType.Inches:
    case UnitsType.USSurveyInches:
      return "in";
    case UnitsType.Feet:
    case UnitsType.USSurveyFeet:
      return "ft";
    case UnitsType.Millimeters:
      return "mm";
    case UnitsType.Centimeters:
      return "cm";
    case UnitsType.Meters:
      return "m";
    default:
      return undefined;
  }
}

function versionLabel(v: ACadVersion | number | undefined): string {
  if (v === undefined) return "AC1018";
  const name = ACadVersion[v as ACadVersion];
  return typeof name === "string" ? name : `AC${String(v)}`;
}

function colorToHex(color: Color | undefined | null): string | undefined {
  if (!color) return undefined;
  if (color.isByLayer || color.isByBlock) return undefined;
  const r = color.r;
  const g = color.g;
  const b = color.b;
  if (typeof r === "number" && typeof g === "number" && typeof b === "number" && Number.isFinite(r + g + b)) {
    const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
    return `#${hex(r)}${hex(g)}${hex(b)}`;
  }
  return undefined;
}

const SYMBOLS: Readonly<Record<string, string>> = { c: "Ø", d: "°", p: "±" };
const fromHex = (hex: string) => String.fromCharCode(parseInt(hex, 16));

/** A single line of CAD text as it reads: `%%c` and its like are symbols, and `\U+XXXX` is a character. */
function cleanText(raw: string): string {
  return raw
    .replace(/\\U\+([0-9A-F]{4})/gi, (_, hex: string) => fromHex(hex))
    .replace(/%%([cdp])/gi, (_, code: string) => SYMBOLS[code.toLowerCase()] ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * What a paragraph's text can hold besides its own characters, in the order they are looked for: a typed `\`, `{` or `}`,
 * a break or fixed space, underline and its like (which end with no semicolon), a character by its number, any other code,
 * a group's braces, and a symbol.
 */
const PARAGRAPH_CODE = /\\([\\{}])|\\([PNX~])|\\[LlOoKk]|\\U\+([0-9A-Fa-f]{4})|\\[A-Za-z][^;]*;|[{}]|%%([CDPcdp])/g;

/** A stack can change a measurement. A literal backslash is written twice. */
const STACKED_TEXT = /(?:^|[^\\])(?:\\\\)*\\S[^;]*;/;

/** The end of a paragraph, and not a typed `\\` before a `P`. */
const PARAGRAPH_END = /(?<=(?<!\\)(?:\\\\)*)\\P/;

/** A paragraph's words in one pass, so a typed character is never read again as part of a code. */
function cleanMText(raw: string): string {
  return raw.replace(PARAGRAPH_CODE, (_, typed?: string, space?: string, hex?: string, symbol?: string) => {
    if (typed) return typed;
    if (space) return " ";
    if (hex) return fromHex(hex);
    return symbol ? SYMBOLS[symbol.toLowerCase()] ?? "" : "";
  }).replace(/\s+/g, " ").trim();
}

/**
 * Where one line of a paragraph starts, on its baseline, and the way it runs. The insertion point is a corner, edge or
 * middle of the box all its `lines` fill, and `line` counts down from the first.
 */
function lineStart(text: MText, words: string, line = 0, lines = 1): { readonly at: { x: number; y: number; z: number }; readonly angle: number } {
  const at = xyzOf(text.insertPoint);
  const run = xyzOf(text.alignmentPoint);
  const angle = Math.hypot(run.x, run.y) > 1e-9 ? Math.atan2(run.y, run.x) : Number(text.rotation ?? 0);
  const height = Number(text.height ?? 0);
  const pitch = height * CAD_LINE_PITCH * (Number(text.lineSpacing ?? 1) || 1);
  // Words longer than the box wrap inside it.
  const width = Math.min(Number(text.rectangleWidth ?? 0) || Infinity, textWidth("regular", words, height / CAP_PER_EM));
  const corner = (Number(text.attachmentPoint) || 1) - 1;
  const back = width * ((corner % 3) / 2);
  // How much of the box is above the insertion point: none, half or all of it.
  const above = [0, 0.5, 1][Math.floor(corner / 3)] ?? 0;
  const down = height * (1 - above) + pitch * (line - (lines - 1) * above);
  return { at: { x: at.x - Math.cos(angle) * back + Math.sin(angle) * down, y: at.y - Math.sin(angle) * back - Math.cos(angle) * down, z: at.z }, angle };
}

/** A paragraph's words on the lines it wraps to, none longer than a label holds. */
function linesOf(text: MText, height: number): string[] {
  const width = Number(text.rectangleWidth ?? 0) || Infinity;
  return (text.value ?? "").split(PARAGRAPH_END).flatMap((paragraph) => {
    const lines: string[] = [];
    for (const word of cleanMText(paragraph).split(" ").flatMap(labelPieces)) {
      const longer = `${lines.at(-1) ?? ""} ${word}`.trim();
      if (lines.length > 0 && longer.length <= UNDERLAY_TEXT_LENGTH && textWidth("regular", longer, height / CAP_PER_EM) <= width) lines[lines.length - 1] = longer;
      else lines.push(word);
    }
    return lines;
  });
}

function roundCoord(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function bulgeArcPoints(
  p1: { readonly x: number; readonly y: number },
  p2: { readonly x: number; readonly y: number },
  bulge: number,
): readonly { readonly x: number; readonly y: number }[] {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);
  if (!(chord > 1e-6) || Math.abs(bulge) < 1e-4) return [p1, p2];
  const theta = 4 * Math.atan(bulge);
  const radius = Math.abs(chord / (2 * Math.sin(theta / 2)));
  if (!Number.isFinite(radius) || radius > 1e8) return [p1, p2];
  const halfChord = chord / 2;
  const sagitta = Math.abs(bulge) * halfChord;
  const apothem = radius - sagitta;
  const mx = (p1.x + p2.x) / 2;
  const my = (p1.y + p2.y) / 2;
  const nx = -dy / chord;
  const ny = dx / chord;
  const sign = bulge >= 0 ? 1 : -1;
  const cx = mx + nx * apothem * sign;
  const cy = my + ny * apothem * sign;
  const startAngle = Math.atan2(p1.y - cy, p1.x - cx);
  const steps = Math.max(4, Math.min(32, Math.ceil((Math.abs(theta) / (Math.PI * 2)) * 24)));
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = startAngle + (theta * i) / steps;
    out.push({ x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) });
  }
  return out;
}

function xyzOf(p: XYZ | { readonly x: number; readonly y: number; readonly z?: number } | undefined): { x: number; y: number; z: number } {
  return { x: Number(p?.x ?? 0), y: Number(p?.y ?? 0), z: Number(p?.z ?? 0) };
}

/**
 * Parse a binary DWG (AC1009–AC1032) or ASCII/binary DXF buffer into normalized
 * `UnderlayVectorData` ready for `place_underlay` (horizontal or vertical 3D planes).
 */
export function parseCadFile(bytes: Uint8Array, opts: ReadCadOptions = {}): ReadCadResult {
  if (bytes.byteLength === 0) {
    throw new Error("The CAD file is empty.");
  }
  const format = detectFormat(bytes, opts);
  const warnings: string[] = [];
  let doc: CadDocument;
  try {
    const config = format === "dwg" ? new DwgReaderConfiguration() : new DxfReaderConfiguration();
    config.keepUnknownEntities = true;
    if (format === "dxf") keepBlockBasePointsApart();
    doc = config instanceof DwgReaderConfiguration
      ? DwgReader.readFromStreamWithConfig(new Uint8Array(bytes).buffer, config)
      : DxfReader.readFromStreamWithConfig(bytes, config);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not parse ${format.toUpperCase()} file${opts.fileName ? ` "${opts.fileName}"` : ""}: ${reason}`);
  }

  const maxSegments = Math.min(UNDERLAY_MAX_SEGMENTS, Math.max(100, opts.maxSegments ?? UNDERLAY_MAX_SEGMENTS));
  const maxTexts = Math.min(UNDERLAY_MAX_TEXTS, Math.max(50, opts.maxTexts ?? UNDERLAY_MAX_TEXTS));
  // Count declarations in this file, not repeated inserts, and never follow
  // paths or interpret authoring-program "resolved" flags as proof of coverage.
  let externalDrawingCount: number | undefined;
  if (doc.blockRecords) {
    externalDrawingCount = 0;
    for (const block of doc.blockRecords) {
      if (block.blockEntity?.xRefPath?.trim() || (block.combinedFlags & (BlockTypeFlags.XRef | BlockTypeFlags.XRefOverlay))) {
        externalDrawingCount++;
      }
    }
    if (externalDrawingCount > 0) {
      warnings.push(`External drawing declarations: ${externalDrawingCount}. Referenced files were not opened. Link them separately if needed.`);
    }
  }

  // Build layer table
  const layers: UnderlayLayer[] = [];
  const layerIndexByName = new Map<string, number>();
  const ensureLayer = (nameRaw: string | undefined, color?: string, visible?: boolean): number => {
    const name = (nameRaw ?? "0").trim() || "0";
    const key = name.toLowerCase();
    const existing = layerIndexByName.get(key);
    if (existing !== undefined) return existing;
    if (layers.length >= UNDERLAY_MAX_LAYERS) return 0;
    const idx = layers.length;
    layerIndexByName.set(key, idx);
    layers.push({ name, ...(color ? { color } : {}), ...(visible === false ? { visible: false } : {}) });
    return idx;
  };

  ensureLayer("0");
  for (const layer of doc.layers ?? []) {
    const hex = colorToHex(layer.color);
    const isFrozen = (Number(layer.flags ?? 0) & 1) !== 0;
    const visible = layer.isOn !== false && !isFrozen;
    ensureLayer(layer.name, hex, visible);
  }

  const segments2d: UnderlayVectorSegment[] = [];
  const segments3d: UnderlayVectorSegment3d[] = [];
  const texts: UnderlayVectorText[] = [];
  const entityCounts = new Map<string, number>();
  const coverage = new Map<string, CadAnnotationCoverage>();
  const noteCoverage = (ent: Entity, kind: CadAnnotationCoverage["kind"], status: CadAnnotationCoverage["status"]) => {
    const key = `${kind}:${status}`;
    const existing = coverage.get(key);
    const sampleHandle = existing?.sampleHandle ?? (Number.isSafeInteger(ent.handle) && ent.handle > 0 ? ent.handle.toString(16).toUpperCase() : undefined);
    coverage.set(key, { kind, status, occurrences: (existing?.occurrences ?? 0) + 1, ...(sampleHandle ? { sampleHandle } : {}) });
  };
  let has3d = false;
  let droppedSegments = 0;
  let droppedTexts = 0;
  let skippedFillPaths = 0;
  let skippedStackedLabels = 0;
  const tooDeepInserts = new Set<Insert>();
  const blocklessInserts = new Set<Insert>();

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const track = (x: number, y: number, z: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    if (Math.abs(z) > 1e-3) has3d = true;
  };

  const addSeg = (aRaw: { x: number; y: number; z: number }, bRaw: { x: number; y: number; z: number }, layerIdx: number, xform: Transform3) => {
    const a = applyTransform(aRaw, xform);
    const b = applyTransform(bRaw, xform);
    if (!Number.isFinite(a.x + a.y + a.z + b.x + b.y + b.z)) return;
    if (Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) < 1e-6) return;
    if (segments2d.length + segments3d.length >= maxSegments) {
      droppedSegments++;
      return;
    }
    track(a.x, a.y, a.z);
    track(b.x, b.y, b.z);
    if (Math.abs(a.z) > 1e-3 || Math.abs(b.z) > 1e-3) {
      segments3d.push([roundCoord(a.x), roundCoord(a.y), roundCoord(a.z), roundCoord(b.x), roundCoord(b.y), roundCoord(b.z), layerIdx]);
    } else {
      segments2d.push([roundCoord(a.x), roundCoord(a.y), roundCoord(b.x), roundCoord(b.y), layerIdx]);
    }
  };

  const addText = (posRaw: { x: number; y: number; z: number }, words: string, height: number, rotRad: number, layerIdx: number, xform: Transform3) => {
    const [cleaned] = labelPieces(words);
    if (!cleaned) return;
    const pos = applyTransform(posRaw, xform);
    if (!Number.isFinite(pos.x + pos.y + pos.z)) return;
    if (texts.length >= maxTexts) {
      droppedTexts++;
      return;
    }
    track(pos.x, pos.y, pos.z);
    const { x: dx, y: dy } = applyAffineVector2D(xform, { x: Math.cos(rotRad), y: Math.sin(rotRad) });
    const deg = Math.atan2(dy, dx) * 180 / Math.PI;
    // Area divided by baseline length gives the perpendicular height, even under shear or reflection.
    const areaScale = Math.abs(affineDeterminant2D(xform));
    const scaledH = Math.abs(height) * (areaScale / Math.hypot(dx, dy)) || 0.1;
    texts.push({
      x: roundCoord(pos.x),
      y: roundCoord(pos.y),
      ...(Math.abs(pos.z) > 1e-3 ? { z: roundCoord(pos.z) } : {}),
      text: cleaned,
      height: Math.max(0.001, roundCoord(scaledH)),
      ...(Math.abs(deg) > 0.1 ? { rotationDeg: Math.round(deg * 10) / 10 } : {}),
      layerIndex: layerIdx,
    });
  };

  const visitEntity = (ent: Entity, xform: Transform3, parentLayerIdx: number, depth: number): void => {
    if (ent.isInvisible) return;
    const typeName = ent.objectName || ent.constructor?.name || "ENTITY";
    entityCounts.set(typeName, (entityCounts.get(typeName) ?? 0) + 1);
    // A dimension comes with its picture as a block. Older files may leave it out.
    if (ent instanceof Dimension && ent.block && depth < 8) {
      const before = segments2d.length + segments3d.length + texts.length;
      const layer = ent.layer?.name && ent.layer.name !== "0" ? ensureLayer(ent.layer.name, colorToHex(ent.layer.color)) : parentLayerIdx;
      for (const child of ent.block.entities) visitEntity(child, xform, layer, depth + 1);
      noteCoverage(ent, "dimension", segments2d.length + segments3d.length + texts.length > before ? "block-graphics-only" : "not-read");
      return;
    }
    const unreadKind = ent instanceof Dimension ? "dimension"
      : ent instanceof Leader || ent instanceof MultiLeader ? "leader"
      : ent instanceof Ole2Frame || typeName === "OLEFRAME" ? "embedded-object"
      : ent instanceof ProxyEntity ? "proxy"
      : ent instanceof UnknownEntity ? "unknown"
      : undefined;
    if (unreadKind) {
      noteCoverage(ent, unreadKind, "not-read");
      return;
    }
    const rawLayerName = ent.layer?.name;
    const layerIdx = rawLayerName && rawLayerName !== "0" ? ensureLayer(rawLayerName, colorToHex(ent.layer?.color)) : parentLayerIdx;

    if (ent instanceof Line) {
      addSeg(xyzOf(ent.startPoint), xyzOf(ent.endPoint), layerIdx, xform);
      return;
    }

    if (ent instanceof LwPolyline) {
      const verts = ent.vertices ?? [];
      const z = Number(ent.elevation ?? 0);
      const count = verts.length;
      if (count < 2) return;
      const closed = Boolean(ent.isClosed);
      const limit = closed ? count : count - 1;
      for (let i = 0; i < limit; i++) {
        const v1 = verts[i];
        const v2 = verts[(i + 1) % count];
        const p1 = v1?.location;
        const p2 = v2?.location;
        if (!v1 || !p1 || !p2 || !Number.isFinite(p1.x) || !Number.isFinite(p1.y) || !Number.isFinite(p2.x) || !Number.isFinite(p2.y)) {
          throw new Error("A polyline in this CAD file has a missing corner. Save the drawing again and retry.");
        }
        const bulge = Number(v1.bulge ?? 0);
        const pts = Math.abs(bulge) > 1e-4 ? bulgeArcPoints(p1, p2, bulge) : [p1, p2];
        let a: (typeof pts)[number] | undefined;
        for (const b of pts) {
          if (a) addSeg({ x: a.x, y: a.y, z }, { x: b.x, y: b.y, z }, layerIdx, xform);
          a = b;
        }
      }
      return;
    }

    if (ent instanceof Polyline2D || ent instanceof Polyline3D) {
      const verts: XYZ[] = [];
      for (const v of ent.vertices) {
        if (v instanceof Vertex2D || v instanceof Vertex3D) verts.push(v.location);
      }
      const count = verts.length;
      if (count < 2) return;
      const closed = Boolean(ent.isClosed);
      const limit = closed ? count : count - 1;
      for (let i = 0; i < limit; i++) {
        addSeg(xyzOf(verts[i]), xyzOf(verts[(i + 1) % count]), layerIdx, xform);
      }
      return;
    }

    if (ent instanceof Arc) {
      const c = xyzOf(ent.center);
      const r = Number(ent.radius ?? 0);
      if (!(r > 1e-6)) return;
      const start = Number(ent.startAngle ?? 0);
      let end = Number(ent.endAngle ?? Math.PI * 2);
      while (end <= start) end += Math.PI * 2;
      const sweep = end - start;
      const steps = Math.max(6, Math.min(36, Math.ceil((sweep / (Math.PI * 2)) * 28)));
      for (let i = 0; i < steps; i++) {
        const a0 = start + (sweep * i) / steps;
        const a1 = start + (sweep * (i + 1)) / steps;
        addSeg(
          { x: c.x + r * Math.cos(a0), y: c.y + r * Math.sin(a0), z: c.z },
          { x: c.x + r * Math.cos(a1), y: c.y + r * Math.sin(a1), z: c.z },
          layerIdx,
          xform,
        );
      }
      return;
    }

    if (ent instanceof Circle) {
      const c = xyzOf(ent.center);
      const r = Number(ent.radius ?? 0);
      if (!(r > 1e-6)) return;
      const steps = 24;
      for (let i = 0; i < steps; i++) {
        const a0 = (i / steps) * Math.PI * 2;
        const a1 = ((i + 1) / steps) * Math.PI * 2;
        addSeg(
          { x: c.x + r * Math.cos(a0), y: c.y + r * Math.sin(a0), z: c.z },
          { x: c.x + r * Math.cos(a1), y: c.y + r * Math.sin(a1), z: c.z },
          layerIdx,
          xform,
        );
      }
      return;
    }

    if (ent instanceof Ellipse) {
      const c = xyzOf(ent.center);
      const ep = xyzOf(ent.majorAxisEndPoint);
      const ratio = Number(ent.radiusRatio ?? 1);
      const rx = Math.hypot(ep.x, ep.y);
      if (!(rx > 1e-6)) return;
      const ry = rx * ratio;
      const rot = Math.atan2(ep.y, ep.x);
      const start = Number(ent.startParameter ?? 0);
      let end = Number(ent.endParameter ?? Math.PI * 2);
      if (end <= start) end += Math.PI * 2;
      const steps = 28;
      const ptAt = (t: number) => {
        const lx = rx * Math.cos(t);
        const ly = ry * Math.sin(t);
        return {
          x: c.x + lx * Math.cos(rot) - ly * Math.sin(rot),
          y: c.y + lx * Math.sin(rot) + ly * Math.cos(rot),
          z: c.z,
        };
      };
      for (let i = 0; i < steps; i++) {
        const t0 = start + ((end - start) * i) / steps;
        const t1 = start + ((end - start) * (i + 1)) / steps;
        addSeg(ptAt(t0), ptAt(t1), layerIdx, xform);
      }
      return;
    }

    if (ent instanceof Spline) {
      const pts = (ent.fitPoints && ent.fitPoints.length >= 2 ? ent.fitPoints : ent.controlPoints) ?? [];
      for (let i = 0; i + 1 < pts.length; i++) {
        addSeg(xyzOf(pts[i]), xyzOf(pts[i + 1]), layerIdx, xform);
      }
      return;
    }

    if (ent instanceof Face3D || ent instanceof Solid) {
      const corners = [ent.firstCorner, ent.secondCorner, ent.thirdCorner, ent.fourthCorner].map(xyzOf);
      const hidden = ent instanceof Face3D ? Number(ent.flags ?? 0) : 0;
      corners.forEach((corner, i) => {
        // A triangle's last two corners are one point, and that edge has no length to draw.
        if ((hidden & (1 << i)) === 0) addSeg(corner, corners[(i + 1) % 4] ?? corner, layerIdx, xform);
      });
      return;
    }

    if (ent instanceof Hatch && ent.isSolid) {
      const z = Number(ent.elevation ?? 0);
      // The writer emits closed polygons. Never replace an unsupported curve with a straight chord.
      for (const path of ent.paths) {
        const [loop] = path.edges;
        if (path.edges.length !== 1 || !(loop instanceof HatchBoundaryPathPolyline) || !loop.isClosed || loop.vertices.some(p => p.z !== 0)) {
          skippedFillPaths++;
          continue;
        }
        const points = loop.vertices;
        let previous = points.at(-1);
        for (const point of points) {
          if (previous) addSeg({ x: previous.x, y: previous.y, z }, { x: point.x, y: point.y, z }, layerIdx, xform);
          previous = point;
        }
      }
      return;
    }

    if (ent instanceof MText) {
      // Stripping a stacked fraction as formatting would turn 5 1/2 inches into 5.
      if (STACKED_TEXT.test(ent.value ?? "")) {
        skippedStackedLabels++;
        noteCoverage(ent, "label", "not-read");
        return;
      }
      const before = texts.length;
      const height = Number(ent.height ?? 100);
      const add = (words: string, start: ReturnType<typeof lineStart>) => addText(start.at, words, height, start.angle, layerIdx, xform);
      const words = cleanMText(ent.value ?? "");
      // One label where it fits, because a schedule is read as one text per cell. A longer note has one for each line.
      const [first = ""] = (ent.value ?? "").split(PARAGRAPH_END);
      if (words.length <= UNDERLAY_TEXT_LENGTH) add(words, lineStart(ent, cleanMText(first)));
      else linesOf(ent, height).forEach((line, i, all) => add(line, lineStart(ent, line, i, all.length)));
      noteCoverage(ent, "label", texts.length > before ? "label-only" : "not-read");
      return;
    }

    if (ent instanceof TextEntity) {
      const before = texts.length;
      addText(xyzOf(ent.insertPoint), cleanText(ent.value ?? ""), Number(ent.height ?? 100), Number(ent.rotation ?? 0), layerIdx, xform);
      noteCoverage(ent, "label", texts.length > before ? "label-only" : "not-read");
      return;
    }

    if (ent instanceof Insert && depth < 8) {
      const block = ent.block;
      if (!block) {
        if (ent instanceof TableEntity) noteCoverage(ent, "table", "not-read");
        else blocklessInserts.add(ent);
        return;
      }
      const before = segments2d.length + segments3d.length + texts.length;
      const ins = xyzOf(ent.insertPoint);
      const origin = xyzOf(block.blockEntity?.basePoint);
      const sx = Number(ent.xScale ?? 1) || 1;
      const sy = Number(ent.yScale ?? 1) || 1;
      const sz = Number(ent.zScale ?? 1) || 1;
      const rotRad = Number(ent.rotation ?? 0);
      // The block turns about its base point, which stands on the insert's own point.
      const cos = Math.cos(rotRad);
      const sin = Math.sin(rotRad);
      const frame = { a: sx * cos, b: -sy * sin, c: sx * sin, d: sy * cos, tx: 0, ty: 0 };
      const base = applyAffine2D(frame, origin);
      const rows = Math.max(1, Math.min(100, Number(ent.rowCount ?? 1)));
      const cols = Math.max(1, Math.min(100, Number(ent.columnCount ?? 1)));
      const rowSpace = Number(ent.rowSpacing ?? 0);
      const colSpace = Number(ent.columnSpacing ?? 0);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          // INSERT array spacing follows the insert axes, independent of block scale.
          const xy = composeAffine2D(xform, {
            ...frame,
            tx: ins.x + cos * c * colSpace - sin * r * rowSpace - base.x,
            ty: ins.y + sin * c * colSpace + cos * r * rowSpace - base.y,
          });
          const combined: Transform3 = { ...xy, tz: xform.tz + (ins.z - origin.z * sz) * xform.sz, sz: xform.sz * sz };
          for (const child of block.entities) {
            visitEntity(child, combined, layerIdx, depth + 1);
          }
        }
      }
      if (ent instanceof TableEntity) {
        noteCoverage(ent, "table", segments2d.length + segments3d.length + texts.length > before ? "block-graphics-only" : "not-read");
      }
    } else if (ent instanceof TableEntity) {
      noteCoverage(ent, "table", "not-read");
    } else if (ent instanceof Insert) {
      if (!ent.block) blocklessInserts.add(ent);
      // An empty block, such as an external drawing that wasn't opened, leaves nothing out.
      else if (ent.block.entities.count > 0) tooDeepInserts.add(ent);
    }
  };

  // A sheet of notes or schedules has nothing in model space. What it shows is on its layout, at printed size.
  const inModel = [...(doc.entities ?? [])];
  const onPaper = inModel.length > 0 ? [] : [...(doc.paperSpace?.entities ?? [])].filter((ent) => !(ent instanceof Viewport));
  if (onPaper.length > 0) warnings.push("This file has nothing in model space, so its sheet was read instead, at its printed size.");
  for (const ent of [...inModel, ...onPaper]) visitEntity(ent, IDENTITY_TRANSFORM, 0, 0);

  if (droppedSegments > 0) {
    warnings.push(`CAD file exceeded ${maxSegments.toLocaleString("en-US")} vector segments; ${droppedSegments.toLocaleString("en-US")} remaining ${droppedSegments === 1 ? "segment was" : "segments were"} truncated.`);
  }
  if (skippedFillPaths) warnings.push(`Skipped ${skippedFillPaths} solid fill ${skippedFillPaths === 1 ? "outline" : "outlines"}. Only closed polygons are supported. Check the source drawing.`);
  if (skippedStackedLabels) warnings.push(`Skipped ${skippedStackedLabels} ${skippedStackedLabels === 1 ? "label" : "labels"} with stacked text. Check fractions and tolerances in the source drawing.`);
  if (tooDeepInserts.size) warnings.push(`Skipped ${tooDeepInserts.size} block ${tooDeepInserts.size === 1 ? "insert" : "inserts"} past the limit of 8 nested blocks, with everything inside. Check the source drawing for what is missing.`);
  if (blocklessInserts.size) warnings.push(`Skipped ${blocklessInserts.size} block ${blocklessInserts.size === 1 ? "insert" : "inserts"} whose block could not be read. Check the source drawing for what is missing.`);
  if (droppedTexts > 0) {
    warnings.push(`CAD file exceeded ${maxTexts.toLocaleString("en-US")} text annotations; ${droppedTexts.toLocaleString("en-US")} remaining ${droppedTexts === 1 ? "text was" : "texts were"} truncated.`);
  }
  const annotationCoverage = [...coverage].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, row]) => row);
  const annotationNames: Record<CadAnnotationCoverage["kind"], string> = {
    label: "text label", table: "table", dimension: "dimension", leader: "leader",
    "embedded-object": "embedded object", proxy: "proxy object", unknown: "unknown drawing object",
  };
  for (const row of annotationCoverage) {
    if (row.kind === "label") continue;
    const count = `${row.occurrences} ${annotationNames[row.kind]}${row.occurrences === 1 ? "" : "s"}`;
    const example = row.sampleHandle ? ` (for example drawing handle ${row.sampleHandle})` : "";
    if (row.kind === "dimension" && row.status === "block-graphics-only") warnings.push(`CAD showed ${count} as lines and text${example}. They don't measure anything here.`);
    else warnings.push(row.status === "block-graphics-only"
      ? `CAD showed block graphics for ${count}${example}, but did not read the table cells. Check their values in the source drawing.`
      : `CAD did not read ${count}${example}. Check the source drawing before relying on its annotations.`);
  }

  const paperUnit = doc.paperSpace?.layout?.paperUnits === PlotPaperUnits.Millimeters ? "mm" : "in";
  const cadUnit = onPaper.length > 0 ? paperUnit : unitsTypeToCadUnit(doc.header?.insUnits);
  const sourceVersion = versionLabel(doc.header?.version);
  const bounds = Number.isFinite(minX)
    ? {
        minX: roundCoord(minX),
        minY: roundCoord(minY),
        maxX: roundCoord(maxX),
        maxY: roundCoord(maxY),
        ...(has3d ? { minZ: roundCoord(minZ), maxZ: roundCoord(maxZ) } : {}),
      }
    : { minX: 0, minY: 0, maxX: 0, maxY: 0 };

  const vectors: UnderlayVectorData = {
    layers,
    segments: segments2d,
    ...(segments3d.length > 0 ? { segments3d } : {}),
    ...(texts.length > 0 ? { texts } : {}),
    bounds,
    ...(cadUnit ? { cadUnit } : {}),
    sourceVersion,
    ...(externalDrawingCount !== undefined ? { externalDrawingCount } : {}),
    ...(droppedSegments > 0 ? { droppedSegments } : {}),
    ...(droppedTexts > 0 ? { droppedTexts } : {}),
  };

  return {
    format,
    sourceVersion,
    ...(cadUnit ? { cadUnit } : {}),
    has3d,
    vectors,
    entityCounts: Object.fromEntries(entityCounts),
    annotationCoverage,
    warnings,
  };
}
