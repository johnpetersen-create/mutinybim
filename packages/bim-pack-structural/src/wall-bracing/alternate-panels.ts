// SPDX-License-Identifier: Apache-2.0
import type { AlternatePanelBasis, BracingMethod, WallBracingBasis, WallBracingStory } from "./wall-bracing-settings";

/**
 * IRC 2021 R602.10.6, the narrow panels beside openings: alternate braced
 * panels (ABW), portal frames (PFH, PFG, CS-PF) and continuous sheathing
 * beside a garage door (CS-G). Where each may be used, its least length and
 * what it counts for (Table R602.10.5), and the hold-down and strap it needs.
 * The forces of Tables R602.10.6.1 and R602.10.6.4 are the engineer's to
 * read, with the wall and opening they were read for. Pure.
 */
export const ALTERNATE_METHODS = ["ABW", "PFH", "PFG", "CS-G", "CS-PF"] as const;
export type AlternateMethod = (typeof ALTERNATE_METHODS)[number];
export const isAlternate = (m: BracingMethod): m is AlternateMethod => (ALTERNATE_METHODS as readonly string[]).includes(m);
/** Methods that sheathe the whole line. */
export const isContinuous = (m: BracingMethod): boolean => m === "CS-WSP" || m === "CS-SFB" || m === "CS-G" || m === "CS-PF";

/** The portal figures' narrowest opening, and Table R602.10.6.4's ends: the widest opening, the tallest wall, the tallest pony wall, the fastest wind. */
const MIN_OPENING_FT = 2, MAX_OPENING_FT = 18, MAX_HEADER_FT = 10, MAX_PORTAL_WALL_FT = 12, MAX_PONY_FT = 4, MAX_STRAP_MPH = 130;
type Row = readonly [heightFt: number, leastIn: number];
const LEAST = {
  abw: [[8, 28], [9, 32], [10, 34], [11, 38], [12, 42]], abwSdcD: [[8, 32], [9, 32], [10, 34]],
  csg: [[8, 24], [9, 27], [10, 30], [11, 33], [12, 36]], pfg: [[8, 24], [9, 27], [10, 30]], cspf: [[8, 16], [9, 18], [10, 20]],
  pfhRoof: [[8, 16], [10, 16]], pfhFloor: [[8, 24], [10, 24]],
} satisfies Record<string, readonly Row[]>;

export interface OpeningBeside { readonly widthFt: number; readonly headFt: number }
export interface AlternatePanelInput {
  readonly method: AlternateMethod;
  readonly lengthIn: number;
  readonly wallHeightFt: number;
  /** The openings whose edge is the panel's own. */
  readonly beside: readonly OpeningBeside[];
  readonly basis: WallBracingBasis;
  readonly story: WallBracingStory | undefined;
  readonly stories: number;
  readonly stated: AlternatePanelBasis | undefined;
}
export interface AlternatePanel {
  readonly counted: boolean;
  readonly creditIn: number;
  readonly why: string | null;
  readonly leastIn: number | null;
  /** Something to fix or state, not just a pier that isn't a panel. limit: the walls. inputs: the statement. */
  readonly problem: "limit" | "inputs" | null;
}

/** The least any reading of these can be: a lower one is a misreading. Table R602.10.6.1, Figure R602.10.6.2 and Table R602.10.6.4. */
const ABW_ONE_STORY = [[10, 1800], [11, 2000], [12, 2200]] as const, ABW_TWO_STORY = [[10, 3000], [11, 3300], [12, 3600]] as const;
const PFH_HOLD_DOWN_LB = 3500, STRAP_LB = 1000;

/** Straight between rows; null past the last. */
function least(rows: readonly Row[], h: number): number | null {
  const first = rows[0];
  if (!first || h <= first[0]) return first?.[1] ?? null;
  for (const [i, b] of rows.entries()) {
    const a = rows[i - 1];
    if (a && h <= b[0] + 1e-6) return a[1] + ((b[1] - a[1]) * (h - a[0])) / (b[0] - a[0]);
  }
  return null;
}

export function alternatePanel(i: AlternatePanelInput): AlternatePanel {
  const { method: m, basis: b, story, stated } = i;
  let leastIn: number | null = null;
  const no = (problem: AlternatePanel["problem"], why: string): AlternatePanel => ({ counted: false, creditIn: 0, why, leastIn, problem });
  const d = b.seismic.sdc.startsWith("D");
  const portal = m === "PFH" || m === "PFG" || m === "CS-PF";

  // Where the method may be used.
  if (!story) return no("inputs", "its story isn't stated");
  if (m === "PFG" && d) return no("limit", "Method PFG is not for Seismic Design Categories D0 to D2 (R602.10.6.3)");
  if ((m === "ABW" || m === "PFH" || m === "PFG") && !(i.stories === 1 || (i.stories === 2 && story.supports === "roof_1_floor"))) return no("limit", `Method ${m} is for a single story or the first of two (Table R602.10.3(3) note f)`);
  if (m === "CS-G" && story.supports !== "roof") return no("limit", "Method CS-G is for walls under a roof or gable end wall only (Table R602.10.4 note b)");
  if (portal && b.wind.exposure === "D") return no("limit", "Table R602.10.6.4 has no strap for exposure D: design the frame");
  if (portal && b.wind.mph > MAX_STRAP_MPH) return no("limit", `Table R602.10.6.4's straps stop at ${MAX_STRAP_MPH} mph, and it is ${b.wind.mph} mph: design the frame`);

  // The opening it stands beside.
  if (m !== "ABW" && !i.beside.length) return no(null, `Method ${m} is for a panel beside an opening, and this one isn't`);
  const widest = Math.max(0, ...i.beside.map((o) => o.widthFt));
  const head = Math.max(0, ...i.beside.map((o) => o.headFt));
  const narrowest = Math.min(...i.beside.map((o) => o.widthFt));
  if (portal && narrowest < MIN_OPENING_FT - 0.01) return no("limit", `its opening is ${narrowest.toFixed(1)} ft wide, under the 2 ft the portal frame figures start at (R602.10.6.2 to R602.10.6.4)`);
  if (portal && widest > MAX_OPENING_FT + 0.01) return no("limit", `its opening is ${widest.toFixed(1)} ft wide, over the 18 ft of Table R602.10.6.4: design the frame`);
  if ((m === "PFG" || m === "CS-G") && stated?.garageDoor !== true) return no("inputs", `Method ${m} is for a panel beside a garage door: say garageDoor: true if its opening is one`);
  if (m === "CS-G" && head > i.wallHeightFt - 0.1) return no("limit", "a full-height opening isn't allowed beside Method CS-G: it needs a header (Table R602.10.4 note c)");
  if (m === "CS-G" && d && (stated?.roofCoveringPsf === undefined || stated.roofCoveringPsf > 3)) return no(stated?.roofCoveringPsf === undefined ? "inputs" : "limit", "in Seismic Design Categories D0 to D2 Method CS-G is for a roof covering of 3 psf at most (Table R602.10.4 note b): state roofCoveringPsf");

  // Its least length, by the wall's height or the portal header's.
  let h = i.wallHeightFt;
  if (portal) {
    const header = stated?.headerFt;
    if (header === undefined) return no("inputs", `Method ${m}'s least length is by the portal header's height: state headerFt, from the wall's base to the header's top`);
    if (header < head - 0.02 || header > i.wallHeightFt + 0.02) return no("limit", `the stated header top, ${header.toFixed(1)} ft, isn't between the opening's head at ${head.toFixed(1)} ft and the wall's top at ${i.wallHeightFt.toFixed(1)} ft`);
    if (header > MAX_HEADER_FT + 0.01) return no("limit", `its header top is ${header.toFixed(1)} ft up, over 10 ft (Table R602.10.5 notes c to e)`);
    if (i.wallHeightFt > MAX_PORTAL_WALL_FT + 0.01) return no("limit", `its wall is ${i.wallHeightFt.toFixed(1)} ft high, over 12 ft with a pony wall (Table R602.10.5 notes c to e)`);
    if (i.wallHeightFt - header > MAX_PONY_FT + 0.01) return no("limit", `its pony wall is ${(i.wallHeightFt - header).toFixed(1)} ft high, over the 4 ft of Table R602.10.6.4`);
    h = header;
  }
  leastIn = least(m === "ABW" ? (d ? LEAST.abwSdcD : LEAST.abw) : m === "CS-G" ? LEAST.csg : m === "PFG" ? LEAST.pfg : m === "CS-PF" ? LEAST.cspf : story.supports === "roof" ? LEAST.pfhRoof : LEAST.pfhFloor, h);
  if (leastIn === null) return no("limit", `Method ${m} isn't permitted at ${h.toFixed(1)} ft (Table R602.10.5)`);
  if (i.lengthIn < leastIn - 0.01) return no(null, `${i.lengthIn.toFixed(1)} in long, under the ${leastIn.toFixed(1)} in of Method ${m}`);

  // What holds it: read by the engineer for a wall and an opening, and refused once the model passes them.
  if (m === "ABW" || m === "PFH") {
    const hold = stated?.holdDown;
    const where = m === "ABW" ? "Table R602.10.6.1" : "Figure R602.10.6.2";
    if (!hold) return no("inputs", `state its hold-down: the force ${where} asks for, and the device's allowable load`);
    if (i.wallHeightFt > hold.wallFt + 0.02) return no("limit", `its hold-down force was read for a ${hold.wallFt} ft wall, and this is ${i.wallHeightFt.toFixed(1)} ft. Read ${where} again`);
    const floor = m === "PFH" ? PFH_HOLD_DOWN_LB : least(story.supports === "roof" ? ABW_ONE_STORY : ABW_TWO_STORY, i.wallHeightFt) ?? 0;
    if (hold.needLb < floor - 0.5) return no("limit", `its hold-down was read as ${hold.needLb} lb, and ${where} asks for ${Math.ceil(floor - 0.01)} lb at least here. Read it again`);
    if (hold.haveLb < hold.needLb) return no("limit", `its hold-down carries ${hold.haveLb} lb and ${where} asks for ${hold.needLb} lb`);
  }
  if (portal) {
    const strap = stated?.strap;
    const pony = i.wallHeightFt - h;
    if (!strap) return no("inputs", "state its header strap: the capacity Table R602.10.6.4 asks for, and the strap's allowable load");
    if (widest > strap.openingFt + 0.02 || i.wallHeightFt > strap.wallFt + 0.02 || pony > strap.ponyFt + 0.02) return no("limit", `its strap was read for an opening of ${strap.openingFt} ft, a wall of ${strap.wallFt} ft and a pony wall of ${strap.ponyFt} ft, and the walls are past that. Read Table R602.10.6.4 again`);
    if (strap.needLb < STRAP_LB) return no("limit", `its strap was read as ${strap.needLb} lb, and Table R602.10.6.4 starts at ${STRAP_LB} lb. Read it again`);
    if (strap.haveLb < strap.needLb) return no("limit", `its header strap carries ${strap.haveLb} lb and Table R602.10.6.4 asks for ${strap.needLb} lb`);
  }
  const creditIn = m === "ABW" || m === "PFH" ? 48 : m === "PFG" || (m === "CS-PF" && !d) ? 1.5 * i.lengthIn : i.lengthIn;
  return { counted: true, creditIn, leastIn, problem: null, why: creditIn === i.lengthIn ? null : m === "ABW" || m === "PFH" ? "each counts as 48 in" : "counts 1.5 times its length" };
}
