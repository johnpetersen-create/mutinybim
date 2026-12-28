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

function membersOf(elements: Elements, id: string, units: UnitSystem): { readonly members: readonly Member[]; readonly dependsOn: readonly string[]; readonly complete: boolean } | null {
  const el = elements[id];
  if (!el) return null;
  const of = (r: { readonly members: readonly { readonly key: string; readonly role: string; readonly lengthMm: number; readonly ply?: number; readonly ends?: readonly string[]; readonly bearsOn?: readonly string[] }[]; readonly dependsOn: readonly string[]; readonly complete: boolean; readonly duplicateOf?: string | null } | null) => r && {
    members: r.duplicateOf ? [] : r.members.map((m) => ({
      set: id, key: m.key, role: m.role, lengthMm: m.lengthMm, ply: m.ply ?? 1,
      ends: m.ends ? m.ends.filter((e) => e !== "hung").length : 2,
      seats: m.ends ? m.ends.filter((e) => e === "seat").length : (m.bearsOn ?? []).filter((b) => b && b !== "none").length,
    })), dependsOn: r.dependsOn, complete: r.complete,
  };
  if (isWallFraming(el)) return of(wallFramingOf(elements, el, units));
  if (isFloorFraming(el)) return of(floorFramingOf(elements, el, units));
  if (isRoofFraming(el)) return of(roofFramingOf(elements, el, units));
  if (isFireBlocking(el)) { const r = fireBlockingOf(elements, el); return of(r && { members: r.blocks.map((b) => ({ key: b.key, role: "fire_block", lengthMm: b.lengthMm })), dependsOn: r.dependsOn, complete: r.complete }); }
  return null;
}

export function fasteningOf(elements: Elements, s: Pick<WoodPurchaseSettings, "framing" | "fastening" | "fastenedElsewhere">, units: UnitSystem = "imperial"): FasteningRead {
  const deps = new Set<string>();
  const incomplete: string[] = [];
  const members = s.framing.flatMap((id) => {
    deps.add(id);
    const r = membersOf(elements, id, units);
    for (const d of r?.dependsOn ?? []) deps.add(d);
    if (!r?.complete) incomplete.push(id);
    return r?.members ?? [];
  });
  const counts = (s.fastening ?? []).map((row): FasteningCount => {
    const on = members.filter((m) => row.roles.includes(m.role) && (!row.sets || row.sets.includes(m.set)) && (row.per !== "seam" || m.ply > 1));
    const along = (m: Member) => (row.rows ?? 1) * (Math.max(1, Math.ceil(m.lengthMm / ((row.everyIn ?? 0) * IN) - 1e-6)) + 1);
    const places = on.reduce((n, m) => n + (row.per === "end" ? m.ends : row.per === "seat" ? m.seats : 1), 0);
    return { row, places, count: row.per === "length" || row.per === "seam" ? on.reduce((n, m) => n + along(m), 0) : places * (row.count ?? 0), sets: [...new Set(on.map((m) => m.set))] };
  });
  const said = new Set([...(s.fastening ?? []), ...(s.fastenedElsewhere ?? [])].flatMap((r) => r.roles));
  const roles = new Map<string, number>();
  for (const m of members) if (!said.has(m.role)) roles.set(m.role, (roles.get(m.role) ?? 0) + 1);
  return { counts, unstated: [...roles].map(([role, n]) => ({ role, members: n })).sort((a, b) => (a.role < b.role ? -1 : 1)), dependsOn: [...deps].filter((d) => elements[d]).sort(), incomplete };
}
