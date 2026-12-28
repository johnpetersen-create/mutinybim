// SPDX-License-Identifier: Apache-2.0
/**
 * The connections and bearings of a wood deck ledger and its posts, checked by
 * the 2018 NDS (structural.checkWoodConnection, checkWoodConnectedMember
 * and checkWoodBearing).
 *
 * 1. The NDS Code of Record. A model with none gets a SAMPLE NDS 2018 record.
 * 2. A 2x ledger on a 2x rim with 1/2 in. bolts, loaded across the grain: the
 *    yield limits, the geometry factor and the group action factor.
 * 3. The same ledger with the bolts too close to its loaded edge: refused.
 * 4. A blocking piece toe-nailed at its end.
 * 5. A post's end on a beam: the beam in bearing across its grain, and the
 *    post's own end. Both sides of a joint are checked.
 * 6. Two studs pulled up by three bolts: the net section and row tear-out of
 *    the wood beside the bolts' own value. Bunched up, the wood governs. With
 *    no value for the bolts it is incomplete, never a pass.
 * 7. A joist held by bolts near its end: the shear left above them.
 *
 * Every size, property and load is a SAMPLE number with a stated source. The
 * calc has no built-in table. A design aid: compare it with your own check.
 *
 * Run it: `npm run example -- wood-connections`.
 */
import { defineScript, structural } from "@permitzip/bim-script";

const SAMPLE = "SAMPLE value for this example, not a species, grade or product";
const lumber = (thickness: number, angle: number) => ({ material: "sawn_or_glulam", thickness_in: thickness, specific_gravity: 0.5, property_source: SAMPLE, load_to_grain_deg: angle, e_psi: 1_600_000, gross_area_in2: thickness * 9.25 });

const LEDGER = {
  mark: "Ledger to rim, per 2 bolts",
  fastener: { type: "bolt", diameter_in: 0.5, length_in: 4, bending_yield_psi: 45_000, source: SAMPLE },
  main: lumber(1.5, 90), side: lumber(1.5, 90), shear: "single", installation: "face", rows: 1, per_row: 2,
  layout: { end_distance_in: 4, end_loading: "compression", spacing_in_row_in: 3, loaded_edge_in: 3, unloaded_edge_in: 3.25, softwood: true },
  lateral_lb: 420, withdrawal_lb: 0, load_source: "SAMPLE: 10 psf dead and 40 psf live on a 12 ft joist span, bolts at 16 in.", load_duration_factor: 1, service: "dry",
};
const TOE_NAIL = {
  mark: "Blocking toe-nail, two 8d",
  fastener: { type: "nail", diameter_in: 0.131, length_in: 2.5, head_diameter_in: 0.281, bending_yield_psi: 100_000, source: SAMPLE },
  main: lumber(5.5, 0), side: lumber(1.5, 0), shear: "single", installation: "toe_nail", rows: 1, per_row: 2, splitting_prevented: true,
  lateral_lb: 150, withdrawal_lb: 0, load_source: SAMPLE, load_duration_factor: 1.6, service: "dry",
};

const STUD_VALUES = {
  family: "sawn_lumber", id: "sample-stud", species: "SAMPLE species", grade: "SAMPLE grade", fb_psi: 875, fv_psi: 135, fc_psi: 1150, fc_perp_psi: 425, e_psi: 1_400_000, emin_psi: 510_000,
  size_factors: { "2x6": { fb: 1.3, fc: 1.1 }, "2x10": { fb: 1.1, fc: 1 } }, source: { document: SAMPLE, edition: "sample", table: "sample" },
};
const HOLES = { ft_psi: 585, ft_source: SAMPLE, hole_in: 0.6875, rows: [3], spacing_in_row_in: 3, end_distance_in: 7, goes_through: true, off_center: "none" };
const TIE = {
  mark: "Studs at the tie", method: "ASD", values: STUD_VALUES, nominal: "2x6", plies: 2, tension: HOLES, across_grain: "none",
  fastener: { what: "Three 5/8 in. bolts", source: SAMPLE }, demands: [{ name: "Wind uplift", lb: 3000, load_factor: 1.6, fastener_lb: 4200, source: SAMPLE }],
};

export default defineScript({
  kind: "layout",
  reads: { kinds: ["determination"] },
  parameters: {},
  notes: { publicNote: "Check a ledger's bolts, a toe-nailed block and a post's bearing by the 2018 NDS, on SAMPLE loads and properties." },
  run(ctx) {
    if (!structural.ndsCodeOfRecord(ctx).ok) {
      ctx.edit({
        type: "record_determination", determinationId: "det-code-structural-nds-sample", subject: { kind: "model" }, key: "code_of_record.structural.nds",
        title: "Structural Code of Record: NDS 2018 (SAMPLE)", value: "NDS 2018",
        inputs: [{ key: "instrument", value: "NDS" }, { key: "edition", value: "2018" }, { key: "source_reference", value: "SAMPLE record for the wood connection example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with no NDS Code of Record. Not an adoption finding.",
        decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition: "2018", confidence: "low",
      });
    }
    const show = (r: ReturnType<typeof structural.checkWoodConnection>) => ({ status: r.status, governing: r.governing, demandOverLimit: r.maxUtilisation, checks: r.checks.map((c) => `${c.label}: ${c.words}`), problems: r.problems });

    ctx.report("2. Ledger bolts", show(structural.checkWoodConnection(ctx, LEDGER)));
    ctx.report("3. The same, 1 in. from the loaded edge", show(structural.checkWoodConnection(ctx, { ...LEDGER, layout: { ...LEDGER.layout, loaded_edge_in: 1 } })));
    ctx.report("4. Toe-nailed block", show(structural.checkWoodConnection(ctx, TOE_NAIL)));

    const load = { load_lb: 5200, load_source: "SAMPLE post load", net_area_in2: 3.5 * 3.5, length_along_grain_in: 3.5, design_value_source: SAMPLE, service: "dry" };
    ctx.report("5. Post on beam", {
      beam: show(structural.checkWoodBearing(ctx, { mark: "Beam under post", ...load, load_to_grain_deg: 90, end_distance_in: 24, fc_perp_psi: 625 })),
      post: show(structural.checkWoodBearing(ctx, { mark: "Post end", ...load, load_to_grain_deg: 0, fc_psi: 1350, load_duration_factor: 1, size_factor: 1 })),
    });

    ctx.report("6. The wood beside three bolts", {
      "3 in. apart": show(structural.checkWoodConnectedMember(ctx, TIE)),
      "1-7/8 in. apart, 4-1/2 in. from the end": show(structural.checkWoodConnectedMember(ctx, { ...TIE, tension: { ...HOLES, spacing_in_row_in: 1.875, end_distance_in: 4.5 } })),
      "no value for the bolts": structural.checkWoodConnectedMember(ctx, { ...TIE, fastener: undefined, demands: [{ ...TIE.demands[0], fastener_lb: undefined }] }).problems,
    });
    ctx.report("7. A joist bolted near its end", show(structural.checkWoodConnectedMember(ctx, {
      mark: "Joist end", method: "ASD", values: STUD_VALUES, nominal: "2x10", shear: { held_by: "fasteners", effective_depth_in: 6.5, from_end_in: 3 }, across_grain: "none",
      fastener: { what: "Two 1/2 in. bolts", source: SAMPLE }, demands: [{ name: "D + L", lb: 420, load_factor: 1, fastener_lb: 600, source: SAMPLE }],
    })));
    ctx.label("Ledger bolts, a toe-nailed block, a post's bearing and the wood at two connections by the 2018 NDS. SAMPLE values, not for construction.");
  },
});
