// SPDX-License-Identifier: Apache-2.0
import { byCase, TRANSFER_CASES, type CaseForces, type TransferResult } from "./transfer-engine";

/**
 * What live load on some spans and not others adds to a support, in a gravity
 * path with continuous or cantilevered members: each wall, post, header jamb,
 * stud pack, foundation and handoff whose load is heavier with live load left
 * off another span than with every span loaded.
 */
export interface PatternedSupport {
  readonly kind: "wall" | "post" | "header" | "pack" | "foundation" | "handoff";
  readonly id: string;
  readonly label: string;
  /** With every span loaded. */
  readonly full: CaseForces;
  /** With live load left off wherever that makes this heavier. */
  readonly heaviest: CaseForces;
}

/** A difference smaller than 1 lb, or than 1 percent of the load, is not worth a row. */
const LEAST_N = 4.4482216152605;
const LEAST_SHARE = 0.01;
const heavier = (full: CaseForces, heaviest: CaseForces) => TRANSFER_CASES.some((c) => heaviest[c] - full[c] > Math.max(LEAST_N, LEAST_SHARE * Math.abs(full[c])));

export function patternedSupports(full: TransferResult, heaviest: TransferResult): readonly PatternedSupport[] {
  if (full === heaviest) return [];
  const all = (r: TransferResult): Omit<PatternedSupport, "full">[] => [
    ...r.walls.flatMap((w) => [
      { kind: "wall" as const, id: w.id, label: w.label, heaviest: w.received },
      ...w.headers.map((h) => ({ kind: "header" as const, id: `${w.id}/${h.openingId}`, label: `${h.label} in ${w.label}, heavier jamb`, heaviest: byCase((c) => Math.max(h.reactions[0][c], h.reactions[1][c])) })),
      ...w.packs.map((p) => ({ kind: "pack" as const, id: `${w.id}/${p.packId}`, label: `${p.label} in ${w.label}`, heaviest: p.load })),
    ]),
    ...r.posts.map((p) => ({ kind: "post" as const, id: p.id, label: p.label, heaviest: p.load })),
    ...r.foundations.map((f) => ({ kind: "foundation" as const, id: f.id, label: f.label, heaviest: f.load })),
    ...r.handoffs.map((h) => ({ kind: "handoff" as const, id: h.id, label: h.label, heaviest: h.load })),
  ];
  const before = new Map(all(full).map((x) => [`${x.kind}|${x.id}`, x.heaviest]));
  return all(heaviest).flatMap((x) => {
    const was = before.get(`${x.kind}|${x.id}`);
    return was && heavier(was, x.heaviest) ? [{ ...x, full: was }] : [];
  });
}
