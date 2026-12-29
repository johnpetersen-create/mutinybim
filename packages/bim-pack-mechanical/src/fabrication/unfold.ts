// SPDX-License-Identifier: Apache-2.0
import { dot3, len3, scale3, stockSizeText, sub3, unit3, type FittingBody, type RunPoint, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import type { FlatPattern } from "@permitzip/bim-kernel/formats";
import type { DuctCutListSpec } from "./record";

/**
 * Rectangular duct laid flat. The sheet is measured at the modeled size with no
 * bend deduction, and every blank is drawn looking at the outside of the duct.
 *
 * - A straight joint is one wrap: four sides, three corner bends, and the seam
 *   at the fourth corner.
 * - A transition is four flat sides. The top and bottom carry the seam pockets,
 *   the left and right the flanges that go into them.
 *
 * The connector sheet runs along each side only, between the corner notches, so
 * it never folds round a corner. The seam sheet runs the length of the body and
 * stops where the connector starts.
 */

export type BlankShape = Pick<FlatPattern, "outline" | "slits" | "bends" | "markAt" | "markRoom">;
type Allowances = Pick<DuctCutListSpec, "seam" | "connector">;
type Segment = readonly [Vec2, Vec2];

const v = (x: number, y: number): Vec2 => ({ x, y });

/** Drop a point that repeats the one before it, or sits on the straight between its neighbours. */
function tidy(points: readonly Vec2[]): Vec2[] {
  const distinct = points.filter((p, i) => {
    const q = points[(i + points.length - 1) % points.length] ?? p;
    return Math.hypot(p.x - q.x, p.y - q.y) > 1e-6;
  });
  return distinct.filter((p, i) => {
    const a = distinct[(i + distinct.length - 1) % distinct.length] ?? p;
    const b = distinct[(i + 1) % distinct.length] ?? p;
    return Math.abs((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)) > 1e-6 * Math.hypot(b.x - a.x, b.y - a.y);
  });
}

/** The narrowest side these notches fit, or why they don't. */
function notchIssue(narrowestMm: number, { connector }: Allowances, units?: UnitSystem): string | null {
  return connector.allowanceMm > 0 && 2 * connector.cornerNotchMm >= narrowestMm
    ? `the two corner notches take up the whole of its ${stockSizeText(narrowestMm, units)} side. Use a smaller notch`
    : null;
}

export function straightBlank(size: { readonly width: number; readonly height: number }, lengthMm: number, allow: Allowances, units?: UnitSystem): BlankShape | string {
  const issue = notchIssue(Math.min(size.width, size.height), allow, units);
  if (issue) return issue;
  const { pocketMm, flangeMm } = allow.seam;
  const a = allow.connector.allowanceMm;
  const n = a > 0 ? allow.connector.cornerNotchMm : 0;
  const corners = [0, size.width, size.width + size.height, 2 * size.width + size.height, 2 * (size.width + size.height)];
  const sides = corners.slice(1).map((right, i) => [corners[i] ?? 0, right] as const);
  const girth = 2 * (size.width + size.height);
  // A slit corner leaves the strips touching, so the edge runs straight past it.
  const strips = n === 0 ? [[0, girth] as const] : sides;
  const bottom = strips.flatMap(([l, r]) => [v(l + n, 0), v(l + n, -a), v(r - n, -a), v(r - n, 0)]);
  const outline = tidy([
    v(-pocketMm, 0), ...bottom, v(girth + flangeMm, 0),
    v(girth + flangeMm, lengthMm), ...bottom.map((p) => v(p.x, lengthMm - p.y)).reverse(), v(-pocketMm, lengthMm),
  ]);
  const inner = corners.slice(1, -1);
  const slits: Segment[] = a > 0 && n === 0 ? inner.flatMap((x): Segment[] => [[v(x, -a), v(x, 0)], [v(x, lengthMm), v(x, lengthMm + a)]]) : [];
  const folds = [...(pocketMm > 0 ? [0] : []), ...inner, ...(flangeMm > 0 ? [girth] : [])];
  const ends = a > 0 ? sides.flatMap(([l, r]): Segment[] => [[v(l + n, 0), v(r - n, 0)], [v(l + n, lengthMm), v(r - n, lengthMm)]]) : [];
  return {
    outline,
    slits,
    bends: [...folds.map((x): Segment => [v(x, 0), v(x, lengthMm)]), ...ends],
    markAt: v(size.width / 2, lengthMm / 2),
    markRoom: { width: size.width * 0.9, height: lengthMm * 0.6 },
  };
}

/**
 * Develop a cylinder at the mid-thickness neutral surface (C = πD).
 * The sheet rolls continuously between the two seam lines. Plain ends
 * receive separate couplings without adding sheet or cutting notches.
 */
export function roundBlank(diameterMm: number, lengthMm: number, spec: DuctCutListSpec): { shape: BlankShape; neutralDiameterMm: number } | string {
  const { round, seam, connector, sheet } = spec;
  if (!round || round.seam !== "longitudinal" || /spiral|helical/i.test(seam.name))
    return "only a longitudinal seam can be developed here. Order spiral duct separately";
  if (round.ends !== "plain" || connector.allowanceMm !== 0 || connector.cornerNotchMm !== 0)
    return "round joints require plain ends and separate couplings. Set both connector additions to zero";
  if (lengthMm < round.minimumJointLengthMm || lengthMm > spec.jointLengthMm)
    return "the finished length is outside the shop's joint limits. Revise the split";
  const t = sheet.thicknessMm;
  const neutralDiameterMm = diameterMm + (round.diameter === "inside" ? t : round.diameter === "outside" ? -t : 0);
  if (neutralDiameterMm <= t) return "the sheet leaves no clear inside diameter";
  const wrap = Math.PI * neutralDiameterMm;
  const { pocketMm, flangeMm } = seam;
  if (pocketMm <= 0 || flangeMm <= 0 || pocketMm + flangeMm >= wrap)
    return "give both longitudinal seam allowances, totaling less than one wrap";
  if (wrap + pocketMm + flangeMm > round.maxBlankWidthMm) return "the wrap with its seam exceeds the available sheet width";
  const right = wrap + flangeMm;
  return { neutralDiameterMm, shape: {
    outline: [v(-pocketMm, 0), v(right, 0), v(right, lengthMm), v(-pocketMm, lengthMm)],
    bends: [[v(0, 0), v(0, lengthMm)], [v(wrap, 0), v(wrap, lengthMm)]],
    slits: [],
    markAt: v(wrap / 2, lengthMm / 2),
    markRoom: { width: wrap * 0.9, height: lengthMm * 0.6 },
  } };
}

/** One flat side with two level ends: `near` along the bottom from 0, `far` along the top from `shift`. */
export interface FlatSide {
  readonly name: "top" | "right" | "bottom" | "left";
  readonly nearMm: number;
  readonly farMm: number;
  readonly shiftMm: number;
  readonly heightMm: number;
}

/**
 * The four sides of a lofted body between two rectangles, going round it as
 * seen from outside, or why they aren't flat. Left and right are read looking
 * from the near end to the far end.
 */
export function transitionSides(body: Pick<FittingBody, "tubes">): readonly FlatSide[] | string {
  const [near, far] = body.tubes[0]?.rings ?? [];
  if (body.tubes.length !== 1 || body.tubes[0]?.rings.length !== 2 || !near || !far) return "its body isn't one piece between two ends";
  if (near.shape !== "rect" || far.shape !== "rect") return "it isn't rectangular at both ends";
  if (len3(sub3(far.center, near.center)) < 1) return "its two ends are the same place, so it has no length";
  // The width axis may point to either side of the flow. Going round from its left keeps every side seen from outside, not mirrored.
  const [t, p, q] = [sub3(far.center, near.center), near.a, near.b];
  const hand = t.x * (p.y * q.z - p.z * q.y) + t.y * (p.z * q.x - p.x * q.z) + t.z * (p.x * q.y - p.y * q.x) < 0 ? -1 : 1;
  const signs = [[hand, 1], [-hand, 1], [-hand, -1], [hand, -1]] as const;
  const cornersOf = (r: typeof near) => signs.map(([a, b]): RunPoint => ({ x: r.center.x + a * r.a.x + b * r.b.x, y: r.center.y + a * r.a.y + b * r.b.y, z: r.center.z + a * r.a.z + b * r.b.z }));
  const n = cornersOf(near);
  const f = cornersOf(far);
  const sides: FlatSide[] = [];
  for (const [i, name] of (["top", "right", "bottom", "left"] as const).entries()) {
    const j = (i + 1) % 4;
    const [n0, n1, f0, f1] = [n[i], n[j], f[i], f[j]];
    if (!n0 || !n1 || !f0 || !f1) return "it has a corner missing";
    const along = unit3(sub3(n1, n0));
    if (len3(sub3(unit3(sub3(f1, f0)), along)) > 1e-6) return "its ends are turned from each other, so its sides aren't flat";
    const up = sub3(f0, n0);
    const shiftMm = dot3(up, along);
    sides.push({ name, nearMm: len3(sub3(n1, n0)), farMm: len3(sub3(f1, f0)), shiftMm, heightMm: len3(sub3(up, scale3(along, shiftMm))) });
  }
  return sides;
}

export function sideBlank(side: FlatSide, allow: Allowances, units?: UnitSystem): BlankShape | string {
  const { nearMm, farMm, shiftMm, heightMm } = side;
  const issue = notchIssue(Math.min(nearMm, farMm), allow, units);
  if (issue) return issue;
  const seam = side.name === "top" || side.name === "bottom" ? allow.seam.pocketMm : allow.seam.flangeMm;
  const a = allow.connector.allowanceMm;
  const n = a > 0 ? allow.connector.cornerNotchMm : 0;
  // The seam strip keeps its width square to a sloped edge, so it is wider measured along the end.
  const rightRun = shiftMm + farMm - nearMm;
  const l = (seam * Math.hypot(shiftMm, heightMm)) / heightMm;
  const r = (seam * Math.hypot(rightRun, heightMm)) / heightMm;
  const top = shiftMm + farMm;
  const folds: Segment[] = seam > 0 ? [[v(0, 0), v(shiftMm, heightMm)], [v(nearMm, 0), v(top, heightMm)]] : [];
  const ends: Segment[] = a > 0 ? [[v(n, 0), v(nearMm - n, 0)], [v(shiftMm + n, heightMm), v(top - n, heightMm)]] : [];
  return {
    outline: tidy([
      v(-l, 0), v(n, 0), v(n, -a), v(nearMm - n, -a), v(nearMm - n, 0), v(nearMm + r, 0),
      v(top + r, heightMm), v(top - n, heightMm), v(top - n, heightMm + a), v(shiftMm + n, heightMm + a), v(shiftMm + n, heightMm), v(shiftMm - l, heightMm),
    ]),
    slits: [],
    bends: [...folds, ...ends],
    markAt: v((nearMm + top + shiftMm) / 4, heightMm / 2),
    // Half the smaller end keeps the words inside a side that leans.
    markRoom: { width: Math.min(nearMm, farMm) * 0.5, height: heightMm * 0.5 },
  };
}
