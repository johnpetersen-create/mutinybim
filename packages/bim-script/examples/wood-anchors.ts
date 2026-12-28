// SPDX-License-Identifier: Apache-2.0
/**
 * Cast-in anchors under wood framing, checked by ACI 318-19 Chapter 17
 * (structural.checkWoodAnchorage).
 *
 * 1. The ACI 318 Code of Record. A model with none gets a SAMPLE one.
 * 2. Four sill bolts on an 8 in. stem wall, pushed along the wall. The bolts
 *    stand far enough apart to be checked one at a time.
 * 3. A hold-down's rod in the end of the same wall, first 10 in. deep, where
 *    it breaks the concrete out, then in a wider footing.
 * 4. A post base's rod under uplift and shear at once.
 * 5. A hooked bolt pulled up, a pair of rods loaded beside their middle, and a
 *    seismic load in Seismic Design Category D, each with what it needs stated.
 * 6. Without that, it says what is missing. A load given at ASD is refused.
 *
 * Loads are strength level. Every size, property and load is a SAMPLE number.
 *
 * Run it: `npm run example -- wood-anchors`.
 */
import { defineScript, structural } from "@permitzip/bim-script";

const SAMPLE = "SAMPLE value for this example";
const concrete = (thickness: number, along: [number, number], across: [number, number]) => ({ fc_psi: 3000, lambda: 1, cracked: true, thickness_in: thickness, edges_in: { along, across }, cover_in: 1.5, aggregate_in: 0.75, source: SAMPLE });
const rod = { type: "cast_in_headed", diameter_in: 0.625, stress_area_in2: 0.226, bearing_area_in2: 0.671, fya_psi: 36_000, futa_psi: 58_000, ductile: true, torqued: false, in_shear: 1, source: SAMPLE };
const common = { seismic: { sdc: "B", source: SAMPLE }, concentric: true, load_level: "strength" };
const wind = (loads: object) => [{ name: "0.9D + 1.0W", kind: "wind", source: SAMPLE, ...loads }];

const SILL = { mark: "Sill bolts", ...common, concrete: concrete(24, [12, 12], [2.75, 5.25]), anchors: { ...rod, embedment_in: 7, along: { count: 4, spacing_in: 48 }, in_shear: 4 }, demands: wind({ along_lb: 6000 }) };
const HOLD_DOWN = { mark: "Hold-down rod", ...common, concrete: concrete(24, [6, 200], [4, 4]), anchors: { ...rod, embedment_in: 10 }, demands: wind({ tension_lb: 5200 }) };
const POST_BASE = { mark: "Post base", ...common, concrete: concrete(12, [12, 12], [12, 12]), anchors: { ...rod, embedment_in: 8 }, demands: wind({ tension_lb: 2500, across_lb: 900 }) };

export default defineScript({
  kind: "layout",
  reads: { kinds: ["determination"] },
  parameters: {},
  notes: { publicNote: "Check SAMPLE sill bolts, a hold-down's rod and a post base's rod in concrete by ACI 318-19 Chapter 17, and name what is not checked." },
  run(ctx) {
    const recorded = ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === "code_of_record.structural.aci318");
    if (!recorded) ctx.edit({
      type: "record_determination", determinationId: "det-code-structural-aci318-sample", subject: { kind: "model" }, key: "code_of_record.structural.aci318", title: "Structural Code of Record: ACI 318-19 (SAMPLE)", value: "ACI 318-19",
      inputs: [{ key: "instrument", value: "ACI 318" }, { key: "edition", value: "2019" }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
      reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition: "2019", confidence: "low",
    });
    const show = (spec: Readonly<Record<string, unknown>>) => { const r = structural.checkWoodAnchorage(ctx, spec); return { status: r.status, governing: r.governing, demandOverLimit: r.maxUtilisation, checks: r.checks.map((c) => `${c.label}: ${c.words}`), problems: r.problems }; };
    ctx.report("2. Sill bolts along the wall", show(SILL));
    ctx.report("3. Hold-down rod", { "in the 8 in. wall's end": show(HOLD_DOWN), "in a 24 in. wide footing": show({ ...HOLD_DOWN, concrete: concrete(24, [12, 200], [12, 12]) }) });
    ctx.report("4. Post base", show(POST_BASE));
    const footing = concrete(24, [12, 200], [12, 12]);
    ctx.report("5. Stated in full", {
      "a hooked bolt pulled up": show({ ...POST_BASE, anchors: { ...POST_BASE.anchors, type: "cast_in_hooked", hook_in: 2.5 }, demands: wind({ tension_lb: 900 }) }),
      "two rods, 1 in. off their middle": show({ ...HOLD_DOWN, concentric: false, concrete: footing, anchors: { ...HOLD_DOWN.anchors, along: { count: 2, spacing_in: 6 }, in_shear: 2 }, demands: [{ ...HOLD_DOWN.demands[0], off_center: { tension_along_in: 1 } }] }),
      "seismic, SDC D, with overstrength": show({ ...HOLD_DOWN, concrete: footing, seismic: { sdc: "D", source: SAMPLE, tension: { by: "overstrength", omega_o: 2.5, source: SAMPLE } }, demands: [{ name: "0.9D + 1.0E", kind: "seismic", source: SAMPLE, tension_lb: 3000, earthquake: { tension_lb: 3000 } }] }),
    });
    ctx.report("6. Not checked", {
      "seismic, SDC D": show({ ...HOLD_DOWN, concrete: footing, seismic: { sdc: "D", source: SAMPLE }, demands: [{ ...HOLD_DOWN.demands[0], name: "0.9D + 1.0E", kind: "seismic" }] }).problems,
      "a hooked bolt pulled up": show({ ...POST_BASE, anchors: { ...POST_BASE.anchors, type: "cast_in_hooked" } }).problems,
      "ASD loads": show({ ...HOLD_DOWN, load_level: "asd" }).problems,
    });
    ctx.label("Anchors in concrete under wood framing by ACI 318-19. SAMPLE values, not for construction.");
  },
});
