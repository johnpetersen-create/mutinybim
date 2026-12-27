import {
  ACadVersion,
  AttachmentPointType,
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
  Insert,
  Leader,
  Line,
  LwPolyline,
  MText,
  MultiLeader,
  Ole2Frame,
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
  type CadDocument,
  type Entity,
  type XYZ,
} from "@node-projects/acad-ts";
import {
  UNDERLAY_MAX_LAYERS,
  UNDERLAY_MAX_SEGMENTS,
  UNDERLAY_MAX_TEXTS,
  baselineDropMm,
  paperTextWidth,
  type CadUnit,
  type UnderlayLayer,
  type UnderlayVectorData,
  type UnderlayVectorSegment,
  type UnderlayVectorSegment3d,
  type UnderlayVectorText,
} from "@permitzip/bim-kernel";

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

interface Transform3 {
  readonly tx: number;
  readonly ty: number;
  readonly tz: number;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly rotRad: number;
}

const IDENTITY_TRANSFORM: Transform3 = { tx: 0, ty: 0, tz: 0, sx: 1, sy: 1, sz: 1, rotRad: 0 };

function applyTransform(p: { readonly x: number; readonly y: number; readonly z: number }, t: Transform3): { x: number; y: number; z: number } {
  const x = p.x * t.sx;
  const y = p.y * t.sy;
  const z = p.z * t.sz;
  const c = Math.cos(t.rotRad);
  const s = Math.sin(t.rotRad);
  return {
    x: t.tx + x * c - y * s,
    y: t.ty + x * s + y * c,
    z: t.tz + z,
  };
}

function composeTransform(parent: Transform3, child: Transform3): Transform3 {
  const origin = applyTransform({ x: child.tx, y: child.ty, z: child.tz }, parent);
  return {
    tx: origin.x,
    ty: origin.y,
    tz: origin.z,
    sx: parent.sx * child.sx,
    sy: parent.sy * child.sy,
    sz: parent.sz * child.sz,
    rotRad: parent.rotRad + child.rotRad,
  };
}

function detectFormat(bytes: Uint8Array, opts: ReadCadOptions): "dwg" | "dxf" {
  if (opts.format) return opts.format;
  if (bytes.byteLength >= 6) {
    const head = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!, bytes[4]!, bytes[5]!);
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

function cleanMText(raw: string): string {
  return raw
    // A backslash before a brace or another backslash prints that character. Any other brace only groups formatting.
    // \P starts a new line, and \L, \O and \K with their small letters turn a line under, over or through the words on and off. Every other code runs to its semicolon.
    .replace(/\\([\\{}])|\\[PLlOoKk~]|\\[A-Za-z][^;]*;|[{}]/g, (code, printed?: string) => printed ?? (code === "\\P" || code === "\\~" ? " " : ""))
    .replace(/%%c/gi, "Ø")
    .replace(/%%d/gi, "°")
    .replace(/%%p/gi, "±")
    .replace(/\s+/g, " ")
    .trim();
}

/** Where an MTEXT's words start on their baseline. The file gives the point they are attached to: a corner, a side or the middle. */
function mtextStart(ent: MText): { x: number; y: number; z: number } {
  const at = xyzOf(ent.insertPoint);
  const height = Math.abs(Number(ent.height ?? 100));
  const place = (ent.attachmentPoint ?? AttachmentPointType.TopLeft) - 1;
  const back = paperTextWidth(cleanMText(ent.value ?? ""), height) * (place % 3) / 2;
  const down = place < 3 ? height : place < 6 ? baselineDropMm({ size: height, vAlign: "middle" }) : 0;
  const turn = Number(ent.rotation ?? 0);
  return { x: at.x - Math.cos(turn) * back + Math.sin(turn) * down, y: at.y - Math.sin(turn) * back - Math.cos(turn) * down, z: at.z };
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
  let truncatedSegments = false;
  let truncatedTexts = false;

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
    if (segments2d.length + segments3d.length >= maxSegments) {
      truncatedSegments = true;
      return;
    }
    const a = applyTransform(aRaw, xform);
    const b = applyTransform(bRaw, xform);
    if (!Number.isFinite(a.x + a.y + a.z + b.x + b.y + b.z)) return;
    if (Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) < 1e-6) return;
    track(a.x, a.y, a.z);
    track(b.x, b.y, b.z);
    if (Math.abs(a.z) > 1e-3 || Math.abs(b.z) > 1e-3) {
      segments3d.push([roundCoord(a.x), roundCoord(a.y), roundCoord(a.z), roundCoord(b.x), roundCoord(b.y), roundCoord(b.z), layerIdx]);
    } else {
      segments2d.push([roundCoord(a.x), roundCoord(a.y), roundCoord(b.x), roundCoord(b.y), layerIdx]);
    }
  };

  const addText = (posRaw: { x: number; y: number; z: number }, rawText: string, height: number, rotRad: number, layerIdx: number, xform: Transform3) => {
    if (texts.length >= maxTexts) {
      truncatedTexts = true;
      return;
    }
    const cleaned = cleanMText(rawText).slice(0, 200);
    if (!cleaned) return;
    const pos = applyTransform(posRaw, xform);
    if (!Number.isFinite(pos.x + pos.y + pos.z)) return;
    const scaledH = Math.max(0.1, Math.abs(height) * Math.max(Math.abs(xform.sx), Math.abs(xform.sy)));
    track(pos.x, pos.y, pos.z);
    const deg = (((rotRad + xform.rotRad) * 180) / Math.PI) % 360;
    texts.push({
      x: roundCoord(pos.x),
      y: roundCoord(pos.y),
      ...(Math.abs(pos.z) > 1e-3 ? { z: roundCoord(pos.z) } : {}),
      text: cleaned,
      height: roundCoord(scaledH),
      ...(Math.abs(deg) > 0.1 ? { rotationDeg: Math.round(deg * 10) / 10 } : {}),
      layerIndex: layerIdx,
    });
  };

  const visitEntity = (ent: Entity, xform: Transform3, parentLayerIdx: number, depth: number): void => {
    if (ent.isInvisible) return;
    const typeName = ent.objectName || ent.constructor?.name || "ENTITY";
    entityCounts.set(typeName, (entityCounts.get(typeName) ?? 0) + 1);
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
        const v1 = verts[i]!;
        const v2 = verts[(i + 1) % count]!;
        const p1 = { x: Number(v1.location?.x ?? 0), y: Number(v1.location?.y ?? 0) };
        const p2 = { x: Number(v2.location?.x ?? 0), y: Number(v2.location?.y ?? 0) };
        const bulge = Number(v1.bulge ?? 0);
        const pts = Math.abs(bulge) > 1e-4 ? bulgeArcPoints(p1, p2, bulge) : [p1, p2];
        for (let k = 0; k + 1 < pts.length; k++) {
          const a = pts[k]!;
          const b = pts[k + 1]!;
          addSeg({ x: a.x, y: a.y, z }, { x: b.x, y: b.y, z }, layerIdx, xform);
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
      const c1 = xyzOf(ent.firstCorner);
      const c2 = xyzOf(ent.secondCorner);
      const c3 = xyzOf(ent.thirdCorner);
      const c4 = xyzOf(ent.fourthCorner);
      addSeg(c1, c2, layerIdx, xform);
      addSeg(c2, c3, layerIdx, xform);
      const same34 = Math.hypot(c4.x - c3.x, c4.y - c3.y, c4.z - c3.z) < 1e-6;
      if (same34) {
        addSeg(c3, c1, layerIdx, xform);
      } else {
        addSeg(c3, c4, layerIdx, xform);
        addSeg(c4, c1, layerIdx, xform);
      }
      return;
    }

    if (ent instanceof TextEntity || ent instanceof MText) {
      const before = texts.length;
      addText(ent instanceof MText ? mtextStart(ent) : xyzOf(ent.insertPoint), ent.value ?? "", Number(ent.height ?? 100), Number(ent.rotation ?? 0), layerIdx, xform);
      noteCoverage(ent, "label", texts.length > before ? "label-only" : "not-read");
      return;
    }

    if (ent instanceof Insert && depth < 8) {
      const block = ent.block;
      if (!block) {
        if (ent instanceof TableEntity) noteCoverage(ent, "table", "not-read");
        return;
      }
      const before = segments2d.length + segments3d.length + texts.length;
      const ins = xyzOf(ent.insertPoint);
      const origin = xyzOf(block.blockEntity?.basePoint);
      const sx = Number(ent.xScale ?? 1) || 1;
      const sy = Number(ent.yScale ?? 1) || 1;
      const sz = Number(ent.zScale ?? 1) || 1;
      const rotRad = Number(ent.rotation ?? 0);
      const rows = Math.max(1, Math.min(100, Number(ent.rowCount ?? 1)));
      const cols = Math.max(1, Math.min(100, Number(ent.columnCount ?? 1)));
      const rowSpace = Number(ent.rowSpacing ?? 0);
      const colSpace = Number(ent.columnSpacing ?? 0);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const local: Transform3 = {
            tx: ins.x + c * colSpace - origin.x * sx,
            ty: ins.y + r * rowSpace - origin.y * sy,
            tz: ins.z - origin.z * sz,
            sx,
            sy,
            sz,
            rotRad,
          };
          const combined = composeTransform(xform, local);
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
    }
  };

  for (const ent of doc.entities ?? []) {
    visitEntity(ent, IDENTITY_TRANSFORM, 0, 0);
  }

  if (truncatedSegments) {
    warnings.push(`CAD file exceeded ${maxSegments.toLocaleString("en-US")} vector segments; remaining segments were truncated.`);
  }
  if (truncatedTexts) {
    warnings.push(`CAD file exceeded ${maxTexts.toLocaleString("en-US")} text annotations; remaining texts were truncated.`);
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
    warnings.push(row.status === "block-graphics-only"
      ? `CAD showed block graphics for ${count}${example}, but did not read the table cells. Check their values in the source drawing.`
      : `CAD did not read ${count}${example}. Check the source drawing before relying on its annotations.`);
  }

  const cadUnit = unitsTypeToCadUnit(doc.header?.insUnits);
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
