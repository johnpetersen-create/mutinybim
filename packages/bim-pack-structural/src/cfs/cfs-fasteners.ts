// SPDX-License-Identifier: Apache-2.0
import type { CfsWallRead } from "./cfs-wall-from-model";
import type { CfsWallMember } from "./cfs-wall-members";

/**
 * How many screws a steel wall takes, from the wall's own members and the
 * layout the engineer states. A count for buying, not a check: whether the
 * screws carry their load is struct.cfs screws' own question.
 *
 * Board is laid in whole sheets from the wall's start and base. A sheet's screws
 * go on every upright and track behind it, at the edge spacing on its edges
 * and the field spacing elsewhere, and nowhere over an opening.
 */

const IN = 25.4;

export interface CfsFastenerRow { readonly use: string; readonly screw: string; readonly source: string; readonly net: number; readonly order: number }
export interface CfsFasteners { readonly rows: readonly CfsFastenerRow[]; /** Solid blocks a strap row needs: one at each end of a piece and no more than 12 ft apart. */ readonly strapBlocks: number }

const UPRIGHT = new Set(["stud", "end_stud", "corner_stud", "tee_backing", "king_stud", "jack_stud", "cripple"]);

/** Places from a to b, no further apart than `step`, both ends included. */
const along = (a: number, b: number, step: number): number => (b - a < 1 ? 0 : Math.ceil((b - a) / step - 1e-6) + 1);

export function cfsFasteners(read: Pick<CfsWallRead, "members" | "settings">): CfsFasteners {
  const f = read.settings.fasteners;
  const uprights = read.members.filter((m) => UPRIGHT.has(m.role));
  const waste = 1 + (f?.wastePercent ?? 0) / 100;
  const rows: CfsFastenerRow[] = [];
  const add = (use: string, screw: { readonly size: string; readonly source: string }, net: number) => { if (net) rows.push({ use, screw: screw.size, source: screw.source, net, order: Math.ceil(net * waste - 1e-9) }); };
  if (f?.studToTrack) add("Studs to track", f.studToTrack, uprights.length * 2 * f.studToTrack.perEnd);

  const top = Math.max(0, ...read.members.map((m) => m.z1));
  const [u0, u1] = [Math.min(...read.members.map((m) => m.u0)), Math.max(...read.members.map((m) => m.u1))];
  for (const layer of f?.layers ?? []) {
    const [w, h, edge, field] = [layer.sheetWidthIn, layer.sheetHeightIn, layer.edgeIn, layer.fieldIn].map((v) => v * IN) as [number, number, number, number];
    let net = 0;
    for (let x = u0; x < u1 - 1; x += w) for (let z = 0; z < top - 1; z += h) {
      const [x1, z1] = [Math.min(x + w, u1), Math.min(z + h, top)];
      const onEdge = (m: CfsWallMember) => m.u0 < x + 1 || m.u1 > x1 - 1;
      for (const m of uprights) {
        const [a, b] = [Math.max(m.z0, z), Math.min(m.z1, z1)];
        if (m.u1 <= x + 1 || m.u0 >= x1 - 1 || b <= a) continue;
        net += along(a, b, onEdge(m) ? edge : field);
      }
      for (const m of read.members) {
        if (!["bottom_track", "top_track", "head_track", "sill_track"].includes(m.role) || m.z1 <= z || m.z0 >= z1) continue;
        net += Math.max(0, along(Math.max(m.u0, x), Math.min(m.u1, x1), edge) - 2);
      }
    }
    add(`${layer.board}, ${layer.face} face`, layer.screw, net);
  }
  const strips = read.members.filter((m) => m.role === "strap" && m.key.endsWith("-a"));
  return { rows, strapBlocks: strips.reduce((n, m) => n + along(m.u0, m.u1, 144 * IN), 0) };
}
