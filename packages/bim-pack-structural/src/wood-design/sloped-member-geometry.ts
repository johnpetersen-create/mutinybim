// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import { roofFramingOf, type RoofFramingRead } from "../wood-roof/roof-framing-from-model";
import type { RoofMember } from "../wood-roof/roof-framing-members";
import { rafterTieGeometryOf } from "../wood-roof/rafter-tie-geometry";

/**
 * What `struct.wood_sloped_member` takes from a roof's framing, in the calc's own fields.
 *
 * A rafter tie's key gives the pair it holds: both runs, the rise, the tie and the collar tie over it. A rafter, jack,
 * hip or valley held up at its top gives one member. One that leans on a ridge board or on another member there pushes,
 * so the engineer states the push. A rafter on a ridge board is checked with its pair, by its tie.
 *
 * Heights are on one line of the rafter, from the middle of its seat. The tie keeps its real distance below the peak,
 * which sets its force.
 */

const IN = 25.4;
const FT = 304.8;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
/** Two rafters of a pair meet at one height: more apart than this and the walls aren't level with each other. */
const RISE_SLACK_IN = 2;
const SINGLE_ROLES: readonly string[] = ["rafter", "jack_rafter", "hip_rafter", "valley_rafter"];

export interface SlopedGeometry {
  readonly runs_ft: readonly number[];
  readonly rise_in: number;
  readonly overhangs_ft: readonly number[];
  /** Null for a hip or valley: it has no spacing, and its load is stated along it. */
  readonly spacing_in: number | null;
  readonly rafter: { readonly nominal: string; readonly plies: number };
  readonly peak_kind: "ridge_board" | "ridge_beam" | "stated_push";
  readonly tie: { readonly nominal: string; readonly above_plate_in: number; readonly every: number } | null;
  readonly collar: { readonly above_plate_in: number; readonly every: number } | null;
}
type Refused = { readonly refused: string };

const stockOf = (m: RoofMember) => ({ nominal: m.size, plies: m.assembly ? Number(/^(\d+)-/.exec(m.assembly)?.[1] ?? 1) : 1 });
/** Past the middle of the seat, on plan. */
const tailFt = (m: RoofMember) => ((m.overhangMm ?? 0) > 0 ? r3(((m.overhangMm ?? 0) + (m.bearingMm?.[0] ?? 0) / 2) / FT) : 0);

function pairOf(read: RoofFramingRead, tie: RoofMember): SlopedGeometry | Refused {
  const g = rafterTieGeometryOf(read, tie.key);
  if ("refused" in g) return g;
  const rafters = (tie.pair?.rafters ?? []).map((k) => read.members.find((m) => m.key === k));
  const [a, b] = rafters;
  if (!tie.pair || !a || !b) return { refused: `${tie.key} has no pair of rafters now.` };
  if (a.size !== b.size || a.assembly !== b.assembly) return { refused: `${a.key} and ${b.key} are not one size: the check takes both rafters of a pair alike.` };
  const rises = [a, b].map((m, i) => (g.runs_ft[i] ?? 0) * 12 * Math.abs(m.slope));
  const rise = Math.max(...rises);
  if (rise - Math.min(...rises) > RISE_SLACK_IN) return { refused: `${a.key} and ${b.key} rise ${rises.map((x) => `${Math.round(x)} in.`).join(" and ")} to the ridge: their walls are at different heights, which this check doesn't take.` };
  // The peak's height less the tie's stays what is framed, so the force does too. A tie under the line's own foot goes at the foot.
  const lift = g.ridge_above_plate_in - rise;
  const above = (v: number) => r3(Math.max(0, v - lift));
  const over = read.members.filter((m) => m.role === "collar_tie" && m.pair).sort((x, y) => Number(y.pair?.rafters.includes(a.key)) - Number(x.pair?.rafters.includes(a.key)))[0];
  return {
    runs_ft: g.runs_ft, rise_in: r3(rise), overhangs_ft: [tailFt(a), tailFt(b)], spacing_in: g.rafter_spacing_in, rafter: stockOf(a), peak_kind: "ridge_board",
    tie: { nominal: tie.size, above_plate_in: above(g.tie_above_plate_in), every: g.every },
    collar: over?.pair && g.collar_every ? { above_plate_in: Math.min(r3(rise), above(over.pair.tieAbovePlateMm / IN)), every: g.collar_every } : null,
  };
}

export function slopedMemberGeometryOf(elements: Readonly<Record<string, BimElement>>, framing: BimElement, key: string): SlopedGeometry | Refused {
  const read = roofFramingOf(elements, framing);
  if (!read) return { refused: `${framing.id} is not a roof framing set.` };
  if (read.duplicateOf) return { refused: `${framing.id} duplicates roof framing set ${read.duplicateOf}: design with that one.` };
  if (read.system === "trusses") return { refused: `Roof ${read.roofId ?? ""} is framed with manufactured trusses: they are designed by their supplier, and not here.` };
  const m = read.members.find((x) => x.key === key);
  if (!m) return { refused: `Roof framing ${framing.id} has no member ${key} now.` };
  if (m.role === "rafter_tie") return pairOf(read, m);
  if (!SINGLE_ROLES.includes(m.role)) return { refused: `${key} is a ${m.role.replace(/_/g, " ")}: name a rafter, jack, hip or valley, or a rafter tie to check the pair it holds.` };
  const [, high] = m.bearsOn ?? [];
  if (!high || m.bearsOn?.includes("nothing")) return { refused: `${key} has an end on nothing that carries it.` };
  // Two walls that meet under a hip's foot are one place to bear, and are not in `between`.
  if (m.between?.length) return { refused: `${key} also bears on ${m.between.map((b) => b.on).join(", ")} between its ends: this check takes one span.` };
  if (m.spanMm === undefined || !(m.spanMm > 0)) return { refused: `${key} has no span between bearings.` };
  if (Math.abs(m.slope) < 1e-6) return { refused: `${key} is level: design it as a beam, with structural.designRoofMember.` };
  // The ridge board, or the point the hips meet at, holds nothing up by itself.
  const leans = high === "apex" || read.members.some((x) => x.role === "ridge_board" && (x.key === high || x.key.startsWith(`${high}-`)));
  if (leans && m.role === "rafter") return { refused: `${key} leans on a ridge board, so its wall is pushed out unless a tie holds it. Frame rafterTies and check the pair by its tie, or make the ridge a beam.` };
  const own = m.role === "rafter" || m.role === "jack_rafter";
  const spacing = read.settings.settings.spacingMm;
  if (own && spacing === null) return { refused: `${framing.id} has no rafter spacing.` };
  return {
    runs_ft: [r3(m.spanMm / FT)], rise_in: r3((m.spanMm * Math.abs(m.slope)) / IN), overhangs_ft: [tailFt(m)], spacing_in: own && spacing !== null ? r3(spacing / IN) : null,
    rafter: stockOf(m), peak_kind: leans ? "stated_push" : "ridge_beam", tie: null, collar: null,
  };
}

/** What the engineer states beside the framing, by the part it is about. */
export interface SlopedStated {
  readonly rafter: Readonly<Record<string, unknown>>;
  readonly tie?: Readonly<Record<string, unknown>>;
  readonly collar?: Readonly<Record<string, unknown>>;
  readonly sideways_held_at?: "wall" | "peak";
  readonly push?: readonly { readonly case: string; readonly lb: number }[];
  readonly push_source?: string;
}
/** `struct.wood_sloped_member`'s input for a member of the framing: the framing's values go over the stated ones. */
export function slopedDesignInput(g: SlopedGeometry, stated: SlopedStated & Readonly<Record<string, unknown>>): Record<string, unknown> {
  const { rafter, tie, collar, sideways_held_at, push, push_source, ...rest } = stated;
  const peak = g.peak_kind === "ridge_board" ? { kind: g.peak_kind, tie: { ...tie, ...g.tie }, ...(g.collar ? { collar: { ...collar, ...g.collar } } : {}) }
    : g.peak_kind === "ridge_beam" ? { kind: g.peak_kind, ...(sideways_held_at ? { sideways_held_at } : {}) } : { kind: g.peak_kind, ...(push ? { push } : {}), ...(push_source ? { source: push_source } : {}) };
  return { ...rest, runs_ft: g.runs_ft, rise_in: g.rise_in, overhangs_ft: g.overhangs_ft, ...(g.spacing_in === null ? {} : { spacing_in: g.spacing_in }), rafter: { ...rafter, ...g.rafter }, peak };
}

const at = (v: unknown, k: string): unknown => (typeof v === "object" && v !== null ? Reflect.get(v, k) : undefined);
const some = (v: Record<string, unknown>) => (Object.values(v).every((x) => x === undefined) ? null : v);

/** The same fields as a calc input states them, to hold against the framing. */
export function statedOnSlope(input: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const { peak, rafter } = input;
  const [tie, collar] = [at(peak, "tie"), at(peak, "collar")];
  return {
    runs_ft: input.runs_ft, rise_in: input.rise_in, overhangs_ft: input.overhangs_ft, spacing_in: input.spacing_in ?? null,
    rafter: { nominal: at(rafter, "nominal"), plies: at(rafter, "plies") ?? 1 }, peak_kind: at(peak, "kind"),
    tie: some({ nominal: at(tie, "nominal"), above_plate_in: at(tie, "above_plate_in"), every: at(tie, "every") }),
    collar: some({ above_plate_in: at(collar, "above_plate_in"), every: at(collar, "every") }),
    asce7: input.asce7,
  };
}
