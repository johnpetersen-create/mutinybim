// SPDX-License-Identifier: Apache-2.0
import { lengthText, type UnitSystem } from "@permitzip/bim-kernel";
import type { CodeRecordRead } from "../code-record";
import type { FramingOpeningInput } from "../wood-framing/wall-framing-members";
import { checkMasonryLintelAllowable, checkMasonryShearWallAllowable, checkMasonryWallAllowable, inAllowableEdition } from "./masonry-allowable";
import { boltShares, checkMasonryAnchor, masonryAnchorSchema } from "./masonry-anchors";
import { editionOf, MASONRY_EDITIONS } from "./masonry-edition";
import { checkLoadFromAbove, checkMasonryDowelsBelow, checkMasonrySeismicUse, checkMasonryStripFooting, checkMasonryTopConnection, masonryStripBasis } from "./masonry-interfaces";
import { checkMasonryFootingDowels, footingDepthMm, masonryFootingDowelSchema, rodGap, toEdge, type MasonryFootingRead, type Rod } from "./masonry-foundation";
import { checkMasonryJunction, checkStackBond, masonryJunctionSchema } from "./masonry-junction";
import { checkMasonryPlainWall } from "./masonry-unreinforced";
import { checkMasonryDowels, checkMasonryLintel, checkMasonryShearWall, checkMasonryWall, checkPrecastLintel, masonryDevelopmentIn, upTo, type MasonryResult } from "./masonry-strength";
import { cellSize, masonrySection, rebarOf, type MasonryUnit } from "./masonry-units";
import { BAR_END_COVER_IN, STIRRUP_TOP_IN, stirrupPlaces, type MasonryEnd, type MasonryWallResult } from "./masonry-wall-layout";
import { masonryNotApplicable, movementJointsLaid, type MasonryCheckedPart } from "./masonry-applicability";
import { baseUnder, heightsOver, LEAST_CUT_HIGH_IN, stepsIn, topAt } from "./masonry-profile";
import { horizontalSteelOf } from "./masonry-stack-bond";
import type { MasonrySeparateItem, MasonryWallSettings } from "./masonry-wall-settings";

/**
 * What of a masonry wall is checked, and what isn't. The wall, the strips
 * beside its openings, each stated segment, each lintel and the dowels get a
 * row, and so do the bolts, the dowels in their footing and the walls that
 * work with this one, once what they carry is stated. What this can't work out
 * is a named item, open until the engineer says where it is worked out. An item
 * this does work out closes when it passes. Nothing left out reads as passed.
 *
 * Horizontal bars count in shear only as they are laid: a bond beam counts for
 * a segment when it runs its whole length, and the spacing is the greatest
 * height with no bar, from the base to the top of the wall.
 */

const IN = 25.4;
const COURSE = 8;

export interface MasonryDesignRow {
  readonly target: string;
  readonly result: MasonryResult | null;
  readonly status: "ok" | "over" | "not_checked";
  readonly why: string;
}
/** Something the wall's own checks leave: worked out here, worked out where the engineer says, or open. */
export interface MasonryOpenItem { readonly item: MasonrySeparateItem; readonly label: string; readonly status: "worked" | "stated" | "open"; readonly why: string }
export interface MasonryDesignRead {
  readonly rows: readonly MasonryDesignRow[];
  readonly items: readonly MasonryOpenItem[];
  /** Whether the strength work is finished. Apart from whether the wall could be laid. */
  readonly engineering: "none" | "open" | "over" | "complete";
}

const ITEMS: Readonly<Record<MasonrySeparateItem, readonly [label: string, open: string]>> = {
  base: ["What is under the wall, and how the dowels hold in it", "the support's own strength, its bars and the dowels' embedment are not worked out"],
  top: ["The connection at the wall's top, across it and against uplift", "the wall is checked as held at its top, and nothing here holds it"],
  anchors: ["Anchor bolts in the masonry", "their strength in tension and shear is not worked out"],
  movement_joints: ["Movement joints", "where they go, or that none are needed, is not worked out"],
  lateral: ["The building's lateral system", "no load along the wall is stated: say whether this wall is part of it"],
};

/** A lintel's stirrups as they are laid, for its shear check. */
function stirrupsAt(clearIn: number, st: Extract<MasonryWallResult["lintels"][number]["made"], { bars: unknown }>["stirrups"]) {
  if (!st) return {};
  const at = stirrupPlaces(clearIn, st.spacingIn), firstIn = at[0] ?? clearIn;
  return { stirrups: { size: st.size, spacingIn: at.length > 1 ? (at[1] ?? 0) - firstIn : st.spacingIn, firstIn, topBar: st.topBars.size, topBarDepthIn: STIRRUP_TOP_IN } };
}

/** A bed line's height, inches: courses are 8 in high where the layout doesn't say. */
const lineOf = (r: Partial<Pick<MasonryWallResult, "courseLinesIn">>) => (k: number): number => r.courseLinesIn?.[k] ?? k * COURSE;

export interface HorizontalBars { readonly size: number; readonly count: number; readonly spacingIn: number; readonly fromTopIn: number; readonly hooked?: boolean }

/** The horizontal bars that cross a length of wall end to end, inches from the wall's start point. Null when none does. */
export function horizontalOver(r: Pick<MasonryWallResult, "bondBeams" | "courses"> & Partial<Pick<MasonryWallResult, "courseLinesIn">>, fromIn: number, toIn: number, ends: { readonly start: MasonryEnd; readonly end: MasonryEnd }, wall: Span, opts: { readonly beamHooks?: boolean | undefined; readonly developIn: (size: number) => number; /** The base and the top there, where the wall steps or slopes. */ readonly between?: Span }): HorizontalBars | null {
  const tol = 0.1;
  const line = lineOf(r);
  const heights: number[] = [];
  const hooked: (boolean | undefined)[] = [];
  let weakest: { size: number; count: number; area: number } | null = null;
  for (const b of r.bondBeams) {
    // Round a corner the bars are one with the bent bars there, on the courses the other wall leads too.
    const bent = (e: MasonryEnd) => e.kind === "corner" && e.bent === true && (e.otherBeams ?? []).includes(b.course - 1);
    const reach = (e: MasonryEnd) => (bent(e) && e.kind === "corner" ? e.otherThicknessIn + 0.375 + BAR_END_COVER_IN : BAR_END_COVER_IN) + tol;
    const run = b.runs.map(([s, e]): Span => [s / IN, e / IN]).find(([s, e]) => s <= fromIn + (Math.abs(fromIn - wall[0]) < tol ? reach(ends.start) : BAR_END_COVER_IN + tol) && e >= toIn - (Math.abs(toIn - wall[1]) < tol ? reach(ends.end) : BAR_END_COVER_IN + tol));
    const mid = (line(b.course - 1) + line(b.course)) / 2;
    if (!run || (opts.between && (mid < opts.between[0] || mid > opts.between[1]))) continue;
    heights.push(mid);
    const area = (rebarOf(b.bars.size)?.areaIn2 ?? 0) * b.bars.count;
    if (!weakest || area < weakest.area) weakest = { size: b.bars.size, count: b.bars.count, area };
    // An end is held by a stated hook, a bent bar round the corner, or by running on past the segment.
    const held = (past: number, atWallEnd: boolean, e: MasonryEnd): boolean | undefined => (past >= opts.developIn(b.bars.size) || (atWallEnd && bent(e)) ? true : opts.beamHooks);
    hooked.push(held(fromIn - run[0], Math.abs(fromIn - wall[0]) < tol, ends.start), held(run[1] - toIn, Math.abs(toIn - wall[1]) < tol, ends.end));
  }
  if (!weakest) return null;
  const [base, top] = opts.between ?? [0, line(r.courses)];
  const at = [base, ...heights.sort((a, b) => a - b), top];
  const hook = hooked.includes(false) ? false : hooked.includes(undefined) ? undefined : true;
  return { size: weakest.size, count: weakest.count, spacingIn: Math.max(...at.slice(1).map((z, i) => z - (at[i] ?? 0))), fromTopIn: top - (at[at.length - 2] ?? 0), ...(hook === undefined ? {} : { hooked: hook }) };
}

type Span = readonly [number, number];
export interface WallStrip { readonly name: string; readonly fromIn: number; readonly toIn: number; /** What it carries against a plain strip as wide. */ readonly share: number }

/** The strips beside openings: each takes its own width and half of the opening. A pier no wider than the strip takes half of the opening on both sides. */
export function stripsBeside(openings: readonly { readonly mark: string; readonly span: Span }[], wall: Span, widthIn: number): WallStrip[] {
  const holes: { marks: string[]; a: number; b: number }[] = [];
  for (const o of [...openings].sort((x, y) => x.span[0] - y.span[0])) {
    const last = holes[holes.length - 1];
    if (last && o.span[0] < last.b) { last.b = Math.max(last.b, o.span[1]); last.marks.push(o.mark); } else holes.push({ marks: [o.mark], a: o.span[0], b: o.span[1] });
  }
  const out: WallStrip[] = [];
  for (let i = 0; i <= holes.length; i++) {
    const [left, right] = [holes[i - 1], holes[i]];
    const from = left?.b ?? wall[0], to = right?.a ?? wall[1];
    const long = to - from;
    if (long <= 0) continue;
    const names = [left, right].flatMap((h) => (h ? [h.marks.join(" and ")] : []));
    const halves = [left, right].reduce((n, h) => n + (h ? (h.b - h.a) / 2 : 0), 0);
    if (long <= 2 * widthIn && left && right) out.push({ name: `Pier between ${names.join(" and ")}`, fromIn: from, toIn: to, share: (long + halves) / long });
    else {
      const w = Math.min(widthIn, long);
      if (left) out.push({ name: `Strip after ${left.marks.join(" and ")}`, fromIn: from, toIn: from + w, share: (w + (left.b - left.a) / 2) / w });
      if (right) out.push({ name: `Strip before ${right.marks.join(" and ")}`, fromIn: to - w, toIn: to, share: (w + (right.b - right.a) / 2) / w });
    }
  }
  return out;
}

export interface MasonryDesignInput { readonly units?: UnitSystem; readonly settings: MasonryWallSettings; readonly laid: MasonryWallResult; readonly openings: readonly FramingOpeningInput[]; readonly heightMm: number; readonly code: CodeRecordRead; readonly start: MasonryEnd; readonly end: MasonryEnd; /** The footing under the wall, in the wall's own frame, or why there is none to read. */ readonly footing?: MasonryFootingRead | string; /** Where the base steps: each level length and the footing under it. */ readonly footings?: readonly FootingUnder[]; /** The masonry wall this one stands on, or why it can't be read. */ readonly below?: WallBelow | string; /** The masonry wall on top of this one and its loads. */ readonly above?: WallAbove; /** Each wall that meets this one, by id. */ readonly junctions?: Readonly<Record<string, JunctionRead | string>> }
export interface FootingUnder { readonly over: Span; readonly baseIn: number; readonly footing: MasonryFootingRead | string }
/** The lower wall, along this one in inches. `groutDeep` is how far down from its top a point stands in grout without a break. */
export interface WallBelow { readonly id: string; readonly fmPsi: number | null; readonly method: "strength" | "allowable" | null; readonly unit: MasonryUnit; readonly netAreaIn2: number; readonly bars: readonly { readonly atIn: number; readonly size: number }[]; readonly groutDeep: readonly { readonly atIn: number; readonly deepIn: number }[] }
export interface WallAbove { readonly id: string; readonly method: "strength" | "allowable" | null; readonly axialPlf: number | null; readonly wallPsf: number | null; readonly heightFt: number }
/** What two masonry walls share where they meet: the bond beams both run through it, and the thinner one's unit. */
export interface JunctionRead { readonly heightIn: number; readonly beamsAtIn: readonly number[]; readonly unit: MasonryUnit; readonly grout: "solid" | "partial" }

export function designMasonryWall({ settings: s, laid: r, openings, heightMm, code, start, end, footing, footings, below, above, junctions, units }: MasonryDesignInput): MasonryDesignRead {
  const { layout: l, design: d } = s;
  if (!l || !r.units.length) return { rows: [], items: [], engineering: "none" };
  const listed = (Object.keys(ITEMS) as MasonrySeparateItem[]).filter((item) => (item === "anchors" ? r.bars.some((b) => b.role === "anchor") : item === "lateral" ? !d?.segments.length : true)).map((item): MasonryOpenItem => {
    const where = d?.separately[item] ?? (item === "movement_joints" ? movementJointsLaid(r, l) : undefined);
    const [label, open] = ITEMS[item];
    return { item, label, status: where ? "stated" : "open", why: where ?? open };
  });
  if (!d) return { rows: [], items: listed, engineering: "none" };
  const sd = d.method === "strength", edition = editionOf(code.ok ? code.record.edition : undefined);
  const row = (target: string, make: (() => MasonryResult | { readonly refused: string }) | string, part: MasonryCheckedPart = { kind: "wall" }): MasonryDesignRow => {
    const none = (why: string): MasonryDesignRow => ({ target, result: null, status: "not_checked", why });
    if (!code.ok) return none(code.reason);
    const unfit = masonryNotApplicable(r, l, part);
    if (unfit) return none(unfit);
    if (typeof make === "string") return none(make);
    // Never another edition's rules in its place.
    if (!MASONRY_EDITIONS.some((e) => e === code.record.edition)) return none(`No checks are here for the ${code.record.edition} edition.`);
    const out = make();
    if ("refused" in out) return none(out.refused);
    const over = out.checks.filter((c) => c.status === "over");
    if (over.length) return { target, result: out, status: "over", why: over.map((c) => `${c.label.toLowerCase()}${c.ratio === null || !Number.isFinite(c.ratio) ? "" : ` at ${c.ratio.toFixed(2)}`}`).join(", ") };
    const left = out.checks.find((c) => c.status === "not_checked");
    return left ? { target, result: out, status: "not_checked", why: `${left.label}: ${left.how}` } : { target, result: out, status: "ok", why: `worst ratio ${(out.worst ?? 0).toFixed(2)}` };
  };
  const line = lineOf(r);
  const tallFt = heightMm / 304.8;
  /** Feet to check a length at: one where the wall is a level box. */
  const heights = (over: Span): readonly number[] => (r.shape ? heightsOver(r.shape, over).map((h) => h / 12) : [tallFt]);
  /** The same check at each height, and the one that comes out worst. */
  const atWorst = (over: Span, make: (heightFt: number) => MasonryResult | { readonly refused: string }) => (): MasonryResult | { readonly refused: string } => {
    const all = heights(over), rank = (x: MasonryResult) => (x.checks.some((c) => c.status === "over") ? 1e9 : x.checks.some((c) => c.status === "not_checked") ? 1e6 : 0) + (x.worst ?? 0);
    let worst: { h: number; result: MasonryResult } | null = null;
    for (const h of all) {
      const got = make(h);
      if ("refused" in got) return got;
      if (!worst || rank(got) > rank(worst.result)) worst = { h, result: got };
    }
    if (!worst) return { refused: "No height can be read there." };
    const { h, result } = worst;
    return all.length === 1 && !r.shape ? result : { ...result, checks: result.checks.map((c, k) => (k === 0 ? { ...c, how: `Governed where it is ${h.toFixed(2)} ft high${all.length > 1 ? `, of ${all.length} heights from ${Math.min(...all).toFixed(2)} to ${Math.max(...all).toFixed(2)} ft` : ""}. ${c.how}` } : c)) };
  };
  const words = { edition, combination: d.combination, loadSource: d.loadSource };
  const rows: MasonryDesignRow[] = [];
  const v = l.vertical;
  const lap = l.lapIn === undefined ? {} : { lapIn: l.lapIn };
  const face: Span = [r.startMm / IN, r.endMm / IN];
  const shape = r.shape;
  const footOf = (b: { u0: number; u1: number }) => (shape ? baseUnder(shape, [b.u0 / IN, b.u1 / IN]) ?? 0 : 0) * IN;
  const standing = r.bars.filter((b) => b.z0 <= footOf(b) + 1 && ["vertical", "jamb", "end", "corner"].includes(b.role) && b.size !== null);
  const mid = (b: { u0: number; u1: number }) => (b.u0 + b.u1) / 2 / IN;
  // Up into the top course, or into the last whole one under a cut one.
  const full = standing.filter((b) => (shape ? topAt(shape.top, mid(b)) - b.z1 / IN < COURSE + l.jointIn + LEAST_CUT_HIGH_IN + (l.vertical?.coverIn ?? 0) : b.z1 > line(r.courses - 1) * IN));
  const w = d.wall;
  const plain = v ? undefined : d.unreinforced;
  const bare = "No vertical bars are stated. To check it as unreinforced masonry, state the tension it may take, in unreinforced.";
  const both = v && d.unreinforced ? "Vertical bars are laid and the design states unreinforced masonry. Leave one out." : null;
  type Out = NonNullable<typeof w>;
  const alone = (x: { readonly wall?: { axialPlf: number; eccentricityIn: number; wallPsf: number; transversePsf: number }; readonly segment?: { lengthIn: number; axialLb: number; shearLb: number; momentLbFt: number } }, over: Span) => atWorst(over, (heightFt) => checkMasonryPlainWall({ method: d.method, loads: sd ? "factored" : "service", unit: l.unit, grout: l.grout === "solid" ? "solid" : "none", ...(l.bond === "stack" ? { bond: "stack" as const } : {}), fmPsi: d.material.fmPsi, tensionPsi: plain?.tensionPsi ?? 0, tensionSource: plain?.source ?? "", heightFt, ...x, ...words }));
  /** A strip of wall out of plane, by the method and edition of the design. */
  const across = (load: Out, spacingIn: number, over: Span) => {
    const { service, ductilityAxialPlf, ...each } = load;
    if (!v) return alone({ wall: { axialPlf: each.axialPlf, eccentricityIn: each.eccentricityIn, wallPsf: each.wallPsf, transversePsf: each.transversePsf } }, over);
    const of = { unit: l.unit, material: d.material, grout: l.grout, bar: v.size, spacingIn, ...lap, ...each, ...words };
    return atWorst(over, (heightFt) => (sd ? checkMasonryWall({ ...of, heightFt, ...(service ? { service } : {}), ...(ductilityAxialPlf === undefined ? {} : { ductilityAxialPlf }) }) : checkMasonryWallAllowable({ ...of, heightFt })));
  };
  // Each length between steps is a wall of its own height, held at its own base and top.
  const parts: Span[] = r.shape ? [face[0], ...stepsIn(r.shape, face), face[1]].flatMap((b, i, all) => (i ? [[all[i - 1] ?? b, b] as Span] : [])) : [face];
  /** Where along the wall, to the inch: a name for the part, so a joint's width at a step doesn't give it two. */
  const along = (u: number) => lengthText(Math.round(u - face[0]) * IN, units);
  const stripName = (p: Span) => units === "metric"
    ? `${parts.length > 1 ? `${along(p[0])}-${along(p[1])}` : "Wall"}: out of plane ${masonryStripBasis(units)}`
    : `Wall${parts.length > 1 ? `, ${along(p[0])} to ${along(p[1])}` : ""}, each foot out of plane`;
  for (const p of parts) rows.push(row(stripName(p), !w ? "State the load down and across the wall." : both ?? (!v && !plain ? bare : across(w, v?.spacingIn ?? 0, p))));
  if (l.bond === "stack") {
    const steel = horizontalSteelOf(r, l), shear = d.segments.map((g) => g.type);
    rows.push(row("Stack bond, horizontal steel", shear.includes("special") ? "A special shear wall in stack bond is built of open-end units, grouted solid. Open-end units aren't laid here." : steel.mostApartIn === null ? "No bond beam runs the wall's whole length. Joint reinforcement is not counted."
      : () => checkStackBond({ edition, horizontalRatio: steel.areaIn2PerFt / (12 * (l.unit.nominalThicknessIn - 0.375)), spacingIn: steel.mostApartIn ?? 0, beamSpacingIn: steel.mostApartIn, unitLengthIn: 16, thicknessIn: l.unit.nominalThicknessIn, openEnds: false, grouted: l.grout === "solid", ...(shear.includes("intermediate") ? { type: "intermediate" as const } : shear.length ? { type: "ordinary" as const } : {}) }), { kind: "bond" }));
  }
  if (openings.length) {
    const marks = openings.map((o) => ({ mark: o.mark || o.id, span: [(o.centerMm - o.widthMm / 2) / IN, (o.centerMm + o.widthMm / 2) / IN] as Span }));
    if (!d.strips || !w || (!v && !plain)) rows.push(row("Wall strips beside openings", !w ? "State the load down and across the wall." : !v && !plain ? bare : "What an opening sheds goes to the strips beside it. State the width of strip that takes it, in strips."));
    else for (const p of stripsBeside(marks, face, d.strips.widthIn)) {
      const inside = full.filter((b) => mid(b) > p.fromIn && mid(b) < p.toIn);
      const wide = p.toIn - p.fromIn, k = p.share;
      const load: Out = { ...w, axialPlf: w.axialPlf * k, wallPsf: w.wallPsf * k, transversePsf: w.transversePsf * k, ...(w.ductilityAxialPlf === undefined ? {} : { ductilityAxialPlf: w.ductilityAxialPlf * k }), ...(w.service ? { service: { axialPlf: w.service.axialPlf * k, wallPsf: w.service.wallPsf * k, transversePsf: w.service.transversePsf * k } } : {}) };
      // A strip's tributary width per bar can exceed the nominal layout
      // spacing. Clipping it to the layout limit would invent steel.
      rows.push(row(p.name, both ?? (plain ? across(load, 0, [p.fromIn, p.toIn]) : !inside.length ? "No bar runs its full height." : wide / inside.length < 8 ? "Its bars are closer than one to a cell." : across(load, wide / inside.length, [p.fromIn, p.toIn])), { kind: "strip", over: [p.fromIn, p.toIn] }));
    }
  }
  const develop = (size: number) => {
    const bar = rebarOf(size);
    return bar ? masonryDevelopmentIn(bar, d.material.fyPsi, d.material.fmPsi, Math.max(0.5, (l.unit.nominalThicknessIn - 0.375) / 2 - l.unit.faceShellIn)) : Infinity;
  };
  const dowelled = r.bars.some((b) => b.role === "dowel");
  for (const g of d.segments) {
    const from = face[0] + g.fromIn, to = face[0] + g.toIn;
    const hit = openings.find((o) => (o.centerMm - o.widthMm / 2) / IN < to - 0.05 && (o.centerMm + o.widthMm / 2) / IN > from + 0.05);
    const inside = full.filter((b) => mid(b) > from && mid(b) < to);
    // Bars count between the segment's own base and the lowest its top comes.
    const low = r.shape ? baseUnder(r.shape, [from, to]) ?? 0 : 0, between: Span | undefined = r.shape ? [low, low + Math.min(...heightsOver(r.shape, [from, to]))] : undefined;
    const horizontal = horizontalOver(r, from, to, { start, end }, face, { beamHooks: l.beamHooks, developIn: develop, ...(between ? { between } : {}) });
    const { ductilityAxialLb, ...load } = { axialLb: g.axialLb, shearLb: g.shearLb, momentLbFt: g.momentLbFt, ductilityAxialLb: g.ductilityAxialLb };
    const lengthIn = g.toIn - g.fromIn;
    const of = {
      unit: l.unit, material: d.material, grout: l.grout, lengthIn, bars: inside.map((b) => ({ atIn: mid(b) - from, size: b.size ?? 0 })),
      ...(horizontal ? { horizontal } : {}), ...load, type: g.type, ...(g.frictionMu === undefined ? {} : { frictionMu: g.frictionMu }), ...words,
    };
    rows.push(row(`Segment ${g.name}, in plane`, to > face[1] + 0.05 || lengthIn < 16 ? `It is not a length of this wall: ${g.fromIn} to ${g.toIn} in.` : hit ? `Opening ${hit.mark || hit.id} is inside it. State the lengths between openings.`
      : both ?? (plain ? (g.type === "ordinary" ? alone({ segment: { lengthIn, ...load } }, [from, to]) : `This one is stated as unreinforced, and a segment of type ${g.type} has bars.`)
        : !inside.length ? "No vertical bars stand in it." : atWorst([from, to], (heightFt) => (sd ? checkMasonryShearWall({ ...of, heightFt, ...(ductilityAxialLb === undefined ? {} : { ductilityAxialLb }) }) : checkMasonryShearWallAllowable({ ...of, heightFt })))), { kind: "segment", over: [from, to] }));
  }
  if (v) {
    const dw = l.dowels;
    rows.push(row("Dowels at the base", !dw || !dowelled ? "No dowels are laid, so no bar crosses the base." : standing.some((b) => !r.bars.some((x) => x.role === "dowel" && x.key.slice(1) === b.key.slice(1).split(":")[0])) ? "Some bars have no dowel." : () => {
      const of = { unit: l.unit, material: d.material, bar: v.size, dowel: dw.size, projectIn: dw.projectIn, edition };
      return sd ? checkMasonryDowels(of) : inAllowableEdition(checkMasonryDowels({ ...of, edition: "2016" }), edition);
    }));
  }
  for (const p of r.lintels) {
    // Its bottom bars are lapped only where they are longer than the longest bar bought.
    const lapped = l.longestBarFt !== undefined && r.bars.some((b) => b.role === "lintel" && b.openingId === p.openingId && b.lengthIn > (l.longestBarFt ?? 0) * 12);
    const load = d.lintels[p.openingId] ?? d.lintels["*"];
    const [bars, made] = [p.bars, p.made];
    const bearing = { clearSpanIn: p.clearIn, bearingIn: Math.min(...p.bearingIn), groutedBearingIn: Math.min(...p.groutedIn) };
    rows.push(row(`Lintel over ${p.mark}`, !load ? "State the load along this lintel."
      : made.type === "precast" ? !sd ? "A precast lintel is checked against its maker's capacity by strength design only." : () => checkPrecastLintel({ unit: l.unit, material: d.material, ...bearing, uniformPlf: load.uniformPlf, capacityPlf: made.capacityPlf, source: `${made.product}: ${made.source}` })
        : !bars ? "Its bars are not stated." : () => (sd ? checkMasonryLintel : checkMasonryLintelAllowable)({
          unit: l.unit, material: d.material, ...bearing, depthIn: p.depthIn, barDepthIn: p.barDepthIn, bar: bars.size, count: bars.count, endCoverIn: BAR_END_COVER_IN, ...(made.hooked ? { hooked: true } : {}), ...(lapped ? lap : {}), ...stirrupsAt(p.clearIn, made.stirrups),
          uniformPlf: load.uniformPlf, lateralSupportIn: load.lateralSupportIn ?? p.clearIn, ...(load.service ? { service: load.service } : {}), ...words,
        }), { kind: "lintel", over: [p.u0 / IN, p.u1 / IN], onePiece: made.type === "precast" }));
  }
  if (above && w) rows.push(row(`Load from wall ${above.id}`, above.axialPlf === null || above.wallPsf === null ? `Wall ${above.id} is masonry and states no load down and across it, so what it puts on this one can't be compared.` : above.method !== d.method ? `Wall ${above.id} is designed by the other method, so its loads are at another level.`
    : () => checkLoadFromAbove({ wallId: above.id, axialPlf: above.axialPlf ?? 0, wallPsf: above.wallPsf ?? 0, heightFt: above.heightFt, statedPlf: w.axialPlf })));
  let mostShareFt: number | null = null, leanPlf: number | null = w ? w.transversePsf * (tallFt / 2) + (w.axialPlf * w.eccentricityIn) / (tallFt * 12) : null;
  // Bolts, from the plate's loads and the bolts that are laid. The worst one is shown.
  const bolts = r.bars.filter((b) => b.role === "anchor");
  const closes = new Map<MasonrySeparateItem, MasonryDesignRow>();
  const a = d.anchors, an = l.anchors;
  if (a && an) {
    const done = row("Anchor bolts", !bolts.length ? "No anchor bolts are laid." : () => {
      const t = l.unit.nominalThicknessIn - 0.375;
      const shift = (an.diameterIn + (v ? rebarOf(v.size)?.diameterIn ?? 0 : 0)) / 2 + 0.5;
      const beam = (k: number) => r.bondBeams.find((b) => b.course === k)?.runs.map(([x, y]): Span => [x / IN - BAR_END_COVER_IN, y / IN + BAR_END_COVER_IN]);
      // A plate may run over an open joint and share its load past it. The joint is still an edge for the bolts beside it.
      const gaps = r.joints.map((j): Span => [j.u0 / IN, j.u1 / IN]);
      let worst: { of: string; result: MasonryResult } | null = null;
      let mostFt = 0;
      for (const plate of new Set(bolts.map((b) => b.key.split(".")[0]))) {
        const own = bolts.filter((b) => b.key.split(".")[0] === plate), at = own.map(mid);
        // The top these bolts stand in, which steps with the wall.
        const topIn = (own[0]?.z1 ?? 0) / IN - an.projectIn, courses = r.courseLinesIn.findIndex((z) => Math.abs(z - topIn) < 0.1);
        if (courses < 1) return { refused: "The top the bolts stand in is off a course line." };
        const heightFt = r.shape ? (topIn - (Math.min(...at.map((u) => baseUnder(r.shape ?? { base: [], top: [] }, [u - 0.1, u + 0.1]) ?? 0)))) / 12 : tallFt;
        mostFt = Math.max(mostFt, heightFt);
        const ends = [...(beam(courses) ?? [face])].sort((x, y) => x[0] - y[0]).reduce<Span[]>((runs, [x, y]) => {
          const last = runs[runs.length - 1];
          return last && gaps.some(([p, q]) => Math.abs(last[1] - p) < 0.1 && Math.abs(x - q) < 0.1) ? [...runs.slice(0, -1), [last[0], y]] : [...runs, [x, y]];
        }, []);
        const run = ends.find(([x, y]) => at.every((u) => u > x && u < y));
        if (!run) return { refused: "A bolt stands outside the grouted length at the wall's top." };
        // A bolt moved off a bar may stand that much further from its plate's end.
        for (const [k, share] of boltShares([Math.min(...at) - an.endIn - shift, Math.max(...at) + an.endIn + shift], at, run).entries()) {
          const p = { ...share, endLeftIn: Math.min(share.endLeftIn, ...gaps.flatMap(([, q]) => (q <= share.atIn ? [share.atIn - q] : []))), endRightIn: Math.min(share.endRightIn, ...gaps.flatMap(([q]) => (q >= share.atIn ? [q - share.atIn] : []))) };
          mostShareFt = Math.max(mostShareFt ?? 0, p.shareFt);
          if (gaps.some(([x, y]) => p.atIn > x && p.atIn < y)) return { refused: "A bolt stands in a movement joint." };
          let deep = 0;
          while (deep < courses && (l.grout === "solid" || beam(courses - deep)?.some(([x, y]) => p.atIn > x && p.atIn < y))) deep++;
          const under = openings.filter((o) => Math.abs(o.centerMm / IN - p.atIn) < o.widthMm / 2 / IN + an.embedIn).map((o) => topIn - (o.sillMm + o.heightMm) / IN);
          const parsed = masonryAnchorSchema.safeParse({
            edition, method: d.method, loads: sd ? "factored" : "service", fmPsi: d.material.fmPsi, type: a.type, diameterIn: an.diameterIn, fyPsi: a.fyPsi, ...(a.fuPsi === undefined ? {} : { fuPsi: a.fuPsi }), ...(a.threadsPerIn === undefined ? {} : { threadsPerIn: a.threadsPerIn }), ...(a.legIn === undefined ? {} : { legIn: a.legIn }), ...(a.groutKind ? { groutKind: a.groutKind } : {}),
            embedIn: an.embedIn, thicknessIn: t, groutWidthIn: cellSize(l.unit).acrossIn, groutedDepthIn: Math.max(0, Math.min(topIn - line(courses - deep), ...under)),
            endLeftIn: p.endLeftIn, endRightIn: p.endRightIn, ...(p.spacingLeftIn === undefined ? {} : { spacingLeftIn: p.spacingLeftIn }), ...(p.spacingRightIn === undefined ? {} : { spacingRightIn: p.spacingRightIn }),
            tensionLb: a.upliftPlf * p.shareFt, alongLb: a.alongPlf * p.shareFt, acrossLb: a.acrossPlf * p.shareFt, combination: d.combination, loadSource: a.source,
          });
          if (!parsed.success) return { refused: `Bolt data can't be used: ${parsed.error.issues[0]?.path.join(".") ?? ""} ${parsed.error.issues[0]?.message ?? ""}.` };
          const got = checkMasonryAnchor(parsed.data);
          if ("refused" in got) return got;
          const rank = (x: MasonryResult) => (x.checks.some((c) => c.status === "over") ? 1e9 : x.checks.some((c) => c.status === "not_checked") ? 1e6 : 0) + (x.worst ?? 0);
          if (!worst || rank(got) > rank(worst.result)) worst = { of: `Bolt ${k + 1} of ${at.length}, ${p.atIn.toFixed(1)} in along, takes ${p.shareFt.toFixed(2)} ft of plate.`, result: got };
        }
      }
      if (!worst) return { refused: "No anchor bolts are laid." };
      const { of, result } = worst;
      // What the wall's own check takes as holding its top has to be in the load on the bolts.
      const lean = leanPlf = w ? w.transversePsf * (mostFt / 2) + (w.axialPlf * w.eccentricityIn) / (mostFt * 12) : null;
      const holds = lean === null ? [] : [upTo("top_reaction", "Load across the plate: at least what the wall's top leans on it", "strength", lean, a.acrossPlf, "lbf", "9.3.5", "Each foot. The wall is checked as held at its top, so the bolts carry at least this much.")].map((c) => ({ ...c, clause: "Fit" }));
      const checks = [...result.checks, ...holds];
      return { ...result, checks: checks.map((c, k) => (k === 0 ? { ...c, how: `${of} ${c.how}` } : c)), worst: Math.max(result.worst ?? 0, ...holds.map((c) => c.ratio ?? 0)), passes: result.passes && holds.every((c) => c.status === "ok") };
    });
    rows.push(done);
    closes.set("anchors", done);
  }
  const t = d.top;
  if (t) {
    const done = row("Connection at the top", () => checkMasonryTopConnection({ upliftPlf: t.upliftPlf, alongPlf: t.alongPlf, acrossPlf: t.acrossPlf, source: t.source, strength: t.strength, plate: t.plate, mostShareFt, leanPlf, bolts: a ?? null }, units));
    rows.push(done);
    closes.set("top", done);
  }
  if (d.seismic || (d.segments.length && !v && plain)) {
    const q = d.seismic;
    rows.push(row("Seismic design category", !q ? "Loads along an unreinforced wall are stated. State the seismic design category, in seismic: such a wall may not resist earthquakes past category B." : l.bond === "stack" && ["D", "E", "F"].includes(q.category) ? "Stack bond in category D and up has rules of its own for units, grout and steel, which are not checked here."
      : () => checkMasonrySeismicUse({ category: q.category, resists: q.resists, types: d.segments.map((g) => (v ? g.type : "plain")), plain: !v, source: q.source })));
  }
  // The dowels in what is underneath, from the footing and its modeled bars, or from the masonry wall there.
  const b = d.base, dw = l.dowels, laidDowels = r.bars.filter((x) => x.role === "dowel");
  const closing: MasonryDesignRow[] = [];
  const dowelRow = (name: string, footing: MasonryFootingRead | string | undefined, laid: typeof laidDowels, baseIn: number, lengthIn: number) => {
    if (!b || !("concrete" in b)) return;
    const done = row(name, !dw || !dowelled ? "No dowels are laid, so nothing holds the wall to its footing." : footing === undefined || typeof footing === "string" ? footing ?? "No footing is declared under the wall."
      : !laid.length ? "No dowels are laid there." : !footing.stepped && footing.thicknessMm === null ? `The thickness of ${footing.id} can't be read.` : () => {
        const db = rebarOf(dw.size)?.diameterIn ?? 0, clashes: string[] = [];
        const at = laid.map((x): readonly [number, number] => [(x.u0 + x.u1) / 2, (x.v0 + x.v1) / 2]);
        let [edge, room, spacing, deep] = [Infinity, Infinity, Infinity, Infinity];
        for (const [k, x] of laid.entries()) {
          const p = at[k] ?? [0, 0], half = (db * IN) / 2, foot = -dw.embedIn * IN;
          // The whole dowel and its hook need the depth, not only the bar's middle.
          for (const q of [p, ...(x.legs ?? []).flatMap((leg): (readonly [number, number])[] => [[leg.u0, p[1]], [leg.u1, p[1]]])]) { const mm = footingDepthMm(footing, q, b.coverIn * IN + half); if (mm === null) return { refused: `The steps of ${footing.id} can't be read, so its depth under each dowel isn't known.` }; deep = Math.min(deep, mm); }
          edge = Math.min(edge, toEdge(footing.outline, p)); room = Math.min(room, toEdge(footing.outline, p, true));
          for (const [n, q] of at.entries()) if (n !== k) spacing = Math.min(spacing, Math.hypot(p[0] - q[0], p[1] - q[1]));
          const rods: Rod[] = [{ id: x.key, a: [p[0], p[1], 0], b: [p[0], p[1], foot], r: half }, ...(x.legs ?? []).map((leg): Rod => ({ id: x.key, a: [leg.u0, (leg.v0 + leg.v1) / 2, (leg.z0 + leg.z1) / 2 - baseIn * IN], b: [leg.u1, (leg.v0 + leg.v1) / 2, (leg.z0 + leg.z1) / 2 - baseIn * IN], r: half }))];
          // Bars that only touch are tied to each other. Half a millimetre is the drawing's own rounding.
          for (const rod of footing.rods) if (rods.some((y) => rodGap(y, rod) < y.r + rod.r - 0.5)) clashes.push(`dowel ${(p[0] / IN).toFixed(1)} in along with ${rod.id}`);
        }
        const net = masonrySection(l.unit, l.grout === "solid" ? "solid" : v?.spacingIn ?? null).netAreaIn2;
        const axial = sd ? (w ? Math.max(w.axialPlf, w.ductilityAxialPlf ?? 0) + w.wallPsf * tallFt : undefined) : b.factoredAxialPlf;
        const shear = sd ? (w ? w.transversePsf * (tallFt / 2) : undefined) : b.factoredShearPlf;
        const parsed = masonryFootingDowelSchema.safeParse({
          dowel: dw.size, hooked: dw.hooked ?? false, fyPsi: d.material.fyPsi, fcPsi: b.fcPsi, lambda: b.lambda ?? 1, embedIn: dw.embedIn, thicknessIn: deep / IN, coverIn: b.coverIn,
          spacingIn: Math.min(spacing, 1e4 * IN) / IN, edgeIn: Math.max(0.01, edge / IN), ...(dw.hooked && Number.isFinite(room) ? { hookRoomIn: Math.max(0.01, room / IN) } : {}), compression: b.compression ?? false,
          ...(axial === undefined ? {} : { bearing: { axialPlf: axial, areaIn2: net } }), ...(shear === undefined ? {} : { shear: { shearPlf: shear, dowelIn2PerFt: (laid.length * (rebarOf(dw.size)?.areaIn2 ?? 0)) / (lengthIn / 12), areaIn2: net, fmPsi: d.material.fmPsi } }),
          ...(footing.rods.length ? { bars: { modeled: footing.rods.length, clashes: clashes.slice(0, 200) } } : {}), source: b.source,
        });
        return parsed.success ? checkMasonryFootingDowels(parsed.data) : { refused: `Dowel data can't be used: ${parsed.error.issues[0]?.path.join(".") ?? ""} ${parsed.error.issues[0]?.message ?? ""}.` };
      });
    rows.push(done);
    closing.push(done);
  };
  if (b && "concrete" in b) {
    if (footings?.length) for (const f of footings) dowelRow(`Dowels in the footing, ${along(f.over[0])} to ${along(f.over[1])}`, f.footing, laidDowels.filter((x) => mid(x) > f.over[0] && mid(x) < f.over[1]), f.baseIn, f.over[1] - f.over[0]);
    else dowelRow("Dowels in the footing", footing, laidDowels, 0, face[1] - face[0]);
    const strip = b.footing;
    if (strip) for (const f of footings?.length ? footings : [{ over: face, baseIn: 0, footing: footing ?? "No footing is declared under the wall." }]) {
      const read = f.footing, name = footings?.length ? `Strip footing, ${along(f.over[0])} to ${along(f.over[1])}` : "Strip footing";
      const vs = typeof read === "string" ? [] : read.outline.map((p) => p[1]), [lo, hi] = [Math.min(...vs), Math.max(...vs)];
      const loads = sd ? (w ? Math.max(w.axialPlf, w.ductilityAxialPlf ?? 0) + w.wallPsf * tallFt : null) : b.factoredAxialPlf ?? null;
      const done = row(name, typeof read === "string" ? read : read.stepped ? `The bottom of ${read.id} steps, which the wall footing calculation doesn't take.` : read.thicknessMm === null ? `The thickness of ${read.id} can't be read.`
        : vs.some((x) => Math.min(x - lo, hi - x) > 1) ? `${read.id} isn't one width along the wall, which the wall footing calculation doesn't take.` : Math.abs(lo + hi) / 2 > IN / 2 ? `${read.id} isn't centred under the wall, and the wall footing calculation takes no load off centre.`
          : () => checkMasonryStripFooting({ footingId: read.id, widthIn: (hi - lo) / IN, thicknessIn: (read.thicknessMm ?? 0) / IN, wallThicknessIn: l.unit.nominalThicknessIn - 0.375, fcPsi: b.fcPsi, fyPsi: strip.fyPsi, lambda: b.lambda, coverIn: b.coverIn, deadPlf: strip.deadPlf, livePlf: strip.livePlf, factoredPlf: strip.factoredPlf, allowableBearingPsf: strip.allowableBearingPsf, soilDepthFt: strip.soilDepthFt, transverse: strip.transverse, longitudinal: strip.longitudinal, wallBasePlf: loads, turned: d.segments.length > 0, source: strip.source }));
      rows.push(done);
      closing.push(done);
    }
  } else if (b) {
    const done = row("Dowels in the wall below", !dw || !laidDowels.length ? "No dowels are laid, so nothing holds the wall to the one below." : below === undefined || typeof below === "string" ? below ?? "No masonry wall is declared under this one." : below.fmPsi === null ? `Wall ${below.id} states no masonry strength in its design.` : below.method !== d.method ? `Wall ${below.id} is designed by the other method.` : () => {
      const at = laidDowels.map((x) => { const u = mid(x), near = below.bars.reduce<number | null>((n, y) => (n === null || Math.abs(y.atIn - u) < n ? Math.abs(y.atIn - u) : n), null); return { alongIn: u - face[0], groutDeepIn: below.groutDeep.find((g) => Math.abs(g.atIn - u) < 0.05)?.deepIn ?? 0, barOffIn: near }; });
      const bar = rebarOf(dw.size), db = bar?.diameterIn ?? 0, fm = Math.min(below.fmPsi ?? 0, d.material.fmPsi);
      const net = Math.min(below.netAreaIn2, masonrySection(l.unit, l.grout === "solid" ? "solid" : v?.spacingIn ?? null).netAreaIn2);
      return checkMasonryDowelsBelow({ wallId: below.id, dowel: dw.size, embedIn: dw.embedIn, fyPsi: d.material.fyPsi, fmPsi: below.fmPsi ?? 0, coverIn: Math.max(0.5, (below.unit.nominalThicknessIn - 0.375 - db) / 2), at, lowerBar: below.bars.length ? Math.min(...below.bars.map((x) => x.size)) : null,
        bearing: w ? { axialPlf: w.axialPlf + w.wallPsf * tallFt, areaIn2: net, allowedPsi: sd ? 0.6 * 0.8 * fm : 0.33 * fm, clause: sd ? "9.1.4 and 9.1.8" : "8.1.5" } : null });
    });
    rows.push(done);
    closing.push(done);
  }
  const worstBase = closing.find((x) => x.status === "over") ?? closing.find((x) => x.status !== "ok") ?? closing[0];
  if (worstBase) closes.set("base", worstBase);
  for (const [id, j] of Object.entries(d.junctions ?? {}).sort(([x], [y]) => (x < y ? -1 : 1))) {
    const met = junctions?.[id];
    rows.push(row(`Junction with ${id}`, met === undefined ? `Wall ${id} does not meet this one.` : typeof met === "string" ? met : () => {
      const parsed = masonryJunctionSchema.safeParse({ edition, unit: met.unit, material: d.material, grout: met.grout, heightIn: met.heightIn, beamsAtIn: met.beamsAtIn, bar: j.bars.size, count: j.bars.count, legIn: j.legIn, hooked: j.hooked ?? false, shearLb: j.factoredShearLb, combination: d.combination, loadSource: j.source });
      const bent = r.junctions.find((x) => x.otherId === id && x.how === "tied" && x.laid) ? l.junctions[id]?.bars : undefined;
      if (bent && bent.legIn < j.legIn) return { refused: `The bent bars laid there have legs of ${bent.legIn} in, and the check states ${j.legIn} in.` };
      return parsed.success ? checkMasonryJunction(parsed.data) : { refused: `Junction data can't be used: ${parsed.error.issues[0]?.path.join(".") ?? ""} ${parsed.error.issues[0]?.message ?? ""}.` };
    }, { kind: "junction" }));
  }
  const WORKED: Partial<Record<MasonrySeparateItem, string>> = {
    anchors: "Worked out here for every bolt laid. The plate, its washers and what is fixed to it are not.",
    base: !b ? "" : !("concrete" in b) ? "The dowels' hold in the wall below and bearing on it are worked out here. That wall's own strength is its own calculation." : b.footing ? "The dowels, bearing, shear and the strip footing's own bending, shear and soil bearing are worked out here." : "The dowels' hold in the footing, bearing and shear are worked out here. The footing's own bending, shear and soil bearing are its own calculation.",
    top: "The loads are compared with the strengths stated for the connection and the plate. Those strengths are their sources' own.",
  };
  const items = listed.map((i): MasonryOpenItem => {
    const got = closes.get(i.item);
    if (got?.status === "ok") return { ...i, status: "worked", why: `${WORKED[i.item] ?? ""} ${got.why[0]?.toUpperCase() ?? ""}${got.why.slice(1)}.`.trim() };
    // A failure is open whatever is said to be worked out elsewhere.
    if (got?.status === "over") return { ...i, status: "open", why: `it does not meet a check: ${got.why}` };
    if (i.item === "top" && i.status === "open" && closes.get("anchors")?.status === "ok") return { ...i, why: "the bolts are worked out. The plate, and what holds it across the wall and against uplift, are not" };
    return i;
  });
  const engineering = rows.some((x) => x.status === "over") ? "over" : rows.some((x) => x.status !== "ok") || items.some((i) => i.status === "open") ? "open" : "complete";
  return { rows, items, engineering };
}
