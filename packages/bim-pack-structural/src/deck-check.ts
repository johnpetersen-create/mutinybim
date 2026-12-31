// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, lengthText, unitSystemOf, type ModelState, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { to } from "@permitzip/bim-units";
import { METAL_DECK_CLASS } from "./catalog";
import { frameOf, type FrameDeck } from "./frame";
import { deckBands, deckReaches, EDGE_TOLERANCE_MM, SAME_LINE_MM } from "./tributary";
import { liveLoadRate } from "./live-loads";

/**
 * A metal deck against the values the engineer states from the deck maker's
 * table: its total uniform load against the allowable load, and its greatest
 * span against the span that load is for. No table ships with the program.
 * Wind uplift and diaphragm shear are not checked.
 */

export const DECK_NOT_CHECKED = "Wind uplift and diaphragm shear are not checked.";
/** Deck past its last support that is still an edge detail, not a cantilever to check. */
const EDGE_MM = 305;


export interface DeckSpans {
  /** The greatest distance between neighbouring supports anywhere under the deck; null where no strip has two. */
  readonly spanMm: number | null;
  /** The furthest the deck runs past its first or last support. */
  readonly overhangMm: number;
  /** Some strip of the deck has fewer than two supports. */
  readonly unsupported: boolean;
}

/** A strip along a side of the deck no wider than an edge detail: a beam may stop that short of the side. */
function isEndClearance(f: { readonly pMin: number; readonly pMax: number }, from: number, to: number): boolean {
  return (from - f.pMin <= SAME_LINE_MM || f.pMax - to <= SAME_LINE_MM) && to - from <= EDGE_MM && f.pMax - f.pMin > EDGE_MM;
}

/**
 * The spans under a deck, strip by strip across it: a short support shortens the span only where it lies. Supports are
 * the beams square to the span, as the load path reads them.
 */
export function deckSpans(deck: Pick<FrameDeck, "outline" | "spanDirectionDeg">, supports: readonly { readonly start: Vec2; readonly end: Vec2 }[]): DeckSpans {
  let spanMm: number | null = null, overhangMm = 0, unsupported = false;
  for (const { f, from, to, lines } of deckBands(deck, supports)) {
    // End clearance is allowed only at an outside edge. Even a narrow gap
    // between two beam ends exposes the full span across that gap.
    if (isEndClearance(f, from, to)) continue;
    const here = lines.map(l => l.t);
    const first = here[0], last = here[here.length - 1];
    if (first === undefined || last === undefined || last - first <= SAME_LINE_MM) {
      unsupported = true;
      continue;
    }
    overhangMm = Math.max(overhangMm, first - f.sMin, f.sMax - last);
    for (let k = 1; k < here.length; k++) spanMm = Math.max(spanMm ?? 0, (here[k] ?? 0) - (here[k - 1] ?? 0));
  }
  return { spanMm, overhangMm, unsupported };
}

export interface DeckOverhang {
  /** The beams last along this edge, in order across the deck. None for a strip that no beam crosses: its load goes nowhere. */
  readonly beamIds: readonly string[];
  /** The furthest the deck runs past them, or how wide a strip that no beam crosses is. */
  readonly pastMm: number;
  /** The edge is square to the span. A beam along any other edge isn't read as a support, so one may hold it. */
  readonly square: boolean;
  /** A piece of the deck, across an opening from these beams, has none under it. */
  readonly bare: boolean;
  /** A tributary strip for a beam beyond the outline takes some of the reported overhang. */
  readonly sharedWithOutside?: boolean;
}

/**
 * The deck's own edges across its span that run too far past their last beam to be a cantilever: more than an edge
 * detail, on top of half the next bay where there is one. They are read from the outline, so a notch or a step ends where
 * it is drawn. Tributary strips still follow the full grid. The load path
 * reads no walls, so one may hold the edge.
 */
export function deckOverhangs(deck: Pick<FrameDeck, "outline" | "spanDirectionDeg">, supports: readonly { readonly id: string; readonly start: Vec2; readonly end: Vec2 }[]): DeckOverhang[] {
  const bands = [...deckBands(deck, supports)];
  const f = bands[0]?.f;
  if (!f) return [];
  const reaches = deckReaches(f, deck.outline);
  type Reach = (typeof reaches)[number];
  /** Where one of a strip's two edges is along the span, at `p` across it. */
  const edgeAt = (reach: Reach, edge: "first" | "last", p: number): number => reach[edge].atFrom + ((reach[edge].atTo - reach[edge].atFrom) * (p - reach.from)) / (reach.to - reach.from);
  // A beam that runs out from under an angled edge holds the deck only as far as that edge, so a new piece starts there.
  const pieces = bands.flatMap((band) => reaches.flatMap((reach) => {
    const start = Math.max(band.from, reach.from), stop = Math.min(band.to, reach.to);
    if (stop - start < 1e-6) return [];
    const leaves = band.lines.flatMap((l) => (["first", "last"] as const).flatMap((edge) => {
      const { atFrom, atTo } = reach[edge];
      if (Math.abs(atTo - atFrom) < 1e-6) return [];
      const t = l.t + (edge === "first" ? EDGE_TOLERANCE_MM : -EDGE_TOLERANCE_MM);
      const p = reach.from + ((t - atFrom) * (reach.to - reach.from)) / (atTo - atFrom);
      return p > start && p < stop ? [p] : [];
    }));
    const cuts = [...new Set([start, ...leaves, stop])].sort((a, b) => a - b);
    return cuts.slice(1).flatMap((to, i) => {
      const from = cuts[i] ?? to;
      return to - from < 1e-6 ? [] : [{ band, reach, from, to }];
    });
  }));
  interface Strip { readonly reach: Reach; readonly beamAt?: number; readonly shared?: boolean; readonly from: number; readonly to: number; readonly lo: number; readonly hi: number; readonly id: string; readonly pastMm: number; readonly square: boolean }
  const out: DeckOverhang[] = [];
  // A deck with no beam to its span anywhere isn't one of these: walls may hold it all.
  const crossedSomewhere = bands.some((band) => band.lines.length > 0);
  for (const edge of ["first", "last", "bare", "uncrossed"] as const) {
    const found: Strip[] = [];
    for (const { band, reach, from, to } of pieces) {
      const lo = Math.min(edgeAt(reach, "first", from), edgeAt(reach, "first", to)), hi = Math.max(edgeAt(reach, "last", from), edgeAt(reach, "last", to));
      // Only a beam under this piece of the deck holds it. One across an opening from it, or past its angled edge, doesn't.
      const mid = (from + to) / 2;
      const under = band.lines.filter((l) => l.t >= edgeAt(reach, "first", mid) - EDGE_TOLERANCE_MM && l.t <= edgeAt(reach, "last", mid) + EDGE_TOLERANCE_MM);
      if (edge === "uncrossed") {
        if (crossedSomewhere && band.lines.length === 0) found.push({ reach, from, to, lo, hi, id: "", pastMm: to - from, square: true });
        continue;
      }
      if (edge === "bare") {
        const gap = (t: number) => Math.max(lo - t, t - hi);
        const near = under.length > 0 ? undefined : [...band.lines].sort((a, b) => gap(a.t) - gap(b.t))[0];
        if (near) found.push({ reach, from, to, lo, hi, id: near.support.id, pastMm: Math.max(hi - near.t, near.t - lo), square: true });
        continue;
      }
      const lines = edge === "first" ? under : [...under].reverse();
      const line = lines[0];
      if (!line) continue;
      const next = lines.find((l) => Math.abs(l.t - line.t) > SAME_LINE_MM);
      const allowed = EDGE_MM + (next ? Math.abs(next.t - line.t) / 2 : 0);
      const { square } = reach[edge];
      const past = (p: number) => (edge === "first" ? -1 : 1) * (edgeAt(reach, edge, p) - line.t);
      const pastMm = Math.max(past(from), past(to));
      if (pastMm > allowed) {
        // The calculated strip stops at the midpoint to the next beam even when that beam is outside this reach.
        const i = band.lines.indexOf(line);
        const outside = band.lines[i + (edge === "first" ? -1 : 1)];
        const shared = outside !== undefined && pastMm > Math.abs(outside.t - line.t) / 2;
        found.push({ reach, from, to, lo, hi, id: line.support.id, beamAt: line.t, pastMm, square, shared });
      }
    }
    // A beam cut a little short of the deck's side still holds its edge, as in `deckSpans`. A step has a side too.
    const runs: Strip[][] = [];
    for (const strip of found) {
      const run = runs.find((r) => {
        const before = r[r.length - 1];
        return before && Math.abs(strip.from - before.to) < 1e-6 && strip.lo <= before.hi && before.lo <= strip.hi;
      });
      if (run) run.push(strip);
      else runs.push([strip]);
    }
    // A vertex elsewhere is not a side. At a step, only the portion past the last beam must end here.
    const atSide = (strip: Strip, end: "from" | "to"): boolean => {
      const p = strip.reach[end];
      if (Math.abs(strip[end] - p) > SAME_LINE_MM) return false;
      const lo = edge === "last" && strip.beamAt !== undefined ? strip.beamAt : edgeAt(strip.reach, "first", p);
      const hi = edge === "first" && strip.beamAt !== undefined ? strip.beamAt : edgeAt(strip.reach, "last", p);
      return !reaches.some((r) => Math.abs(r[end === "from" ? "to" : "from"] - p) < 1e-6 &&
        Math.min(hi, edgeAt(r, "last", p)) - Math.max(lo, edgeAt(r, "first", p)) > 1e-6);
    };
    const held = (run: readonly Strip[]): boolean => {
      const first = run[0], last = run[run.length - 1];
      if (!first || !last || last.to - first.from > EDGE_MM || f.pMax - f.pMin <= EDGE_MM) return false;
      return atSide(first, "from") || atSide(last, "to");
    };
    if (edge === "uncrossed") {
      for (const run of runs) if (!held(run)) out.push({ beamIds: [], pastMm: (run[run.length - 1]?.to ?? 0) - (run[0]?.from ?? 0), square: true, bare: true });
      continue;
    }
    const open = runs.filter((run) => !held(run)).flat();
    for (const square of [true, false]) {
      const strips = open.filter((strip) => strip.square === square);
      if (strips.length > 0) out.push({ beamIds: [...new Set(strips.map((strip) => strip.id))], pastMm: Math.max(...strips.map((strip) => strip.pastMm)), square, bare: edge === "bare", ...(strips.some((strip) => strip.shared) ? { sharedWithOutside: true } : {}) });
    }
  }
  return out;
}

export interface MetalDeckCheck extends DeckSpans {
  readonly deckId: string;
  readonly label: string;
  readonly status: "ok" | "over" | "not_checked";
  /** What is over or missing, then what no check here covers. */
  readonly why: string;
  readonly selfWeightPsf: number | null;
  readonly superimposedDeadPsf: number | null;
  readonly liveLoadPsf: number | null;
  /** Self-weight, superimposed dead and live load together; null when one of them is missing. */
  readonly totalPsf: number | null;
  readonly allowablePsf: number | null;
  readonly maxSpanMm: number | null;
  /** Where the allowable load and span came from, as entered. */
  readonly source: string | null;
}

const psf = (v: number): string => `${Math.round(v * 10) / 10} psf`;

function checkOne(deck: FrameDeck, spans: DeckSpans, units: UnitSystem): MetalDeckCheck {
  const live = deck.useId ? liveLoadRate(deck.useId) : null;
  const liveLoadPsf = live ? to(live.value, "psf") : null;
  const { selfWeightPsf, superimposedDeadPsf, allowablePsf, maxSpanMm, capacitySource: source } = deck;
  const totalPsf = selfWeightPsf === null || superimposedDeadPsf === null || liveLoadPsf === null ? null : selfWeightPsf + superimposedDeadPsf + liveLoadPsf;
  const over = [
    ...(totalPsf !== null && allowablePsf !== null && totalPsf > allowablePsf + 1e-9 ? [`${psf(totalPsf)} is more than the allowable ${psf(allowablePsf)}`] : []),
    ...(spans.spanMm !== null && maxSpanMm !== null && spans.spanMm > maxSpanMm + 1 ? [`it spans ${lengthText(spans.spanMm, units)}, more than ${lengthText(maxSpanMm, units)}`] : []),
  ];
  const missing = [
    ...(selfWeightPsf === null ? ["no self-weight"] : []),
    ...(superimposedDeadPsf === null ? ["no stated superimposed dead load"] : []),
    ...(liveLoadPsf === null ? ["no use with a live load"] : []),
    ...(allowablePsf === null ? ["no allowable load"] : []),
    ...(maxSpanMm === null ? ["no maximum span"] : []),
    ...(source === null ? ["no source for its values"] : []),
    ...(spans.unsupported || spans.spanMm === null ? ["part of it has no two supports square to its span"] : []),
    ...(spans.overhangMm > EDGE_MM ? [`it runs ${lengthText(spans.overhangMm, units)} past a support, which is not checked`] : []),
  ];
  const status = over.length ? "over" : missing.length ? "not_checked" : "ok";
  const said = [...over, ...missing].join("; ");
  return {
    ...spans, deckId: deck.id, label: deck.label, status, why: `${said ? `${deck.label}: ${said}. ` : ""}${DECK_NOT_CHECKED}`,
    selfWeightPsf, superimposedDeadPsf, liveLoadPsf, totalPsf, allowablePsf, maxSpanMm, source,
  };
}

/** Every metal deck in the model against its stated values, or only those named. */
export function metalDeckChecks(model: ModelState, ids?: readonly string[]): MetalDeckCheck[] {
  const frame = frameOf(model);
  const decks = new Map<string, FrameDeck>(frame.decks.map((d) => [d.id, d]));
  const wanted = ids ? new Set(ids) : null;
  const units = unitSystemOf(model);
  return elementsOfKind(model.elements, "slab").flatMap((s) => {
    const deck = s.classId === METAL_DECK_CLASS && (!wanted || wanted.has(s.id)) ? decks.get(s.id) : undefined;
    return deck ? [checkOne(deck, deckSpans(deck, frame.beamsByLevel.get(deck.levelId) ?? []), units)] : [];
  });
}
