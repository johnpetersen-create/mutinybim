// SPDX-License-Identifier: Apache-2.0
import { SDPWS_FTAO_MIN_PIER_FT, SDPWS_PERFORATED, wallAspectLimit } from "./sdpws";

/**
 * A shear wall with openings designed as one wall, the pure part: the
 * perforated wall of SDPWS-2021 4.3.2.3 and 4.3.5.6, and force transfer
 * around openings (4.3.2.2) by the Diekmann method as APA publishes it.
 *
 * Diekmann's method is one rational analysis among several SDPWS allows. It
 * is worked here only for what it describes: windows of one head height and
 * one sill height, sheathed above and below, with a pier at each end. A door,
 * or openings of unequal height, is refused. The tests reproduce APA's worked
 * example (form T555).
 *
 * Lengths are in feet, forces in pounds, for a unit force where noted.
 */

/** A clear opening, along the wall from its first pier's start and up from its base. */
export interface WallOpening { readonly u0: number; readonly u1: number; readonly sill: number; readonly head: number }

export type WallMethod = "segmented" | "perforated" | "ftao";

export interface PerforatedWall {
  readonly ok: true;
  /** The full-height pieces: their length and the length that counts (0 over the limit, 2b²/h over 2:1). */
  readonly pieces: readonly { readonly u0: number; readonly u1: number; readonly counts: number }[];
  readonly sumB: number;
  readonly co: number;
  /** Co times the summed lengths: the wall's force over this is its greatest unit shear (Eq. 4.3-9). */
  readonly effectiveFt: number;
}
export type MethodRefused = { readonly ok: false; readonly why: string };

const EPS = 1e-6;

function piecesOf(lengthFt: number, openings: readonly WallOpening[]): { readonly u0: number; readonly u1: number }[] {
  const out: { u0: number; u1: number }[] = [];
  let at = 0;
  for (const o of [...openings].sort((a, b) => a.u0 - b.u0)) {
    if (o.u0 > at + EPS) out.push({ u0: at, u1: o.u0 });
    at = Math.max(at, o.u1);
  }
  if (lengthFt > at + EPS) out.push({ u0: at, u1: lengthFt });
  return out;
}

/** Eq. 4.3-6 from areas. Benchmarked on Table 4.3.5.6. */
export const openingFactor = (wallArea: number, openingArea: number, fullHeightArea: number): number => Math.min(1, wallArea / (3 * openingArea + fullHeightArea));

export function perforatedWall(lengthFt: number, heightFt: number, openings: readonly WallOpening[], blocked: boolean): PerforatedWall | MethodRefused {
  if (heightFt > SDPWS_PERFORATED.maxHeightFt + EPS) return { ok: false, why: `it is ${heightFt.toFixed(1)} ft high and a perforated wall may be at most ${SDPWS_PERFORATED.maxHeightFt} ft (SDPWS 4.3.2.3)` };
  if (!openings.length) return { ok: false, why: "it has no opening: design it as a full-height wall" };
  const limit = wallAspectLimit(blocked);
  const pieces = piecesOf(lengthFt, openings).map((p) => {
    const b = p.u1 - p.u0;
    const aspect = heightFt / b;
    return { ...p, counts: aspect > limit + 1e-9 ? 0 : aspect > 2 + 1e-9 ? (b * 2 * b) / heightFt : b };
  });
  const first = pieces[0];
  const last = pieces[pieces.length - 1];
  if (!first || !last || first.u0 > EPS || last.u1 < lengthFt - EPS || !first.counts || !last.counts) return { ok: false, why: `it has no full-height segment within ${limit}:1 at each end (SDPWS 4.3.2.3(2), 4.3.3.4)` };
  const sumB = pieces.reduce((t, p) => t + p.counts, 0);
  const co = openingFactor(lengthFt * heightFt, openings.reduce((t, o) => t + (o.u1 - o.u0) * (o.head - o.sill), 0), pieces.reduce((t, p) => t + (p.u1 - p.u0), 0) * heightFt);
  return { ok: true, pieces, sumB, co, effectiveFt: co * sumB };
}

export interface FtaoWall {
  readonly ok: true;
  readonly openingHeightFt: number;
  /** For a unit force on the wall, per foot: each pier beside its openings, and above its corner zones. */
  readonly piers: readonly { readonly u0: number; readonly u1: number; readonly aspect: number; readonly shear: number; readonly corner: number }[];
  /** Above and below every opening, for a unit force, per foot. */
  readonly bandShear: number;
  /** The strap force at each opening's corner on each side, for a unit force. */
  readonly straps: readonly { readonly opening: number; readonly side: "start" | "end"; readonly force: number }[];
  /** The end hold-down's lateral part for a unit force: h/L. */
  readonly holdDown: number;
}

/** The Diekmann method for a unit force along the wall's top. */
export function ftaoWall(lengthFt: number, heightFt: number, openings: readonly WallOpening[], blocked: boolean): FtaoWall | MethodRefused {
  const os = [...openings].sort((a, b) => a.u0 - b.u0);
  const first = os[0];
  if (!first) return { ok: false, why: "it has no opening to transfer force around: design it as a full-height wall" };
  const limit = wallAspectLimit(blocked);
  if (heightFt / lengthFt > limit + 1e-9) return { ok: false, why: `the wall with its openings is ${(heightFt / lengthFt).toFixed(2)}:1, over ${limit}:1 (SDPWS 4.3.3.3)` };
  const LEVEL = 1 / 12;
  if (os.some((o) => o.sill < LEVEL)) return { ok: false, why: "an opening reaches the floor: this analysis needs sheathing below every opening. Use a perforated or segmented wall, or a rational analysis outside this system" };
  if (os.some((o) => heightFt - o.head < LEVEL)) return { ok: false, why: "an opening reaches the top of the wall: this analysis needs sheathing above every opening" };
  if (os.some((o) => Math.abs(o.sill - first.sill) > LEVEL || Math.abs(o.head - first.head) > LEVEL)) return { ok: false, why: "its openings have different head or sill heights, which this analysis does not describe" };
  const pieces = piecesOf(lengthFt, os);
  if (pieces.length !== os.length + 1) return { ok: false, why: "it has no full-height pier at each end and between openings (SDPWS 4.3.2.2(3))" };
  const clear = first.head - first.sill;
  for (const p of pieces) {
    const b = p.u1 - p.u0;
    if (b < SDPWS_FTAO_MIN_PIER_FT - EPS) return { ok: false, why: `a pier is ${b.toFixed(2)} ft long, under ${SDPWS_FTAO_MIN_PIER_FT} ft (SDPWS 4.3.2.2(2))` };
    if (clear / b > limit + 1e-9) return { ok: false, why: `a pier is ${(clear / b).toFixed(2)}:1 beside its opening, over ${limit}:1 (SDPWS 4.3.3.3)` };
  }
  const holdDown = heightFt / lengthFt;
  const bandShear = holdDown / (heightFt - clear);
  const len = (i: number) => { const p = pieces[i]; return p ? p.u1 - p.u0 : 0; };
  const straps: { opening: number; side: "start" | "end"; force: number }[] = [];
  // Each opening's boundary force, and the length of opening each neighbour carries, split by the piers' lengths.
  const piers = pieces.map((p) => ({ ...p, tributary: 0, strap: 0 }));
  os.forEach((o, i) => {
    const lo = o.u1 - o.u0;
    const both = len(i) + len(i + 1);
    for (const [side, k] of [["start", i], ["end", i + 1]] as const) {
      const pier = piers[k];
      if (!pier) continue;
      const force = (bandShear * lo * len(k)) / both;
      straps.push({ opening: i, side, force });
      pier.tributary += (lo * len(k)) / both;
      pier.strap += force;
    }
  });
  return {
    ok: true, openingHeightFt: clear, bandShear, straps, holdDown,
    piers: piers.map((p) => {
      const b = p.u1 - p.u0;
      const shear = (b + p.tributary) / (lengthFt * b);
      return { u0: p.u0, u1: p.u1, aspect: clear / b, shear, corner: Math.abs(shear * b - p.strap) / b };
    }),
  };
}

/** The most any foot of the wall's sheathing carries for a unit force, each part raised by its own aspect factor. */
export function ftaoGoverning(w: FtaoWall): { readonly shear: number; readonly where: string } {
  const parts = [
    { shear: w.bandShear, where: "above and below the openings" },
    ...w.piers.flatMap((p, i) => [
      { shear: p.shear / (p.aspect > 2 + 1e-9 ? 1.25 - 0.125 * p.aspect : 1), where: `pier ${i + 1}${p.aspect > 2 + 1e-9 ? ` (raised for its ${p.aspect.toFixed(2)}:1, 4.3.3.2)` : ""}` },
      { shear: p.corner, where: `the corner zone of pier ${i + 1}` },
    ]),
  ];
  return parts.reduce((a, p) => (p.shear > a.shear ? p : a));
}
