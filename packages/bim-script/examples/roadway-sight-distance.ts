// SPDX-License-Identifier: Apache-2.0
/**
 * AASHTO Green Book (7th Ed., Chapter 3) roadway sight distance & curve geometry.
 *
 * Evaluates stopping sight distance (SSD) on level and sloped roadways, crest & sag
 * vertical curve K-values (L >= S and L < S regimes, rider comfort, K <= 167 drainage
 * check), horizontal curve minimum radius & sightline offset (HSO / M), decision sight
 * distance (Maneuvers A-E), and two-lane passing sight distance, then places live
 * `civil.roadway_sight_distance` calculation blocks onto sheet C-505.
 *
 * Run it: `npm run example -- roadway-sight-distance`
 */
import { civil, defineScript, documents, units } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"] },
  parameters: {
    sheet: { type: "text", label: "Target civil sheet number", default: "C-505", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.note({
      publicNote:
        "Run AASHTO Green Book Ch. 3 roadway sight distance checks (crest, sag, and horizontal curve HSO) and place live calculation blocks on sheet C-505.",
    });

    const crestSpec = {
      mark: "STA 14+50 CREST VC-1",
      design_speed_mph: 55,
      grade_pct: -4,
      vertical_curve: { kind: "crest" as const, g1_pct: 3, g2_pct: -4, provided_length_ft: 950 },
      dsd_maneuver: "A" as const,
      include_passing_sight: true,
    };

    const sagSpec = {
      mark: "STA 28+00 SAG VC-2",
      design_speed_mph: 45,
      grade_pct: 0,
      vertical_curve: { kind: "sag" as const, g1_pct: -4, g2_pct: 3, provided_length_ft: 600 },
      dsd_maneuver: "C" as const,
    };

    const horizSpec = {
      mark: "STA 41+20 HORIZ HC-1",
      design_speed_mph: 50,
      grade_pct: 0,
      horizontal_curve: { radius_ft: 800, superelevation_pct: 6, provided_offset_ft: 18 },
    };

    const crest = civil.roadwaySightDistance(ctx, crestSpec);
    const sag = civil.roadwaySightDistance(ctx, sagSpec);
    const horiz = civil.roadwaySightDistance(ctx, horizSpec);

    ctx.report("AASHTO Green Book Ch. 3 sight distance checks", {
      crest: {
        status: crest.status,
        ssdDesignFt: crest.detail.ssdDesignFt,
        lMinFt: crest.detail.verticalCurve?.lMinFt,
        kMin: crest.detail.verticalCurve?.kMin,
        psdFt: crest.detail.psdFt,
      },
      sag: {
        status: sag.status,
        ssdDesignFt: sag.detail.ssdDesignFt,
        lMinFt: sag.detail.verticalCurve?.lMinFt,
        lComfortFt: sag.detail.verticalCurve?.lComfortFt,
        dsdFt: sag.detail.dsdFt,
      },
      horizontal: {
        status: horiz.status,
        ssdDesignFt: horiz.detail.ssdDesignFt,
        rMinFt: horiz.detail.horizontalCurve?.rMinFt,
        hsoFt: horiz.detail.horizontalCurve?.hsoFt,
        failedChecks: horiz.detail.failedChecks,
      },
    });

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "ROADWAY SIGHT DISTANCE & CURVE GEOMETRY",
      discipline: "civil",
    });

    const crestBlock = civil.roadwaySightDistanceBlock(crestSpec);
    const horizBlock = civil.roadwaySightDistanceBlock(horizSpec);

    documents.placeCalcBlock(ctx, sheet, crestBlock.template, { x: mm(25), y: mm(25) }, {
      title: "CREST VERTICAL CURVE (55 MPH, -4% GRADE)",
      options: crestBlock.options,
    });
    documents.placeCalcBlock(ctx, sheet, horizBlock.template, { x: mm(445), y: mm(25) }, {
      title: "HORIZONTAL CURVE HSO CHECK (50 MPH, R=800 FT)",
      options: horizBlock.options,
    });

    ctx.label(`Roadway sight distance calculations placed on ${params.sheet}`);
  },
});
