// SPDX-License-Identifier: Apache-2.0
/**
 * Geotechnical Slope Stability Analysis (`civil.slope_stability`):
 * - 2H:1V compacted cohesive-frictional embankment (circular Bishop & Fellenius OMS)
 * - Pseudostatic seismic 2.5H:1V embankment check (`kh = 0.15`)
 * - Shallow translational infinite slope check (`beta = 22 deg`, `z = 8 ft`, `ru = 0.25`)
 * - Live `civil.slope_stability` calculation block placed on sheet `C-506`
 *
 * Run it: `npm run example -- slope-stability`
 */
import { civil, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {
    sheet: { type: "text", label: "Number of the new civil sheet", default: "C-506", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("Geotechnical slope stability analysis on sheet C-506");
    ctx.note({
      publicNote:
        "Run USACE EM 1110-2-1902 / FHWA GEC-11 geotechnical slope stability checks (Simplified Bishop, Fellenius OMS, pseudostatic seismic kh, and infinite slope) via civil.slopeStability and place live calculation blocks on sheet C-506.",
    });

    // 1. 2H:1V compacted embankment (static circular Bishop + Fellenius)
    const embankmentSpec = {
      mode: "circular_bishop" as const,
      slope_height_ft: 25,
      horizontal_to_vertical: 2.0,
      c_psf: 250,
      phi_deg: 28,
      gamma_pcf: 120,
      ru: 0.1,
      kh: 0,
      n_slices: 20,
      required_fs_static: 1.5,
      mark: "East Embankment 2H:1V",
    };
    const embankment = civil.slopeStability(ctx, embankmentSpec);

    // 2. Pseudostatic seismic embankment check (2.5H:1V, kh = 0.15)
    const seismicSpec = {
      mode: "circular_bishop" as const,
      slope_height_ft: 20,
      horizontal_to_vertical: 2.5,
      c_psf: 250,
      phi_deg: 30,
      gamma_pcf: 120,
      ru: 0,
      kh: 0.15,
      n_slices: 20,
      required_fs_static: 1.5,
      required_fs_seismic: 1.1,
      mark: "South Basin Berm 2.5H:1V (Seismic)",
    };
    const seismic = civil.slopeStability(ctx, seismicSpec);

    // 3. Infinite slope shallow translational check
    const infiniteSpec = {
      mode: "infinite_slope" as const,
      slope_height_ft: 25,
      slope_angle_deg: 22,
      slip_depth_ft: 8,
      c_psf: 50,
      phi_deg: 32,
      gamma_pcf: 120,
      ru: 0.25,
      required_fs_static: 1.5,
      mark: "West Cut Veneer (Infinite Slope)",
    };
    const infinite = civil.slopeStability(ctx, infiniteSpec);

    const refCount = ctx.calcs().find((c) => c.id === "civil.slope_stability")?.references.count ?? 0;

    ctx.report("Embankment 2H:1V (Circular Bishop & Fellenius)", {
      status: embankment.status,
      fsStatic: embankment.fsStatic,
      fsFellenius: embankment.detail.circular?.governingResult.fsFellenius,
      criticalCircle: embankment.detail.circular
        ? {
            centerXFt: embankment.detail.circular.governingResult.centerXFt,
            centerYFt: embankment.detail.circular.governingResult.centerYFt,
            radiusFt: embankment.detail.circular.governingResult.radiusFt,
            iterations: embankment.detail.circular.governingResult.bishopIterations,
          }
        : null,
    });

    ctx.report("Pseudostatic Seismic 2.5H:1V (kh = 0.15)", {
      status: seismic.status,
      fsStatic: seismic.fsStatic,
      fsSeismic: seismic.fsSeismic,
      fsFellenius: seismic.detail.circular?.governingResult.fsFellenius,
    });

    ctx.report("Infinite Slope Shallow Translational Check", {
      status: infinite.status,
      fsStatic: infinite.fsStatic,
      porePressurePsf: infinite.detail.infinite?.porePressurePsf,
      referenceCases: refCount,
    });

    // Place two side-by-side live civil.slope_stability calculation blocks on sheet C-506
    const sheet = documents.sheet(ctx, {
      number: params.sheet || "C-506",
      name: "GEOTECHNICAL SLOPE STABILITY CALCULATIONS",
      discipline: "civil",
    });

    const staticBlock = civil.slopeStabilityBlock({
      ...embankmentSpec,
      title: "SLOPE STABILITY - 2H:1V EMBANKMENT (STATIC)",
    });
    documents.placeCalcBlock(ctx, sheet, staticBlock.template, { x: units.mm(25), y: units.mm(25) }, {
      title: staticBlock.title,
      options: staticBlock.options,
    });

    const seismicBlock = civil.slopeStabilityBlock({
      ...seismicSpec,
      title: "SLOPE STABILITY - 2.5H:1V BERM (SEISMIC kh=0.15)",
    });
    documents.placeCalcBlock(ctx, sheet, seismicBlock.template, { x: units.mm(430), y: units.mm(25) }, {
      title: seismicBlock.title,
      options: seismicBlock.options,
    });
  },
});
