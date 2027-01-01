// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { Check } from "../aci-concrete";
import { measure, say } from "../calc-words";
import type { NdsEdition } from "../wood-design/nds-cite";
import type { NdsBasis } from "../wood-design/nds-edition";
import { sawnValueSetSchema, sclValueSetSchema } from "../wood-design/wood-materials";
import { netSectionShape, woodBeamColumn, woodBeamColumnInputSchema } from "../wood-member/beam-column";
import { adjustedValues, sectionOf, serviceProblems, serviceShape, tensionServiceProblems, wetTensionFactor, type MemberSection } from "../wood-member/member-material";
import type { LoadCase, LoadCombination } from "../wood-member/load-combinations";
import type { BarForces, FrameResponse } from "./plane-frame";
import { nds, needed, positive, WorstChecks } from "./worked";

/**
 * One wood member of a frame, checked along its length for the axial force,
 * the bending and the shear the frame gives it.
 *
 * Bending with axial force goes through `struct.wood_beam_column` at each
 * station: its side load is the one that gives the station's own moment on a
 * simple span (8M/L²), so the magnification for a leaning column is taken with
 * that moment. Its shear and bearing are not used; shear is checked here with
 * the frame's own shear.
 */

const held = (what: string) => z.union([z.literal("continuously_braced"), z.strictObject({ unbraced_length_in: positive(`the unbraced length of the ${what} edge`, 1_200) })], needed(`how the ${what} edge is held against rolling: "continuously_braced" or { unbraced_length_in }`));

/** What the wood is, and how it is held. Shared by rafters, ties, chords and webs. */
export const frameMemberShape = {
  values: z.discriminatedUnion("family", [sawnValueSetSchema, sclValueSetSchema], { error: "State the family: sawn_lumber, lvl, psl or lsl" }),
  nominal: z.string().trim().max(20).optional(),
  thickness_in: z.number().finite().min(0.75).max(24).optional(),
  depth_in: z.number().finite().min(1.5).max(48).optional(),
  plies: z.number().int().min(1).max(6).default(1),
  /** Reference Ft with its size factor. Needed where a combination pulls. */
  ft_psi: z.number().finite().positive().max(5_000).optional(),
  ft_source: z.string().trim().min(3).max(300).optional(),
  /** The wet service factor on Ft. Needed in wet service where Ft is stated. */
  cm_ft: wetTensionFactor,
  ...netSectionShape,
  weak_axis: z.union([z.literal("braced_by_sheathing"), z.strictObject({ unbraced_length_in: positive("the weak-axis unbraced length", 1_200), ke: z.number().finite().min(0.5).max(2.5) })], needed("how the weak axis is held: \"braced_by_sheathing\" or { unbraced_length_in, ke }")),
  ke: z.number(needed("the buckling length coefficient Ke in the plane of the frame (1.0 for pinned ends)")).finite().min(0.5).max(2.5),
  top_edge: held("top"),
  bottom_edge: held("bottom"),
  ...serviceShape,
};
export const frameMemberSchema = z.strictObject(frameMemberShape).superRefine((v, ctx) => {
  for (const p of [...serviceProblems(v, v.values.family, ["cm_fb", "cm_fv", "cm_fc", "cm_e"]), ...tensionServiceProblems(v)]) ctx.addIssue({ code: "custom", path: [p.path], message: p.message });
  if (v.ft_psi !== undefined && v.ft_source === undefined) ctx.addIssue({ code: "custom", path: ["ft_source"], message: "State where ft_psi comes from" });
});
export type FrameMemberInput = z.input<typeof frameMemberSchema>;
export type FrameMember = z.output<typeof frameMemberSchema>;

export interface FrameBasis { readonly nds: NdsBasis; readonly method: "ASD" | "LRFD"; readonly asce7: { readonly edition: "2016" | "2022"; readonly source_reference: string }; readonly load_source: string }
export interface MemberStiffness { readonly section: MemberSection; readonly ea: number; readonly ei: number }

export function stiffnessOf(m: FrameMember, method: "ASD" | "LRFD"): MemberStiffness | string {
  const section = sectionOf(m.values, m);
  if (typeof section === "string") return section;
  const adj = adjustedValues(m.values, section, m, method);
  if (typeof adj === "string") return adj;
  return { section, ea: adj.e * section.areaIn2, ei: adj.e * section.ixIn4 };
}

export interface MemberRun {
  readonly id: string; readonly label: string; readonly member: FrameMember;
  /** The frame's bars this member is made of, in order. */
  readonly bars: readonly string[];
  /** For buckling in the frame's plane: between the points that hold it. */
  readonly columnLengthIn: number;
}
export interface MemberForces { readonly id: string; readonly label: string; readonly size: string; readonly lengthIn: number; readonly tensionLb: number; readonly compressionLb: number; readonly momentLbIn: number; readonly shearLb: number; readonly utilisation: number; readonly governs: string }

/** Checks one member against one or more solved models of the same frame, taking the worst. */
export function checkFrameMember(run: MemberRun, basis: FrameBasis, combos: readonly LoadCombination[], models: readonly ReadonlyMap<LoadCase, FrameResponse>[]): { readonly checks: readonly Check[]; readonly open: readonly string[]; readonly forces: MemberForces } | string {
  const m = run.member;
  const section = sectionOf(m.values, m);
  if (typeof section === "string") return `${run.label}: ${section}`;
  const adj = adjustedValues(m.values, section, m, basis.method);
  if (typeof adj === "string") return `${run.label}: ${adj}`;
  const { method } = basis;
  // Only what the beam-column calc asks for: a tie or a web brings settings of its own.
  const wood = Object.fromEntries(Object.entries(m).filter(([k]) => k in frameMemberShape && k !== "top_edge" && k !== "bottom_edge" && k !== "ft_source"));
  const parsed = woodBeamColumnInputSchema.safeParse({
    ...wood, nds: basis.nds, method, asce7: basis.asce7, load_source: basis.load_source,
    length_in: Math.min(run.columnLengthIn, 600), axial: [{ case: "D", lb: 1 }], side_load: [{ case: "D", plf: 1 }], eccentricity_in: { strong: 0, weak: 0 }, compression_edge: m.top_edge, bears_on: { top: "designed_elsewhere", bottom: "designed_elsewhere" },
  });
  if (!parsed.success) return `${run.label}: ${parsed.error.issues.map((x) => `${x.path.join(".") || "input"}: ${x.message}`).join("; ")}`;
  if (run.columnLengthIn > 600) return `${run.label} is over 50 ft between the points that hold it: not designed here`;
  const L = run.columnLengthIn;
  const worst = new WorstChecks();
  const open = new Set<string>();
  const f = { tension: 0, compression: 0, moment: 0, shear: 0 };
  let length = 0;
  for (const bar of run.bars) length += models[0]?.values().next().value?.lengths.get(bar) ?? 0;
  for (const model of models) for (const bar of run.bars) {
    const l = [...model.values()][0]?.lengths.get(bar) ?? 0;
    const total = (c: LoadCombination, x: number): BarForces => [...model].reduce((t, [k, r]) => { const g = c.factors[k] ?? 0; if (!g) return t; const a = r.at(bar, x); return { n: t.n + g * a.n, v: t.v + g * a.v, m: t.m + g * a.m }; }, { n: 0, v: 0, m: 0 });
    const stations = new Set([0, 0.25, 0.5, 0.75, 1].map((t) => t * l));
    // And where the moment peaks, for each combination.
    for (const c of combos) {
      let [lo, hi] = [0, l];
      const [a, b] = [total(c, 0).v, total(c, l).v];
      if (a * b >= 0) continue;
      for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if (total(c, mid).v * a > 0) lo = mid; else hi = mid; }
      stations.add(Math.round(((lo + hi) / 2) * 50) / 50);
    }
    for (const x of stations) {
      const forces = combos.map((c) => total(c, x));
      for (const [k, c] of combos.entries()) {
        const at = forces[k] as BarForces;
        f.tension = Math.max(f.tension, at.n); f.compression = Math.max(f.compression, -at.n); f.moment = Math.max(f.moment, Math.abs(at.m)); f.shear = Math.max(f.shear, Math.abs(at.v));
        const cap = (2 / 3) * adj.fv(c) * section.areaIn2;
        if (Math.abs(at.v) > 1) worst.add({ key: `${run.id}_shear`, label: `${run.label}: shear`, utilisation: Math.abs(at.v) / cap, cite: [nds("3.4.2", "shear strength of a rectangular member")], ...say((w) => w`${measure(Math.abs(at.v), "lb", 0)} lb vs ${measure(cap, "lb", 0)} lb (${c.name})`) });
      }
      // Either edge can be the one in compression, by combination.
      const edges = [...(forces.some((a) => a.m > 1) ? [m.top_edge] : []), ...(forces.some((a) => a.m < -1) ? [m.bottom_edge] : [])];
      const cases = [...model].map(([k, r]) => ({ k, a: r.at(bar, x) }));
      if (cases.every(({ a }) => Math.abs(a.n) < 0.5 && Math.abs(a.m) < 1)) continue;
      for (const edge of edges.length ? edges : [m.top_edge]) {
        const o = woodBeamColumn({ ...parsed.data, length_in: L, compression_edge: edge, axial: cases.map(({ k, a }) => ({ case: k, lb: -a.n })), side_load: cases.map(({ k, a }) => ({ case: k, plf: (12 * 8 * a.m) / L ** 2 })) }, basis.nds.edition as NdsEdition);
        if (!o.ok) return `${run.label}: ${o.missing.join("; ")}`;
        for (const c of o.result.checks) {
          if (c.key === "shear" || c.key === "side_deflection" || (c.key === "slenderness" && forces.every((a) => a.n > -1))) continue;
          worst.add({ ...c, key: `${run.id}_${c.key}`, label: `${run.label}: ${c.label.charAt(0).toLowerCase()}${c.label.slice(1)}` });
        }
        for (const c of o.result.open) if (/ft_psi/.test(c)) open.add(`${run.label}: it pulls under some combination. State ft_psi and ft_source.`);
      }
    }
  }
  const checks = worst.list();
  const top = checks.reduce<Check | null>((a, c) => (a && a.utilisation >= c.utilisation ? a : c), null);
  return { checks, open: [...open], forces: { id: run.id, label: run.label, size: section.label, lengthIn: length, tensionLb: f.tension, compressionLb: f.compression, momentLbIn: f.moment, shearLb: f.shear, utilisation: top?.utilisation ?? 0, governs: top?.label ?? "" } };
}
