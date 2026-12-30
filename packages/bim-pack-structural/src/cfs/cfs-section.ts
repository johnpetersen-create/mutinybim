// SPDX-License-Identifier: Apache-2.0
import { frozenShape, keptBySection } from "./cfs-kept";

/**
 * Cold-formed steel sections: read a designation and work out its dimensions
 * and gross properties. Lengths are inches and areas square inches here; the
 * model side converts at its own edge.
 *
 * A designation such as 600S162-54 fixes the web depth (6.00 in), the kind (S,
 * a stud or joist with lips), the flange (1.62 names 1-5/8 in) and the least
 * base-steel thickness in mils. It does not fix the lip or the bend radius, so
 * those follow the industry convention and say so. A manufacturer's own
 * dimensions win when someone enters them with their source.
 */

export type CfsKind = "stud" | "track" | "channel" | "furring" | "angle" | "strap";

/** Where a number came from. Only "entered" names a document. */
export type CfsBasis = "designation" | "convention" | "entered";

export interface CfsShape {
  designation: string;
  kind: CfsKind;
  /** Out-to-out web depth. A track adds two thicknesses and a bend radius to its
   * inside depth, as the published property tables do. */
  depthIn: number;
  /** The web as it is ordered: a stud's out to out, a track's inside its flanges. The entered one where there is one. */
  webIn: number;
  flangeIn: number;
  /** Zero for a track, channel, angle or strap. */
  lipIn: number;
  mils: number;
  /** The base-steel thickness used in design: the least thickness over 0.95. */
  thicknessIn: number;
  /** Inside bend radius. */
  radiusIn: number;
  basis: { depth: CfsBasis; flange: CfsBasis; lip: CfsBasis; radius: CfsBasis; thickness: CfsBasis };
}

export interface CfsEnteredDimensions {
  /** The web a maker rolls: out to out, or inside a track's flanges. A metric 89 mm web is not a 3-1/2 in one. */
  webIn?: number;
  flangeIn?: number;
  lipIn?: number;
  radiusIn?: number;
  thicknessIn?: number;
}

/** The thicknesses the framing trade rolls, in mils. */
export const CFS_MILS = [18, 27, 30, 33, 43, 54, 68, 97, 118] as const;

/** Least base-steel thickness by mils; the design thickness is this over 0.95. */
const DESIGN_THICKNESS: Readonly<Record<number, number>> = {
  18: 0.0188, 27: 0.0283, 30: 0.0312, 33: 0.0346, 43: 0.0451,
  54: 0.0566, 68: 0.0713, 97: 0.1017, 118: 0.1242,
};

/** Flange codes are truncated hundredths of an inch: 162 names 1.625. */
const FLANGE: Readonly<Record<string, number>> = {
  "050": 0.5, "125": 1.25, "137": 1.375, "150": 1.5, "162": 1.625, "200": 2,
  "250": 2.5, "300": 3, "350": 3.5,
};
const STUD_LIP: Readonly<Record<string, number>> = {
  "125": 0.1875, "137": 0.375, "162": 0.5, "200": 0.625, "250": 0.625, "300": 0.625, "350": 1,
};
const KIND: Readonly<Record<string, CfsKind>> = {
  S: "stud", T: "track", U: "channel", F: "furring", L: "angle",
};
const EIGHTHS: Readonly<Record<number, number>> = { 12: 0.125, 37: 0.375, 62: 0.625, 87: 0.875 };

/** Depths are truncated hundredths too: 362 names 3.625. */
function hundredths(code: string): number {
  const n = Number(code);
  return Math.floor(n / 100) + (EIGHTHS[n % 100] ?? (n % 100) / 100);
}

export type CfsParse = { ok: true; shape: CfsShape } | { ok: false; reason: string };

/** Read a designation. A form it does not know is refused, never guessed. */
export function parseCfsDesignation(text: string, entered: CfsEnteredDimensions = {}): CfsParse {
  // Text is quoted, so that no designation reads as another one with sizes after it.
  const sizes: [string, unknown][] = Object.entries(entered);
  const key = [text, ...sizes.flat()].map((x) => (typeof x === "string" ? JSON.stringify(x) : String(x))).join();
  const had = parses.get(key);
  if (had) return had;
  const read = parseSection(text, entered);
  if (read.ok) frozenShape(read.shape);
  if (parses.size >= 1000) parses.clear();
  parses.set(key, Object.freeze(read));
  return read;
}

/** One designation with the same sizes entered is one section, the same object each time: what is worked out for it is kept by it (`cfs-kept.ts`). */
const parses = new Map<string, CfsParse>();

function parseSection(text: string, entered: CfsEnteredDimensions): CfsParse {
  const designation = text.trim().toUpperCase();
  // A web under 1 in keeps its leading zero (075U050-54). A four-digit web never has one.
  const m = /^(0\d{2}|[1-9]\d{2,3})([STUFL])(\d{3})-(\d{2,3})$/.exec(designation);
  if (!m) {
    return { ok: false, reason: `"${text}" is not a cold-formed steel designation. Write the web depth, kind, flange and mils, such as 600S162-54.` };
  }
  const [, webCode = "", letter = "", flangeCode = "", milCode = ""] = m;
  const kind = KIND[letter] ?? "stud";
  const mils = Number(milCode);
  const tabulated = DESIGN_THICKNESS[mils];
  if (tabulated === undefined || milCode !== String(mils)) {
    return { ok: false, reason: `${designation}: ${milCode} mil is not a thickness this knows (${CFS_MILS.join(", ")}).` };
  }
  const flangeIn = entered.flangeIn ?? FLANGE[flangeCode] ?? hundredths(flangeCode);
  if (!(flangeIn >= 0.5)) return { ok: false, reason: `${designation}: the flange is under 1/2 in.` };
  const conventionLip = STUD_LIP[flangeCode];
  const lipIn = kind === "stud" ? (entered.lipIn ?? conventionLip) : 0;
  if (lipIn === undefined) {
    return { ok: false, reason: `${designation}: no usual lip goes with a ${flangeIn} in flange. Enter the lip and its source.` };
  }
  for (const [name, value] of Object.entries(entered)) {
    if (value !== undefined && !(Number.isFinite(value) && value > 0)) {
      return { ok: false, reason: `${designation}: the entered ${name} must be more than zero.` };
    }
  }
  const t = entered.thicknessIn ?? tabulated;
  // The trade's tables use the larger of 3/32 in and twice the thickness, less
  // half a thickness for thin steel.
  const usualRadius = mils <= 43 ? 3 / 32 - t / 2 : 1.5 * t;
  const web = entered.webIn ?? hundredths(webCode);
  const shape: CfsShape = {
    designation,
    kind,
    depthIn: kind === "track" ? web + 2 * t + (entered.radiusIn ?? usualRadius) : web,
    webIn: web,
    flangeIn,
    lipIn,
    mils,
    thicknessIn: t,
    radiusIn: entered.radiusIn ?? usualRadius,
    basis: {
      depth: entered.webIn === undefined ? "designation" : "entered",
      flange: entered.flangeIn === undefined ? "designation" : "entered",
      lip: entered.lipIn === undefined ? "convention" : "entered",
      radius: entered.radiusIn === undefined ? "convention" : "entered",
      thickness: entered.thicknessIn === undefined ? "designation" : "entered",
    },
  };
  const bad = shapeProblem(shape);
  return bad ? { ok: false, reason: `${designation}: ${bad}` } : { ok: true, shape };
}

function shapeProblem(s: CfsShape): string | null {
  const corner = s.thicknessIn + s.radiusIn;
  if (s.depthIn <= 2 * corner) return "the web has no flat between its bends.";
  if (s.flangeIn <= (s.lipIn > 0 ? 2 : 1) * corner) return "the flange has no flat between its bends.";
  if (s.lipIn > 0 && s.lipIn <= corner) return "the lip is shorter than its bend.";
  if (2 * s.lipIn >= s.depthIn) return "the lips meet.";
  return null;
}

/** The parts of a C or a track, along the middle of the steel. */
export interface CfsFlats {
  /** Flat width of the web, flange and lip. */
  web: number;
  flange: number;
  lip: number;
  corner: number;
  /** Mid-thickness length of one 90 degree bend, and its centroid from the bend's centre. */
  arc: number;
  arcCentroid: number;
  arcOwn: number;
  corners: 2 | 4;
}

export function cfsFlats(s: CfsShape): CfsFlats {
  const { thicknessIn: t, radiusIn: r } = s;
  const mid = r + t / 2;
  const lipped = s.lipIn > 0;
  return {
    web: s.depthIn - 2 * (r + t),
    flange: s.flangeIn - (lipped ? 2 : 1) * (r + t),
    lip: lipped ? s.lipIn - r - t : 0,
    corner: r + t,
    arc: (Math.PI / 2) * mid,
    arcCentroid: (2 / Math.PI) * mid,
    arcOwn: (Math.PI / 4 - 2 / Math.PI) * mid ** 3,
    corners: lipped ? 4 : 2,
  };
}

export interface CfsGross {
  areaIn2: number;
  weightLbPerFt: number;
  ixIn4: number;
  sxIn3: number;
  rxIn: number;
  iyIn4: number;
  ryIn: number;
  /** Web middle to centroid, and web middle to shear centre on the other side. */
  centroidIn: number;
  mIn: number;
  /** Shear centre to centroid, negative by the standard's sign. */
  xoIn: number;
  roIn: number;
  beta: number;
  jIn4: number;
  cwIn6: number;
}

export const STEEL_LB_PER_IN3 = 490 / 1728;

/** The one spelling of a designation: two that differ only in case or outer spaces are the same section. */
export const designationKey = (designation: string): string => designation.trim().toUpperCase();

/** How far a stud's web may be over its track's before it doesn't go in, and under it before it is loose: the web tolerances of AISI S240-15 Table A5-1, which S240-20 prints as Table A5-3. */
const TIGHT_IN = 1 / 32;
const LOOSE_IN = 1 / 8;

/** Whether a stud goes in a track, by the webs they are rolled to, or why not. The digits of a designation don't settle it: a metric product and an inch one can share them. */
export function studTrackMisfit(stud: CfsShape, track: CfsShape): string | null {
  const over = stud.webIn - track.webIn;
  if (over <= TIGHT_IN + 1e-6 && over >= -LOOSE_IN - 1e-6) return null;
  const say = (s: CfsShape) => `${+s.webIn.toFixed(3)} in${s.basis.depth === "entered" ? " as entered" : ""}`;
  return `${track.designation} track is not made for ${stud.designation} studs. The stud is ${say(stud)} deep and the track is ${say(track)} between its flanges${track.basis.depth === "entered" && over < 0 ? ". A track's web printed outside to outside goes in less twice its thickness" : ""}`;
}

/**
 * Gross properties of a C or track by the linear method: each flat and bend is
 * a line at mid-thickness. The shear centre and warping constant take square
 * corners, as the trade's published tables do.
 */
export const cfsGross = (s: CfsShape): CfsGross => keptGross(s, undefined);
const keptGross = keptBySection((s): CfsGross => grossOf(s));
function grossOf(s: CfsShape): CfsGross {
  if (s.kind !== "stud" && s.kind !== "track" && s.kind !== "channel") {
    throw new RangeError(`${s.designation}: properties are worked out for C-shapes and tracks only.`);
  }
  const t = s.thicknessIn;
  const f = cfsFlats(s);
  const D = s.depthIn;
  const bendY = D / 2 - f.corner + f.arcCentroid;
  const lipY = D / 2 - f.corner - f.lip / 2;
  const length = f.web + 2 * f.flange + 2 * f.lip + f.corners * f.arc;
  const ix =
    f.web ** 3 / 12 + 2 * f.flange * (D / 2 - t / 2) ** 2 +
    2 * (f.lip ** 3 / 12 + f.lip * lipY ** 2) + f.corners * (f.arcOwn + f.arc * bendY ** 2);
  // Distances from the middle of the web, along the flange.
  const near = f.corner - t / 2 - f.arcCentroid;
  const flangeX = f.corner - t / 2 + f.flange / 2;
  const far = s.flangeIn - t / 2 - f.corner + f.arcCentroid;
  const lipX = s.flangeIn - t;
  const farBends = f.corners === 4 ? 2 : 0;
  const first = 2 * f.arc * near + 2 * f.flange * flangeX + farBends * f.arc * far + 2 * f.lip * lipX;
  const second =
    2 * (f.arcOwn + f.arc * near ** 2) + 2 * (f.flange ** 3 / 12 + f.flange * flangeX ** 2) +
    farBends * (f.arcOwn + f.arc * far ** 2) + 2 * f.lip * lipX ** 2;
  const centroid = first / length;
  const area = length * t;
  const Ix = ix * t;
  const Iy = (second - length * centroid ** 2) * t;

  const a = D - t;
  const b = s.flangeIn - (s.lipIn > 0 ? t : t / 2);
  const c = s.lipIn > 0 ? s.lipIn - t / 2 : 0;
  const m = (b * (3 * a * a * b + c * (6 * a * a - 8 * c * c))) /
    (a ** 3 + 6 * a * a * b + c * (8 * c * c - 12 * a * c + 6 * a * a));
  const cw = ((a * a * b * b * t) / 12) *
    (2 * a ** 3 * b + 3 * a * a * b * b + 48 * c ** 4 + 112 * b * c ** 3 + 8 * a * c ** 3 +
      48 * a * b * c * c + 12 * a * a * c * c + 12 * a * a * b * c + 6 * a ** 3 * c) /
    (6 * a * a * b + (a + 2 * c) ** 3 - 24 * a * c * c);
  const rx = Math.sqrt(Ix / area);
  const ry = Math.sqrt(Iy / area);
  const xo = -(centroid + m);
  const ro = Math.sqrt(rx ** 2 + ry ** 2 + xo ** 2);
  return {
    areaIn2: area, weightLbPerFt: area * 12 * STEEL_LB_PER_IN3,
    ixIn4: Ix, sxIn3: Ix / (D / 2), rxIn: rx, iyIn4: Iy, ryIn: ry,
    centroidIn: centroid, mIn: m, xoIn: xo, roIn: ro, beta: 1 - (xo / ro) ** 2,
    jIn4: (length * t ** 3) / 3, cwIn6: cw,
  };
}

/**
 * The sections the framing trade commonly rolls: webs, flanges and mils with no
 * maker. A list to try, not a statement that anyone stocks them.
 */
const GENERIC: readonly (readonly [families: readonly string[], mils: readonly number[]])[] = [
  [["350S162", "550S162", "350T125", "550T125"], [33, 43, 54, 68]],
  [["800S162", "800T125"], [33, 43, 54, 68, 97]],
  [["1000S162", "1200S162", "1000T125"], [43, 54, 68, 97]],
  [["1200T125"], [54, 68, 97]],
  [["362S162", "600S162", "362T125", "600T125"], [33, 43, 54, 68]],
  [["150U050"], [54]],
];

export interface CfsGenericSection { readonly shape: CfsShape; readonly gross: CfsGross; readonly customaryFyKsi: 33 | 50 }

/** Each common section with its dimensions, where each came from, and gross properties. The yield strength is the trade's custom: state the project's own. */
export function cfsGenericSections(): CfsGenericSection[] {
  return GENERIC.flatMap(([families, mils]) => families.flatMap((family) => mils.flatMap((mil): CfsGenericSection[] => {
    const p = parseCfsDesignation(`${family}-${mil}`);
    return p.ok ? [{ shape: p.shape, gross: cfsGross(p.shape), customaryFyKsi: mil >= 54 ? 50 : 33 }] : [];
  })));
}
