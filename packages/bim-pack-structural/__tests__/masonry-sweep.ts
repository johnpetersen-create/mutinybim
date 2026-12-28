// SPDX-License-Identifier: Apache-2.0
import type { MasonryUnit } from "../src/masonry/masonry-units";
import type { MasonryBox, MasonryLayout, MasonryWallInputs, MasonryWallResult } from "../src/masonry/masonry-wall-layout";

/** Seeded random masonry walls, and what has to hold for every one of them. */

export const IN = 25.4;

/** The same numbers for the same seed, on any machine (mulberry32). */
export function dice(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T,
    chance: (p: number) => next() < p,
  };
}
export type Dice = ReturnType<typeof dice>;

export const opening = (id: string, leftIn: number, widthIn: number, sillIn: number, heightIn: number, type = "window") => ({ id, type, mark: id.toUpperCase(), centerMm: (leftIn + widthIn / 2) * IN, widthMm: widthIn * IN, heightMm: heightIn * IN, sillMm: sillIn * IN, sillDefaulted: false });
const unit = (t: 6 | 8 | 10 | 12): MasonryUnit => ({ nominalThicknessIn: t, faceShellIn: t === 6 ? 1 : 1.25, webIn: 1, source: "test", status: "unverified" });

/** A wall from the options the first release had: any thickness, length and height, up to two openings, corners, beams, lintels, dowels and bolts. */
export function plainWall(d: Dice): MasonryWallInputs {
  const t = d.pick([6, 8, 10, 12] as const);
  const length = d.chance(0.5) ? d.int(15, 45) * 8 - 0.375 : 120 + d.next() * 240;
  const courses = d.int(12, 18);
  const holes = [];
  if (d.chance(0.7)) holes.push(opening("a", d.chance(0.5) ? d.int(4, 6) * 8 - 0.375 : 30 + d.next() * 14, d.chance(0.5) ? 32.375 : 24 + d.next() * 20, 32, 40));
  if (length > 230 && d.chance(0.6)) holes.push(opening("b", length - 90 - d.next() * 20, 32.375 + d.int(0, 1) * 8, 0, 80, "door"));
  const other = d.pick([7.625, 11.625]);
  const end = (): MasonryWallInputs["start"] => d.pick([{ kind: "free" }, { kind: "free" }, { kind: "corner", otherId: "o", otherThicknessIn: other, leads: d.chance(0.5), ...(d.chance(0.3) ? { otherCourses: 8 } : {}) }, { kind: "stop", otherId: "s", trimIn: other / 2, joint: d.chance(0.5) }] as const);
  const lintel = d.chance(0.3) ? { type: "precast" as const, courses: 1, bearingIn: 7.625, product: "SAMPLE", source: "SAMPLE" } : { courses: d.int(1, 2), bearingIn: 7.625, bars: { size: 5, count: d.int(1, 2) }, hooked: d.chance(0.3) };
  const layout: MasonryLayout = {
    unit: unit(t), jointIn: 0.375, grout: d.pick(["solid", "partial"] as const), ...(d.chance(0.9) ? { vertical: { size: d.pick([4, 5, 6]), spacingIn: d.int(2, 6) * 8, coverIn: 2 } } : {}), jambCells: d.int(0, 2),
    bondBeams: [{ at: "top" as const, bars: { size: 5, count: d.int(1, 2) } }, ...(d.chance(0.5) ? [{ at: 16, bars: { size: 4, count: 1 } }] : [])], lintel, openings: {},
    ...(d.chance(0.5) ? { dowels: { size: 5, embedIn: 9, projectIn: 24, hooked: d.chance(0.5) } } : {}), ...(d.chance(0.4) ? { anchors: { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 10 } } : {}),
  };
  return { lengthMm: length * IN, heightMm: courses * 8 * IN, thicknessMm: (t - 0.375) * IN, openings: holes, start: end(), end: end(), tees: [], layout };
}

export const overlap = (a: MasonryBox, b: MasonryBox, by = 0.05) => Math.min(a.u1, b.u1) - Math.max(a.u0, b.u0) > by && Math.min(a.v1, b.v1) - Math.max(a.v0, b.v0) > by && Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > by;
export const clashes = (list: readonly (MasonryBox & { readonly key: string })[], by?: number): string[] => {
  const sorted = [...list].sort((a, b) => a.u0 - b.u0);
  const out: string[] = [];
  for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length && sorted[j]!.u0 < sorted[i]!.u1; j++) if (overlap(sorted[i]!, sorted[j]!, by)) out.push(`${sorted[i]!.key} ${sorted[j]!.key}`);
  return out;
};
const cross = (a: readonly (MasonryBox & { readonly key: string })[], b: readonly (MasonryBox & { readonly key: string })[]) => a.flatMap((x) => b.filter((y) => overlap(x, y)).map((y) => `${x.key} ${y.key}`));

/** What is wrong with a laid wall: pieces or grout in one place, two parts with one name, anything in an opening or a movement joint. */
export function faults(input: MasonryWallInputs, r: MasonryWallResult): string[] {
  const out = [...clashes(r.units).map((x) => `units ${x}`), ...clashes(r.grout).map((x) => `grout ${x}`), ...clashes(r.bars.filter((b) => !["bond_beam", "lintel", "corner_bar", "tie_bar"].includes(b.role))).map((x) => `bars ${x}`)];
  const keys = [...r.units, ...r.bars, ...r.grout].map((x) => x.key);
  if (new Set(keys).size !== keys.length) out.push("two parts share a key");
  const all = [...r.units, ...r.grout, ...r.bars];
  for (const o of input.openings) {
    const hole = { key: o.id, u0: o.centerMm - o.widthMm / 2, u1: o.centerMm + o.widthMm / 2, v0: -500, v1: 500, z0: o.sillMm + 10, z1: o.sillMm + o.heightMm - 10 };
    out.push(...cross([hole], all).map((x) => `opening ${x}`));
  }
  if (r.units.some((u) => u.lengthIn > 15.63 && u.kind !== "precast_lintel")) out.push("a piece longer than a unit");
  return out;
}
