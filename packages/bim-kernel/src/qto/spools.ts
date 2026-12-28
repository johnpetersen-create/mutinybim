import { trailingNumberSequence } from "../trailing-number";
// SPDX-License-Identifier: Apache-2.0
import { lengthText, roundedMark, type UnitSystem } from "../display-units";
import { segmentAxisLengthMm } from "../routing/geometry";
import { fittingBody } from "../routing/fittings/geometry";
import { fittingFamily, resolveFitting, type ResolvedFitting } from "../routing/fittings/library";
import { hostedHalfLength } from "../routing/pipe/geometry";
import { sizeLabel } from "../routing/rules";
import type { MepSystem, RunFitting, RunSegment, RunSize } from "../routing/types";
import { elementsOfKind, isLiveElement } from "../store";
import type { BimElement } from "../types";

/**
 * Prefab pipe spools (#2293, first slice): a spool is the pipe segments that
 * carry the same spool number in their `fab.spool` value, and the fittings
 * that go with them. Nothing else is stored: the cut list, the fittings, the
 * joints and the problems are read from the model each time, so a spool sheet
 * changes when the model does.
 *
 * Which fittings go with a spool:
 * - a fitting hosted on a segment (a tee, a wye, a valve) goes with its host;
 * - a fitting between segments (an elbow, a reducer, a cap) goes with the
 *   segment at its first port when that segment is in a spool, else with the
 *   segment at its next port. So where two spools meet at an elbow, the elbow
 *   is welded to the spool on its first port and the other side is a field
 *   joint.
 *
 * Cut length, by rule:
 * - `takeout` (the default, as routing measures today): centre to centre,
 *   less each fitting's take-out at either end. A hosted tee or valve cuts the
 *   pipe in two and takes its own length out of the middle.
 * - `centre`: centre to centre, no take-out (the fabricator applies theirs).
 *
 * A fitting with no take-out to read is reported, never silently zero. A
 * segment that isn't pipe, is flexible, or has no length is reported and
 * left out of the cut list.
 */

/** The value on a run segment that names its spool. */
export const SPOOL_VALUE_KEY = "fab.spool";
/** What a spool number may be: letters, digits and hyphens, up to 32, starting with a letter or digit. */
export const SPOOL_NUMBER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
export const SPOOL_CUT_RULES = ["takeout", "centre"] as const;
export type SpoolCutRule = (typeof SPOOL_CUT_RULES)[number];

type Elements = Readonly<Record<string, BimElement>>;

export type SpoolProblemCode =
  | "not_found"
  | "not_pipe"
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

/** One piece of pipe to cut. A segment with a hosted tee or valve gives two or more. */
export interface SpoolPiece {
  /** 1-based across the spool, in cut-list order. */
  readonly mark: number;
  readonly segmentId: string;
  /** 1-based within its segment, along it from its start. */
  readonly piece: number;
  readonly size: string;
  readonly nominalMm: number;
  readonly cutLengthMm: number;
  /** Take-out at each end of the piece (0 at an open end, and everywhere under the `centre` rule). */
  readonly takeoutStartMm: number;
  readonly takeoutEndMm: number;
}

export interface SpoolFitting {
  readonly id: string;
  readonly fittingType: RunFitting["fittingType"];
  readonly label: string;
  readonly family: string | null;
  readonly size: string;
  /** The segment it is hosted on, for a tee, wye or valve. */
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
  readonly cutRule: SpoolCutRule;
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
  /** Absent: `takeout`. */
  readonly cutRule?: SpoolCutRule;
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

// ------------------------------------------------------------------ take-off

function systemOf(elements: Elements, id: string): MepSystem | null {
  const s = elements[id];
  return s?.kind === "mep_system" ? s : null;
}

function resolved(elements: Elements, f: RunFitting): ResolvedFitting | null {
  return resolveFitting(systemOf(elements, f.systemId), f);
}

/** A field bend is part of the tube. Neither tangent is a shop cut or a joint. */
function continuousBend(elements: Elements, f: RunFitting): boolean {
  return resolved(elements, f)?.family.pipe?.continuousBend === true;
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

/** Whether a hosted fitting cuts its host pipe in two (a tee, a wye, an inline valve or union). Taps and saddles don't. */
function splitsHost(f: RunFitting): boolean {
  return f.host !== undefined && (f.fittingType === "tee" || f.fittingType === "wye" || f.fittingType === "accessory");
}

function nameOf(f: RunFitting): string {
  return f.label.trim() || f.fittingType;
}

/** Its sizes, largest first: a hosted tee or valve reads its host's size, then its outlet's. */
function fittingSize(elements: Elements, f: RunFitting, units: UnitSystem | undefined): string {
  const host = f.host ? liveSegment(elements, f.host.segmentId) : null;
  const sizes = [...(host ? [host.size] : []), ...f.ports.map((p) => p.size)];
  const nominal = (s: RunSize) => (s.shape === "pipe" ? s.nominalMm : 0);
  return [...new Set([...sizes].sort((a, b) => nominal(b) - nominal(a)).map((s) => sizeLabel(s, units)))].join(" x ");
}

/** The take-off of one spool, read from the model now. A number no segment carries gives an empty take-off with a `not_found` problem. */
export function spoolTakeoff(elements: Elements, number: string, options: SpoolOptions = {}): SpoolTakeoff {
  const cutRule = options.cutRule ?? "takeout";
  const { segments, fittings: members } = spoolMembers(elements, number);
  const fittings = members.filter((f) => !continuousBend(elements, f));
  const problems: SpoolProblem[] = [];
  const inSpool = new Set<string>([...segments.map((s) => s.id), ...fittings.map((f) => f.id)]);
  if (segments.length === 0) {
    problems.push({ code: "not_found", elementIds: [], message: `No pipe segment carries spool number ${number}.` });
  }
  const systems = new Map<string, string>();
  for (const seg of segments) systems.set(seg.systemId, systemOf(elements, seg.systemId)?.name ?? seg.systemId);

  const missingTakeout = new Set<string>();
  const reportMissing = (f: RunFitting, why: string) => {
    if (missingTakeout.has(f.id)) return;
    missingTakeout.add(f.id);
    problems.push({ code: "missing_takeout", elementIds: [f.id], message: `${f.id} (${nameOf(f)}) has no take-out to read: ${why}. Its pipe is cut to the fitting's centre there; check it before cutting.` });
  };
  const unknownFamily = new Set<string>();
  const checkFamily = (f: RunFitting) => {
    if (f.family !== undefined && fittingFamily(f.family) === null && !unknownFamily.has(f.id)) {
      unknownFamily.add(f.id);
      problems.push({ code: "unknown_family", elementIds: [f.id], message: `${f.id} names fitting type ${f.family}, which this model doesn't have; its take-out is the system default's.` });
    }
  };

  /** Take-out where `seg`'s end meets a fitting, under the take-out rule. */
  const endTakeout = (seg: RunSegment, end: "start" | "end"): number => {
    if (cutRule === "centre") return 0;
    const link = seg.links[end];
    const other = link ? elements[link.elementId] : undefined;
    if (!link || other?.kind !== "run_fitting" || !isLiveElement(other)) return 0;
    checkFamily(other);
    const fitting = resolved(elements, other);
    if (!fitting) {
      reportMissing(other, "no fitting type resolves for it");
      return 0;
    }
    const t = fittingBody(elements, other).takeoffs[link.port];
    if (t === undefined || !Number.isFinite(t) || t < 0 || (t === 0 && fitting.family.pipe?.form === "bend")) {
      reportMissing(other, "its type gives none at this end");
      return 0;
    }
    return t;
  };

  const pieces: SpoolPiece[] = [];
  const pipeSegments: RunSegment[] = [];
  for (const seg of segments) {
    if (seg.domain !== "pipe" || seg.size.shape !== "pipe") {
      problems.push({ code: "not_pipe", elementIds: [seg.id], message: `${seg.id} is ${seg.domain}, not pipe: spools here are pipe only, so it is left out of the cut list.` });
      continue;
    }
    const refusal = straightCutRefusal(elements, seg);
    if (refusal) { problems.push(refusal); continue; }
    const total = segmentAxisLengthMm(seg);
    if (!Number.isFinite(total) || total <= 0) {
      problems.push({ code: "no_length", elementIds: [seg.id], message: `${seg.id} has no length to read (its ends are at the same point or aren't numbers); it is left out of the cut list.` });
      continue;
    }
    pipeSegments.push(seg);
    // Stations along the segment where its pipe is cut: [from, to] spans.
    const cuts: { at: number; half: number; f: RunFitting }[] = [];
    for (const id of seg.branches) {
      const f = elements[id];
      if (f?.kind !== "run_fitting" || !isLiveElement(f) || !splitsHost(f) || f.host?.segmentId !== seg.id) continue;
      checkFamily(f);
      const rf = resolved(elements, f);
      let half = 0;
      if (cutRule === "takeout") {
        if (!rf) reportMissing(f, "no fitting type resolves for it");
        else if (rf.family.geometry === "pipe_fitting") half = hostedHalfLength(elements, f, rf);
      }
      cuts.push({ at: f.host.s, half, f });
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
    bounds.forEach((b, i) => {
      const length = b.to - b.from;
      if (length <= 0) {
        problems.push({ code: "too_short", elementIds: [seg.id], message: `${seg.id} piece ${i + 1} is too short for its fittings (${displayLength(length, options.units ?? "imperial")} after take-outs).` });
      }
      pieces.push({
        mark: 0, segmentId: seg.id, piece: i + 1, size: sizeLabel(seg.size, options.units), nominalMm: seg.size.shape === "pipe" ? seg.size.nominalMm : 0,
        cutLengthMm: length, takeoutStartMm: b.tFrom, takeoutEndMm: b.tTo,
      });
    });
  }
  pieces.sort((a, b) => b.nominalMm - a.nominalMm || a.segmentId.localeCompare(b.segmentId) || a.piece - b.piece);
  const marked = pieces.map((p, i) => ({ ...p, mark: i + 1 }));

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
  for (const seg of pipeSegments) {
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
      if (f?.kind === "run_fitting" && isLiveElement(f) && splitsHost(f) && f.host?.segmentId === seg.id) {
        joints.push({ kind: "shop", at: `${f.id} run 1` }, { kind: "shop", at: `${f.id} run 2` });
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
    cutRule,
    systems: [...systems].map(([id, name]) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id)),
    segmentIds: segments.map((s) => s.id),
    fittingIds: fittings.map((f) => f.id),
    pieces: marked,
    fittings: fittings.map((f) => ({ id: f.id, fittingType: f.fittingType, label: nameOf(f), family: f.family ?? null, size: fittingSize(elements, f, options.units), hostId: f.host?.segmentId ?? null })),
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
  /** The first spool number; later ones count up from its trailing digits. Absent: SP-101. */
  readonly startNumber?: string;
}

export interface ProposedSpool {
  readonly number: string;
  readonly segmentIds: readonly string[];
  readonly fittingIds: readonly string[];
  /** The segments' centreline length, end to end (what `maxLengthMm` limits). */
  readonly centrelineMm: number;
}

export interface SpoolProposal {
  readonly spools: readonly ProposedSpool[];
  /** Numbers passed over because a segment outside the proposal already carries them. */
  readonly skippedNumbers: readonly string[];
  readonly problems: readonly SpoolProblem[];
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

/** The segments of `pool` joined to `seg`: at its end, then its start, then off its hosted fittings by station. */
function neighbours(elements: Elements, seg: RunSegment, pool: ReadonlyMap<string, RunSegment>): Step[] {
  const out: Step[] = [];
  const add = (id: string | undefined, branch: boolean) => {
    const s = id === undefined ? undefined : pool.get(id);
    if (s && s.id !== seg.id && !out.some((o) => o.seg.id === s.id)) out.push({ seg: s, branch });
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
 * length would pass `maxLengthMm`. Segments are never cut: one longer than
 * the maximum is its own spool and says so. Writes nothing.
 */
export function proposeSpools(elements: Elements, options: ProposeSpoolsOptions): SpoolProposal {
  const max = options.maxLengthMm;
  if (max !== undefined && (!Number.isFinite(max) || max <= 0)) throw new RangeError("The maximum spool length must be more than 0.");
  const next = spoolNumberSequence(options.startNumber ?? "SP-101");
  const splitAtBranches = options.splitAtBranches ?? true;
  const problems: SpoolProblem[] = [];
  const pool = new Map<string, RunSegment>();
  for (const id of [...new Set(options.segmentIds)].sort()) {
    const el = elements[id];
    if (!el || !isLiveElement(el)) { problems.push({ code: "not_found", elementIds: [id], message: `${id} isn't in the model.` }); continue; }
    if (el.kind !== "run_segment") { problems.push({ code: "not_pipe", elementIds: [id], message: `${id} is a ${el.kind.replace(/_/g, " ")}, not a pipe segment.` }); continue; }
    if (el.domain !== "pipe") { problems.push({ code: "not_pipe", elementIds: [id], message: `${id} is ${el.domain}, not pipe: spools here are pipe only.` }); continue; }
    const refusal = straightCutRefusal(elements, el);
    if (refusal) { problems.push(refusal); continue; }
    const len = segmentAxisLengthMm(el);
    if (!Number.isFinite(len) || len <= 0) { problems.push({ code: "no_length", elementIds: [id], message: `${id} has no length to read, so it isn't spooled.` }); continue; }
    pool.set(id, el);
  }
  const lengthOf = (s: RunSegment) => segmentAxisLengthMm(s);
  const visited = new Set<string>();
  const groups: RunSegment[][] = [];
  const pending: RunSegment[] = [];
  const grow = (group: RunSegment[], state: { total: number }, seg: RunSegment) => {
    for (const step of neighbours(elements, seg, pool)) {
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
    if (max !== undefined && len > max + 1e-6) {
      problems.push({ code: "longer_than_max", elementIds: [seg.id], message: `${seg.id} is ${displayLength(len, options.units ?? "imperial")} on its own, more than the ${displayLength(max, options.units ?? "imperial")} maximum; it is a spool by itself. Split it first (routes.split) or raise the maximum.` });
    }
    groups.push(group);
    grow(group, { total: len }, seg);
  };
  // A root is a segment with an end joined to nothing in the pool: walk each run from one.
  const ordered = [...pool.values()];
  const isRoot = (s: RunSegment) => neighbours(elements, s, pool).length <= 1;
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
  const spools = numbered.map(({ number, group }) => ({
    number,
    segmentIds: group.map((s) => s.id).sort(),
    fittingIds: fittingsAround(elements, group).filter((f) => fittingSpoolWith(elements, f, spoolOf) === number).map((f) => f.id),
    centrelineMm: group.reduce((sum, s) => sum + lengthOf(s), 0),
  }));
  return { spools, skippedNumbers, problems };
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
    for (const id of spool.segmentIds) {
      const seg = liveSegment(elements, id);
      if (!seg) return { code: "not_found", elementIds: [id], message: `${id} isn't a pipe segment in the model.` };
      if (seg.domain !== "pipe") return { code: "not_pipe", elementIds: [id], message: `${id} is ${seg.domain}, not pipe: spools here are pipe only.` };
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
};

/** A spool sheet's lines: the cut list, the fittings, the joints and anything to check. */
export function spoolSheetLines(t: SpoolTakeoff, units: UnitSystem = "imperial"): string[] {
  if (t.segmentIds.length === 0) return [`SPOOL ${t.number}: no pipe segment carries this number.`];
  const lines: string[] = [];
  lines.push(`SPOOL ${t.number} · ${t.systems.map((s) => s.name).join(", ")} · ${t.pieces.length} ${t.pieces.length === 1 ? "piece" : "pieces"}, ${displayLength(t.totalCutLengthMm, units)} of pipe`);
  lines.push(`CUT LIST (${RULE_WORDS[t.cutRule]}):`);
  const split = new Set(t.pieces.filter((p) => p.piece > 1).map((p) => p.segmentId));
  for (const p of t.pieces) lines.push(`  ${p.mark}. ${p.size} · cut ${displayLength(p.cutLengthMm, units)} · ${p.segmentId}${split.has(p.segmentId) ? ` piece ${p.piece}` : ""}`);
  lines.push(`FITTINGS (${t.fittings.length}):`);
  if (t.fittings.length === 0) lines.push("  none");
  for (const f of t.fittings) lines.push(`  ${f.label} · ${f.size} · ${f.id}${f.hostId ? ` on ${f.hostId}` : ""}`);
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
  lines.push(`${numbers.length} ${numbers.length === 1 ? "spool" : "spools"}, ${displayLength(total, units)} of pipe.`);
  return lines;
}
