import { DEFAULT_UNIT_SYSTEM, lengthText, unitSystemOf, type UnitSystem } from "../../display-units";
import { defineExtensionPoint } from "../../packs/contract";
import { activePackSet } from "../../packs/scope";
import type { BimElement, ElementId, ModelSettings } from "../../types";
import { straightPiece } from "../fittings/geometry";
import { familyMismatch, fittingFamily, resolveFitting, type FittingFamily } from "../fittings/library";
import { segmentAxis } from "../geometry";
import { runLabel } from "../run-label";
import type { MepSystem, RunFitting, RunSegment } from "../types";
import type { RunIssue } from "../validate";
import { isGravity, minSlopeFor } from "./design";
import { jointIssue } from "./families";
import { hostedHalfLength } from "./geometry";
import { doubleFamiliesOf, matchesBranchHeading } from "../hosted-double";
import { isPumpedRunElement, isVerticalLeg } from "./gravity";

type Elements = Readonly<Record<string, BimElement>>;

/**
 * A trade's checks on pipe runs (v1): slope and flow direction on a
 * gravity line, a process pipe's pressure class, … `validateRuns` runs them with the
 * shared pipe checks (hosted items' spacing, accessory placement, joints),
 * in the set's row order: a row's segment issues come before the hosted
 * spacing, its fitting issues after the accessory check and before joints.
 */
export interface PipeRunCheckDef {
  readonly id: string;
  /** When true, also runs on lifted (`flow.pumped: true`) runs in a gravity system. Absent/false: skipped on lifted runs of gravity systems. */
  readonly checkPumped?: boolean;
  segment?(elements: Elements, seg: RunSegment): readonly RunIssue[];
  fitting?(elements: Elements, fitting: RunFitting): readonly RunIssue[];
  /** The least fall (in/ft) the adopted rule asks of this size in this gravity system; null: no rule. It can only steepen the built-in minimum, and a system with its own `slopes` keeps those. */
  minSlope?(read: PipeSlopeRead, system: SlopedSystem, nominalIn: number): number | null;
}

/** Resolve individual records so an edit can track the versions used by a slope rule. */
export type PipeSlopeRead = (id: ElementId) => BimElement | undefined;

/** What a slope rule reads of a system, drawn or about to be. */
export interface SlopedSystem {
  readonly systemKind: MepSystem["systemKind"];
  readonly design?: MepSystem["design"];
}

export const PIPE_RUN_CHECK_POINT = defineExtensionPoint<PipeRunCheckDef>({ id: "kernel.pipe_run_check", version: 1, label: "Pipe run checks", idOf: (c) => c.id });

/**
 * The least fall (in/ft) of level gravity pipe: the system's own slope bands when it has them, else the
 * steeper of the built-in band and what the packs' adopted rules ask. Drawing, checks, sizing and the
 * editor all read this one answer.
 */
export function pipeSlopeRule(read: PipeSlopeRead, system: SlopedSystem, nominalIn: number): { least: number; usual: number } {
  const base = minSlopeFor(nominalIn, system.design?.pipe);
  if (system.design?.pipe?.slopes) return { least: base, usual: base };
  const least = activePackSet().items(PIPE_RUN_CHECK_POINT).reduce((slope, c) => Math.max(slope, c.minSlope?.(read, system, nominalIn) ?? 0), base);
  return { least, usual: Math.max(least, nominalIn <= 3 + 1e-6 ? 0.25 : 0.125) };
}

export function leastSlopeFor(elements: Elements, system: SlopedSystem, nominalIn: number): number {
  return pipeSlopeRule(id => elements[id], system, nominalIn).least;
}

/**
 * The fall (in/ft) a gravity run is drawn at when none is given: 1/4 in. per ft up to 3 in. and 1/8 above, or the
 * least allowed when that is steeper. A 3 in. drain may lie at 1/8, but it is drawn at 1/4 unless asked, so it
 * still meets the smaller arms opposite it on a double fitting. An 8 in. drain may lie at 1/16, but
 * only when asked. A system with its own `slopes` is drawn at those.
 */
export function usualSlopeFor(elements: Elements, system: SlopedSystem, nominalIn: number): number {
  return pipeSlopeRule(id => elements[id], system, nominalIn).usual;
}

function systemOf(elements: Elements, el: RunSegment | RunFitting): MepSystem | null {
  const s = elements[el.systemId];
  return s?.kind === "mep_system" ? s : null;
}

/** One hosted pipe item (tee, wye, valve, cleanout) on its host: where its centre sits and how far its body reaches each way (mm along the host from its start). */
export interface HostedPipeSpan {
  readonly id: ElementId;
  readonly s: number;
  readonly half: number;
  readonly name: string;
}

/** The hosted items on a pipe in order along it, and the straight pipe they have between the fittings at its ends (`lo`…`hi`, mm from its start). */
export interface HostedPipeLayout {
  readonly spans: readonly HostedPipeSpan[];
  readonly lo: number;
  readonly hi: number;
}

/** A hosted item that has to move along its host to clear the end fittings and its neighbours. `byMm` is positive toward the host's end. */
export interface HostedPipeSlide {
  readonly id: ElementId;
  readonly name: string;
  readonly fromS: number;
  readonly toS: number;
  readonly byMm: number;
}

export type HostedSlidePlan =
  | { readonly ok: true; readonly slides: readonly HostedPipeSlide[] }
  /** The items need more straight pipe than there is between the end fittings. */
  | { readonly ok: false; readonly needMm: number; readonly haveMm: number };

const SPAN_TOL = 0.5;

/** Where each hosted item sits on `seg` by its real length, and the straight pipe left between the end fittings. */
export function hostedPipeLayout(elements: Elements, seg: RunSegment): HostedPipeLayout {
  const piece = straightPiece(elements, seg);
  const total = piece.lengthMm + piece.cutStart + piece.cutEnd;
  const system = systemOf(elements, seg);
  const spans: HostedPipeSpan[] = [];
  for (const id of seg.branches) {
    const b = elements[id];
    if (b?.kind !== "run_fitting" || !b.host) continue;
    const rf = resolveFitting(system, b);
    const half = rf?.family.pipe ? hostedHalfLength(elements, b, rf) : 0;
    spans.push({ id: b.id, s: b.host.s, half, name: runLabel(elements, b) });
  }
  spans.sort((a, b) => a.s - b.s || (a.id < b.id ? -1 : 1));
  return { spans, lo: piece.cutStart, hi: total - piece.cutEnd };
}

/**
 * L1 isotonic regression. For each prefix the max-heap holds the breakpoints
 * of its minimum travel cost as the right bound varies. Adding |x - target|
 * inserts the target twice and removes the maximum (one replacement and
 * one insertion). Backtrack through the prefix optima to keep them ordered.
 * O(n log n) time and O(n) space, including a long run of crowded fittings.
 */
function lowerOptimum(targets: number[], lo: number, hi: number): number[] {
  const heap: number[] = [];
  const at = targets.map((target) => {
    const x = Math.max(lo, Math.min(target, hi));
    const top = heap.length ? heap[0] : undefined;
    if (top !== undefined && top > x) {
      let i = 0;
      while (2 * i + 1 < heap.length) {
        let child = 2 * i + 1;
        let larger = heap[child];
        const right = child + 1 < heap.length ? heap[child + 1] : undefined;
        if (larger !== undefined && right !== undefined && right > larger) {
          larger = right;
          child++;
        }
        if (larger === undefined || larger <= x) break;
        heap[i] = larger;
        i = child;
      }
      heap[i] = x;
    }
    let i = heap.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const above = heap[parent];
      if (above === undefined || above >= x) break;
      heap[i] = above;
      i = parent;
    }
    heap[i] = x;
    // The largest so far: x itself when the heap was empty.
    return heap[0] ?? x;
  });
  // From the far end back, no place may pass the one after it.
  let after = Infinity;
  for (let i = at.length - 1; i >= 0; i--) {
    const own = at[i];
    if (own === undefined) throw new Error("The slide plan is missing a place.");
    after = Math.min(own, after);
    at[i] = after;
  }
  return at;
}

/** A flat optimum can spread the same travel over several branches. Break ties
 * between the two extreme solutions in favour of leaving more fittings alone. */
function leastTravel(targets: number[], lo: number, hi: number): number[] {
  const lower = lowerOptimum(targets, lo, hi);
  const moves = (at: number[]) => at.filter((s, i) => {
    const target = targets[i];
    return target !== undefined && Math.abs(s - target) >= 1e-3;
  }).length;
  const count = moves(lower);
  if (count < 2) return lower;
  const upper = lowerOptimum(targets.map((s) => -s).reverse(), -hi, -lo).reverse().map((s) => -s);
  return moves(upper) < count ? upper : lower;
}

/**
 * Minimise total slide distance without changing order or moving fixed
 * branches. Fixed fittings split the host into independent intervals. In
 * each, subtract the space taken by the fittings themselves: the remaining
 * gaps from the start must be nondecreasing for the bodies to clear.
 */
export function hostedSlidePlan(layout: HostedPipeLayout, fixed?: ReadonlySet<string>): HostedSlidePlan {
  const slides: HostedPipeSlide[] = [];
  const { spans } = layout;
  let lo = layout.lo;
  let first = 0;
  for (let end = 0; end <= spans.length; end++) {
    const anchor = spans[end];
    if (anchor && !fixed?.has(anchor.id)) continue;
    const hi = anchor ? anchor.s - anchor.half : layout.hi;
    const free = spans.slice(first, end);
    let edge = lo;
    let fits = true;
    for (const span of free) {
      if (span.s - span.half < edge - SPAN_TOL) fits = false;
      edge = span.s + span.half;
    }
    if (!fits || edge > hi + SPAN_TOL) {
      let needMm = 0;
      const packed = free.map((span) => {
        needMm += 2 * span.half;
        return { span, offset: needMm - span.half };
      });
      if (needMm > hi - lo + SPAN_TOL) return { ok: false, needMm, haveMm: Math.max(0, hi - lo) };
      const at = leastTravel(packed.map(({ span, offset }) => span.s - offset), lo, hi - needMm);
      packed.forEach(({ span, offset }, i) => {
        const start = at[i];
        if (start === undefined) throw new Error(`The slide plan has no place for ${span.name} (${span.id}).`);
        const toS = Math.round((start + offset) * 1000) / 1000;
        if (Math.abs(toS - span.s) < 1e-3) return;
        slides.push({ id: span.id, name: span.name, fromS: span.s, toS, byMm: toS - span.s });
      });
    }
    first = end + 1;
    if (anchor) lo = anchor.s + anchor.half;
  }
  return { ok: true, slides };
}

/** "at least 0'-3 1/2\" toward the start of the pipe (to 8'-2\" from its start)": which way and how far, for a person and for a script. */
export function hostedSlideWords(slide: HostedPipeSlide, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  return `at least ${lengthText(Math.abs(slide.byMm), units, { round: "up" })} toward the ${slide.byMm < 0 ? "start" : "end"} of the pipe (to ${lengthText(slide.toS, units)} from its start)`;
}

/** Hosted pipe items (tees, valves, cleanouts) clear of the fittings at the ends and of each other, by their real lengths. */
export function hostedPipeIssues(elements: Elements, seg: RunSegment, issues: RunIssue[], units: UnitSystem = DEFAULT_UNIT_SYSTEM): void {
  if (seg.branches.length === 0) return;
  const layout = hostedPipeLayout(elements, seg);
  const spans = layout.spans.map((s) => ({ id: s.id, lo: s.s - s.half, hi: s.s + s.half, name: s.name }));
  const segName = runLabel(elements, seg);
  // On a stack a height says more than a distance along it: which of two like takeoffs is meant, and where one would fit.
  const axis = segmentAxis(seg);
  const upright = isVerticalLeg(axis);
  const heightAt = (s: number) => `a height of ${lengthText(seg.start.z + axis.z * s, units)}`;
  let plan: HostedSlidePlan | null = null;
  for (const s of spans) {
    if (s.lo < layout.lo - SPAN_TOL || s.hi > layout.hi + SPAN_TOL) {
      plan ??= hostedSlidePlan(layout);
      const slide = plan.ok ? plan.slides.find((x) => x.id === s.id) : undefined;
      const which = s.lo < layout.lo - SPAN_TOL ? "start" : "end";
      const fix = slide
        ? `Slide it (${s.id}) ${hostedSlideWords(slide, units)}`
        : plan.ok
          ? `Slide it (${s.id}) along`
          : `Sliding won't help: the fittings on this pipe need ${lengthText(plan.needMm, units, { round: "up" })} of it and it has ${lengthText(plan.haveMm, units)} between its end fittings. Make the pipe longer, or move a branch (${s.id}) off it`;
      const end = upright && elements[seg.links[which]?.elementId ?? ""];
      const at = end && (end.kind === "run_fitting" || end.kind === "run_segment") ? `, the ${runLabel(elements, end)}` : "";
      issues.push({ code: "outside_host", message: `The ${s.name} needs ${lengthText(s.hi - s.lo, units, { round: "up" })} of straight ${segName}; it runs into the fitting at the ${which}${at}. ${fix}${slide && upright ? `, at ${heightAt(slide.toS)}` : ""}`, elementIds: [s.id, seg.id] });
    }
  }
  spans.sort((a, b) => a.lo - b.lo);
  for (let i = 1; i < spans.length; i++) {
    const a = spans[i - 1];
    const b = spans[i];
    if (a && b && b.lo < a.hi - SPAN_TOL) {
      const double = doubleHint(elements, seg, a.id, b.id, units);
      const named = upright ? `The ${a.name} at ${heightAt((a.lo + a.hi) / 2)} and the ${b.name} at ${heightAt((b.lo + b.hi) / 2)}` : `The ${a.name} and the ${b.name}`;
      const apart = upright ? `. Their centres need at least ${lengthText((a.hi - a.lo + b.hi - b.lo) / 2, units, { round: "up" })} between them` : "";
      issues.push({ code: "tap_spacing", message: `${named} overlap on the ${segName} by ${lengthText(a.hi - b.lo, units)}${apart}; move one along${double}`, elementIds: [a.id, b.id] });
    }
  }
}

/**
 * Two single branches from opposite sides that overlap: they can share one
 * double fitting (`hosted-double.ts`) if they join the run at the same point.
 * Says so, with how far apart they are now; "" otherwise.
 */
function doubleHint(elements: Elements, seg: RunSegment, aId: string, bId: string, units: UnitSystem): string {
  const a = elements[aId];
  const b = elements[bId];
  if (a?.kind !== "run_fitting" || b?.kind !== "run_fitting" || !a.host || !b.host || a.host.face || b.host.face) return "";
  if (a.ports.length !== 1 || b.ports.length !== 1) return "";
  const riser = Math.hypot(segmentAxis(seg).x, segmentAxis(seg).y) < 1e-6;
  const opposite = riser ? !!a.host.dir && !!b.host.dir && matchesBranchHeading(a.host.dir, { x: -b.host.dir.x, y: -b.host.dir.y }) : a.host.side !== b.host.side;
  if (!opposite) return "";
  const system = systemOf(elements, a);
  const single = resolveFitting(system, a)?.family;
  const fits = (f: FittingFamily) => !familyMismatch(f, { fittingType: a.fittingType, domain: "pipe", sizes: [...a.ports, ...b.ports].map((p) => p.size), ...(system ? { systemKind: system.systemKind } : {}), ...(a.angleDeg !== undefined ? { angleDeg: a.angleDeg } : {}), main: seg.size });
  const double = single ? doubleFamiliesOf(single.id).find(fits) : undefined;
  if (!double) return "";
  return `, or bring both branches into it at the same ${riser ? "height" : "point"} (they are ${lengthText(Math.abs(a.host.s - b.host.s), units)} apart) and one ${double.name.toLowerCase()} takes both`;
}

/** Accessories: on the right kind of pipe (a test tee on a stack, a trap on a level arm) and with a joint that pipe takes. */
export function accessoryIssue(elements: Elements, f: RunFitting): string | null {
  if (f.fittingType !== "accessory") return null;
  const host = f.host ? elements[f.host.segmentId] : undefined;
  if (host?.kind !== "run_segment") return `${f.label} isn't on a pipe`;
  if (f.ports.length !== 0) return `${f.label} sits inline on its pipe and has no openings of its own`;
  const system = systemOf(elements, f);
  const rf = resolveFitting(system, f);
  const place = rf?.family.pipe?.placement;
  const vertical = isVerticalLeg(segmentAxis(host));
  if (place === "vertical" && !vertical) return `A ${rf?.family.name.toLowerCase()} goes on vertical pipe; ${runLabel(elements, host)} is level`;
  if (place === "horizontal" && vertical) return `A ${rf?.family.name.toLowerCase()} goes on level pipe; ${runLabel(elements, host)} is vertical`;
  return null;
}

/** What the packs' pipe checks refuse a straight pipe for, slope included. Lifted pipe in a gravity system answers only to the checks that ask for it. */
export function pipeSegmentIssues(elements: Elements, seg: RunSegment, issues: RunIssue[] = []): RunIssue[] {
  const system = systemOf(elements, seg);
  const skipGravityChecks = system !== null && isGravity(system.systemKind) && isPumpedRunElement(elements, seg);
  for (const c of activePackSet().items(PIPE_RUN_CHECK_POINT)) {
    if (c.segment && (!skipGravityChecks || c.checkPumped)) issues.push(...c.segment(elements, seg));
  }
  return issues;
}

/** Pipe-only checks run with the routing checks. */
export function pipeRoutingIssues(elements: Elements, el: RunSegment | RunFitting, settings: ModelSettings, issues: RunIssue[]): void {
  if (el.domain !== "pipe") return;
  if (el.kind === "run_segment") {
    pipeSegmentIssues(elements, el, issues);
    hostedPipeIssues(elements, el, issues, unitSystemOf(settings));
    return;
  }
  const checks = activePackSet().items(PIPE_RUN_CHECK_POINT);
  const system = systemOf(elements, el);
  const skipGravityChecks = system !== null && isGravity(system.systemKind) && isPumpedRunElement(elements, el);
  const acc = accessoryIssue(elements, el);
  if (acc) issues.push({ code: "unsupported_geometry", message: acc, elementIds: [el.id] });
  for (const c of checks) if (c.fitting && (!skipGravityChecks || c.checkPumped)) issues.push(...c.fitting(elements, el));
  if (el.family) {
    const family = fittingFamily(el.family);
    const size = el.fittingType === "accessory" && el.host ? (elements[el.host.segmentId] as RunSegment | undefined)?.size : el.ports[0]?.size;
    const joint = family ? jointIssue(family, el.params ?? {}, size) : null;
    if (joint) issues.push({ code: "profile_incompatible", message: joint, elementIds: [el.id] });
  }
}
