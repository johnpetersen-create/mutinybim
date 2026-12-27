// SPDX-License-Identifier: Apache-2.0
import type { FramingMember } from "../wood-framing/wall-framing-members";

/**
 * The open stud spaces of a framed wall at one height: pure geometry, mm in
 * the wall's own frame (u along it, v across, z up from its base). A space is
 * open where no member crosses that height. One an opening makes (a window or
 * door's clear width) is no concealed space, and is left out.
 */
export interface StudBay { readonly key: string; readonly u0: number; readonly u1: number; readonly v0: number; readonly v1: number }
type M = Pick<FramingMember, "key" | "u0" | "u1" | "v0" | "v1" | "z0" | "z1">;
const EPS = 0.5;

export function studBays(members: readonly M[], openings: readonly { readonly u0: number; readonly u1: number; readonly z0: number; readonly z1: number }[], z0: number, z1: number): StudBay[] {
  const at = members.filter((m) => m.z0 < z1 - EPS && m.z1 > z0 + EPS).sort((a, b) => a.u0 - b.u0 || a.u1 - b.u1 || a.key.localeCompare(b.key));
  const out: StudBay[] = [];
  let last: M | null = null;
  for (const m of at) {
    if (last && m.u0 > last.u1 + EPS) {
      const [a, b] = [last.u1, m.u0];
      const hole = openings.some((o) => o.u0 < b - EPS && o.u1 > a + EPS && o.z0 < z1 - EPS && o.z1 > z0 + EPS);
      if (!hole) out.push({ key: `${last.key}>${m.key}`, u0: a, u1: b, v0: Math.max(last.v0, m.v0), v1: Math.min(last.v1, m.v1) });
    }
    if (!last || m.u1 > last.u1) last = m;
  }
  return out;
}

/** The plates that close the stud spaces at a wall's base or top: every space over them, or the lengths left open. */
export function openPlateLengths(members: readonly (M & { readonly role: string })[], end: "bottom_plate" | "top_plate", length: number, doors: readonly { readonly u0: number; readonly u1: number }[]): number {
  const spans = [...members.filter((m) => m.role === end), ...(end === "bottom_plate" ? doors : [])].map((m) => [m.u0, m.u1] as const).sort((a, b) => a[0] - b[0]);
  let open = 0;
  let to = Math.min(length, spans[0]?.[0] ?? length) > 200 ? 0 : spans[0]?.[0] ?? 0;
  for (const [a, b] of spans) { if (a > to + 5) open += a - to; to = Math.max(to, b); }
  if (length - to > 200) open += length - to;
  return open;
}
