// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { fmt, passes, ratio, round, type CalcIssue, type CalcStep, type CalcValue } from "../aci-concrete";
import { ndsCiter } from "../wood-design/nds-cite";
import { ndsRuleFor } from "../wood-design/nds-edition";
import { refusedOutput } from "../wood-connection/connection-calc";
import { WOOD_BEAM_COLUMN_CALC_ID, WOOD_BEAM_COLUMN_VERSION, woodBeamColumn, woodBeamColumnInputSchema, type WoodBeamColumnInput, type WoodBeamColumnResult } from "./beam-column";
import { asce7 } from "./load-combinations";
import { SAMPLE_MEMBER_VALUES, stated, WOOD_MEMBER_NOTICE, type DesignStatus } from "./wood-member-calc";

export const WOOD_BEAM_COLUMN_NOT_CHECKED =
  "Not checked: what the top and bottom bear on beyond the crushing stated, the ties for uplift, the fastening of plies held by sheathing, notches and bored holes, wind in both directions unless each is given as its own design, bow under a weak-axis side load, and fire design.";

export function runWoodBeamColumn(raw: unknown): CalcOutput<WoodBeamColumnResult | null> {
  const p = woodBeamColumnInputSchema.safeParse(raw);
  if (!p.success) return refusedOutput(WOOD_MEMBER_NOTICE, "incomplete", p.error.issues.map((x) => ({ message: `${x.path.join(".") || "input"}: ${x.message}` })));
  const i = p.data;
  const rule = ndsRuleFor(i.nds, WOOD_BEAM_COLUMN_CALC_ID);
  if (!rule.ok) return refusedOutput(WOOD_MEMBER_NOTICE, "refused", [{ message: `nds: ${rule.reason}` }]);
  const o = woodBeamColumn(i, rule.edition);
  if (!o.ok) return refusedOutput(WOOD_MEMBER_NOTICE, "incomplete", o.missing.map((message) => ({ message })));
  const r = o.result;
  const cite = ndsCiter(rule.edition);
  const combos = asce7(i.asce7.edition, i.method === "ASD" ? "2.4" : "2.3");
  const source = stated("Stated design values", r.source);
  const loads = stated("Stated loads", i.load_source);
  const failed = r.checks.filter((c) => !passes(c));
  const worst = r.checks.reduce((a, c) => (c.utilisation > a.utilisation ? c : a));
  const status: DesignStatus = failed.length > 0 ? "fails" : r.open.length > 0 ? "incomplete" : "passes";
  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"], by: CalcValue["cite"]): CalcValue => ({ key, label, value, unit, cite: by });
  const axial = r.cases.map((c) => c.axialLb);
  const values: CalcValue[] = [
    v("status", "Design status", status, null, [combos, source]),
    v("nds_edition", "NDS edition (the project's Code of Record)", rule.edition, null, [stated("NDS Code of Record", rule.source)]),
    v("asce7_edition", "ASCE 7 edition of the loads", i.asce7.edition, null, [stated("ASCE 7 Code of Record", i.asce7.source_reference)]),
    v("size", "Member", r.section.label, null, [source]),
    v("axial_max", "Largest axial load", round(Math.max(0, ...axial), 0), "lbf", [combos, loads]),
    ...(Math.min(...axial) < 0 ? [v("tension_max", "Largest net tension", round(-Math.min(...axial), 0), "lbf", [combos, loads])] : []),
    ...r.checks.map((c) => v(`utilisation_${c.key}`, `${c.label}: demand ÷ limit`, ratio(c.utilisation), "1", c.cite)),
    v("governing", "Governing check", worst.label, null, worst.cite),
    v("max_utilisation", "Largest demand ÷ limit", ratio(worst.utilisation), "1", worst.cite),
    v("passes", "Every check listed is within its limit and nothing is left open", status === "passes", null, worst.cite),
  ];
  const steps: CalcStep[] = [
    { label: "Section", detail: `${r.section.label}: ${fmt(r.section.breadthIn, 3)} x ${fmt(r.section.depthIn, 3)} in., A = ${fmt(r.section.areaIn2)} in², S = ${fmt(r.section.sxIn3)} in³; le/d ${fmt(r.slenderness.strong, 1)} strong axis, ${r.slenderness.weak === null ? "weak axis held by sheathing" : `${fmt(r.slenderness.weak, 1)} weak axis`}${r.kf < 1 ? `; Kf ${r.kf}` : ""}`, cite: [cite("3.7.1", "column stability factor CP"), ...(r.kf < 1 ? [cite("15.3.2", "column stability of a built-up column")] : [])] },
    { label: "Design values", detail: `${r.source}. ${Object.entries(r.factors).filter(([, f]) => Math.abs(f - 1) > 1e-9).map(([k, f]) => `${k} ${fmt(f, 3)}`).join(", ")}`, cite: [source] },
    ...r.cases.map((c): CalcStep => ({
      label: c.name,
      detail: `P ${fmt(c.axialLb, 0)} lb, M ${fmt(c.momentLbIn / 12, 0)} lb·ft. ${c.axialLb < 0 ? `Net tension: ft ${fmt(-c.fc, 0)} psi` : `fc ${fmt(c.fc, 0)} vs Fc' ${fmt(c.fcAllow, 0)} psi`}, fb ${fmt(c.fb1, 0)} vs Fb' ${fmt(c.fb1Allow, 0)} psi${c.fb2 > 0 ? `, weak-axis fb ${fmt(c.fb2, 0)} psi` : ""}${Number.isFinite(c.interaction) ? `; together ${fmt(c.interaction, 3)} and ${fmt(c.stability, 3)}` : ""}`,
      cite: [asce7(i.asce7.edition, c.clause), cite(c.axialLb < 0 ? "3.9.1" : "3.9.2", c.axialLb < 0 ? "bending and axial tension" : "bending and axial compression")],
    })),
    ...r.checks.map((c): CalcStep => ({ label: c.label, detail: c.words, cite: c.cite })),
  ];
  const info = (message: string): CalcIssue => ({ severity: "info", message, cite: [] });
  return {
    values, steps, detail: r,
    issues: [
      info(WOOD_MEMBER_NOTICE), info(WOOD_BEAM_COLUMN_NOT_CHECKED),
      ...r.open.map((message): CalcIssue => ({ severity: "error", message: `${r.mark}: ${message}`, cite: [] })),
      ...failed.map((c): CalcIssue => ({ severity: "error", message: `${r.mark}: ${c.label} is over its limit, ${c.words} (${fmt(c.utilisation * 100, 1)}%)`, cite: c.cite })),
    ],
  };
}

export interface StudPackChoice { readonly plies: number; readonly status: DesignStatus; readonly utilisation: number | null; readonly output: CalcOutput<WoodBeamColumnResult | null> }

/** The fewest plies that pass, trying every count given, with what each came to. Null when none does. */
export function chooseStudPack(input: Omit<WoodBeamColumnInput, "plies"> | Readonly<Record<string, unknown>>, counts: readonly number[] = [1, 2, 3, 4, 5]): { readonly chosen: StudPackChoice | null; readonly tried: readonly StudPackChoice[] } {
  const tried = [...new Set(counts)].sort((a, b) => a - b).map((plies): StudPackChoice => {
    const output = runWoodBeamColumn({ ...input, plies });
    const of = (key: string) => output.values.find((v) => v.key === key)?.value;
    const utilisation = of("max_utilisation");
    return { plies, status: of("status") as DesignStatus, utilisation: typeof utilisation === "number" ? utilisation : null, output };
  });
  return { chosen: tried.find((t) => t.status === "passes") ?? null, tried };
}

export const WOOD_BEAM_COLUMN_EXAMPLE: WoodBeamColumnInput = {
  mark: "Exterior stud pack under GD-1",
  nds: { edition: "2018", source_reference: "SAMPLE: the project's NDS Code of Record, for the worked example" },
  method: "ASD",
  asce7: { edition: "2016", source_reference: "SAMPLE: the project's ASCE 7 Code of Record, for the worked example" },
  values: SAMPLE_MEMBER_VALUES,
  nominal: "2x6",
  plies: 3,
  length_in: 104.5,
  ke: 1,
  weak_axis: "braced_by_sheathing",
  axial: [{ case: "D", lb: 1600 }, { case: "L", lb: 3200 }, { case: "S", lb: 1500 }, { case: "W", lb: -900 }],
  side_load: [{ case: "W", plf: 30 }],
  load_source: "SAMPLE: reaction of GD-1, and 22.5 psf of wind over 16 in.",
  eccentricity_in: { strong: 0, weak: 0 },
  compression_edge: "continuously_braced",
  side_deflection: { limit: 240, wind_share: 0.42, source: "SAMPLE: the wall finish" },
  bears_on: { top: "designed_elsewhere", bottom: { fc_perp_psi: 500, source: "SAMPLE plate", clear_of_end: true } },
};

export const WOOD_BEAM_COLUMN_CALC = defineCalc({
  id: WOOD_BEAM_COLUMN_CALC_ID,
  version: WOOD_BEAM_COLUMN_VERSION,
  domain: "struct",
  title: "Wood stud, post, timber or pack with axial load and bending (NDS 2018 or 2024, ASD or LRFD)",
  summary: "A wood stud, post, solid timber or built-up pack under axial load with wind, side loads on either axis or an eccentric seat: column stability on both axes, nailed and bolted built-up columns, bending with compression, bending with net tension, shear, bearing at each end and bow, over every ASCE 7 basic combination. Uses the values the engineer states. A design aid.",
  codeFamily: null,
  needsModel: false,
  input: woodBeamColumnInputSchema,
  example: WOOD_BEAM_COLUMN_EXAMPLE,
  run: (input) => runWoodBeamColumn(input),
});
