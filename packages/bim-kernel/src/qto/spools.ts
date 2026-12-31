import { z } from "zod";
import { trailingNumberSequence } from "../trailing-number";
// SPDX-License-Identifier: Apache-2.0
import { lengthText, roundedMark, type UnitSystem } from "../display-units";
import { add3, round3, scale3, segmentAxis, segmentAxisLengthMm, withLink } from "../routing/geometry";
import { fittingBody, straightPiece, takeoffRimSpan } from "../routing/fittings/geometry";
import { fittingFamily } from "../routing/fittings/library";
import { hostedHalfLength, shortestStraightMm } from "../routing/pipe/geometry";
import { domainWord, sizeLabel } from "../routing/rules";
import { branchClearance } from "../routing/validate";
import { AIR_RUN_DOMAIN, ELBOW_FITTING, FITTING_TYPES, RUN_FACE_PORT, TAP_FITTING, type MepSystem, type RunDomain, type RunFitting, type RunSegment, type RunSize } from "../routing/types";
import { elementsOfKind, isLiveElement } from "../store";
import { PARAM_TEXT_DEFAULT_MAX } from "../text-limits";
import { asElementId, DEFAULT_SETTINGS, type BimElement, type ElementId, type ModelSettings, type ParamValue } from "../types";
import { fittingSizeText, resolvedFittingOf } from "./fittings";

/**
 * Prefab spools (#2293): a spool is the pipe or sheet-metal air-run segments
 * that carry the same spool number in their `fab.spool` value, and the
 * fittings that go with them. Nothing else is stored: the cut list, the
 * fittings, the joints and the problems are read from the model each time, so
 * a spool sheet changes when the model does.
 *
 * Which fittings go with a spool:
 * - a fitting hosted on a segment (a tee, a wye, a valve, a takeoff) goes with
 *   its host;
 * - a fitting between segments (a bend, a transition, a reducer, a cap) goes
 *   with the segment at its first port when that segment is in a spool, else
 *   with the segment at its next port. So where two spools meet at a bend,
 *   the fitting stays with the spool on its first port and the other side is
 *   a field joint.
 *
 * Cut length, by rule:
 * - `takeout` (the default, as routing measures today): centre to centre,
 *   less each fitting's take-out at either end. On pipe, a hosted tee or
 *   valve cuts the pipe in two and takes its own length out of the middle.
 * - `centre`: centre to centre, no take-out (the fabricator applies theirs).
 * - `fabricator`: explicit entries from a fabricator take-out table only.
 *
 * A fitting with no take-out to read is reported, never silently zero. Pipe
 * and air runs may never be mixed in the same spool; unsupported domains,
 * flexible segments, or zero-length segments are reported and left out of the
 * cut list.
 */

/** The value on a run segment that names its spool. */
export const SPOOL_VALUE_KEY = "fab.spool";
/** The value key prefix on a system that stores its fabricator take-out table (chunked if over 400 chars). */
export const SPOOL_TAKEOUT_TABLE_KEY = "fab.spool_takeouts";
/** What a spool number may be: letters, digits and hyphens, up to 32, starting with a letter or digit. */
export const SPOOL_NUMBER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
export const SPOOL_CUT_RULES = ["takeout", "centre", "fabricator"] as const;
export type SpoolCutRule = (typeof SPOOL_CUT_RULES)[number];
/** Run domains supported by prefab spools (pipe and closed air runs). */
export const SPOOL_DOMAINS = ["pipe", AIR_RUN_DOMAIN] as const;
export type SpoolDomain = (typeof SPOOL_DOMAINS)[number];

/** True when `domain` can be grouped into prefab spools. */
export function isSpoolDomain(domain: RunDomain): domain is SpoolDomain {
  return domain === "pipe" || domain === AIR_RUN_DOMAIN;
}

function isSpoolSegment(seg: RunSegment): boolean {
  if (seg.domain === "pipe") return seg.size.shape === "pipe";
  if (seg.domain === AIR_RUN_DOMAIN) {
    return (seg.size.shape === "rect" && seg.size.openWallMm === undefined) || seg.size.shape === "round" || seg.size.shape === "oval";
  }
  return false;
}

function sizeCrossSectionArea(size: RunSize): number {
  switch (size.shape) {
    case "pipe":
      return size.nominalMm * size.nominalMm;
    case "rect":
      return size.width * size.height;
    case "round":
      return (Math.PI / 4) * size.diameter * size.diameter;
    case "oval":
      return (Math.PI / 4) * size.height * size.height + (size.width - size.height) * size.height;
    default:
      return 0;
  }
}

/** One row of a fabricator's fitting take-out table, in model millimetres. */
export interface SpoolTakeoutEntry {
  /** Fitting family id or part type id. At least one of `family` or `fittingType` is required. */
  readonly family?: string;
  /** Fitting kind (`RunFitting["fittingType"]`, such as a bend, tee, wye, transition, cap, or inline accessory). */
  readonly fittingType?: RunFitting["fittingType"];
  /** Nominal pipe size (mm), matched within 0.5 mm. Omit to match any size. */
  readonly nominalMm?: number;
  /** Branch nominal pipe size (mm) for hosted branch fittings, matched within 0.5 mm. Omit to match any branch size. */
  readonly branchNominalMm?: number;
  /** Rectangular or oval section width (mm), matched within 0.5 mm. Omit to match any width. */
  readonly widthMm?: number;
  /** Rectangular or oval section height (mm), matched within 0.5 mm. Omit to match any height. */
  readonly heightMm?: number;
  /** Round section diameter (mm), matched within 0.5 mm. Omit to match any diameter. */
  readonly diameterMm?: number;
  /** Take-out at each port (mm), or branch outlet take-out for hosted fittings. Must be >= 0. */
  readonly takeoutMm: number;
  /** Hosted tee/wye/accessory: distance from centre to each run cut end (mm). Defaults to `takeoutMm`. */
  readonly runHalfMm?: number;
  /** Hosted tee/wye: branch outlet take-out (mm). Defaults to `takeoutMm`. */
  readonly branchTakeoutMm?: number;
  /** Per-port take-outs (mm) for asymmetric fittings, keyed by port id (e.g. `{ a: 120, b: 85 }`). */
  readonly portTakeoutsMm?: Readonly<Record<string, number>>;
}

/** Explicit fabricator take-out override table for spool cut lengths. */
export interface SpoolTakeoutTable {
  /** Optional name printed in the cut-list heading (e.g. "Shop Standard A"). */
  readonly name?: string;
  /** Optional root/weld/seam gap deducted at each fitting end (mm, >= 0; split half/half at plain butt joints). Default: 0. */
  readonly weldGapMm?: number;
  readonly entries: readonly SpoolTakeoutEntry[];
}

type Elements = Readonly<Record<string, BimElement>>;

export type SpoolProblemCode =
  | "not_found"
  | "not_pipe"
  | "mixed_domain"
  | "continuous_bend"
  | "flexible"
  | "no_length"
  | "missing_takeout"
  | "unknown_family"
  | "too_short"
  | "longer_than_max"
  | "broken_link"
  | "number_in_use";

export interface SpoolProblem {
  readonly code: SpoolProblemCode;
  readonly elementIds: readonly string[];
  readonly message: string;
}

/** One straight piece to cut. On pipe, a segment with a hosted tee or valve gives two or more. */
export interface SpoolPiece {
  /** 1-based across the spool, in cut-list order. */
  readonly mark: number;
  /** Piece mark printed on the cut list and isometric (`P1`, `P2`, ...). */
  readonly pieceMark: string;
  readonly segmentId: string;
  /** 1-based within its segment, along it from its start. */
  readonly piece: number;
  readonly size: string;
  /** Cross-section shape of this piece (`"pipe"`, `"rect"`, `"round"`, `"oval"`). */
  readonly shape?: "pipe" | "rect" | "round" | "oval";
  /** Nominal pipe size (mm); 0 for non-pipe sections (read `widthMm`/`heightMm` or `diameterMm`). */
  readonly nominalMm: number;
  /** Rectangular or oval section width (mm). */
  readonly widthMm?: number;
  /** Rectangular or oval section height (mm). */
  readonly heightMm?: number;
  /** Round section diameter (mm). */
  readonly diameterMm?: number;
  readonly cutLengthMm: number;
  /** Take-out at each end of the piece (0 at an open end, and everywhere under the `centre` rule). */
  readonly takeoutStartMm: number;
  readonly takeoutEndMm: number;
  /** Distance from the segment's start where this cut piece begins (mm). */
  readonly startStationMm: number;
  /** Distance from the segment's start where this cut piece ends (mm). */
  readonly endStationMm: number;
}

export interface SpoolFitting {
  /** Fitting mark printed in the fittings list and isometric (`F1`, `F2`, ...). */
  readonly mark: string;
  readonly id: string;
  readonly fittingType: RunFitting["fittingType"];
  readonly label: string;
  readonly family: string | null;
  readonly size: string;
  /** The segment it is hosted on, for a tee, wye, takeoff or valve. */
  readonly hostId: string | null;
}

export type SpoolJointKind = "shop" | "field" | "open";

export interface SpoolJoint {
  readonly kind: SpoolJointKind;
  /** The element and end or port: `seg-1 end`, `f-2 b`, `tee-1 run`. */
  readonly at: string;
  /** What it joins across a field joint, and that element's spool, if any. */
  readonly to?: string;
  readonly toSpool?: string | null;
}

export interface SpoolTakeoff {
  readonly number: string;
  /** Run domain of this spool when all its valid segments agree; absent when empty or mixed. */
  readonly domain?: SpoolDomain;
  readonly cutRule: SpoolCutRule;
  /** Name of the fabricator take-out table used, when named. */
  readonly takeoutTableName?: string;
  readonly systems: readonly { readonly id: string; readonly name: string }[];
  readonly segmentIds: readonly string[];
  readonly fittingIds: readonly string[];
  readonly pieces: readonly SpoolPiece[];
  readonly fittings: readonly SpoolFitting[];
  readonly joints: { readonly shop: number; readonly field: number; readonly open: number; readonly list: readonly SpoolJoint[] };
  readonly totalCutLengthMm: number;
  readonly problems: readonly SpoolProblem[];
}

export interface SpoolOptions {
  /** Absent: `takeout`. `centre`: centre to centre. `fabricator`: only entries from `takeoutTable` (or stored on the system). */
  readonly cutRule?: SpoolCutRule;
  /** Optional fabricator take-out override table (overrides matching fittings under `takeout`, required source under `fabricator`). */
  readonly takeoutTable?: SpoolTakeoutTable;
  readonly units?: UnitSystem;
}

// ------------------------------------------------------------------ membership

/** A segment's spool number, or null. */
export function spoolOfSegment(seg: Pick<RunSegment, "values">): string | null {
  const v = seg.values?.[SPOOL_VALUE_KEY];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function liveSegment(elements: Elements, id: string | undefined): RunSegment | null {
  const el = id === undefined ? undefined : elements[id];
  return el?.kind === "run_segment" && isLiveElement(el) ? el : null;
}

/** Which spool a fitting goes with, given each segment's spool (see the module note). */
export function fittingSpoolWith(elements: Elements, f: RunFitting, spoolOf: (seg: RunSegment) => string | null): string | null {
  if (f.host) {
    const host = liveSegment(elements, f.host.segmentId);
    return host ? spoolOf(host) : null;
  }
  for (const port of f.ports) {
    const seg = liveSegment(elements, port.link?.elementId);
    const spool = seg ? spoolOf(seg) : null;
    if (spool) return spool;
  }
  return null;
}

/** The fitting's spool as stored. */
export function spoolOfFitting(elements: Elements, f: RunFitting): string | null {
  return fittingSpoolWith(elements, f, spoolOfSegment);
}

const indexMemo = new WeakMap<Elements, {
  readonly groups: ReadonlyMap<string, readonly RunSegment[]>;
  readonly systems: ReadonlySet<string>;
}>();

/** Every spool number in the model and its segments, by id. */
function spoolIndex(elements: Elements) {
  const memo = indexMemo.get(elements);
  if (memo) return memo;
  const out = new Map<string, RunSegment[]>();
  const systems = new Set<string>();
  for (const seg of elementsOfKind(elements, "run_segment")) {
    if (!isLiveElement(seg)) continue;
    const n = spoolOfSegment(seg);
    if (!n) continue;
    systems.add(seg.systemId);
    const list = out.get(n) ?? [];
    list.push(seg);
    out.set(n, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.id.localeCompare(b.id));
  const index = { groups: out, systems };
  indexMemo.set(elements, index);
  return index;
}

/** Natural order: SP-2 before SP-10. */
export function compareSpoolNumbers(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true, sensitivity: "base" }) || a.localeCompare(b);
}

/** The spool numbers in the model, in natural order. `systemId`: only spools with a segment on that system. */
export function spoolNumbers(elements: Elements, options: { readonly systemId?: string } = {}): readonly string[] {
  const out: string[] = [];
  for (const [n, segs] of spoolIndex(elements).groups) {
    if (options.systemId === undefined || segs.some((s) => s.systemId === options.systemId)) out.push(n);
  }
  return out.sort(compareSpoolNumbers);
}

/** The fittings linked to these segments (at their ends, or hosted on them), each once, by id. */
function fittingsAround(elements: Elements, segments: readonly RunSegment[]): RunFitting[] {
  const out = new Map<string, RunFitting>();
  const take = (id: string | undefined) => {
    const el = id === undefined ? undefined : elements[id];
    if (el?.kind === "run_fitting" && isLiveElement(el)) out.set(el.id, el);
  };
  for (const seg of segments) {
    take(seg.links.start?.elementId);
    take(seg.links.end?.elementId);
    for (const id of seg.branches) take(id);
  }
  return [...out.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** A spool's segments and the fittings that go with it, by id. */
export function spoolMembers(elements: Elements, number: string): { readonly segments: readonly RunSegment[]; readonly fittings: readonly RunFitting[] } {
  const segments = spoolIndex(elements).groups.get(number) ?? [];
  const fittings = fittingsAround(elements, segments).filter((f) => spoolOfFitting(elements, f) === number);
  return { segments, fittings };
}

/**
 * The elements a spool read can depend on: its members, everything linked to
 * them, their systems, and every segment that carries a spool number (one
 * that joins or leaves the spool changes it). For a block's invalidation.
 */
export function spoolCouldRead(elements: Elements, systemId: string, el: BimElement): boolean {
  if (el.kind === "run_segment") return el.systemId === systemId || spoolOfSegment(el) !== null;
  if (el.kind === "run_fitting") return el.systemId === systemId || spoolIndex(elements).systems.has(el.systemId);
  return el.kind === "mep_system" && (el.id === systemId || spoolIndex(elements).systems.has(el.id));
}

export function spoolReads(elements: Elements, systemId: string): readonly string[] {
  const out = new Set<string>([systemId, ...spoolIndex(elements).systems]);
  for (const el of elementsOfKind(elements, "run_segment", "run_fitting")) {
    if (spoolCouldRead(elements, systemId, el)) out.add(el.id);
  }
  return [...out].sort();
}

// ------------------------------------------------------------------ fabricator take-out table

const NOMINAL_TOLERANCE_MM = 0.5;
const MAX_TAKEOUT_CHUNKS = 20;

function checkNonNegative(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative finite number (mm).`);
  }
  return value;
}

/** Validate a fabricator take-out table; throws `RangeError` on invalid entries or negative values. */
export function validateSpoolTakeoutTable(table: SpoolTakeoutTable): void {
  const entries: readonly SpoolTakeoutEntry[] = table?.entries;
  if (!table || typeof table !== "object" || !Array.isArray(entries)) {
    throw new RangeError("A fabricator take-out table needs an entries list.");
  }
  if (table.name !== undefined) {
    if (typeof table.name !== "string" || table.name.trim() === "" || table.name.length > 80) {
      throw new RangeError("A take-out table name must be 1 to 80 characters.");
    }
  }
  if (table.weldGapMm !== undefined) checkNonNegative(table.weldGapMm, "weldGapMm");
  table.entries.forEach((entry, i) => {
    if (!entry || typeof entry !== "object") throw new RangeError(`Take-out entry ${i + 1} must be an object.`);
    const hasFamily = typeof entry.family === "string" && entry.family.trim() !== "";
    const hasType = typeof entry.fittingType === "string" && entry.fittingType.trim() !== "";
    if (!hasFamily && !hasType) throw new RangeError(`Take-out entry ${i + 1} must name a family or a fittingType.`);
    if (entry.nominalMm !== undefined) {
      if (typeof entry.nominalMm !== "number" || !Number.isFinite(entry.nominalMm) || entry.nominalMm <= 0) {
        throw new RangeError(`Take-out entry ${i + 1} nominalMm must be more than 0.`);
      }
    }
    if (entry.branchNominalMm !== undefined) {
      if (typeof entry.branchNominalMm !== "number" || !Number.isFinite(entry.branchNominalMm) || entry.branchNominalMm <= 0) {
        throw new RangeError(`Take-out entry ${i + 1} branchNominalMm must be more than 0.`);
      }
    }
    for (const dimKey of ["widthMm", "heightMm", "diameterMm"] as const) {
      const dimVal = entry[dimKey];
      if (dimVal !== undefined && (typeof dimVal !== "number" || !Number.isFinite(dimVal) || dimVal <= 0)) {
        throw new RangeError(`Take-out entry ${i + 1} ${dimKey} must be more than 0.`);
      }
    }
    checkNonNegative(entry.takeoutMm, `Take-out entry ${i + 1} takeoutMm`);
    if (entry.runHalfMm !== undefined) checkNonNegative(entry.runHalfMm, `Take-out entry ${i + 1} runHalfMm`);
    if (entry.branchTakeoutMm !== undefined) checkNonNegative(entry.branchTakeoutMm, `Take-out entry ${i + 1} branchTakeoutMm`);
    if (entry.portTakeoutsMm !== undefined) {
      if (!entry.portTakeoutsMm || typeof entry.portTakeoutsMm !== "object") {
        throw new RangeError(`Take-out entry ${i + 1} portTakeoutsMm must be an object.`);
      }
      for (const [port, val] of Object.entries(entry.portTakeoutsMm)) {
        checkNonNegative(val, `Take-out entry ${i + 1} portTakeoutsMm.${port}`);
      }
    }
  });
}

function takeoutChunkKey(index: number): string {
  return index === 0 ? SPOOL_TAKEOUT_TABLE_KEY : `${SPOOL_TAKEOUT_TABLE_KEY}_${index}`;
}

/**
 * Encode a fabricator take-out table (or `null` to clear) into `set_element_values` keys on a system.
 * Chunks across `fab.spool_takeouts`, `fab.spool_takeouts_1`, ... when over 400 chars so every server accepts it.
 */
export function encodeSpoolTakeoutTableValues(
  table: SpoolTakeoutTable | null,
  existingValues?: Readonly<Record<string, ParamValue>>,
): Record<string, ParamValue | null> {
  const out: Record<string, ParamValue | null> = {};
  const clearFrom = (start: number) => {
    for (let i = start; i < MAX_TAKEOUT_CHUNKS; i++) {
      const k = takeoutChunkKey(i);
      if (i === 0 || (existingValues && k in existingValues)) out[k] = null;
    }
  };
  if (table === null) {
    clearFrom(0);
    return out;
  }
  validateSpoolTakeoutTable(table);
  const compact = JSON.stringify({
    ...(table.name !== undefined ? { name: table.name.trim() } : {}),
    ...(table.weldGapMm !== undefined && table.weldGapMm > 0 ? { weldGapMm: table.weldGapMm } : {}),
    entries: table.entries.map((e) => ({
      ...(e.family !== undefined ? { family: e.family.trim() } : {}),
      ...(e.fittingType !== undefined ? { fittingType: e.fittingType } : {}),
      ...(e.nominalMm !== undefined ? { nominalMm: Math.round(e.nominalMm * 1000) / 1000 } : {}),
      ...(e.branchNominalMm !== undefined ? { branchNominalMm: Math.round(e.branchNominalMm * 1000) / 1000 } : {}),
      ...(e.widthMm !== undefined ? { widthMm: Math.round(e.widthMm * 1000) / 1000 } : {}),
      ...(e.heightMm !== undefined ? { heightMm: Math.round(e.heightMm * 1000) / 1000 } : {}),
      ...(e.diameterMm !== undefined ? { diameterMm: Math.round(e.diameterMm * 1000) / 1000 } : {}),
      takeoutMm: Math.round(e.takeoutMm * 1000) / 1000,
      ...(e.runHalfMm !== undefined ? { runHalfMm: Math.round(e.runHalfMm * 1000) / 1000 } : {}),
      ...(e.branchTakeoutMm !== undefined ? { branchTakeoutMm: Math.round(e.branchTakeoutMm * 1000) / 1000 } : {}),
      ...(e.portTakeoutsMm !== undefined ? { portTakeoutsMm: e.portTakeoutsMm } : {}),
    })),
  });
  const chunks: string[] = [];
  for (let at = 0; at < compact.length; at += PARAM_TEXT_DEFAULT_MAX) {
    chunks.push(compact.slice(at, at + PARAM_TEXT_DEFAULT_MAX));
  }
  if (chunks.length > MAX_TAKEOUT_CHUNKS) {
    throw new RangeError(`The fabricator take-out table is too large to store on a system (${compact.length} chars; maximum ${MAX_TAKEOUT_CHUNKS * PARAM_TEXT_DEFAULT_MAX}).`);
  }
  chunks.forEach((chunk, i) => { out[takeoutChunkKey(i)] = chunk; });
  clearFrom(chunks.length);
  return out;
}

const takeoutEntrySchema = z.object({
  family: z.string().min(1).max(120).optional(),
  fittingType: z.enum(FITTING_TYPES).optional(),
  nominalMm: z.number().finite().positive().optional(),
  branchNominalMm: z.number().finite().positive().optional(),
  widthMm: z.number().finite().positive().optional(),
  heightMm: z.number().finite().positive().optional(),
  diameterMm: z.number().finite().positive().optional(),
  takeoutMm: z.number().finite().min(0),
  runHalfMm: z.number().finite().min(0).optional(),
  branchTakeoutMm: z.number().finite().min(0).optional(),
  portTakeoutsMm: z.record(z.string().min(1).max(40), z.number().finite().min(0)).optional(),
}).strict();

const takeoutTableSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  weldGapMm: z.number().finite().min(0).optional(),
  entries: z.array(takeoutEntrySchema),
}).strict();

/** Read a stored fabricator take-out table from a system's `values`, or null if absent or unreadable. */
export function decodeSpoolTakeoutTableFromValues(values?: Readonly<Record<string, ParamValue>>): SpoolTakeoutTable | null {
  if (!values) return null;
  const first = values[SPOOL_TAKEOUT_TABLE_KEY];
  if (typeof first !== "string" || first.trim() === "") return null;
  let joined = first;
  for (let i = 1; i < MAX_TAKEOUT_CHUNKS; i++) {
    const part = values[takeoutChunkKey(i)];
    if (typeof part !== "string") break;
    joined += part;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(joined);
  } catch {
    return null;
  }
  const parsed = takeoutTableSchema.safeParse(raw);
  if (!parsed.success) return null;
  try {
    validateSpoolTakeoutTable(parsed.data);
    return parsed.data;
  } catch {
    return null;
  }
}

/** The fabricator take-out table stored on system `systemId`, or null. */
export function systemSpoolTakeoutTable(elements: Elements, systemId: string): SpoolTakeoutTable | null {
  const sys = systemOf(elements, systemId);
  return sys ? decodeSpoolTakeoutTableFromValues(sys.values) : null;
}

function nominalOfSize(s: RunSize | undefined): number | null {
  return s?.shape === "pipe" ? s.nominalMm : null;
}

function fittingSizes(elements: Elements, f: RunFitting): { readonly main: RunSize | undefined; readonly branch: RunSize | undefined } {
  if (f.host) {
    const host = liveSegment(elements, f.host.segmentId);
    return { main: host?.size, branch: f.ports[0]?.size };
  }
  const sizes = f.ports.map((p) => p.size);
  if (sizes.length === 0) return { main: undefined, branch: undefined };
  const sorted = [...sizes].sort((a, b) => sizeCrossSectionArea(b) - sizeCrossSectionArea(a));
  const largest = sorted[0];
  const smallest = sorted[sorted.length - 1];
  const branch = sorted.length > 1 && largest && smallest && Math.abs(sizeCrossSectionArea(largest) - sizeCrossSectionArea(smallest)) > 1e-3 ? smallest : undefined;
  return { main: largest, branch };
}

function matchesDim(wanted: number | undefined, actual: number | null): boolean {
  if (wanted === undefined) return true;
  return actual !== null && Math.abs(wanted - actual) <= NOMINAL_TOLERANCE_MM;
}

/** Most specific matching row in `table` for fitting `f`, or null. */
function matchTakeoutEntry(elements: Elements, table: SpoolTakeoutTable, f: RunFitting): SpoolTakeoutEntry | null {
  const { main, branch } = fittingSizes(elements, f);
  const mainMm = nominalOfSize(main);
  const branchMm = nominalOfSize(branch);
  const sectionTarget = f.host && branch ? branch : main;
  const widthActual = sectionTarget && (sectionTarget.shape === "rect" || sectionTarget.shape === "oval") ? sectionTarget.width : null;
  const heightActual = sectionTarget && (sectionTarget.shape === "rect" || sectionTarget.shape === "oval") ? sectionTarget.height : null;
  const diameterActual = sectionTarget?.shape === "round" ? sectionTarget.diameter : null;
  let best: SpoolTakeoutEntry | null = null;
  let bestScore = -1;
  for (const entry of table.entries) {
    if (entry.family !== undefined && entry.family.trim() !== (f.family ?? "")) continue;
    if (entry.fittingType !== undefined && entry.fittingType !== f.fittingType) continue;
    if (!matchesDim(entry.nominalMm, mainMm)) continue;
    if (!matchesDim(entry.branchNominalMm, branchMm ?? mainMm)) continue;
    if (!matchesDim(entry.widthMm, widthActual)) continue;
    if (!matchesDim(entry.heightMm, heightActual)) continue;
    if (!matchesDim(entry.diameterMm, diameterActual)) continue;
    const score =
      (entry.family !== undefined ? 100 : 0) +
      (entry.fittingType !== undefined ? 10 : 0) +
      (entry.nominalMm !== undefined ? 4 : 0) +
      (entry.branchNominalMm !== undefined ? 2 : 0) +
      (entry.widthMm !== undefined ? 4 : 0) +
      (entry.heightMm !== undefined ? 4 : 0) +
      (entry.diameterMm !== undefined ? 4 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }
  return best;
}

// ------------------------------------------------------------------ take-off

function systemOf(elements: Elements, id: string): MepSystem | null {
  const s = elements[id];
  return s?.kind === "mep_system" ? s : null;
}

/** A field bend is part of the tube. Neither tangent is a shop cut or a joint. */
function continuousBend(elements: Elements, f: RunFitting): boolean {
  return resolvedFittingOf(elements, f)?.family.pipe?.continuousBend === true;
}

function straightCutRefusal(elements: Elements, seg: RunSegment): SpoolProblem | null {
  if (seg.flex) return { code: "flexible", elementIds: [seg.id], message: `${seg.id} is flexible, so it has no straight cut length and cannot be spooled.` };
  for (const link of [seg.links.start, seg.links.end]) {
    const bend = link && elements[link.elementId];
    if (bend?.kind === "run_fitting" && isLiveElement(bend) && continuousBend(elements, bend)) {
      return { code: "continuous_bend", elementIds: [seg.id, bend.id], message: `${seg.id} continues through ${bend.id}. Use the developed tube length including the bend. No straight cut or joint is listed there.` };
    }
  }
  return null;
}

/** Whether a hosted fitting cuts its host pipe in two (a tee, a wye, an inline valve or union). Takeoffs on continuous air runs don't split the trunk. */
function splitsHost(f: RunFitting): boolean {
  return f.domain === "pipe" && f.host !== undefined && (f.fittingType === "tee" || f.fittingType === "wye" || f.fittingType === "accessory");
}

function isDirectFaceMount(f: RunFitting): boolean {
  return f.fittingType === TAP_FITTING && f.ports[0]?.id === RUN_FACE_PORT;
}

function nameOf(f: RunFitting): string {
  return f.label.trim() || f.fittingType;
}

/** The take-off of one spool, read from the model now. A number no segment carries gives an empty take-off with a `not_found` problem. */
export function spoolTakeoff(elements: Elements, number: string, options: SpoolOptions = {}): SpoolTakeoff {
  const cutRule = options.cutRule ?? "takeout";
  if (options.takeoutTable !== undefined) validateSpoolTakeoutTable(options.takeoutTable);
  const { segments, fittings: members } = spoolMembers(elements, number);
  const fittings = members.filter((f) => !continuousBend(elements, f));
  const problems: SpoolProblem[] = [];
  const inSpool = new Set<string>([...segments.map((s) => s.id), ...fittings.map((f) => f.id)]);
  if (segments.length === 0) {
    problems.push({ code: "not_found", elementIds: [], message: `No pipe or ${domainWord(AIR_RUN_DOMAIN)} segment carries spool number ${number}.` });
  }
  const systems = new Map<string, string>();
  for (const seg of segments) systems.set(seg.systemId, systemOf(elements, seg.systemId)?.name ?? seg.systemId);
  let activeTable: SpoolTakeoutTable | null = options.takeoutTable ?? null;
  if (!activeTable && cutRule === "fabricator") {
    for (const sysId of systems.keys()) {
      const stored = systemSpoolTakeoutTable(elements, sysId);
      if (stored) { activeTable = stored; break; }
    }
  }
  const weldGapMm = cutRule === "centre" ? 0 : (activeTable?.weldGapMm ?? 0);

  const missingTakeout = new Set<string>();
  const reportMissing = (f: RunFitting, why: string) => {
    if (missingTakeout.has(f.id)) return;
    missingTakeout.add(f.id);
    problems.push({ code: "missing_takeout", elementIds: [f.id], message: `${f.id} (${nameOf(f)}) has no take-out to read: ${why}. Its run is cut to the fitting's centre there; check it before cutting.` });
  };
  const unknownFamily = new Set<string>();
  const checkFamily = (f: RunFitting) => {
    if (f.family !== undefined && fittingFamily(f.family) === null && !unknownFamily.has(f.id)) {
      unknownFamily.add(f.id);
      problems.push({ code: "unknown_family", elementIds: [f.id], message: `${f.id} names fitting type ${f.family}, which this model doesn't have; its take-out is the system default's.` });
    }
  };

  /** Take-out where `seg`'s end meets a fitting (or butt-jointed segment), under the active cut rule. */
  const endTakeout = (seg: RunSegment, end: "start" | "end"): number => {
    if (cutRule === "centre") return 0;
    const link = seg.links[end];
    const other = link ? elements[link.elementId] : undefined;
    if (!link || !other || !isLiveElement(other)) return 0;
    if (other.kind === "run_segment") return weldGapMm / 2;
    if (other.kind !== "run_fitting") return 0;
    if (activeTable) {
      const entry = matchTakeoutEntry(elements, activeTable, other);
      if (entry) {
        const portVal = entry.portTakeoutsMm?.[link.port];
        const base = portVal !== undefined
          ? portVal
          : other.host !== undefined
            ? (entry.branchTakeoutMm ?? entry.takeoutMm)
            : entry.takeoutMm;
        return base + weldGapMm;
      }
      if (cutRule === "fabricator") {
        reportMissing(other, `no entry in the fabricator take-out table for ${other.family ?? other.fittingType} (${fittingSizeText(elements, other, options.units)})`);
        return 0;
      }
    } else if (cutRule === "fabricator") {
      reportMissing(other, "no fabricator take-out table was provided or stored on the system");
      return 0;
    }
    checkFamily(other);
    const fitting = resolvedFittingOf(elements, other);
    if (!fitting) {
      reportMissing(other, "no fitting type resolves for it");
      return 0;
    }
    const t = fittingBody(elements, other).takeoffs[link.port];
    if (t === undefined || !Number.isFinite(t) || t < 0 || (t === 0 && (fitting.family.pipe?.form === "bend" || other.fittingType === ELBOW_FITTING))) {
      reportMissing(other, "its type gives none at this end");
      return 0;
    }
    return t + weldGapMm;
  };

  /** Half-length along the host pipe for a hosted fitting (tee, wye, inline accessory). */
  const hostedTakeoutHalf = (f: RunFitting): number => {
    if (cutRule === "centre") return 0;
    if (activeTable) {
      const entry = matchTakeoutEntry(elements, activeTable, f);
      if (entry) return (entry.runHalfMm ?? entry.takeoutMm) + weldGapMm;
      if (cutRule === "fabricator") {
        reportMissing(f, `no entry in the fabricator take-out table for ${f.family ?? f.fittingType} (${fittingSizeText(elements, f, options.units)})`);
        return 0;
      }
    } else if (cutRule === "fabricator") {
      reportMissing(f, "no fabricator take-out table was provided or stored on the system");
      return 0;
    }
    checkFamily(f);
    const rf = resolvedFittingOf(elements, f);
    if (!rf) {
      reportMissing(f, "no fitting type resolves for it");
      return 0;
    }
    return rf.family.geometry === "pipe_fitting" ? hostedHalfLength(elements, f, rf) + weldGapMm : 0;
  };

  const supportedSegments: RunSegment[] = [];
  for (const seg of segments) {
    if (!isSpoolSegment(seg)) {
      problems.push({ code: "not_pipe", elementIds: [seg.id], message: `${seg.id} is ${domainWord(seg.domain)}, not pipe or closed ${domainWord(AIR_RUN_DOMAIN)}: it is left out of the cut list.` });
      continue;
    }
    supportedSegments.push(seg);
  }
  const presentDomains = new Set<SpoolDomain>(supportedSegments.map((s) => s.domain as SpoolDomain));
  if (presentDomains.size > 1) {
    problems.push({
      code: "mixed_domain",
      elementIds: supportedSegments.map((s) => s.id),
      message: `Spool ${number} mixes pipe and ${domainWord(AIR_RUN_DOMAIN)} segments; keep pipe and ${domainWord(AIR_RUN_DOMAIN)} in separate spools.`,
    });
    return {
      number,
      cutRule,
      ...(activeTable?.name ? { takeoutTableName: activeTable.name } : {}),
      systems: [...systems].map(([id, name]) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id)),
      segmentIds: segments.map((s) => s.id),
      fittingIds: [],
      pieces: [],
      fittings: [],
      joints: { shop: 0, field: 0, open: 0, list: [] },
      totalCutLengthMm: 0,
      problems,
    };
  }
  const spoolDomain: SpoolDomain | undefined = supportedSegments[0] ? (supportedSegments[0].domain as SpoolDomain) : undefined;

  const pieces: Array<SpoolPiece & { readonly sortArea: number }> = [];
  const validSegments: RunSegment[] = [];
  for (const seg of supportedSegments) {
    const refusal = straightCutRefusal(elements, seg);
    if (refusal) { problems.push(refusal); continue; }
    const total = segmentAxisLengthMm(seg);
    if (!Number.isFinite(total) || total <= 0) {
      problems.push({ code: "no_length", elementIds: [seg.id], message: `${seg.id} has no length to read (its ends are at the same point or aren't numbers); it is left out of the cut list.` });
      continue;
    }
    validSegments.push(seg);
    // Stations along the segment where its run is cut: [from, to] spans.
    const cuts: { at: number; half: number; f: RunFitting }[] = [];
    for (const id of seg.branches) {
      const f = elements[id];
      if (f?.kind !== "run_fitting" || !isLiveElement(f) || !splitsHost(f) || f.host?.segmentId !== seg.id) continue;
      cuts.push({ at: f.host.s, half: hostedTakeoutHalf(f), f });
    }
    cuts.sort((a, b) => a.at - b.at || a.f.id.localeCompare(b.f.id));
    const startT = endTakeout(seg, "start");
    const endT = endTakeout(seg, "end");
    const bounds: { from: number; to: number; tFrom: number; tTo: number }[] = [];
    let from = startT;
    let tFrom = startT;
    for (const c of cuts) {
      bounds.push({ from, to: c.at - c.half, tFrom, tTo: c.half });
      from = c.at + c.half;
      tFrom = c.half;
    }
    bounds.push({ from, to: total - endT, tFrom, tTo: endT });
    const shape = seg.size.shape === "pipe" || seg.size.shape === "rect" || seg.size.shape === "round" || seg.size.shape === "oval" ? seg.size.shape : undefined;
    const sectionDims = seg.size.shape === "rect" || seg.size.shape === "oval"
      ? { widthMm: seg.size.width, heightMm: seg.size.height }
      : seg.size.shape === "round"
        ? { diameterMm: seg.size.diameter }
        : {};
    const sortArea = sizeCrossSectionArea(seg.size);
    bounds.forEach((b, i) => {
      const length = b.to - b.from;
      if (length <= 0) {
        problems.push({ code: "too_short", elementIds: [seg.id], message: `${seg.id} piece ${i + 1} is too short for its fittings (${displayLength(length, options.units ?? "imperial")} after take-outs).` });
      }
      pieces.push({
        mark: 0,
        pieceMark: "",
        segmentId: seg.id,
        piece: i + 1,
        size: sizeLabel(seg.size, options.units),
        ...(shape ? { shape } : {}),
        nominalMm: seg.size.shape === "pipe" ? seg.size.nominalMm : 0,
        ...sectionDims,
        cutLengthMm: length,
        takeoutStartMm: b.tFrom,
        takeoutEndMm: b.tTo,
        startStationMm: b.from,
        endStationMm: b.to,
        sortArea,
      });
    });
  }
  pieces.sort((a, b) => b.sortArea - a.sortArea || a.segmentId.localeCompare(b.segmentId) || a.piece - b.piece);
  const marked: SpoolPiece[] = pieces.map(({ sortArea: _, ...p }, i) => ({ ...p, mark: i + 1, pieceMark: `P${i + 1}` }));

  // Joints: each place two pieces are joined, counted once.
  const joints: SpoolJoint[] = [];
  const spoolOfId = (id: string): string | null => {
    const el = elements[id];
    if (el?.kind === "run_segment") return spoolOfSegment(el);
    if (el?.kind === "run_fitting") return spoolOfFitting(elements, el);
    return null;
  };
  const broken = (from: string, to: string) =>
    problems.push({ code: "broken_link", elementIds: [from], message: `${from} is linked to ${to}, which isn't in the model; that end is counted as open.` });
  for (const seg of validSegments) {
    for (const end of ["start", "end"] as const) {
      const link = seg.links[end];
      const at = `${seg.id} ${end}`;
      if (!link) { joints.push({ kind: "open", at }); continue; }
      const other = elements[link.elementId];
      if (!other || !isLiveElement(other)) { broken(seg.id, link.elementId); joints.push({ kind: "open", at }); continue; }
      if (inSpool.has(other.id)) {
        // Segment to segment inside the spool: count it from the lower id only.
        if (other.kind === "run_segment" && other.id < seg.id) continue;
        joints.push({ kind: "shop", at });
      } else {
        joints.push({ kind: "field", at, to: other.id, toSpool: spoolOfId(other.id) });
      }
    }
    for (const id of seg.branches) {
      const f = elements[id];
      if (f?.kind !== "run_fitting" || !isLiveElement(f) || f.host?.segmentId !== seg.id) continue;
      if (splitsHost(f)) {
        joints.push({ kind: "shop", at: `${f.id} run 1` }, { kind: "shop", at: `${f.id} run 2` });
      } else if (f.domain === AIR_RUN_DOMAIN && inSpool.has(f.id) && !isDirectFaceMount(f)) {
        joints.push({ kind: "shop", at: `${f.id} host` });
      }
    }
  }
  for (const f of fittings) {
    for (const port of f.ports) {
      const at = `${f.id} ${port.id}`;
      const link = port.link;
      if (!link) { joints.push({ kind: "open", at }); continue; }
      const other = elements[link.elementId];
      if (!other || !isLiveElement(other)) { broken(f.id, link.elementId); joints.push({ kind: "open", at }); continue; }
      if (inSpool.has(other.id)) {
        // A segment in the spool counted it from its own end; fitting to fitting from the lower id.
        if (other.kind === "run_segment" || other.id < f.id) continue;
        joints.push({ kind: "shop", at });
      } else {
        joints.push({ kind: "field", at, to: other.id, toSpool: spoolOfId(other.id) });
      }
    }
  }
  const count = (k: SpoolJointKind) => joints.filter((j) => j.kind === k).length;

  return {
    number,
    ...(spoolDomain ? { domain: spoolDomain } : {}),
    cutRule,
    ...(activeTable?.name ? { takeoutTableName: activeTable.name } : {}),
    systems: [...systems].map(([id, name]) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id)),
    segmentIds: segments.map((s) => s.id),
    fittingIds: fittings.map((f) => f.id),
    pieces: marked,
    fittings: fittings.map((f, i) => ({ mark: `F${i + 1}`, id: f.id, fittingType: f.fittingType, label: nameOf(f), family: f.family ?? null, size: fittingSizeText(elements, f, options.units), hostId: f.host?.segmentId ?? null })),
    joints: { shop: count("shop"), field: count("field"), open: count("open"), list: joints },
    totalCutLengthMm: marked.reduce((sum, p) => sum + Math.max(0, p.cutLengthMm), 0),
    problems,
  };
}

// ------------------------------------------------------------------ proposal

export interface ProposeSpoolsOptions {
  readonly units?: UnitSystem;
  /** The pipe segments to divide into spools. Fittings between them go with them. Empty: no spools. */
  readonly segmentIds: readonly string[];
  /** Start a new spool before its segments' centreline length would pass this. Absent: no limit. */
  readonly maxLengthMm?: number;
  /** A branch off a tee starts its own spool (a field joint at the tee's outlet). Absent: true. */
  readonly splitAtBranches?: boolean;
  /**
   * When true and `maxLengthMm` is set, plan legal field-joint splits along any segment longer than `maxLengthMm`
   * (clearing end fittings, hosted branches, and minimum straight lengths) and group the post-split pieces into spools.
   * Writes nothing; apply `proposal.splits` when storing via `routes.makeSpools(ctx, proposal.spools, { splits: proposal.splits })`.
   * Absent: false (over-long segments are reported as `longer_than_max` without splitting).
   */
  readonly splitLongSegments?: boolean;
  /** Model settings governing minimum straight piece and branch clearance when `splitLongSegments` is true. */
  readonly settings?: ModelSettings;
  /** The first spool number; later ones count up from its trailing digits. Absent: SP-101. */
  readonly startNumber?: string;
}

/** Planned field-joint split points along one over-long pipe segment. */
export interface ProposedSplit {
  readonly segmentId: string;
  /** Split stations along the segment from its start (mm), strictly ascending. */
  readonly atMm: readonly number[];
  /** World coordinates (mm) of each field-joint split point along the segment. */
  readonly points: readonly { readonly x: number; readonly y: number; readonly z: number }[];
  /** Resulting straight piece lengths (mm), from the segment's start to its end. */
  readonly pieceLengthsMm: readonly number[];
  /** `split_run` idPrefix for each split (ascending), matching `resultingSegmentIds`. */
  readonly idPrefixes: readonly string[];
  /** Resulting segment ids from start to end once the splits are applied (`[segmentId, `${prefix1}-s1`, ...]`). */
  readonly resultingSegmentIds: readonly string[];
}

export interface ProposedSpool {
  readonly number: string;
  readonly domain?: SpoolDomain;
  readonly segmentIds: readonly string[];
  readonly fittingIds: readonly string[];
  /** The segments' centreline length, end to end (what `maxLengthMm` limits). */
  readonly centrelineMm: number;
}

export interface SpoolProposal {
  readonly spools: readonly ProposedSpool[];
  /** Planned field-joint splits for over-long segments (present when `splitLongSegments` is true). */
  readonly splits?: readonly ProposedSplit[];
  /** Numbers passed over because a segment outside the proposal already carries them. */
  readonly skippedNumbers: readonly string[];
  readonly problems: readonly SpoolProblem[];
}

/** Convert planned splits into the ascending `split_run` commands that create their exact `resultingSegmentIds`. */
export function spoolSplitCommands(splits: readonly ProposedSplit[]): readonly { readonly type: "split_run"; readonly idPrefix: string; readonly segmentId: string; readonly atMm: number }[] {
  const cmds: { readonly type: "split_run"; readonly idPrefix: string; readonly segmentId: string; readonly atMm: number }[] = [];
  for (const split of splits) {
    let prev = 0;
    let currentSeg = split.segmentId;
    for (let i = 0; i < split.atMm.length; i++) {
      const station = split.atMm[i];
      const idPrefix = split.idPrefixes[i];
      if (station === undefined || idPrefix === undefined) continue;
      const relAt = Math.round((station - prev) * 1000) / 1000;
      cmds.push({ type: "split_run", idPrefix, segmentId: currentSeg, atMm: relAt });
      prev = station;
      currentSeg = split.resultingSegmentIds[i + 1] ?? `${idPrefix}-s1`;
    }
  }
  return cmds;
}

/** Subtract sorted forbidden intervals from `[lo, hi]` and return the point closest to `target`, or null. */
function pickClearStation(lo: number, hi: number, target: number, forbidden: readonly (readonly [number, number])[]): number | null {
  if (lo > hi + 1e-6) return null;
  let allowed: Array<[number, number]> = [[lo, hi]];
  for (const [fLo, fHi] of forbidden) {
    const next: Array<[number, number]> = [];
    for (const [a, b] of allowed) {
      if (fHi <= a || fLo >= b) { next.push([a, b]); continue; }
      if (fLo > a) next.push([a, fLo]);
      if (fHi < b) next.push([fHi, b]);
    }
    allowed = next;
    if (allowed.length === 0) return null;
  }
  let best: number | null = null;
  let bestDist = Infinity;
  for (const [a, b] of allowed) {
    const clamped = Math.max(a, Math.min(b, target));
    const rounded = Math.round(clamped * 1000) / 1000;
    const candidate = rounded >= a - 1e-6 && rounded <= b + 1e-6 ? rounded : (a + b) / 2;
    const dist = Math.abs(candidate - target);
    if (dist < bestDist) {
      bestDist = dist;
      best = Math.round(candidate * 1000) / 1000;
    }
  }
  return best;
}

/**
 * Plan legal field-joint split stations along one over-long pipe segment so every resulting piece
 * is at most `maxLengthMm`, at least the minimum straight piece, and clear of end fittings and hosted branches.
 */
export function planSegmentSplits(
  elements: Elements,
  seg: RunSegment,
  maxLengthMm: number,
  settings: ModelSettings = DEFAULT_SETTINGS,
  units: UnitSystem = "imperial",
  reservedIds: ReadonlySet<string> = new Set(),
): { readonly split: ProposedSplit | null; readonly problem?: SpoolProblem } {
  const total = segmentAxisLengthMm(seg);
  if (!(total > maxLengthMm + 1e-6)) return { split: null };
  const minStraight = shortestStraightMm(settings, seg.size);
  const sp = straightPiece(elements, seg);
  const startRoom = Math.max(minStraight, sp.cutStart + 1);
  const endRoom = Math.max(minStraight, sp.cutEnd + 1);
  const baseClear = branchClearance(seg.domain, settings).end;
  const forbidden: Array<[number, number]> = [];
  for (const id of seg.branches) {
    const f = elements[id];
    if (f?.kind !== "run_fitting" || !isLiveElement(f) || f.host?.segmentId !== seg.id) continue;
    const rf = resolvedFittingOf(elements, f);
    const half = rf?.family.geometry === "pipe_fitting" ? hostedHalfLength(elements, f, rf) : 0;
    const margin = Math.max(baseClear + 1, half + 25);
    const rim = takeoffRimSpan(elements, seg, f);
    const loForbidden = Math.min(f.host.s - margin, rim ? rim.start - 1 : Infinity);
    const hiForbidden = Math.max(f.host.s + margin, rim ? rim.end + 1 : -Infinity);
    forbidden.push([loForbidden, hiForbidden]);
  }
  forbidden.sort((a, b) => a[0] - b[0]);

  const minPieces = Math.max(2, Math.ceil(total / maxLengthMm));
  const maxPieces = Math.min(Math.floor(total / Math.max(1, minStraight)), minPieces + 8);
  let chosen: number[] | null = null;
  for (let k = minPieces; k <= maxPieces; k++) {
    const stations: number[] = [];
    let prev = 0;
    let ok = true;
    for (let i = 1; i < k; i++) {
      const remainingPieces = k - i;
      const minStep = i === 1 ? startRoom : minStraight;
      const minTail = (remainingPieces - 1) * minStraight + endRoom;
      const lo = Math.max(prev + minStep, total - remainingPieces * maxLengthMm);
      const hi = Math.min(prev + maxLengthMm, total - minTail);
      const target = prev + (total - prev) / (remainingPieces + 1);
      const picked = pickClearStation(lo, hi, target, forbidden);
      if (picked === null) { ok = false; break; }
      stations.push(picked);
      prev = picked;
    }
    if (ok && total - prev >= endRoom - 1e-3 && total - prev <= maxLengthMm + 1e-3) {
      chosen = stations;
      break;
    }
  }
  if (!chosen) {
    return {
      split: null,
      problem: {
        code: "longer_than_max",
        elementIds: [seg.id],
        message: `${seg.id} is ${displayLength(total, units)} on its own, more than the ${displayLength(maxLengthMm, units)} maximum, and no legal split point clears its ends and hosted branches. Raise the maximum or move the branches before splitting.`,
      },
    };
  }
  const u = segmentAxis(seg);
  const points = chosen.map((s) => round3(add3(seg.start, scale3(u, s))));
  const pieceLengthsMm: number[] = [];
  let prev = 0;
  for (const s of chosen) {
    pieceLengthsMm.push(Math.round((s - prev) * 1000) / 1000);
    prev = s;
  }
  pieceLengthsMm.push(Math.round((total - prev) * 1000) / 1000);

  const idPrefixes: string[] = [];
  const resultingSegmentIds: string[] = [seg.id];
  const used = new Set<string>(reservedIds);
  for (let i = 0; i < chosen.length; i++) {
    let suffix = i + 1;
    let prefix = `${seg.id}-sp${suffix}`;
    while (elements[`${prefix}-s1`] || used.has(`${prefix}-s1`)) {
      suffix++;
      prefix = `${seg.id}-sp${suffix}`;
    }
    const tailId = `${prefix}-s1`;
    used.add(tailId);
    idPrefixes.push(prefix);
    resultingSegmentIds.push(tailId);
  }
  return {
    split: { segmentId: seg.id, atMm: chosen, points, pieceLengthsMm, idPrefixes, resultingSegmentIds },
  };
}

/** Apply planned splits to a shallow copy of `elements` (in-memory only, matching `split_run` semantics). */
function applyVirtualSplits(elements: Elements, splits: readonly ProposedSplit[]): Record<string, BimElement> {
  const working: Record<string, BimElement> = { ...elements };
  for (const split of splits) {
    let prev = 0;
    let currentId = split.segmentId;
    for (let i = 0; i < split.atMm.length; i++) {
      const seg = working[currentId];
      if (seg?.kind !== "run_segment") break;
      const station = split.atMm[i];
      const P = split.points[i];
      const nextId = split.resultingSegmentIds[i + 1];
      if (station === undefined || P === undefined || nextId === undefined) break;
      const relAt = Math.round((station - prev) * 1000) / 1000;
      const tailId = asElementId(nextId);
      const staying: ElementId[] = [];
      const moving: RunFitting[] = [];
      for (const id of seg.branches) {
        const b = working[id];
        if (b?.kind !== "run_fitting" || !b.host) continue;
        if (b.host.s <= relAt) staying.push(b.id);
        else moving.push(b);
      }
      const tail: RunSegment = {
        ...seg,
        id: tailId,
        start: P,
        links: { start: { elementId: seg.id, port: "end" }, ...(seg.links.end ? { end: seg.links.end } : {}) },
        branches: moving.map((b) => b.id),
      };
      const head: RunSegment = {
        ...seg,
        end: P,
        links: { ...seg.links, end: { elementId: tailId, port: "start" } },
        branches: staying,
      };
      working[head.id] = head;
      working[tail.id] = tail;
      if (seg.links.end) {
        const far = working[seg.links.end.elementId];
        if (far) {
          const relinked = withLink(far, seg.links.end.port, { elementId: tailId, port: "end" });
          if (relinked) working[relinked.id] = relinked;
        }
      }
      for (const b of moving) {
        if (!b.host) continue;
        working[b.id] = { ...b, host: { ...b.host, segmentId: tailId, s: Math.round((b.host.s - relAt) * 1000) / 1000 } };
      }
      prev = station;
      currentId = tailId;
    }
  }
  return working;
}

/** Why a spool number can't be used, or null. */
export function spoolNumberProblem(number: string): string | null {
  return SPOOL_NUMBER_PATTERN.test(number) ? null : `"${number}" can't be a spool number: use letters, digits and hyphens (SP-101), up to 32, starting with a letter or digit.`;
}

/** The numbers after `start`: SP-101, SP-102, … (the trailing digits count up, keeping their width). */
export function spoolNumberSequence(start: string): (i: number) => string {
  const why = spoolNumberProblem(start);
  if (why) throw new RangeError(why);
  const next = trailingNumberSequence(start);
  if (!next) throw new RangeError(`The first spool number must end in digits to count up from (SP-101); "${start}" doesn't.`);
  return (i) => {
    const number = next(i);
    const problem = spoolNumberProblem(number);
    if (problem) throw new RangeError(problem);
    return number;
  };
}

interface Step {
  readonly seg: RunSegment;
  readonly branch: boolean;
}

/** The segments of `pool` joined to `seg` (within the same run domain): at its end, then its start, then off its hosted fittings by station. */
function neighbours(elements: Elements, seg: RunSegment, pool: ReadonlyMap<string, RunSegment>): Step[] {
  const out: Step[] = [];
  const add = (id: string | undefined, branch: boolean) => {
    const s = id === undefined ? undefined : pool.get(id);
    if (s && s.id !== seg.id && s.domain === seg.domain && !out.some((o) => o.seg.id === s.id)) out.push({ seg: s, branch });
  };
  for (const end of ["end", "start"] as const) {
    const link = seg.links[end];
    const other = link ? elements[link.elementId] : undefined;
    if (!link || !other || !isLiveElement(other)) continue;
    if (other.kind === "run_segment") add(other.id, false);
    else if (other.kind === "run_fitting") {
      if (other.host) add(other.host.segmentId, true);
      else for (const p of other.ports) add(p.link?.elementId, false);
    }
  }
  const hosted = seg.branches
    .map((id) => elements[id])
    .filter((f): f is RunFitting => f?.kind === "run_fitting" && isLiveElement(f) && f.host?.segmentId === seg.id)
    .sort((a, b) => (a.host?.s ?? 0) - (b.host?.s ?? 0) || a.id.localeCompare(b.id));
  for (const f of hosted) for (const p of f.ports) add(p.link?.elementId, true);
  return out;
}

/**
 * Divide pipe segments into spools for a person to review: walk each
 * connected run from an end, keep going through elbows and reducers, start a
 * new spool at a branch (when `splitAtBranches`) or before the centreline
 * length would pass `maxLengthMm`. With `splitLongSegments: true`, over-long
 * segments get legal field-joint split points in `splits` and are grouped into
 * post-split spools; otherwise they stay whole with a `longer_than_max`
 * problem. Writes nothing.
 */
export function proposeSpools(elements: Elements, options: ProposeSpoolsOptions): SpoolProposal {
  const max = options.maxLengthMm;
  if (max !== undefined && (!Number.isFinite(max) || max <= 0)) throw new RangeError("The maximum spool length must be more than 0.");
  const next = spoolNumberSequence(options.startNumber ?? "SP-101");
  const splitAtBranches = options.splitAtBranches ?? true;
  const splitLongSegments = options.splitLongSegments === true;
  const settings = options.settings ?? DEFAULT_SETTINGS;
  const units = options.units ?? "imperial";
  const problems: SpoolProblem[] = [];
  const pool = new Map<string, RunSegment>();
  for (const id of [...new Set(options.segmentIds)].sort()) {
    const el = elements[id];
    if (!el || !isLiveElement(el)) { problems.push({ code: "not_found", elementIds: [id], message: `${id} isn't in the model.` }); continue; }
    if (el.kind !== "run_segment") { problems.push({ code: "not_pipe", elementIds: [id], message: `${id} is a ${el.kind.replace(/_/g, " ")}, not a pipe or ${domainWord(AIR_RUN_DOMAIN)} segment.` }); continue; }
    if (!isSpoolSegment(el)) { problems.push({ code: "not_pipe", elementIds: [id], message: `${id} is ${domainWord(el.domain)}, not pipe or closed ${domainWord(AIR_RUN_DOMAIN)}: only pipe and closed ${domainWord(AIR_RUN_DOMAIN)} runs can be spooled.` }); continue; }
    const refusal = straightCutRefusal(elements, el);
    if (refusal) { problems.push(refusal); continue; }
    const len = segmentAxisLengthMm(el);
    if (!Number.isFinite(len) || len <= 0) { problems.push({ code: "no_length", elementIds: [id], message: `${id} has no length to read, so it isn't spooled.` }); continue; }
    pool.set(id, el);
  }

  let workingElements: Elements = elements;
  const plannedSplits: ProposedSplit[] = [];
  const unsplitLongIds = new Set<string>();
  if (splitLongSegments && max !== undefined) {
    const reserved = new Set<string>();
    for (const seg of [...pool.values()]) {
      if (segmentAxisLengthMm(seg) <= max + 1e-6) continue;
      const plan = planSegmentSplits(elements, seg, max, settings, units, reserved);
      if (plan.split) {
        plannedSplits.push(plan.split);
        for (const id of plan.split.resultingSegmentIds) reserved.add(id);
      } else if (plan.problem) {
        problems.push(plan.problem);
        unsplitLongIds.add(seg.id);
      }
    }
    if (plannedSplits.length > 0) {
      workingElements = applyVirtualSplits(elements, plannedSplits);
      for (const split of plannedSplits) {
        pool.delete(split.segmentId);
        for (const id of split.resultingSegmentIds) {
          const piece = workingElements[id];
          if (piece?.kind === "run_segment") pool.set(id, piece);
        }
      }
    }
  }

  const lengthOf = (s: RunSegment) => segmentAxisLengthMm(s);
  const visited = new Set<string>();
  const groups: RunSegment[][] = [];
  const pending: RunSegment[] = [];
  const grow = (group: RunSegment[], state: { total: number }, seg: RunSegment) => {
    for (const step of neighbours(workingElements, seg, pool)) {
      if (visited.has(step.seg.id)) continue;
      const len = lengthOf(step.seg);
      if ((step.branch && splitAtBranches) || (max !== undefined && state.total + len > max + 1e-6)) {
        pending.push(step.seg);
        continue;
      }
      visited.add(step.seg.id);
      group.push(step.seg);
      state.total += len;
      grow(group, state, step.seg);
    }
  };
  const start = (seg: RunSegment) => {
    if (visited.has(seg.id)) return;
    visited.add(seg.id);
    const group = [seg];
    const len = lengthOf(seg);
    if (max !== undefined && len > max + 1e-6 && !unsplitLongIds.has(seg.id)) {
      problems.push({ code: "longer_than_max", elementIds: [seg.id], message: `${seg.id} is ${displayLength(len, units)} on its own, more than the ${displayLength(max, units)} maximum; it is a spool by itself. Split it first (routes.split), pass splitLongSegments: true, or raise the maximum.` });
    }
    groups.push(group);
    grow(group, { total: len }, seg);
  };
  // A root is a segment with an end joined to nothing in the pool: walk each run from one.
  const ordered = [...pool.values()];
  const isRoot = (s: RunSegment) => neighbours(workingElements, s, pool).length <= 1;
  for (const seg of [...ordered.filter(isRoot), ...ordered]) {
    start(seg);
    while (pending.length > 0) {
      const p = pending.shift();
      if (p) start(p);
    }
  }

  const taken = spoolIndex(elements).groups;
  const skippedNumbers: string[] = [];
  let i = 0;
  const numbered = groups.map((group) => {
    const ids = new Set(group.map((s) => s.id));
    for (;;) {
      const n = next(i++);
      const holders = taken.get(n) ?? [];
      if (holders.every((h) => ids.has(h.id))) return { number: n, group };
      skippedNumbers.push(n);
    }
  });
  const assigned = new Map<string, string>();
  for (const { number, group } of numbered) for (const s of group) assigned.set(s.id, number);
  const spoolOf = (s: RunSegment) => assigned.get(s.id) ?? spoolOfSegment(s);
  const spools = numbered.map(({ number, group }) => {
    const domain = group[0]?.domain;
    return {
      number,
      ...(domain && isSpoolDomain(domain) ? { domain } : {}),
      segmentIds: group.map((s) => s.id).sort(),
      fittingIds: fittingsAround(workingElements, group).filter((f) => fittingSpoolWith(workingElements, f, spoolOf) === number).map((f) => f.id),
      centrelineMm: group.reduce((sum, s) => sum + lengthOf(s), 0),
    };
  });
  return {
    spools,
    ...(splitLongSegments ? { splits: plannedSplits } : {}),
    skippedNumbers,
    problems,
  };
}

/**
 * Why these spools can't be stored, or null: a bad number, a segment that
 * isn't a live pipe segment, one listed in two spools, one that already
 * carries another spool number (clear it first, never overwrite), or a number
 * another segment already carries (it would join that spool unseen).
 */
export function spoolAssignmentRefusal(elements: Elements, spools: readonly { readonly number: string; readonly segmentIds: readonly string[] }[]): SpoolProblem | null {
  const listed = new Map<string, string>();
  for (const spool of spools) {
    const why = spoolNumberProblem(spool.number);
    if (why) return { code: "not_found", elementIds: [], message: why };
    if (spool.segmentIds.length === 0) return { code: "not_found", elementIds: [], message: `Spool ${spool.number} has no segments.` };
    let spoolDomain: SpoolDomain | null = null;
    const resolvedSegs: RunSegment[] = [];
    for (const id of spool.segmentIds) {
      const seg = liveSegment(elements, id);
      if (!seg) return { code: "not_found", elementIds: [id], message: `${id} isn't a pipe or ${domainWord(AIR_RUN_DOMAIN)} segment in the model.` };
      if (!isSpoolSegment(seg)) return { code: "not_pipe", elementIds: [id], message: `${id} is ${domainWord(seg.domain)}, not pipe or closed ${domainWord(AIR_RUN_DOMAIN)}: only pipe and closed ${domainWord(AIR_RUN_DOMAIN)} runs can be spooled.` };
      if (spoolDomain === null) spoolDomain = seg.domain as SpoolDomain;
      else if (spoolDomain !== seg.domain) {
        return { code: "mixed_domain", elementIds: [...spool.segmentIds], message: `Spool ${spool.number} mixes pipe and ${domainWord(AIR_RUN_DOMAIN)} segments; keep pipe and ${domainWord(AIR_RUN_DOMAIN)} in separate spools.` };
      }
      resolvedSegs.push(seg);
    }
    for (const seg of resolvedSegs) {
      const id = seg.id;
      const refusal = straightCutRefusal(elements, seg);
      if (refusal) return refusal;
      const twice = listed.get(id);
      if (twice !== undefined && twice !== spool.number) return { code: "number_in_use", elementIds: [id], message: `${id} is listed in spool ${twice} and spool ${spool.number}.` };
      listed.set(id, spool.number);
      const held = spoolOfSegment(seg);
      if (held !== null && held !== spool.number) {
        return { code: "number_in_use", elementIds: [id], message: `${id} is already in spool ${held}. Clear it first (routes.clearSpools) so spool ${held} isn't changed unseen.` };
      }
    }
  }
  const index = spoolIndex(elements).groups;
  for (const spool of spools) {
    const others = (index.get(spool.number) ?? []).filter((s) => listed.get(s.id) !== spool.number);
    if (others.length > 0) {
      return { code: "number_in_use", elementIds: others.map((s) => s.id), message: `Spool number ${spool.number} is already on ${others.map((s) => s.id).join(", ")}. Pick another number, or list those segments in the spool too.` };
    }
  }
  return null;
}

// ------------------------------------------------------------------ text

function displayLength(mm: number, units: UnitSystem): string {
  return units === "metric" ? lengthText(mm, units) : `${lengthText(mm, units)}${roundedMark(mm)}`;
}

const RULE_WORDS: Record<SpoolCutRule, string> = {
  takeout: "centre to centre, less each fitting's take-out",
  centre: "centre to centre, no take-out",
  fabricator: "centre to centre, less fabricator take-out table",
};

/** A spool sheet's lines: the cut list, the fittings, the joints and anything to check. */
export function spoolSheetLines(t: SpoolTakeoff, units: UnitSystem = "imperial", expectedDomain?: SpoolDomain): string[] {
  if (t.segmentIds.length === 0) {
    const what = expectedDomain ? domainWord(expectedDomain) : `pipe or ${domainWord(AIR_RUN_DOMAIN)}`;
    return [`SPOOL ${t.number}: no ${what} segment carries this number.`];
  }
  const lines: string[] = [];
  const noun = t.domain ? domainWord(t.domain) : "run";
  lines.push(`SPOOL ${t.number} · ${t.systems.map((s) => s.name).join(", ")} · ${t.pieces.length} ${t.pieces.length === 1 ? "piece" : "pieces"}, ${displayLength(t.totalCutLengthMm, units)} of ${noun}`);
  const ruleText = t.takeoutTableName ? `${RULE_WORDS[t.cutRule]} (${t.takeoutTableName})` : RULE_WORDS[t.cutRule];
  lines.push(`CUT LIST (${ruleText}):`);
  const split = new Set(t.pieces.filter((p) => p.piece > 1).map((p) => p.segmentId));
  for (const p of t.pieces) lines.push(`  ${p.pieceMark}. ${p.size} · cut ${displayLength(p.cutLengthMm, units)} · ${p.segmentId}${split.has(p.segmentId) ? ` piece ${p.piece}` : ""}`);
  lines.push(`FITTINGS (${t.fittings.length}):`);
  if (t.fittings.length === 0) lines.push("  none");
  for (const f of t.fittings) lines.push(`  ${f.mark}. ${f.label} · ${f.size} · ${f.id}${f.hostId ? ` on ${f.hostId}` : ""}`);
  lines.push(`JOINTS: ${t.joints.shop} shop, ${t.joints.field} field, ${t.joints.open} open ${t.joints.open === 1 ? "end" : "ends"}`);
  for (const j of t.joints.list) {
    if (j.kind === "field") lines.push(`  field joint at ${j.at} to ${j.to}${j.toSpool ? ` (spool ${j.toSpool})` : ""}`);
  }
  if (t.problems.length === 0) lines.push("CHECK: nothing to report.");
  else for (const p of t.problems) lines.push(`CHECK: ${p.message}`);
  return lines;
}

/** The spool schedule's lines: one per spool on the system. */
export function spoolScheduleLines(elements: Elements, systemId: string, options: SpoolOptions = {}): string[] {
  const units = options.units ?? "imperial";
  const numbers = spoolNumbers(elements, { systemId });
  if (numbers.length === 0) return ["No spools on this system."];
  let total = 0;
  const lines = numbers.map((n) => {
    const t = spoolTakeoff(elements, n, options);
    total += t.totalCutLengthMm;
    const check = t.problems.length === 0 ? "OK" : `${t.problems.length} to check`;
    return `${n} · ${t.pieces.length} ${t.pieces.length === 1 ? "piece" : "pieces"}, ${displayLength(t.totalCutLengthMm, units)} · ${t.fittings.length} ${t.fittings.length === 1 ? "fitting" : "fittings"} · joints ${t.joints.shop} shop, ${t.joints.field} field, ${t.joints.open} open · ${check}`;
  });
  const sysDomain = systemOf(elements, systemId)?.domain;
  const noun = sysDomain && isSpoolDomain(sysDomain) ? domainWord(sysDomain) : "pipe";
  lines.push(`${numbers.length} ${numbers.length === 1 ? "spool" : "spools"}, ${displayLength(total, units)} of ${noun}.`);
  return lines;
}
