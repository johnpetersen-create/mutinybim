import { lengthText, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import { fromCanonical, to } from "@permitzip/bim-units";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { frameOf, type FrameBeam } from "./frame";
import { structuralLoadPath } from "./load-path";
import { PRESTRESSED_MEMBER_CALC_ID, prestressedMemberInputSchema, type PrestressedMemberInput } from "./prestressed";
import { PRESTRESSED_REVIEW_NOTICE, runPrestressedMember } from "./prestressed-calc";

/**
 * `struct.prestressed_member` as a live calculation block on a sheet. The
 * block's options carry the calc's own inputs (flat numbers, unit in the
 * name). When the block names a beam as its subject, the span is that beam's
 * plan length and, unless the options give `live_plf`, the live load is the
 * beam's tributary live load from the gravity load path. Section properties
 * come from the options until precast sections are in the catalogue (#1209).
 */

export const PRESTRESSED_MEMBER_SHEET_ID = PRESTRESSED_MEMBER_CALC_ID;

const MM_PER_FT = 304.8;

/** Sheet text in glyphs the sheet font has (φ and ⁴ print as "?"). */
const printText = (text: string) => text.replace(/φ/g, "phi ").replace(/⁴/g, "4").replace(/√/g, "sqrt ");

const fmt = (v: number, places = 2) => (Math.round(v * 10 ** places) / 10 ** places).toLocaleString("en-US", { maximumFractionDigits: places });

export function prestressedMemberSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const options: Record<string, unknown> = { ...(request.options ?? {}) };
  delete options.useBuiltinFallback;
  let beam: FrameBeam | null = null;
  let liveFromPath = false;
  let pointLoads: readonly string[] = [];
  if (request.subjectId) {
    const found = frameOf(model).byId.get(request.subjectId);
    if (!found || !("sectionName" in found) || !("end" in found)) return { refused: `${request.subjectId} isn't a beam the Structural add-on reads; pick a beam, or give span_ft with no subject` };
    beam = found;
    const lengthMm = Math.hypot(found.end.x - found.start.x, found.end.y - found.start.y);
    options.span_ft = Math.round((lengthMm / MM_PER_FT) * 1000) / 1000;
    if (options.mark === undefined) options.mark = found.label;
    if (options.live_plf === undefined) {
      const fromPath = structuralLoadPath(model).beams.find((b) => b.id === found.id);
      if (fromPath) {
        pointLoads = fromPath.pointLoads.map((p) => p.from);
        // The member block takes one even load, so a stepped one is given at its heaviest.
        const parts = fromPath.partialLoads.filter((p) => p.loadCase === "live");
        const even = fromPath.uniformLive - parts.reduce((sum, p) => sum + p.load * (p.to - p.from), 0) / fromPath.span;
        const heaviest = Math.max(0, ...parts.map((s) => parts.reduce((sum, p) => sum + (p.from <= s.from && s.from < p.to ? p.load : 0), 0)));
        options.live_plf = Math.round(to(fromCanonical("line_load", even + heaviest), "plf") * 10) / 10;
        liveFromPath = true;
      }
    }
  }
  const parsed = prestressedMemberInputSchema.safeParse(options);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { refused: `The prestressed member block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}` };
  }
  const i: PrestressedMemberInput = parsed.data;
  const out = runPrestressedMember(i);
  const res = out.detail;
  if (!res) return { refused: out.issues[0]?.message ?? "The member can't be checked" };

  // Stations come from the calculation in feet. Convert before display rounding.
  const units = unitSystemOf(model);
  const station = (ft: number) => units === "metric" ? lengthText(ft * MM_PER_FT, units) : `${fmt(ft)} ft`;
  const checkStation = (check: (typeof res.checks)[number]) => {
    if (check.atFt === null) return "—";
    if (units === "imperial") return fmt(check.atFt);
    // The check summaries round feet to hundredths. Use the same full-precision
    // stations as Mu and Vu to keep the metric table and the input notes aligned.
    if (check.key === "flexure" && res.strength) return station(res.strength.atFt);
    if ((check.key === "shear" || check.key === "shear_minimum") && res.shear) return station(res.shear.atFt);
    return station(check.atFt);
  };
  const typed = (key: string, label: string, unit: string, value: number, basis: string): CalcSheetInput => ({ key, label: printText(label), unit, bind: { from: "typed", value: Math.round(value * 1000) / 1000 }, basis: printText(basis) });
  const inputs: CalcSheetInput[] = [
    typed("span", "Span, centre to centre of bearings", "ft", i.span_ft, beam ? `Plan length of ${beam.label}` : "Typed"),
    typed("area", "Precast area A", "in2", i.area_in2, `I = ${fmt(i.inertia_in4, 0)} in⁴, yb = ${fmt(i.yb_in)} in, h = ${fmt(i.h_in)} in`),
    typed("fc", "Precast f'c (f'ci at release)", "psi", i.fc_psi, `f'ci = ${fmt(i.fci_psi, 0)} psi`),
    typed("strands", "Strands", "ea", i.strand_count, `${i.strand_diameter_in} in, ${i.fpu_ksi} ksi, e = ${fmt(i.e_end_in)} in end / ${fmt(i.e_mid_in)} in midspan`),
    typed("loss", "Lump-sum long-term loss", "%", i.loss_percent, "Of the jacking stress; elastic shortening computed"),
    typed("topping", "Composite topping", "in", i.topping_in, i.topping_in > 0 ? `f'c = ${fmt(i.topping_fc_psi ?? 0, 0)} psi, ${fmt(i.topping_width_in ?? i.top_width_in, 1)} in wide` : "None"),
    typed("dead", "Self weight + topping + superimposed dead", "plf", res.section.selfWeightPlf + res.section.toppingWeightPlf + i.superimposed_dead_plf, `${fmt(res.section.selfWeightPlf, 1)} + ${fmt(res.section.toppingWeightPlf, 1)} + ${fmt(i.superimposed_dead_plf, 1)} plf`),
    typed("live", "Live load", "plf", i.live_plf, liveFromPath ? `Tributary live load by use, gravity load path (${beam?.label ?? ""})${pointLoads.length > 0 ? `; point loads on the beam (${pointLoads.join(", ")}) are not in this uniform-load check` : ""}` : "Typed"),
    typed("fse", "Effective strand stress fse", "ksi", res.prestress.fseKsi, `fpj ${fmt(res.prestress.fpjKsi)} ksi; elastic shortening ${fmt(res.prestress.elasticShorteningKsi)} ksi`),
  ];
  const steps: CalcSheetSpec["steps"][number][] = [];
  if (res.strength) {
    inputs.push(
      typed("mu", "Factored moment Mu", "kip.ft", res.strength.muKipFt, `${i.dead_factor}D + ${i.live_factor}L at ${station(res.strength.atFt)}`),
      typed("phi_mn", "Design strength φMn", "kip.ft", res.strength.phiMnKipFt, `fps ${fmt(res.strength.fpsKsi)} ksi, φ ${fmt(res.strength.phi, 3)} (ACI 318-19 20.3.2.3.1)`),
    );
    steps.push({ key: "flexure_ratio", label: printText("Mu ÷ φMn"), formula: "{mu} / {phi_mn}", unit: "1" });
  }
  if (res.shear) {
    inputs.push(
      typed("vu", "Factored shear Vu at h/2", "kip", res.shear.vuKip, `At ${station(res.shear.atFt)} from the support`),
      typed("phi_vc", "Design shear strength φVc", "kip", res.shear.phiVcKip, "Simplified Vc (ACI 318-19 Table 22.5.6.2)"),
    );
    steps.push({ key: "shear_ratio", label: printText("Vu ÷ φVc"), formula: "{vu} / {phi_vc}", unit: "1" });
  }
  inputs.push(
    typed("camber_final", "Net long-term camber (+ up)", "in", res.deflection.finalNetIn, `Release ${fmt(res.deflection.releaseNetIn)} in, erection ${fmt(res.deflection.erectionNetIn)} in (PCI long-time multipliers)`),
    typed("live_defl", "Live-load deflection", "in", res.deflection.liveIn, `Limit L/${i.live_deflection_limit} = ${fmt(res.deflection.liveLimitIn, 3)} in`),
    typed("failed", "Checks failed", "ea", res.checks.filter((c) => c.status === "fail").length, `${res.checks.length} checks; ${res.checks.filter((c) => c.status === "warn").length} need action`),
  );
  steps.push({ key: "passes", label: "Member passes every check (1 yes, 0 no)", formula: "{failed} <= 0", unit: "1" });

  return {
    template: PRESTRESSED_MEMBER_SHEET_ID,
    title: `Prestressed member check — ${i.mark ?? beam?.label ?? "member"}`,
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: "ACI 318-19 20.3.2.3.1, 22.2, 21.2.2, 9.6.2, 22.5.6.2, 24.2.2, 24.5", note: "Strand stresses, transfer and service stresses, flexure with the approximate fps, 1.2 Mcr, simplified shear, live deflection" },
      { section: "PCI Design Handbook, long-time camber multipliers", edition: "8th", note: "Martin's method" },
      { section: "Use", note: PRESTRESSED_REVIEW_NOTICE },
    ],
    sections: [
      {
        title: "Checks (stresses + compression, − tension)",
        headers: ["Check", "Demand", "Limit", "Unit", units === "metric" ? "At" : "At (ft)", "Result", "ACI 318-19"],
        rows: res.checks.map((c) => [c.label, fmt(c.demand), fmt(c.capacity), c.unit, checkStation(c), c.status.toUpperCase(), c.clause].map(printText)),
      },
    ],
    result: { key: "passes", label: "Member passes (1 yes, 0 no)" },
  };
}

export const PRESTRESSED_MEMBER_SHEET: CalcSheetTemplateRow = {
  id: PRESTRESSED_MEMBER_SHEET_ID,
  label: "Prestressed precast member",
  discipline: "structure",
  subjectKinds: ["beam"],
  build: (model, request) => prestressedMemberSheetSpec(model, request),
};
