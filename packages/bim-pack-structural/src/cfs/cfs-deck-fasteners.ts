// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";
import { CFS_CONNECTION_NAMES, cfsDeckJoints } from "./cfs-deck-design";
import type { CfsDeckMember, CfsDeckRole } from "./cfs-deck-members";
import type { CfsConnectionKind, CfsDeckSettings } from "./cfs-deck-settings";

/**
 * How many screws a steel floor or roof takes: at each joint of its members,
 * between the halves of a pair and where a strap crosses a member. Places are
 * counted from the framing. The screw, and how many go at each place, is what
 * the engineer states. A joint nobody stated screws for is listed uncounted.
 * A count for buying, not a check. The deck's own screws are not in it.
 */

const IN = 25.4;

export interface CfsDeckFastenerRow {
  readonly use: string;
  /** Joints, rows of screws or crossings found in the framing. */
  readonly places: number;
  readonly screw: string | null;
  readonly source: string | null;
  readonly net: number | null;
  readonly order: number | null;
}

const CROSSED: ReadonlySet<CfsDeckRole> = new Set(["joist", "tail_joist", "trimmer", "rafter", "jack_rafter", "tail_rafter"]);
const cross = (o: Vec2, p: Vec2, q: Vec2): number => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
/** Whether a strap reaches a member's line: its ends count, for a strap is screwed to the member it ends on. */
function meets(s: CfsDeckMember, m: CfsDeckMember): boolean {
  const reach = m.widthMm / 2 + 1;
  const len = Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y);
  const along = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
  if (len < 1 || along < 1) return false;
  const [d0, d1] = [cross(m.a, m.b, s.a) / len, cross(m.a, m.b, s.b) / len];
  const [e0, e1] = [cross(s.a, s.b, m.a) / along, cross(s.a, s.b, m.b) / along];
  return Math.min(d0, d1) < reach && Math.max(d0, d1) > -reach && Math.min(e0, e1) < 1 && Math.max(e0, e1) > -1;
}

export function cfsDeckFasteners(read: { readonly members: readonly CfsDeckMember[]; readonly settings: CfsDeckSettings }): readonly CfsDeckFastenerRow[] {
  const f = read.settings.fasteners;
  if (!f) return [];
  const beams = new Map<string, CfsDeckMember>();
  for (const m of read.members) if (!beams.has(m.beam)) beams.set(m.beam, m);
  const joints = new Map<CfsConnectionKind, number>();
  for (const kind of cfsDeckJoints(read.members)) joints.set(kind, (joints.get(kind) ?? 0) + 1);

  const waste = 1 + (f.wastePercent ?? 0) / 100;
  const row = (use: string, places: number, screw: { readonly size: string; readonly source: string } | undefined, net: number | null): CfsDeckFastenerRow =>
    ({ use, places, screw: screw?.size ?? null, source: screw?.source ?? null, net, order: net === null ? null : Math.ceil(net * waste - 1e-9) });
  const rows = [...joints].map(([kind, places]) => { const j = kind === "valley_plate" ? undefined : f.joints[kind]; return row(CFS_CONNECTION_NAMES[kind], places, j, j ? places * j.perPlace : null); });

  const plates = [...beams.values()].filter((b) => b.role === "valley_plate").length;
  if (plates) rows.push(row("Valley plates to the roof under them (not counted)", plates, undefined, null));

  const pairs = [...beams.values()].filter((b) => b.plies === 2 && b.pair !== "box" && b.role !== "post");
  if (pairs.length) {
    const step = read.settings.design?.pairTies?.spacingIn;
    const places = step === undefined ? pairs.length : pairs.reduce((n, b) => n + Math.ceil(b.lengthMm / IN / step - 1e-6) + 1, 0);
    rows.push(row("Between pairs back to back", places, f.pairs, f.pairs && step !== undefined ? places * 2 : null));
  }
  const straps = read.members.filter((m) => m.role === "strap");
  if (straps.length) {
    const under = read.members.filter((m) => CROSSED.has(m.role) && m.ply === 1);
    const places = straps.reduce((n, s) => n + under.filter((m) => m.facetId === s.facetId && meets(s, m)).length, 0);
    rows.push(row("Bridging strap to each member", places, f.bridging, f.bridging ? places * f.bridging.perPlace : null));
  }
  return rows;
}
