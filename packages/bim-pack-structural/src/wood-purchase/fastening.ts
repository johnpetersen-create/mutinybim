// SPDX-License-Identifier: Apache-2.0
import type { BimElement, UnitSystem } from "@permitzip/bim-kernel";
import { fireBlockingOf } from "../fire-blocking/fire-blocking-from-model";
import { isFireBlocking } from "../fire-blocking/fire-blocking-settings";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import type { FasteningRow, WoodPurchaseSettings } from "./purchase-settings";

/**
 * Nails between framing members, by the engineer's schedule. Each row counts
 * on the members it names as they are now. An end a hanger holds takes the
 * hanger's own fasteners and none here, so no nail is counted twice, and a
 * role no row names is reported.
 */
type Elements = Readonly<Record<string, BimElement>>;
const IN = 25.4;
interface Member { readonly set: string; readonly key: string; readonly role: string; readonly lengthMm: number; readonly ply: number; readonly ends: number; readonly seats: number }
export interface FasteningCount { readonly row: FasteningRow; readonly places: number; readonly count: number; readonly sets: readonly string[] }
export interface FasteningRead { readonly counts: readonly FasteningCount[]; /** Roles in the framing that no row names, and how many members each has. */ readonly unstated: readonly { readonly role: string; readonly members: number }[]; readonly dependsOn: readonly string[]; readonly incomplete: readonly string[] }

interface Framed { readonly key: string; readonly role: string; readonly lengthMm: number; readonly ply?: number; readonly ends?: readonly string[]; readonly bearsOn?: readonly string[]; readonly bearingMm?: readonly number[] }
/**
 * What holds each end of a member. A floor says so itself. A roof gives the
 * seat length at each end: with none, a ridge board or another rafter takes
 * nails, and a ridge beam, a header or a trimmer takes a hanger.
 */
function endsOf(m: Framed, boards: ReadonlySet<string>): readonly string[] | null {
  if (m.ends) return m.ends;
  if (!m.bearsOn) return null;
  return m.bearsOn.map((on, i) => (!on || on === "none" || on === "nothing" ? "none" : m.bearingMm === undefined || (m.bearingMm[i] ?? 0) > 0 ? "seat" : boards.has(on) || on === "apex" ? "nailed" : "hung"));
}

function membersOf(elements: Elements, id: string, units: UnitSystem): { readonly members: readonly Member[]; readonly dependsOn: readonly string[]; readonly complete: boolean } | null {
  const el = elements[id];
  if (!el) return null;
  const of = (r: { readonly members: readonly Framed[]; readonly dependsOn: readonly string[]; readonly complete: boolean; readonly duplicateOf?: string | null } | null) => {
    if (!r) return null;
    const boards = new Set(r.members.filter((m) => m.role === "ridge_board").map((m) => m.key));
    return {
      members: r.duplicateOf ? [] : r.members.map((m) => {
        const ends = endsOf(m, boards);
        return { set: id, key: m.key, role: m.role, lengthMm: m.lengthMm, ply: m.ply ?? 1, ends: ends ? ends.filter((e) => e !== "hung").length : 2, seats: (ends ?? []).filter((e) => e === "seat").length };
      }), dependsOn: r.dependsOn, complete: r.complete,
    };
  };
  if (isWallFraming(el)) return of(wallFramingOf(elements, el, units));
  if (isFloorFraming(el)) return of(floorFramingOf(elements, el, units));
  if (isRoofFraming(el)) return of(roofFramingOf(elements, el, units));
  if (isFireBlocking(el)) { const r = fireBlockingOf(elements, el); return of(r && { members: r.blocks.map((b) => ({ key: b.key, role: "fire_block", lengthMm: b.lengthMm })), dependsOn: r.dependsOn, complete: r.complete }); }
  return null;
}

type Schedule = Pick<WoodPurchaseSettings, "framing" | "fastening" | "fastenedElsewhere">;

export function fasteningOf(elements: Elements, s: Schedule, units: UnitSystem = "imperial"): FasteningRead {
  return fasteningForLists(elements, [{ id: "", s }], units).read;
}

/** A list may specify only some joints on a set. Count each joint once per role and set,
 * keeping complementary rows from later lists. A row restricted to one set cannot cover another. */
export function fasteningForLists(elements: Elements, lists: readonly { id: string; s: Schedule }[], units: UnitSystem) {
  const byList: { id: string; entry: FasteningCount }[] = [];
  const repeats = new Set<string>();
  const claimed = new Set<string>();
  const covered = new Set<Member>();
  const framing = [...new Set(lists.flatMap(({ s }) => s.framing))];
  const deps = new Set<string>();
  const incomplete: string[] = [];
  const members = framing.flatMap((id) => {
    deps.add(id);
    const r = membersOf(elements, id, units);
    for (const d of r?.dependsOn ?? []) deps.add(d);
    if (!r?.complete) incomplete.push(id);
    return r?.members ?? [];
  });
  const bySet = new Map<string, Member[]>();
  for (const m of members) {
    const group = bySet.get(m.set) ?? [];
    group.push(m);
    bySet.set(m.set, group);
  }
  const counts: FasteningCount[] = [];
  for (const { id, s } of lists) {
    const elsewhere = new Set(s.fastenedElsewhere?.flatMap((r) => r.roles));
    for (const set of s.framing) {
      for (const m of bySet.get(set) ?? []) if (elsewhere.has(m.role)) covered.add(m);
    }
    for (const row of s.fastening ?? []) {
      const on: Member[] = [];
      for (const set of s.framing) {
        if (row.sets && !row.sets.includes(set)) continue;
        const roles = new Set<string>();
        for (const role of new Set(row.roles)) {
          const key = JSON.stringify([set, role, row.id]);
          if (claimed.has(key)) { repeats.add(id); continue; }
          claimed.add(key);
          roles.add(role);
        }
        for (const m of bySet.get(set) ?? []) if (roles.has(m.role)) {
          covered.add(m);
          if (row.per !== "seam" || m.ply > 1) on.push(m);
        }
      }
      const along = (m: Member) => (row.rows ?? 1) * (Math.max(1, Math.ceil(m.lengthMm / ((row.everyIn ?? 0) * IN) - 1e-6)) + 1);
      const places = on.reduce((n, m) => n + (row.per === "end" ? m.ends : row.per === "seat" ? m.seats : 1), 0);
      const entry = { row, places, count: row.per === "length" || row.per === "seam" ? on.reduce((n, m) => n + along(m), 0) : places * (row.count ?? 0), sets: [...new Set(on.map((m) => m.set))] };
      counts.push(entry);
      byList.push({ id, entry });
    }
  }
  const roles = new Map<string, number>();
  for (const m of members) if (!covered.has(m)) roles.set(m.role, (roles.get(m.role) ?? 0) + 1);
  const read: FasteningRead = { counts, unstated: [...roles].map(([role, n]) => ({ role, members: n })).sort((a, b) => (a.role < b.role ? -1 : 1)), dependsOn: [...deps].filter((d) => elements[d]).sort(), incomplete };
  return { read, byList, repeats };
}
