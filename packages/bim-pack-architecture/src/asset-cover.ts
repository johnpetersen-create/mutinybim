// SPDX-License-Identifier: Apache-2.0
import { round, type GeneratedAssetEnvelope } from "@permitzip/bim-kernel";
import { ROOF_KIND } from "./kinds";

/** The native roof starts at the cover's low edge, measured above the chosen level. */
export function assetCoverSpec(body: Extract<GeneratedAssetEnvelope["body"], { kind: "cover" }>, levelElevationMm: number) {
  const { grade } = body;
  return {
    kind: ROOF_KIND,
    values: {
      "architecture.roof_form": grade ? "shed" : "flat",
      ...(grade ? {
        "architecture.slope_rise": grade.rise,
        "architecture.slope_direction_deg": (grade.axis === "x" ? 0 : 90) + (grade.toward === "positive" ? 0 : 180),
      } : {}),
      "architecture.base_offset_mm": round(body.undersideMm - levelElevationMm),
    },
  };
}
