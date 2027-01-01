// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import type { CalcStep, CalcValue } from "../aci-concrete";
import { measure, say, type WordSystem } from "../calc-words";
import { woodFastenerGroup, woodFastenerGroupInputSchema, WOOD_FASTENER_GROUP_EXAMPLE, type WoodFastenerGroupResult } from "./fastener-group";
import { n0, n2, needed, positive, runToNds, stated, statics, words, WorstChecks, type Worked } from "./worked";

/**
 * `struct.wood_member_splice`: the fasteners that carry a member's force past a
 * joint in it.
 *
 * `lap_tension` is a tie, a plate or a chord that is butted or lapped and pulls:
 * the fasteners on one side of the joint take the whole pull along the grain.
 *
 * `ply_joint` is a built-up beam with a joint in one of its plies. The cut ply
 * ends there, so the plies beside it carry the whole moment and shear at the
 * joint. Past the fasteners on each side the cut ply is working again, and to
 * carry its share there it is handed that share through the fasteners: V / N
 * across the grain, and M / N as a twist of the group. A member of N alike plies
 * is taken to share by stiffness, so each carries 1 / N.
 *
 * Each fastener is checked by `struct.wood_fastener_group`. The strength of the
 * plies that run through, and of a splice piece, is stated with its source. A
 * lap that is only drawn has no strength here.
 */

export const WOOD_MEMBER_SPLICE_CALC_ID = "struct.wood_member_splice";
export const WOOD_MEMBER_SPLICE_VERSION = "1.0.0";

const group = woodFastenerGroupInputSchema.shape;
type Load = z.input<typeof woodFastenerGroupInputSchema>["loads"][number];
/** The same fasteners as a group under stated loads, both members along x. */
const asGroup = (v: { readonly main: object; readonly side: object }, loads: readonly Load[]): unknown => {
  const { mark: _m, kind: _k, lap_tension: _l, ply_joint: _p, load_duration_factor: _d, load_source: _s, ...rest } = v as Record<string, unknown>;
  return { ...rest, main: { ...v.main, grain_deg: 0 }, side: { ...v.side, grain_deg: 0 }, loads };
};
const force = (what: string) => z.number(needed(what)).finite().nonnegative().max(1_000_000);

export const woodMemberSpliceInputSchema = z.strictObject({
  mark: group.mark, nds: group.nds,
  kind: z.enum(["lap_tension", "ply_joint"], needed("what the splice is: lap_tension for a tie, plate or chord in tension, or ply_joint for one ply of a built-up beam")),
  fastener: group.fastener,
  /** Both run along x. For ply_joint `main` is the cut ply, or the one beside it that holds the points. */
  main: group.main.omit({ grain_deg: true }), side: group.side.omit({ grain_deg: true }),
  shear: group.shear, installation: group.installation, softwood: group.softwood, splitting_prevented: group.splitting_prevented,
  /** The fasteners on one side of the joint, or all of them where the two members lap each other. The other side is alike. */
  fasteners: group.fasteners,
  load_duration_factor: group.loads.unwrap().shape.load_duration_factor,
  load_source: words("load_source: the load combination and where the forces come from"),
  service: group.service, wet_factor_lateral: group.wet_factor_lateral, wet_factor_withdrawal: group.wet_factor_withdrawal,
  lap_tension: z.strictObject({
    tension_lb: positive("lap_tension.tension_lb: the pull in the member at the joint", 1_000_000),
    /** The splice piece, or the smaller of the two lapped members, at its net section. */
    piece: z.strictObject({ capacity_lb: positive("the splice piece's tension capacity", 1_000_000), source: words("where the splice piece's capacity comes from") }).optional(),
  }).optional(),
  ply_joint: z.strictObject({
    plies: z.number(needed("ply_joint.plies: how many alike plies the beam has")).int().min(2).max(6),
    moment_lbft: force("ply_joint.moment_lbft: the largest moment in the whole beam over the length of the splice"),
    shear_lb: force("ply_joint.shear_lb: the largest shear in the whole beam over the length of the splice"),
    /** The plies that run through the joint, together. */
    through: z.strictObject({ moment_lbft: positive("the moment the other plies can carry", 10_000_000), shear_lb: positive("the shear the other plies can carry", 1_000_000), source: words("where those capacities come from") }).optional(),
  }).optional(),
}).superRefine((v, ctx) => {
  for (const k of ["lap_tension", "ply_joint"] as const) if ((v.kind === k) !== (v[k] !== undefined)) ctx.addIssue({ code: "custom", path: [k], message: v.kind === k ? `State ${k}: what the splice carries` : `Leave this out of a ${v.kind}` });
  // What the group itself asks for: an outline for larger fasteners, two fasteners in one place.
  const g = woodFastenerGroupInputSchema.safeParse(asGroup(v, [{ name: "Splice", kind: "other", x_lb: 1, at: { x_in: 0, y_in: 0 }, load_duration_factor: v.load_duration_factor, source: v.load_source }]));
  if (!g.success) for (const x of g.error.issues) ctx.addIssue({ code: "custom", path: [...x.path], message: x.message });
  if (v.ply_joint && v.ply_joint.moment_lbft + v.ply_joint.shear_lb <= 0) ctx.addIssue({ code: "custom", path: ["ply_joint"], message: "Give the splice some force. At a point of no moment the shear still crosses it." });
});
export type WoodMemberSpliceInput = z.input<typeof woodMemberSpliceInputSchema>;
export interface WoodMemberSpliceResult {
  readonly kind: "lap_tension" | "ply_joint";
  /** What the fasteners on one side of the joint take. */
  readonly alongLb: number;
  readonly acrossLb: number;
  readonly twistLbIn: number;
  readonly group: WoodFastenerGroupResult;
}

export function woodMemberSplice(i: z.output<typeof woodMemberSpliceInputSchema>): Worked<WoodMemberSpliceResult> | string {
  const n = i.fasteners.length;
  const xs = i.fasteners.map((f) => f.x_in);
  const middle = { x_in: xs.reduce((a, b) => a + b, 0) / n, y_in: i.fasteners.reduce((a, f) => a + f.y_in, 0) / n };
  const half = Math.max(...xs.map((x) => Math.abs(x - middle.x_in)));
  const { kind, lap_tension: lap, ply_joint: ply, load_duration_factor, load_source } = i;
  const along = lap?.tension_lb ?? 0;
  const across = ply ? ply.shear_lb / ply.plies : 0;
  // The share past the last fastener: its moment, and the shear's moment about the group's middle, taken as adding.
  const twist = ply ? (ply.moment_lbft * 12) / ply.plies + across * half : 0;
  // Either sign can hold the load, and an edge near one row is far from another, so each is asked.
  const ways = lap ? [{ x: along, y: 0, t: 0 }, { x: -along, y: 0, t: 0 }] : [1, -1].flatMap((s) => [1, -1].map((r) => ({ x: 0, y: s * across, t: r * twist })));
  const parsed = woodFastenerGroupInputSchema.safeParse(asGroup(i, ways.map((w): Load => ({ name: "Splice", kind: "other", x_lb: w.x, y_lb: w.y, at: middle, twist_lb_in: w.t, load_duration_factor, source: load_source }))));
  if (!parsed.success) return [...new Set(parsed.error.issues.map((x) => x.message))].join("; ");
  const worked = woodFastenerGroup(parsed.data);
  if (typeof worked === "string") return worked;
  const checks = new WorstChecks();
  for (const c of worked.checks) checks.add({ ...c, key: c.key.replace(/_\d+$/, ""), label: c.label.replace(/^Splice: /, "Each side of the joint: ") });
  const open = [...worked.open];
  const lb = (v: number) => measure(v, "lb", 0);
  const by = statics("the forces that cross the joint");
  if (lap) {
    if (!lap.piece) open.push(`Splice piece: state its tension capacity at the net section (piece), to compare with ${n0(along)} lb. struct.wood_connected_member works it out.`);
    else checks.add({ key: "piece_tension", label: "Splice piece in tension", utilisation: along / lap.piece.capacity_lb, cite: [by, stated("Stated capacity", lap.piece.source)], ...say((w) => w`${lb(along)} lb vs ${lb(lap.piece?.capacity_lb ?? 0)} lb`) });
  }
  if (ply) {
    const t = ply.through;
    if (!t) open.push(`Plies that run through: state what they carry without the cut ply (through), to compare with ${n0(ply.moment_lbft)} lb-ft and ${n0(ply.shear_lb)} lb. struct.wood_member works it out with ${ply.plies - 1} ${ply.plies === 2 ? "ply" : "plies"}.`);
    else {
      checks.add({ key: "through_moment", label: "Plies that run through, in bending at the joint", utilisation: ply.moment_lbft / t.moment_lbft, cite: [by, stated("Stated capacity", t.source)], ...say((w) => w`${measure(ply.moment_lbft / 1000, "kip·ft")} kip·ft vs ${measure(t.moment_lbft / 1000, "kip·ft")} kip·ft`) });
      checks.add({ key: "through_shear", label: "Plies that run through, in shear at the joint", utilisation: ply.shear_lb / t.shear_lb, cite: [by, stated("Stated capacity", t.source)], ...say((w) => w`${lb(ply.shear_lb)} lb vs ${lb(t.shear_lb)} lb`) });
    }
  }
  const v = (key: string, label: string, value: number, unit: CalcValue["unit"]): CalcValue => ({ key, label, value: Math.round(value * 10) / 10, unit, cite: [by] });
  const steps: CalcStep[] = lap
    ? [{ label: "What the fasteners take", detail: `${n0(along)} lb along the grain on the ${n} fasteners on one side of the joint (${load_source})`, cite: [by] }]
    : [{ label: "What the fasteners take", detail: `One ply in ${ply?.plies}: ${n0(ply?.shear_lb ?? 0)} / ${ply?.plies} = ${n0(across)} lb across the grain, and ${n0(ply?.moment_lbft ?? 0)} x 12 / ${ply?.plies} + ${n0(across)} x ${n2(half)} = ${n0(twist)} lb-in of twist, on the ${n} fasteners on one side of the joint (${load_source})`, cite: [by] }];
  return {
    name: i.mark ?? "Splice", checks: checks.list(), open: [...new Set(open)],
    notes: [
      ...(worked.notes ?? []),
      ...(lap ? ["The pull is taken through the middle of the fasteners. A lap on one side pulls off the member's own line, and that bending is not worked out."] : ["The plies are taken as alike and sharing by stiffness. Slip in the fasteners hands the cut ply less than its share, and the plies that run through more, beside the joint. Keep the joint where the moment is small."]),
    ],
    values: [
      ...(lap ? [v("splice_pull_lb", "Pull across the joint", along, "lbf")] : [v("ply_shear_lb", "Shear handed to the cut ply, each side", across, "lbf"), v("ply_twist_lbin", "Twist of the fasteners, each side", twist, "lbf.in")]),
    ],
    steps: [...steps, ...(worked.steps ?? []).slice(0, 1)],
    detail: { kind, alongLb: along, acrossLb: across, twistLbIn: twist, group: worked.detail },
  };
}

export const WOOD_MEMBER_SPLICE_NOTICE = "A design aid, not a finding of NDS compliance. Compare the forces at the joint, the layout, every stated value and each result with the project's own calculations before relying on it.";
export const WOOD_MEMBER_SPLICE_NOT_CHECKED = "Not checked: where along the member the joint may be, slip and the added sag, bending from a lap on one side, net section and tear-out along the grain (struct.wood_connected_member), a second joint within reach of this one, glue, and fire.";
export const runWoodMemberSplice = (raw: unknown, units: WordSystem = "imperial"): CalcOutput<WoodMemberSpliceResult | null> => runToNds(woodMemberSpliceInputSchema, raw, WOOD_MEMBER_SPLICE_CALC_ID, WOOD_MEMBER_SPLICE_NOTICE, WOOD_MEMBER_SPLICE_NOT_CHECKED, woodMemberSplice, units);

const nail = { type: "nail" as const, diameter_in: 0.148, length_in: 3, bending_yield_psi: 90_000, source: "SAMPLE nail" };
const ply = { material: "sawn_or_glulam" as const, thickness_in: 1.5, specific_gravity: 0.5, property_source: "SAMPLE: NDS Table 12.3.3A" };
export const WOOD_MEMBER_SPLICE_EXAMPLE: WoodMemberSpliceInput = {
  mark: "Ceiling joist lap at the middle wall", nds: WOOD_FASTENER_GROUP_EXAMPLE.nds, kind: "lap_tension",
  fastener: nail, main: ply, side: ply, shear: "single", installation: "face", splitting_prevented: true,
  fasteners: [0, 3, 6].flatMap((x_in) => [{ x_in, y_in: -1.5 }, { x_in, y_in: 1.5 }]),
  load_duration_factor: 1.15, load_source: "SAMPLE: struct.rafter_ties, snow",
  service: "dry", lap_tension: { tension_lb: 600, piece: { capacity_lb: 3000, source: "SAMPLE: struct.wood_connected_member" } },
};

export const WOOD_MEMBER_SPLICE_CALC = defineCalc({
  id: WOOD_MEMBER_SPLICE_CALC_ID, version: WOOD_MEMBER_SPLICE_VERSION, domain: "struct",
  title: "Splice in a wood member (NDS 2018 or 2024)",
  summary: "The fasteners that carry a member past a joint: a tie, plate or chord lapped or spliced in tension, or a joint in one ply of a built-up beam, where the other plies carry the whole moment and shear and the cut ply is handed its share back by a twisted group. Each fastener is checked at its own angle to the grain. The splice piece and the plies that run through are compared with stated capacities. A lap with no fasteners stated has no strength.",
  codeFamily: null, needsModel: false, input: woodMemberSpliceInputSchema, example: WOOD_MEMBER_SPLICE_EXAMPLE,
  run: (input) => runWoodMemberSplice(input),
});
