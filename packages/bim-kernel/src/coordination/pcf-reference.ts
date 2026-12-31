// SPDX-License-Identifier: Apache-2.0
import { contentDigestOfSync } from "../authorship/content-digest";
import { utf8Bytes } from "../authorship/canonical";
import { referenceScaleY } from "../spaces/reference-scale";
import { resolveUnderlayFrame } from "../spaces/underlay-plane";
import { asElementId, type ElementId, type RunPoint } from "../types";
import type { RenderedBlock } from "../blocks/types";

/**
 * A PCF (piping component file) read as reference linework (#2388, first
 * slice). Only straight `PIPE` records are read: two end points and a nominal
 * bore each. Every other component (elbows, tees, valves, supports) is listed
 * as not read with its line number and counted by keyword, never guessed. The
 * header's coordinate and bore units are kept separate. Nothing is placed.
 *
 * The text is untrusted input: the reader is strict (exact keywords, plain
 * decimal numbers, units declared once before the first pipeline) and capped
 * (size, lines, line length, pipelines, pipes, listed locations). A file it
 * can't trust is refused with a reason, not partly read.
 *
 * Format notes follow the Isogen PCF reference (header units, straight PIPE
 * END-POINT records).
 */

/** Characters a PCF may hold (about 1 MiB of ASCII). */
export const PCF_MAX_CHARS = 1_048_576;
export const PCF_MAX_LINES = 60_000;
export const PCF_MAX_LINE_CHARS = 4096;
export const PCF_MAX_PIPELINES = 200;
export const PCF_MAX_PIPES = 2000;
/** Records listed one by one in `notRead`; the rest are counted in `notReadOmitted`. */
export const PCF_MAX_LISTED = 300;
const MAX_COORDINATE_MM = 1e10;
const MAX_BORE_MM = 100_000;

const COORDINATE_UNITS = { MM: 1, INCH: 25.4, "MM-HUNDREDTHS": 0.01 } as const;
const BORE_UNITS = { MM: 1, INCH: 25.4, "INCH-SIXTEENTH": 25.4 / 16 } as const;
export type PcfCoordinateUnit = keyof typeof COORDINATE_UNITS;
export type PcfBoreUnit = keyof typeof BORE_UNITS;
export const PCF_COORDINATE_UNITS = Object.keys(COORDINATE_UNITS) as readonly PcfCoordinateUnit[];
export const PCF_BORE_UNITS = Object.keys(BORE_UNITS) as readonly PcfBoreUnit[];

/** Why a component record was not read. */
export type PcfNotReadReason = "not-supported" | "malformed-end-point" | "end-point-count" | "zero-length" | "bore-mismatch";

export interface PcfPipe {
  readonly pipeline: string;
  /** The `PIPE` keyword's line in the file, from 1. */
  readonly sourceLine: number;
  /** End points in model millimetres (through the frame, when one is given). */
  readonly start: RunPoint;
  readonly end: RunPoint;
  /** End points in the file's own axes, converted to millimetres. */
  readonly sourceMm: { readonly start: RunPoint; readonly end: RunPoint };
  /** Nominal bore as written, in `units.bore`. */
  readonly bore: number;
  readonly boreMm: number;
  readonly lengthMm: number;
}

export interface PcfNotRead {
  readonly kind: string;
  readonly pipeline: string;
  readonly line: number;
  readonly reason: PcfNotReadReason;
}

export interface PcfLinework {
  /** `sha384:` of the text as given (UTF-8), so two reads can say whether they read the same file. */
  readonly digest: string;
  readonly units: { readonly coordinates: PcfCoordinateUnit; readonly bore: PcfBoreUnit };
  /** "source": model mm equal the file's mm. "underlay": placed through a linked drawing's frame. */
  readonly frame: "source" | "underlay";
  readonly pipelines: readonly string[];
  readonly pipes: readonly PcfPipe[];
  /** Records not read, counted by keyword (`{ ELBOW: 4, TEE: 1 }`), including straight pipes that couldn't be read. */
  readonly skipped: Readonly<Record<string, number>>;
  /** The first `PCF_MAX_LISTED` records not read, each with its line and reason. */
  readonly notRead: readonly PcfNotRead[];
  readonly notReadOmitted: number;
  /** Lines the reader kept out without reading (attributes such as ITEM-CODE, header lines, the MATERIALS section). */
  readonly opaqueLines: number;
}

export class PcfReadError extends Error {
  constructor(message: string, readonly line?: number) {
    super(line !== undefined ? `PCF line ${line}: ${message}` : message);
    this.name = "PcfReadError";
  }
}

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d{1,3})?$/u;
const INTEGER = /^[+-]?\d+$/u;
const KEYWORD = /^[A-Z][A-Z0-9-]{0,60}$/u;
// Any control character other than tab, LF and CR (a CR only as part of CRLF).
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u;

type Endpoint = { readonly mm: RunPoint; readonly bore: number; readonly boreMm: number };

function endpoint(fields: readonly string[], coord: PcfCoordinateUnit, bore: PcfBoreUnit): Endpoint | null {
  if (fields.length < 4) return null;
  const raw = fields.slice(0, 4);
  if (raw.some((v) => !NUMBER.test(v))) return null;
  // Hundredths of a millimetre and sixteenths of an inch are whole counts.
  if (coord === "MM-HUNDREDTHS" && raw.slice(0, 3).some((v) => !INTEGER.test(v))) return null;
  if (bore === "INCH-SIXTEENTH" && !/^\+?\d+$/u.test(raw[3] ?? "")) return null;
  const [x, y, z, size] = raw.map(Number) as [number, number, number, number];
  const k = COORDINATE_UNITS[coord];
  const mm = { x: x * k, y: y * k, z: z * k };
  const boreMm = size * BORE_UNITS[bore];
  if (![mm.x, mm.y, mm.z].every((n) => Number.isFinite(n) && Math.abs(n) <= MAX_COORDINATE_MM)) return null;
  if (!Number.isFinite(boreMm) || boreMm <= 0 || boreMm > MAX_BORE_MM) return null;
  return { mm, bore: size, boreMm };
}

const distance = (a: RunPoint, b: RunPoint) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * Read the straight pipes in one PCF. `toModel` places a point given in the
 * file's millimetres into the model (absent: the file's own coordinates).
 * Throws `PcfReadError` for text it can't trust.
 */
export function readPcfLinework(text: string, toModel?: (p: RunPoint) => RunPoint): PcfLinework {
  if (typeof text !== "string" || text.length === 0) throw new PcfReadError("The PCF text is empty. Give the file's text.");
  if (text.length > PCF_MAX_CHARS) throw new PcfReadError(`The PCF is larger than ${PCF_MAX_CHARS.toLocaleString("en-US")} characters. Read one pipeline's file at a time.`);
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = body.split("\n");
  if (lines.length > PCF_MAX_LINES) throw new PcfReadError(`The PCF has more than ${PCF_MAX_LINES.toLocaleString("en-US")} lines.`);
  for (let i = 0; i < lines.length; i++) {
    let row = lines[i] ?? "";
    if (row.endsWith("\r")) row = lines[i] = row.slice(0, -1);
    if (row.length > PCF_MAX_LINE_CHARS) throw new PcfReadError(`the line is longer than ${PCF_MAX_LINE_CHARS} characters.`, i + 1);
    if (CONTROL.test(row) || row.includes("\r")) throw new PcfReadError("the line holds a control character. Give the PCF as plain text.", i + 1);
  }
  if (!/^ISOGEN-FILES[ \t]+\S/u.test(lines[0] ?? "")) throw new PcfReadError("A PCF starts with an ISOGEN-FILES line. This text doesn't.", 1);

  let coord: PcfCoordinateUnit | undefined;
  let bore: PcfBoreUnit | undefined;
  let pipeline: string | undefined;
  function requiredPipeline(): string {
    if (!pipeline) throw new PcfReadError("A pipe needs a pipeline reference.");
    return pipeline;
  }
  let materials = false;
  let opaqueLines = 0;
  let notReadOmitted = 0;
  const pipelines: string[] = [];
  const pipes: PcfPipe[] = [];
  const notRead: PcfNotRead[] = [];
  const skipped: Record<string, number> = {};
  let current: { readonly kind: string; readonly line: number; readonly ends: (Endpoint | null)[] } | undefined;
  const place = toModel ?? ((p: RunPoint) => p);

  const skip = (kind: string, line: number, reason: PcfNotReadReason) => {
    skipped[kind] = (skipped[kind] ?? 0) + 1;
    if (notRead.length < PCF_MAX_LISTED) notRead.push({ kind, pipeline: requiredPipeline(), line, reason });
    else notReadOmitted++;
  };
  const flush = () => {
    if (!current) return;
    const { kind, line, ends } = current;
    current = undefined;
    if (kind !== "PIPE") return skip(kind, line, "not-supported");
    if (ends.length !== 2) return skip(kind, line, "end-point-count");
    const [a, b] = ends;
    if (!a || !b) return skip(kind, line, "malformed-end-point");
    if (a.boreMm !== b.boreMm) return skip(kind, line, "bore-mismatch");
    const lengthMm = distance(a.mm, b.mm);
    if (lengthMm === 0) return skip(kind, line, "zero-length");
    if (pipes.length >= PCF_MAX_PIPES) throw new PcfReadError(`The PCF holds more than ${PCF_MAX_PIPES} straight pipes. Read a smaller file.`, line);
    pipes.push({ pipeline: requiredPipeline(), sourceLine: line, start: place(a.mm), end: place(b.mm), sourceMm: { start: a.mm, end: b.mm }, bore: a.bore, boreMm: a.boreMm, lengthMm });
  };

  for (let i = 1; i < lines.length; i++) {
    const row = lines[i] ?? "";
    const trimmed = row.trim();
    if (!trimmed) continue;
    if (materials) { opaqueLines++; continue; }
    const [keyword, ...fields] = trimmed.split(/[ \t]+/u) as [string, ...string[]];
    if (/^[ \t]/u.test(row)) {
      // An attribute of the record above. Only a straight pipe's END-POINT is read.
      if (keyword === "END-POINT" && current?.kind === "PIPE") current.ends.push(coord && bore ? endpoint(fields, coord, bore) : null);
      else opaqueLines++;
      continue;
    }
    flush();
    if (keyword === "UNITS-CO-ORDS" || keyword === "UNITS-BORE") {
      if (pipeline) throw new PcfReadError("units must be declared before the first PIPELINE-REFERENCE.", i + 1);
      if (fields.length !== 1) throw new PcfReadError(`${keyword} takes one unit.`, i + 1);
      const code = fields[0] ?? "";
      if (keyword === "UNITS-CO-ORDS") {
        if (coord) throw new PcfReadError("the coordinate units are declared twice.", i + 1);
        if (!Object.hasOwn(COORDINATE_UNITS, code)) throw new PcfReadError(`coordinate units ${code.slice(0, 40)} aren't read. Use one of ${PCF_COORDINATE_UNITS.join(", ")}.`, i + 1);
        coord = code as PcfCoordinateUnit;
      } else {
        if (bore) throw new PcfReadError("the nominal bore units are declared twice.", i + 1);
        if (!Object.hasOwn(BORE_UNITS, code)) throw new PcfReadError(`nominal bore units ${code.slice(0, 40)} aren't read. Use one of ${PCF_BORE_UNITS.join(", ")}.`, i + 1);
        bore = code as PcfBoreUnit;
      }
    } else if (keyword === "PIPELINE-REFERENCE") {
      if (!coord || !bore) throw new PcfReadError("UNITS-CO-ORDS and UNITS-BORE must both come before the first PIPELINE-REFERENCE.", i + 1);
      const name = trimmed.slice(keyword.length).trim();
      if (!name || name.length > 160) throw new PcfReadError("the pipeline reference is empty or longer than 160 characters.", i + 1);
      pipeline = name;
      if (!pipelines.includes(name)) pipelines.push(name);
      if (pipelines.length > PCF_MAX_PIPELINES) throw new PcfReadError(`The PCF names more than ${PCF_MAX_PIPELINES} pipelines.`, i + 1);
    } else if (keyword === "MATERIALS") {
      materials = true;
      opaqueLines++;
    } else if (pipeline && fields.length === 0 && KEYWORD.test(keyword)) {
      current = { kind: keyword, line: i + 1, ends: [] };
    } else {
      opaqueLines++;
    }
  }
  flush();
  if (!coord || !bore) throw new PcfReadError("The PCF declares no UNITS-CO-ORDS or no UNITS-BORE. Neither is assumed.");
  if (pipelines.length === 0) throw new PcfReadError("The PCF declares no PIPELINE-REFERENCE.");
  const digest = contentDigestOfSync(utf8Bytes(text), "sha384");
  return { digest, units: { coordinates: coord, bore }, frame: toModel ? "underlay" : "source", pipelines, pipes, skipped, notRead, notReadOmitted, opaqueLines };
}

/**
 * The frame a calibrated linked drawing puts its source in, for PCF points in
 * millimetres: the drawing's calibration source origin (converted to mm) lands
 * on its model origin, the file's east/north axes follow the drawing's u/v
 * axes and elevation follows its normal. A PCF exported in the same plant
 * coordinates as the drawing lands on it. Returns a reason when it can't.
 */
export function pcfUnderlayFrame(
  elements: Parameters<typeof resolveUnderlayFrame>[0],
  underlayId: string,
): { readonly toModel: (p: RunPoint) => RunPoint; readonly dependsOn: readonly ElementId[] } | { readonly refused: string; readonly hostMissing?: true } {
  const underlay = elements[underlayId];
  if (!underlay || ("deleted" in underlay && underlay.deleted)) return { refused: `Linked drawing ${underlayId} no longer exists.` };
  if (underlay.kind !== "drawing_underlay") return { refused: `${underlayId} is not a linked drawing.` };
  const cal = underlay.calibration;
  if (!cal) return { refused: `Linked drawing ${underlayId} isn't calibrated yet, so it has no frame. Calibrate it first.` };
  // The drawing renderer can fall back to zero for a level it cannot see.
  // Reference coordinates must instead fail closed on an incomplete read.
  const placement = underlay.placement;
  const plane = placement?.kind === "reference_plane" ? elements[placement.referencePlaneId] : undefined;
  const inherited = placement?.kind === "reference_plane" && placement.baseElevationMm == null && plane?.kind === "reference_plane"
    ? plane.levelId : undefined;
  const requiredLevel = placement?.kind === "level" ? placement.levelId : placement ? inherited : underlay.levelId;
  if (requiredLevel !== undefined) {
    const level = elements[requiredLevel];
    if (level?.kind !== "level" || ("deleted" in level && level.deleted) || !Number.isFinite(level.elevationMm)) {
      return { refused: `Linked drawing ${underlayId}'s host level can't be read. Read the level before placing the pipes.`, hostMissing: true };
    }
  }
  const frame = resolveUnderlayFrame(elements, underlay);
  if (!frame) return { refused: `Linked drawing ${underlayId}'s host (level, plane or view) can't be found.`, hostMissing: true };
  const ox = cal.sourceOrigin.x * cal.mmPerUnit;
  const oy = cal.sourceOrigin.y * referenceScaleY(cal);
  const host = underlay.placement;
  const hostId = host?.kind === "reference_plane" ? host.referencePlaneId : host?.kind === "view_plane" ? host.viewId : host?.kind === "level" ? host.levelId : host ? undefined : underlay.levelId;
  return {
    toModel: (p) => {
      const du = p.x - ox;
      const dv = p.y - oy;
      return {
        x: frame.origin.x + frame.uAxis.x * du + frame.vAxis.x * dv + frame.normal.x * p.z,
        y: frame.origin.y + frame.uAxis.y * du + frame.vAxis.y * dv + frame.normal.y * p.z,
        z: frame.origin.z + frame.uAxis.z * du + frame.vAxis.z * dv + frame.normal.z * p.z,
      };
    },
    dependsOn: hostId ? [underlay.id, asElementId(hostId), ...(inherited ? [asElementId(inherited)] : [])] : [underlay.id],
  };
}

/** Pipes a block prints before "and N more". */
export const PCF_BLOCK_MAX_ROWS = 40;
/** Millimetres to 0.1 mm, without a trailing ".0". */
const fmt = (n: number) => {
  const r = Math.round(n * 10) / 10;
  return Object.is(r, -0) ? "0" : Number.isInteger(r) ? String(r) : r.toFixed(1);
};
const pt = (p: RunPoint) => `${fmt(p.x)} | ${fmt(p.y)} | ${fmt(p.z)}`;
const BORE_LABEL: Record<PcfBoreUnit, string> = { MM: "mm", INCH: "in", "INCH-SIXTEENTH": "/16 in" };
const REASON_LABEL: Record<PcfNotReadReason, string> = {
  "not-supported": "not read yet",
  "malformed-end-point": "malformed end point",
  "end-point-count": "not two end points",
  "zero-length": "zero length",
  "bore-mismatch": "two different bores",
};

/**
 * The live sheet table (`pcf_linework` block): the same read
 * `documents.pcfLinework` makes, each time the block draws. A file or frame it
 * can't read prints the reason and is listed in `unresolved`.
 */
export function renderPcfLineworkBlock(
  model: { readonly elements: Parameters<typeof resolveUnderlayFrame>[0] },
  spec: { readonly title: string; readonly text: string; readonly underlayId?: string },
): RenderedBlock {
  let toModel: ((p: RunPoint) => RunPoint) | undefined;
  let dependsOn: readonly ElementId[] = [];
  if (spec.underlayId !== undefined) {
    const frame = pcfUnderlayFrame(model.elements, spec.underlayId);
    if ("refused" in frame) return { text: `STATUS | REASON\nNot read | ${frame.refused.replace(/\|/g, "/")}`, unresolved: [spec.underlayId], dependsOn: [asElementId(spec.underlayId)] };
    toModel = frame.toModel;
    dependsOn = frame.dependsOn;
  }
  let read: PcfLinework;
  try {
    read = readPcfLinework(spec.text, toModel);
  } catch (error) {
    if (!(error instanceof PcfReadError)) throw error;
    return { text: `This PCF can't be read. ${error.message}`, unresolved: ["pcf"], dependsOn };
  }
  const where = spec.underlayId !== undefined ? `placed through linked drawing ${spec.underlayId}` : "in the file's own coordinates";
  // A pipe-delimited table: the sheet draws it as a bordered table, the lines after it as notes.
  const cell = (s: string) => s.replace(/\|/g, "/");
  const lines = [
    "LINE | PIPELINE | START X | START Y | START Z | END X | END Y | END Z | BORE | BORE (MM)",
    ...read.pipes.slice(0, PCF_BLOCK_MAX_ROWS).map((p) =>
      `${p.sourceLine} | ${cell(p.pipeline)} | ${pt(p.start)} | ${pt(p.end)} | ${p.bore} ${BORE_LABEL[read.units.bore]} | ${fmt(p.boreMm)}`),
  ];
  if (read.pipes.length > PCF_BLOCK_MAX_ROWS) lines.push(`And ${read.pipes.length - PCF_BLOCK_MAX_ROWS} more pipes.`);
  lines.push(`${cell(read.pipelines.join(", "))}: ${read.pipes.length} straight pipe${read.pipes.length === 1 ? "" : "s"} read, ${where}.`);
  lines.push(`File units: coordinates ${read.units.coordinates}, nominal bore ${read.units.bore}. Model coordinates in mm.`);
  const counts = Object.entries(read.skipped).sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${k} ${n}`);
  lines.push(counts.length > 0 ? `Not read: ${counts.join(", ")}.` : "Not read: none.");
  for (const r of read.notRead.slice(0, 12)) lines.push(`Line ${r.line} ${r.kind}: ${REASON_LABEL[r.reason]}.`);
  const more = read.notRead.length - Math.min(read.notRead.length, 12) + read.notReadOmitted;
  if (more > 0) lines.push(`And ${more} more not read.`);
  return { text: lines.join("\n"), unresolved: [], dependsOn };
}
