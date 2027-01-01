// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, lengthText, planStock, type StockPiece, type BimElement, type UnitSystem } from "@permitzip/bim-kernel";
import { inputDigest } from "../json-parts";
import { canRoll, selectedProduct, type CfsRollFormer } from "./cfs-catalog";
import type { CfsCheck } from "./cfs-check";
import { cfsDeckFasteners } from "./cfs-deck-fasteners";
import { cfsDeckOf, cfsDeckTrial, type CfsDeckRead } from "./cfs-deck-from-model";
import { cfsDeckValues } from "./cfs-deck-settings";
import { cfsDeckTakeoff } from "./cfs-deck-views";
import type { CfsEditions } from "./cfs-edition";
import { cfsFasteners } from "./cfs-fasteners";
import {
  AS_IT_IS, asItStands, candidateId, cfsAxes, cfsFramingSettings, choiceKey, choiceName, lower, combinations, designOfSet, readCfsSearch, resolved, settingsFor,
  type CfsChange, type CfsFramingInput, type CfsFramingKind, type CfsFramingSettings, type CfsKeptSearch, type CfsMade, type CfsSearch, type CfsSearchInput,
} from "./cfs-search";
import { steelOf, steelSupply, type CfsSupply } from "./cfs-supply";
import { cfsWallOf, cfsWallTrial, cfsWallTrialLayout, type CfsWallRead } from "./cfs-wall-from-model";
import { cfsWallValues } from "./cfs-wall-settings";
import { cfsTakeoff, type CfsTakeoffRow } from "./cfs-wall-views";

/**
 * The lightest framing of one wall, floor or roof among the choices an
 * engineer lists. Every combination is laid out by the engine that frames the
 * set, weighed whole, and checked by the engine that checks it, lightest
 * first. Checking stops once everything as light as the first that passes,
 * and a little heavier, is done: what is left is heavier and can't win.
 *
 * Only one set changes at a time. What its reactions do to the walls and
 * beams under it is reported and not checked. Nothing here changes a model.
 */

type Elements = Readonly<Record<string, BimElement>>;
export type CfsStanding = "feasible" | "failed" | "incomplete" | "unsupported";

export interface CfsGoverning { readonly target: string; readonly check: string; readonly clause: string; readonly ratio: number }
export interface CfsAmounts {
  /** All of the steel laid out: secondary members, posts, tracks and straps too. Null where a section's weight isn't known. */
  readonly weightLb: number | null;
  readonly members: number;
  readonly cutLengthMm: number;
  readonly sections: number;
  /** Different pieces to cut, by section and length to the millimetre. */
  readonly cuts: number;
  /** Screws counted for buying, without waste. Null where the framing states none for a joint. */
  readonly screws: number | null;
}
export interface CfsWaste { /** Of the length bought. An estimate: pieces packed longest first, with no saw cut. */ readonly percent: number | null; readonly boughtMm: number | null; readonly why: string | null }
export interface CfsFramingCandidate {
  readonly id: string;
  readonly change: CfsChange;
  readonly label: string;
  readonly standing: CfsStanding;
  /** Why it doesn't pass, or nothing. */
  readonly reasons: readonly string[];
  readonly amounts: CfsAmounts;
  readonly waste: CfsWaste | null;
  readonly governs: CfsGoverning | null;
  readonly sections: readonly { readonly designation: string; readonly fyKsi: number; readonly evidence: "generic" | "unverified product" | "verified product"; readonly machine: "can" | "cannot" | "unverified" | "unknown" | null }[];
  /** What it stands on that this doesn't work out: said by the engineer to hold here. */
  readonly carried: readonly string[];
}
export interface CfsFramingComparison {
  readonly set: string;
  readonly kind: CfsFramingKind;
  readonly host: string;
  /** The set, its loads and geometry, and the search. A preview or a change made from this refuses once any of it differs. */
  readonly basis: string;
  readonly method: "ASD" | "LRFD";
  readonly strengthMethod: "Effective Width Method" | "Direct Strength Method";
  readonly editions: CfsEditions;
  readonly current: CfsFramingCandidate;
  /** Those checked or ruled out: passing first, then by weight. */
  readonly candidates: readonly CfsFramingCandidate[];
  /** change: `recommended` is lighter than the framing now, or the framing now doesn't pass. keep: nothing listed is lighter. none: nothing passes. */
  readonly outcome: "change" | "keep" | "none";
  readonly recommended: string | null;
  readonly why: string;
  /** Others that pass at nearly the same weight, and how each differs. */
  readonly close: readonly { readonly id: string; readonly heavierLb: number; readonly differs: readonly string[] }[];
  /** With nothing passing: what stops them, the most common first. */
  readonly stops: readonly { readonly what: string; readonly count: number }[];
  readonly searched: { readonly possible: number; readonly made: number; readonly same: number; readonly checked: number; readonly heavier: number; readonly unchecked: number; readonly exhaustive: boolean; readonly said: string };
}
type Refused = { readonly refused: string };

// ---------------------------------------------------------- one framing, read

export interface FramingRead {
  readonly complete: boolean;
  readonly findings: readonly { readonly code: string; readonly severity: string; readonly message: string; readonly incomplete?: boolean | undefined }[];
  readonly rows: readonly { readonly target: string; readonly status: "ok" | "over" | "not_checked"; readonly why: string; readonly checks: readonly CfsCheck[] }[];
  readonly unresolved: readonly string[];
  readonly members: readonly { readonly key: string; readonly role: string; readonly designation: string; readonly lengthMm: number }[];
  readonly takeoff: readonly CfsTakeoffRow[];
  readonly screws: number | null;
  readonly reactions: readonly { readonly at: string; readonly lb: number; readonly upliftLb: number }[];
  readonly items: readonly { readonly label: string; readonly status: string; readonly why: string }[];
  readonly editions: CfsEditions;
  readonly digest: string;
  readonly choice: "none" | "current" | "stale";
  readonly saved: boolean;
}
function ofWall(r: CfsWallRead): FramingRead {
  const d = r.settings.design;
  const counted = r.settings.fasteners ? cfsFasteners(r).rows : [];
  return {
    ...r, rows: r.design, takeoff: cfsTakeoff(r), saved: false, screws: counted.length ? counted.reduce((n, x) => n + x.net, 0) : null,
    reactions: d ? [{ at: "each common stud", lb: d.studAxialLb, upliftLb: r.settings.systems?.uplift?.studLb ?? 0 }] : [],
  };
}
function ofDeck(r: CfsDeckRead): FramingRead {
  const counted = r.settings.fasteners ? cfsDeckFasteners(r) : [];
  return {
    ...r, takeoff: cfsDeckTakeoff(r), screws: counted.length && counted.every((x) => x.net !== null) ? counted.reduce((n, x) => n + (x.net ?? 0), 0) : null,
    reactions: r.supportLoads.map((x) => ({ at: x.id, lb: x.mostLb, upliftLb: x.upliftLb })),
  };
}
export function readNow(elements: Elements, el: BimElement, units?: UnitSystem): FramingRead | null {
  const wall = cfsWallOf(elements, el, units);
  if (wall) return ofWall(wall);
  const deck = cfsDeckOf(elements, el, units);
  return deck && ofDeck(deck);
}
export function tried(elements: Elements, el: BimElement, input: CfsFramingInput, units: UnitSystem | undefined, scope?: "layout"): FramingRead | Refused {
  if (input.kind === "wall") { const r = (scope ? cfsWallTrialLayout : cfsWallTrial)(elements, el, input.wall, units); return "refused" in r ? r : ofWall(r); }
  const r = cfsDeckTrial(elements, el, input.deck, units, scope);
  return "refused" in r ? r : ofDeck(r);
}

function amountsOf(r: FramingRead): CfsAmounts {
  const cuts = new Set(r.members.map((m) => `${m.designation}|${Math.round(m.lengthMm)}`));
  return {
    weightLb: r.takeoff.length && r.takeoff.every((t) => t.weightLb !== null) ? r.takeoff.reduce((n, t) => n + (t.weightLb ?? 0), 0) : null,
    members: r.takeoff.reduce((n, t) => n + t.pieces, 0), cutLengthMm: r.takeoff.reduce((n, t) => n + t.lengthMm, 0), sections: r.takeoff.length, cuts: cuts.size, screws: r.screws,
  };
}

/** Pieces packed longest first into one stock length for each section, whichever length wastes least. */
export function stockWaste(members: readonly { readonly role: string; readonly designation: string; readonly lengthMm: number }[], stockMm: readonly number[], units?: UnitSystem): CfsWaste {
  const by = new Map<string, StockPiece[]>();
  for (const m of members) {
    if (m.role === "strap") continue;
    if (!Number.isFinite(m.lengthMm) || m.lengthMm <= 0) return { percent: null, boughtMm: null, why: `${m.designation} needs a positive piece length` };
    const pieces = by.get(m.designation) ?? [];
    pieces.push({ key: String(pieces.length), lengthMm: m.lengthMm, count: 1 });
    by.set(m.designation, pieces);
  }
  let bought = 0;
  let offcut = 0;
  for (const [designation, pieces] of by) {
    // Compare one purchasable length per profile. The same stock planner
    // handles length rounding, uncuttable pieces and offcuts for every trade.
    let best: ReturnType<typeof planStock> | undefined;
    for (const length of new Set(stockMm)) {
      const plan = planStock({ pieces, stockMm: [length], kerfMm: 0, firstFitOnly: true });
      if (!plan.tooLong.length && (!best || plan.boughtMm < best.boughtMm)) best = plan;
    }
    if (!best) {
      const longest = pieces.reduce((n, p) => Math.max(n, p.lengthMm), 0);
      return { percent: null, boughtMm: null, why: `${designation} has a piece ${lengthText(longest, units)} long, longer than any stock length given` };
    }
    bought += best.boughtMm;
    offcut += best.offcutMm;
  }
  return { percent: bought ? (100 * offcut) / bought : 0, boughtMm: bought, why: null };
}

/** A limit of a product's document that is met, such as a least thickness, governs nothing: only its strengths do. */
const isMetLimit = (c: { readonly clause: string; readonly status: string; readonly key: string }) => c.clause === "-" && c.status === "ok" && c.key !== "together" && c.key !== "substrate_check";
/** A member that buckles outright has no ratio of its own. */
const MOST_RATIO = 999;
const governing = (r: FramingRead): CfsGoverning | null =>
  r.rows.flatMap((row) => row.checks.flatMap((c) => (c.ratio === null || isMetLimit(c) ? [] : [{ target: row.target, check: c.label, clause: c.clause, ratio: Math.min(MOST_RATIO, c.ratio) }]))).sort((a, b) => b.ratio - a.ratio || (a.target < b.target ? -1 : 1))[0] ?? null;
/** A governing ratio in words. */
export const ratioText = (ratio: number): string => (ratio >= MOST_RATIO ? "buckles" : ratio.toFixed(2));

const machineOf = (s: CfsFramingSettings, q: CfsSearch): CfsRollFormer | null => q.require?.rollFormer ?? (s.kind === "wall" ? s.wall.rollFormer : s.deck.rollFormer);

/** Which sections it is made of, and what is known of them, their supply included. What rules one out comes back in `no`, and what nobody knows in `open`. */
function sectionsOf(r: FramingRead, settings: CfsFramingInput | CfsFramingSettings, machine: CfsRollFormer | null, verified: boolean, confirmed: readonly CfsSupply[]) {
  const stated = settings.kind === "wall" ? settings.wall : settings.deck;
  const products = (stated.products ?? []) as Parameters<typeof selectedProduct>[0];
  const design = stated.design ?? { fyKsi: 0, fuKsi: 0 };
  const steel = (designation: string) => steelOf(designation, design, products);
  const [no, open]: [string[], string[]] = [[], []];
  const list = [...new Set(r.members.filter((m) => m.role !== "strap").map((m) => m.designation))].sort().map((designation) => {
    const p = selectedProduct(products, designation);
    const evidence = !p ? "generic" as const : p.status === "verified" ? "verified product" as const : "unverified product" as const;
    if (verified && evidence !== "verified product") no.push(`${designation} is ${p ? "a product nobody checked against its maker's document" : "a generic section, with no product selected"}, and verified products are required`);
    const rolling = machine ? canRoll(designation, steel(designation).fyKsi, machine, products) : null;
    if (rolling?.answer === "cannot") no.push(`${machine?.machine} can't make ${designation}: ${rolling.reasons.join(", ")}`);
    else if (rolling && rolling.answer !== "can") open.push(`Whether ${machine?.machine} makes ${designation} is ${rolling.answer}: ${rolling.reasons.join(", ") || "its record is not verified"}`);
    return { designation, fyKsi: steel(designation).fyKsi, evidence, machine: rolling?.answer ?? null };
  });
  // Bridging and straps are counted for a strength somebody stated, never for their steel's.
  const structural = [...new Set(r.members.filter((m) => m.role !== "strap" && m.role !== "bridging").map((m) => m.designation))].sort();
  const supply = steelSupply(structural.map(steel), products, confirmed);
  return { list, no, open: [...open, ...supply.open], carried: supply.carried };
}

/** A spacing as the trade says it: 16", not 1'-4". */
const spacingText = (mm: number, units?: UnitSystem) => (units === "metric" ? lengthText(mm, units) : fineLengthText(mm, units));
/** A choice as it is read: "Spacing 24 in". */
const reads = (key: string, v: CfsChange[string], units?: UnitSystem) => (key === "spacingMm" ? `at ${spacingText(Number(v), units)}` : key === "directionDeg" ? `running ${v} deg` : key === "continuous" ? (v ? "continuous" : "cut at each support") : /^(stud|joist|rafter)$/.test(key) ? choiceKey(v) : `${choiceName(key).toLowerCase()} ${choiceKey(v).replace(/_/g, " ")}`);
export const labelOf = (change: CfsChange, units?: UnitSystem) => Object.entries(change).map(([k, v]) => reads(k, v, units)).join(", ");

export function judge(r: FramingRead, made: Pick<CfsMade, "unproven" | "carried"> & { readonly input: CfsFramingInput | CfsFramingSettings }, change: CfsChange, q: CfsSearch, s: CfsFramingSettings, units: UnitSystem | undefined, checked: boolean, asItIs = false): CfsFramingCandidate {
  const used = sectionsOf(r, made.input, machineOf(s, q), !!q.require?.verifiedProducts, q.carries?.steel ?? []);
  const base = { id: asItIs ? "current" : candidateId(change), change, label: labelOf(change, units), amounts: amountsOf(r), waste: q.stockLengthsMm ? stockWaste(r.members, q.stockLengthsMm, units) : null, governs: governing(r), sections: used.list, carried: [...used.carried, ...made.carried] };
  const as = (standing: CfsStanding, reasons: readonly string[]): CfsFramingCandidate => ({ ...base, standing, reasons: [...new Set(reasons)] });
  if (!r.complete) return as("unsupported", r.findings.filter((f) => f.severity === "error" || f.incomplete).map((f) => f.message).slice(0, 4));
  const over = checked ? r.rows.filter((x) => x.status === "over").map((x) => `${x.target}: ${x.why.replace(/ at Infinity\b/g, " past where it buckles")}`) : [];
  if (over.length || used.no.length) return as("failed", [...used.no, ...over]);
  if (!checked) return as("incomplete", ["Not checked"]);
  const beyond = r.rows.flatMap((x) => x.checks.filter((c) => c.status === "unsupported").map((c) => `${x.target}: ${c.label}: ${c.how}`));
  if (beyond.length) return as("unsupported", beyond);
  // A name the framing no longer has carries a load or an override that now goes nowhere.
  const lost = r.findings.filter((f) => f.code === "orphan-member" || f.code === "orphan-override").map((f) => f.message);
  // Braces the checks count and nobody draws.
  const undrawn = r.findings.filter((f) => f.code === "bracing-not-drawn").map((f) => f.message);
  const open = [...r.unresolved, ...used.open, ...lost, ...undrawn, ...made.unproven];
  // Nothing passes that wasn't checked against anything.
  if (!r.rows.length || !base.governs) open.push("No strength was checked");
  if (base.amounts.weightLb === null) open.push("The weight of a section isn't known");
  return as(open.length ? "incomplete" : "feasible", open);
}

/** One wall framing somebody listed by hand, made and judged as the search makes and judges its own. */
export function judgeWallOption(elements: Elements, el: BimElement, s: CfsFramingSettings & { readonly kind: "wall" }, made: CfsMade, change: CfsChange, require: CfsSearch["require"], units?: UnitSystem): { readonly candidate: CfsFramingCandidate; readonly framed: boolean } | Refused {
  const r = tried(elements, el, made.input, units);
  if ("refused" in r) return r;
  return { candidate: judge(r, made, change, { closePercent: 0, ...(require ? { require } : {}) }, s, units, true), framed: r.complete };
}

// ----------------------------------------------------------------- the search

export const byWeight = (a: CfsFramingCandidate, b: CfsFramingCandidate): number => {
  const [x, y] = [a.amounts.weightLb ?? Infinity, b.amounts.weightLb ?? Infinity];
  // Lighter, then fewer section sizes, fewer pieces, the lower ratio, and last the label, so that two runs never differ.
  return (Math.abs(x - y) > 0.01 ? x - y : 0) || a.amounts.sections - b.amounts.sections || a.amounts.members - b.amounts.members || (a.governs?.ratio ?? 9) - (b.governs?.ratio ?? 9) || (a.label < b.label ? -1 : a.label > b.label ? 1 : a.id < b.id ? -1 : 1);
};
const RANK: Readonly<Record<CfsStanding, number>> = { feasible: 0, incomplete: 1, failed: 2, unsupported: 3 };
export const pounds = (v: number) => `${v.toFixed(v < 100 ? 1 : 0)} lb`;

export interface Ready { readonly settings: CfsFramingSettings; readonly search: CfsSearch; readonly now: FramingRead; readonly host: string; readonly basis: string }
export function ready(elements: Elements, el: BimElement, input: CfsSearchInput | Readonly<Record<string, unknown>>, units?: UnitSystem): Ready | Refused {
  const own = cfsFramingSettings(el);
  if (!own) return { refused: `${el.id} is not steel wall, floor or roof framing.` };
  const { settings, problems } = own;
  if (problems.length) return { refused: `${el.id} can't be read: ${problems.join("; ")}.` };
  const search = readCfsSearch(settings.kind, input);
  if ("refused" in search) return search;
  if (settings.kind !== "wall" && settings.deck.trusses) return { refused: "This framing is a supplier's trusses. Their sizes are the supplier's to choose." };
  if ((settings.kind === "wall" ? settings.wall : settings.deck).drawingOnly) return { refused: "This copy shares the drawing only. Its loads and checks stay with the owner, so nothing can be compared." };
  const host = settings.kind === "wall" ? settings.wall.wallId : settings.deck.hostId;
  if (!host || !(settings.kind === "wall" ? settings.wall.layout : settings.deck.floor ?? settings.deck.roof)) return { refused: "The framing states no layout to change." };
  if (!designOfSet(settings)) return { refused: "The framing states no loads, so nothing can be shown to pass." };
  const now = readNow(elements, el, units);
  if (!now) return { refused: `${el.id} can't be read.` };
  // The digest speaks for the loads, geometry, products and editions. What it leaves out of a comparison goes beside it.
  const beside = settings.kind === "wall" ? settings.wall.rollFormer : [settings.deck.rollFormer, settings.deck.fasteners];
  return { settings, search, now, host, basis: inputDigest([now.digest, now.findings.filter((f) => f.incomplete).map((f) => f.code), beside, search]) };
}

const results = new WeakMap<BimElement, { readonly model: Elements; readonly basis: string; readonly units: UnitSystem | undefined; readonly result: CfsFramingComparison }>();

/** Compare the framing a search's choices make. Changes nothing. */
export function compareCfsFraming(elements: Elements, el: BimElement, input: CfsSearchInput | Readonly<Record<string, unknown>>, units?: UnitSystem): CfsFramingComparison | Refused {
  const got = ready(elements, el, input, units);
  if ("refused" in got) return got;
  const had = results.get(el);
  if (had && had.model === elements && had.basis === got.basis && had.units === units) return had.result;
  const result = search(elements, el, got, units);
  if (!("refused" in result)) results.set(el, { model: elements, basis: got.basis, units, result });
  return result;
}

export interface LaidChoices {
  readonly keys: readonly string[];
  readonly possible: number; readonly made: number; readonly same: number;
  /** Ruled out by the layout or by what sections are asked for. */
  readonly out: readonly CfsFramingCandidate[];
  /** Laid out, weighed and not checked, lightest first. */
  readonly waiting: readonly { readonly c: CfsFramingCandidate; readonly made: CfsMade }[];
}
/** Every combination a search makes, laid out and weighed. */
export function layChoices(elements: Elements, el: BimElement, { settings: s, search: q }: Pick<Ready, "settings" | "search">, most: number, units?: UnitSystem): LaidChoices | Refused {
  const listed = cfsAxes(s, q);
  if ("refused" in listed) return listed;
  const { axes } = listed;
  const out: CfsFramingCandidate[] = [];
  const waiting: { readonly c: CfsFramingCandidate; readonly made: CfsMade }[] = [];
  const seen = new Set<string>();
  let made = 0;
  let same = 0;
  for (const raw of combinations(axes, most)) {
    made += 1;
    const change = resolved(s, raw);
    const next = settingsFor(s, q, change);
    const none = { id: candidateId(change), change, label: labelOf(change, units), amounts: { weightLb: null, members: 0, cutLengthMm: 0, sections: 0, cuts: 0, screws: null }, waste: null, governs: null, sections: [], carried: [] };
    if ("refused" in next) { out.push({ ...none, standing: "unsupported", reasons: [next.refused] }); continue; }
    const key = JSON.stringify(next.input);
    if (seen.has(key)) { same += 1; continue; }
    seen.add(key);
    const laid = tried(elements, el, next.input, units, "layout");
    if ("refused" in laid) { out.push({ ...none, standing: "unsupported", reasons: [laid.refused] }); continue; }
    const c = judge(laid, next, change, q, s, units, false);
    if (c.standing === "incomplete") waiting.push({ c, made: next }); else out.push(c);
  }
  waiting.sort((a, b) => byWeight(a.c, b.c));
  return { keys: [...new Set(axes.map(([k]) => k))], possible: axes.reduce((n, [, v]) => n * v.length, 1), made, same, out, waiting };
}

function search(elements: Elements, el: BimElement, got: Ready, units?: UnitSystem): CfsFramingComparison | Refused {
  const { settings: s, search: q, now, host, basis } = got;
  const limits = q.most ?? { combinations: 500, checked: 60 };
  const laid = layChoices(elements, el, got, limits.combinations, units);
  if ("refused" in laid) return laid;
  const { keys, possible, made, same, waiting } = laid;
  const done: CfsFramingCandidate[] = [...laid.out];
  // Lightest first, whole weight. Once one passes, only those as light or a little heavier are worth the work.
  let checked = 0;
  let lightest: number | null = null;
  let left = waiting.length;
  for (const { c, made: m } of waiting) {
    if (lightest !== null && (c.amounts.weightLb ?? Infinity) > lightest * (1 + q.closePercent / 100) + 0.01) break;
    if (checked >= limits.checked) break;
    const r = tried(elements, el, m.input, units);
    checked += 1;
    left -= 1;
    if ("refused" in r) { done.push({ ...c, standing: "unsupported", reasons: [r.refused] }); continue; }
    const full = judge(r, m, c.change, q, s, units, true);
    done.push(full);
    if (full.standing === "feasible") lightest ??= full.amounts.weightLb;
  }
  const stoppedShort = checked >= limits.checked && left > 0 && (lightest === null || (waiting[waiting.length - left]?.c.amounts.weightLb ?? Infinity) <= lightest * (1 + q.closePercent / 100) + 0.01);
  const candidates = done.sort((a, b) => RANK[a.standing] - RANK[b.standing] || byWeight(a, b));
  const current = judge(now, { unproven: [], carried: [], input: s }, asItStands(s, keys), q, s, units, true, true);
  const best = candidates.find((c) => c.standing === "feasible") ?? null;
  const [w, at] = [best?.amounts.weightLb ?? null, current.amounts.weightLb];
  const outcome = !best || w === null ? "none" as const : current.standing === "feasible" && at !== null && at <= w + 0.01 ? "keep" as const : "change" as const;
  const exhaustive = made === possible && !stoppedShort;
  const stops = new Map<string, number>();
  if (!best) for (const c of candidates) for (const what of new Set(c.standing === "failed" && c.governs && c.governs.ratio > 1 ? [`${c.governs.target}: ${c.governs.check.toLowerCase()}`] : c.reasons.slice(0, 1))) stops.set(what, (stops.get(what) ?? 0) + 1);
  const lighter = w !== null && at !== null ? at - w : null;
  const conclusion = outcome === "none"
    ? `Nothing listed passes.${current.standing === "feasible" ? " The framing as it is does." : ""} ${candidates.filter((c) => c.standing === "failed").length} fail, ${candidates.filter((c) => c.standing === "incomplete").length} are incomplete and ${candidates.filter((c) => c.standing === "unsupported").length} can't be framed or checked here.`
    : outcome === "keep" ? `The framing as it is passes, and nothing listed that passes is lighter: ${pounds(at ?? 0)}, against ${pounds(w ?? 0)}.`
      : `The lightest that passes: ${pounds(w ?? 0)}${lighter === null ? "" : lighter >= 0 ? `, ${pounds(lighter)} less than now` : `, ${pounds(-lighter)} more than now, which ${current.standing === "incomplete" ? "isn't settled" : "doesn't pass"}`}.`;
  const why = exhaustive ? conclusion : `Partial search. ${best && w !== null ? `Lightest passing choice checked: ${pounds(w)}. ${outcome === "keep" ? "The current framing passes and is as light or lighter." : "Compare with the current framing before applying."}` : "No checked choice passes."} Other listed choices remain unchecked.`;
  const close = best ? candidates.filter((c) => c !== best && c.standing === "feasible" && (c.amounts.weightLb ?? Infinity) <= (w ?? 0) * (1 + q.closePercent / 100) + 0.01).map((c) => ({ id: c.id, heavierLb: (c.amounts.weightLb ?? 0) - (w ?? 0), differs: differences(best, c, units) })) : [];
  const d = designOfSet(s);
  return {
    set: el.id, kind: s.kind, host, basis, method: d?.method ?? "ASD", strengthMethod: d?.directStrength ? "Direct Strength Method" : "Effective Width Method", editions: now.editions, current, candidates, outcome, recommended: outcome === "change" ? best?.id ?? null : null, why, close,
    stops: [...stops].map(([what, count]) => ({ what, count })).sort((a, b) => b.count - a.count || (a.what < b.what ? -1 : 1)).slice(0, 6),
    searched: {
      possible, made, same, checked, heavier: stoppedShort ? 0 : left, unchecked: stoppedShort ? left : 0, exhaustive,
      said: `${possible} combinations of the choices listed. ${made < possible ? `Only the first ${made} were made (most.combinations). ` : ""}${same ? `${same} came out the same as another. ` : ""}${checked} checked in full, lightest first.${stoppedShort ? ` ${left} more were not checked (most.checked), so a lighter one may be among them.` : left ? ` ${left} left are heavier and were not checked.` : ""} ${exhaustive ? "Nothing lighter among these choices was passed over. Sections, spacings and layouts that weren't listed were not looked at." : "This is not the whole of the choices listed."}`,
    },
  };
}

/** How one that passes differs from the lightest, in words. */
function differences(best: CfsFramingCandidate, c: CfsFramingCandidate, units?: UnitSystem): string[] {
  const out = Object.keys({ ...best.change, ...c.change }).filter((k) => choiceKey(best.change[k] ?? "-") !== choiceKey(c.change[k] ?? "-")).map((k) => (c.change[k] === undefined ? `${lower(choiceName(k))} as stated` : reads(k, c.change[k], units)));
  const [m, z, g] = [c.amounts.members - best.amounts.members, c.amounts.sections - best.amounts.sections, (c.governs?.ratio ?? 0) - (best.governs?.ratio ?? 0)];
  if (m) out.push(`${Math.abs(m)} ${m > 0 ? "more" : "fewer"} pieces`);
  if (z) out.push(`${Math.abs(z)} ${z > 0 ? "more" : "fewer"} section sizes`);
  if (Math.abs(g) >= 0.005) out.push(`worst ratio ${ratioText(c.governs?.ratio ?? 0)}, against ${ratioText(best.governs?.ratio ?? 0)}`);
  return out;
}

// ---------------------------------------------------------- preview and change

export interface CfsFramingPreview {
  readonly set: string;
  readonly id: string;
  readonly basis: string;
  readonly before: CfsFramingCandidate;
  readonly after: CfsFramingCandidate;
  readonly settings: readonly { readonly what: string; readonly from: string; readonly to: string }[];
  readonly members: {
    readonly added: readonly { readonly key: string; readonly role: string; readonly designation: string; readonly lengthMm: number }[];
    readonly removed: readonly { readonly key: string; readonly role: string; readonly designation: string; readonly lengthMm: number }[];
    readonly changed: readonly { readonly key: string; readonly role: string; readonly from: string; readonly to: string }[];
    readonly same: number;
  };
  /** After less before. */
  readonly weightLb: number | null;
  /** Down and up at each support, or on each stud, before and after. */
  readonly reactions: readonly { readonly at: string; readonly beforeLb: number; readonly afterLb: number; readonly upliftBeforeLb: number; readonly upliftAfterLb: number }[];
  readonly outstanding: readonly string[];
}
export interface CfsPicked { readonly got: Ready; readonly change: CfsChange; readonly made: CfsMade; readonly after: FramingRead; readonly judged: CfsFramingCandidate }

/** One combination by its id, worked out again. Its choices are taken from the search, never from what a caller sends. */
function pick(elements: Elements, el: BimElement, input: CfsSearchInput | Readonly<Record<string, unknown>>, id: string, basis: string | undefined, units?: UnitSystem): CfsPicked | Refused {
  const got = ready(elements, el, input, units);
  if ("refused" in got) return got;
  if (basis !== undefined && basis !== got.basis) return { refused: "The framing, its loads or geometry, or the search has changed since this was compared. Compare again." };
  const listed = cfsAxes(got.settings, got.search);
  if ("refused" in listed) return listed;
  for (const raw of combinations(listed.axes, got.search.most?.combinations ?? 500)) {
    const change = resolved(got.settings, raw);
    if (candidateId(change) !== id) continue;
    const made = settingsFor(got.settings, got.search, change);
    if ("refused" in made) return made;
    const after = tried(elements, el, made.input, units);
    if ("refused" in after) return after;
    return { got, change, made, after, judged: judge(after, made, change, got.search, got.settings, units, true) };
  }
  return { refused: `The search has no combination ${id}. Take an id from the comparison.` };
}

/** What another choice changes: the settings it states, and the members they make. */
export function framingChanges(s: CfsFramingSettings, now: FramingRead, after: FramingRead, change: CfsChange, units?: UnitSystem): Pick<CfsFramingPreview, "members"> & { readonly settings: { what: string; from: string; to: string }[] } {
  const first = asItStands(s, Object.keys(change));
  const [old, next] = [new Map(now.members.map((m) => [m.key, m])), new Map(after.members.map((m) => [m.key, m]))];
  const size = (m: { readonly designation: string; readonly lengthMm: number }) => `${m.designation}, ${lengthText(m.lengthMm, units)}`;
  const own = (m: FramingRead["members"][number]) => ({ key: m.key, role: m.role, designation: m.designation, lengthMm: m.lengthMm });
  const changed = [...next.values()].flatMap((m) => { const o = old.get(m.key); return o && (o.designation !== m.designation || Math.abs(o.lengthMm - m.lengthMm) > 0.5) ? [{ key: m.key, role: m.role, from: size(o), to: size(m) }] : []; });
  const added = [...next.values()].filter((m) => !old.has(m.key)).map(own);
  return {
    settings: Object.entries(change).flatMap(([k, v]) => { const was = first[k]; const [a, b] = [was === undefined ? "not stated" : reads(k, was, units), reads(k, v, units)]; return a === b ? [] : [{ what: choiceName(k), from: a, to: b }]; }),
    members: { added, removed: [...old.values()].filter((m) => !next.has(m.key)).map(own), changed, same: next.size - changed.length - added.length },
  };
}

export function previewCfsFraming(elements: Elements, el: BimElement, input: CfsSearchInput | Readonly<Record<string, unknown>>, id: string, units?: UnitSystem, basis?: string): CfsFramingPreview | Refused {
  const p = pick(elements, el, input, id, basis, units);
  if ("refused" in p) return p;
  const { got: { settings: s, search: q, now, basis: is }, change, after, judged } = p;
  const first = asItStands(s, Object.keys(change));
  const before = judge(now, { unproven: [], carried: [], input: s }, first, q, s, units, true, true);
  const { members, settings } = framingChanges(s, now, after, change, units);
  const load = (r: FramingRead) => r.reactions.find((x) => x.at === "each common stud")?.lb;
  if (s.kind === "wall" && load(now) !== load(after)) settings.push({ what: "Stated load on each stud", from: `${load(now) ?? 0} lb`, to: `${load(after) ?? 0} lb` });
  const reactions = [...new Set([...now.reactions, ...after.reactions].map((r) => r.at))].map((at) => {
    const [a, b] = [now.reactions.find((r) => r.at === at), after.reactions.find((r) => r.at === at)];
    return { at, beforeLb: a?.lb ?? 0, afterLb: b?.lb ?? 0, upliftBeforeLb: a?.upliftLb ?? 0, upliftAfterLb: b?.upliftLb ?? 0 };
  });
  const more = s.kind === "wall" ? [] : reactions.filter((r) => r.afterLb > r.beforeLb * 1.01 + 1 || r.upliftAfterLb > r.upliftBeforeLb * 1.01 + 1);
  const outstanding = [
    ...judged.reasons, ...judged.carried,
    ...after.items.filter((i) => i.status === "stated").map((i) => `${i.label}, settled elsewhere: ${i.why}`),
    ...(more.length ? [`More load at one place than now on ${more.map((r) => r.at).slice(0, 6).join(", ")}. What carries it is checked on its own, for the loads stated there, and not here`] : []),
    ...after.findings.filter((f) => f.code === "short-column" || f.code === "product-unverified" || f.code === "generic-section").map((f) => f.message),
    ...(now.choice === "none" ? [] : ["The sizes were accepted as they are. Changing them puts that acceptance out of date"]),
    ...(now.saved ? ["The framing is saved as parts. They stay as they are until it is saved again"] : []),
  ];
  return {
    set: el.id, id, basis: is, before, after: judged, settings,
    members,
    weightLb: judged.amounts.weightLb === null || before.amounts.weightLb === null ? null : judged.amounts.weightLb - before.amounts.weightLb, reactions, outstanding: [...new Set(outstanding)],
  };
}

// A remembered choice must not shadow a user name or push a full search over its limit.
function firstName(choices: readonly { readonly name: string }[]): string {
  const labels = new Set(choices.map((x) => x.name));
  const first = "as first drawn";
  let name = first;
  for (let i = 2; labels.has(name); i++) name = first + " " + i;
  return name;
}
/**
 * The values that put one combination on the set, and what to keep beside
 * them so that a schedule can compare the choices again. Refused unless it
 * passes, and unless the framing is still what was compared. An acceptance
 * stays with the set and goes out of date by itself.
 */
export function cfsFramingChange(elements: Elements, el: BimElement, input: CfsSearchInput | Readonly<Record<string, unknown>>, id: string, basis: string, units?: UnitSystem): { readonly values: Record<string, string | null>; readonly keep: CfsKeptSearch; readonly carried: readonly string[] } | Refused {
  if (!basis) return { refused: "Give the basis from the framing comparison before applying a choice." };
  const p = pick(elements, el, input, id, basis, units);
  if ("refused" in p) return p;
  return changeValues(p, input);
}
/** The same for a combination already worked out and judged. */
export function changeValues(p: CfsPicked, input: CfsSearchInput | Readonly<Record<string, unknown>>): { readonly values: Record<string, string | null>; readonly keep: CfsKeptSearch; readonly carried: readonly string[] } | Refused {
  if (p.judged.standing !== "feasible") return { refused: `${p.judged.label} doesn't pass (${p.judged.standing}): ${p.judged.reasons.slice(0, 3).join(" | ")}. Only framing that passes is put on from a comparison.` };
  const encoded = p.made.input.kind === "wall" ? cfsWallValues(p.made.input.wall) : cfsDeckValues(p.made.input.deck);
  if ("refused" in encoded) return encoded;
  // The steel and bridging it had are no longer stated anywhere once they change, so the search lists them by name.
  const { settings: s, search: q } = p.got;
  const first: Record<string, CfsChange[string]> = { ...asItStands(s, Object.keys(p.change)) };
  const d = designOfSet(s);
  const l = s.kind === "wall" ? s.wall.layout : s.deck.floor ?? s.deck.roof;
  const wall = s.kind === "wall" ? s.wall.design : null;
  const search: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  const prior: Pick<CfsKeptSearch, "priorSteel" | "priorBridging"> = {};
  if (q.steels && first.steel === AS_IT_IS && d) {
    const previous = { name: firstName(q.steels), fyKsi: d.fyKsi, fuKsi: d.fuKsi, ...(wall ? { trackFuKsi: wall.trackFuKsi, ...(wall.trackFyKsi ? { trackFyKsi: wall.trackFyKsi } : {}) } : {}), source: d.materialSource };
    first.steel = previous.name;
    if (q.steels.length === 6 || previous.name !== "as first drawn") prior.priorSteel = previous;
    else search.steels = [...q.steels, previous];
  }
  if (q.bridgings && first.bridging === AS_IT_IS && d && l) {
    const previous = { name: firstName(q.bridgings), bridging: l.bridging ?? null, bracing: d.bracing ?? null, ...("blockingAtSupports" in l ? { blockingAtSupports: l.blockingAtSupports } : {}), ...("blockingRowsMm" in l ? { blockingRowsMm: l.blockingRowsMm } : {}) };
    first.bridging = previous.name;
    if (q.bridgings.length === 8 || previous.name !== "as first drawn") prior.priorBridging = previous;
    else search.bridgings = [...q.bridgings, previous];
  }
  return { values: encoded.values, keep: { search, first, ...prior }, carried: p.judged.carried };
}

/** The combination a set had before one was put on, judged as the others are. */
export function firstCfsFraming(elements: Elements, el: BimElement, k: CfsKeptSearch, units?: UnitSystem): CfsFramingCandidate | null {
  if (!k.first) return null;
  const got = ready(elements, el, k.search, units);
  if ("refused" in got) return null;
  const choices = { ...got.search, ...(k.priorSteel ? { steels: [k.priorSteel] } : {}), ...(k.priorBridging ? { bridgings: [k.priorBridging] } : {}) };
  const made = settingsFor(got.settings, choices, k.first);
  if ("refused" in made) return null;
  const r = tried(elements, el, made.input, units);
  return "refused" in r ? null : judge(r, made, k.first, got.search, got.settings, units, true);
}
