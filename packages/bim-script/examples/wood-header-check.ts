// SPDX-License-Identifier: Apache-2.0
/**
 * Sizes a two-ply wood header with struct.wood_beam (allowable stress design,
 * 2018 NDS): tries each depth from the shallowest, reports every check, draws
 * the first one within its limits and puts its live calculation on a sheet.
 *
 * The loads and design values below are round SAMPLE numbers. Replace Fb, Fv,
 * Fc-perp, E, Emin and CF with the values for your species and grade, and say
 * where they come from: the calc has no built-in table and refuses if one is
 * missing. A licensed engineer must review any result before it is used.
 *
 * Run it: `npm run example -- wood-header-check`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const PLIES = 2;
const PLY_IN = 1.5;
/** Top of the header above the floor. */
const TOP_FT = 8;
/** Actual (dressed) depths, each with the size factor CF from the same table as Fb. Sample factors. */
const DEPTHS = [{ depth_in: 5.5, size_factor: 1 }, { depth_in: 7.25, size_factor: 1 }, { depth_in: 9.25, size_factor: 1 }, { depth_in: 11.25, size_factor: 1 }];
const HEADER = {
  mark: "H-1",
  material: "sawn_lumber",
  plies: PLIES,
  dead_plf: 180, // includes the header's own weight
  live_plf: 320,
  fb_psi: 1000,
  fv_psi: 150,
  fc_perp_psi: 500,
  e_psi: 1_500_000,
  emin_psi: 550_000,
  design_value_source: "SAMPLE NUMBERS, not a real species or grade",
  compression_edge: "unbraced", // over its whole span
  bearing_length_in: 3,
  live_deflection_limit: 360,
  total_deflection_limit: 240,
};

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  notes: { publicNote: "Header H-1 sized with a wood beam check on sample loads and design values. A licensed engineer must review it." },
  parameters: { span_ft: { type: "number", label: "Header design span, ft", default: 6 } },
  run(ctx, { span_ft }) {
    const tried = DEPTHS.map((size) => {
      const answer = ctx.calc({ calc: "struct.wood_beam", inputs: { ...HEADER, ...size, thickness_in: PLY_IN, span_ft } });
      if (!answer.ok) throw new Error(answer.reason);
      const value = (key: string) => answer.run.values.find((v) => v.key === key)?.value ?? null;
      return {
        ...size,
        within: value("passes") === true,
        governing: value("governing"),
        demandOverLimit: value("max_utilisation"),
        over: answer.run.issues.filter((i) => i.severity === "error").map((i) => i.message),
        notices: answer.run.issues.filter((i) => i.severity !== "error").map((i) => i.message),
      };
    });
    const pick = tried.find((t) => t.within);
    ctx.report("H-1 wood header sizes tried", { tried: tried.map(({ notices: _, ...t }) => t), notices: tried[0]?.notices });
    if (!pick) {
      ctx.label(`No depth tried is within its limits at ${span_ft} ft`);
      return;
    }
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const header = building.beam(ctx, { level, from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(span_ft), y: units.ft(0) }, width: units.in(PLIES * PLY_IN), depth: units.in(pick.depth_in), baseOffset: units.ft(TOP_FT), mark: HEADER.mark });
    // The live block reads the span, size and mark from the header. The other inputs are its options.
    const { mark: _mark, ...options } = HEADER;
    const sheet = documents.sheet(ctx, { number: "S-CALC-H1", name: "WOOD HEADER CALCULATION" });
    documents.placeCalcBlock(ctx, sheet, "struct.wood_beam", { x: units.mm(40), y: units.mm(40) }, { subjectId: header, title: "H-1 WOOD HEADER CHECK", options: { ...options, size_factor: pick.size_factor } });
    ctx.label(`H-1: ${PLIES} plies x ${pick.depth_in} in. is the shallowest within its limits. Engineer to confirm`);
  },
});
