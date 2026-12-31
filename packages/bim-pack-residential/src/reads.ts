// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf } from "@permitzip/bim-kernel";
import type { ModelState, PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { computeModelEnvelopeTakeoff, type EnvelopeDefaults } from "./envelope";
import { CLADDING_SYSTEMS, RESIDENTIAL_READ } from "./ids";
import { TakeoffDimensionError } from "./shared";
import { RESIDENTIAL_SHOWCASE_READ } from "./showcase";

export const envelopeReadInput = z
  .strictObject({
    claddingSystem: z.enum(CLADDING_SYSTEMS).optional(),
    exposureMm: z.number().positive().optional(),
    stockLengthMm: z.number().positive().optional(),
    panelWidthMm: z.number().positive().optional(),
    panelHeightMm: z.number().positive().optional(),
    battenSpacingMm: z.number().positive().optional(),
    battenWidthMm: z.number().positive().optional(),
    wastePct: z.number().min(0).max(50).optional(),
    kerfMm: z.number().min(0).optional(),
    wrbRollWidthMm: z.number().positive().optional(),
    wrbRollLengthMm: z.number().positive().optional(),
    wrbHorizontalLapMm: z.number().min(0).optional(),
    wrbVerticalLapMm: z.number().min(0).optional(),
    wrbBandAllowanceMm: z.number().min(0).optional(),
    casingWidthMm: z.number().positive().optional(),
    casingStockLengthMm: z.number().positive().optional(),
    headFlashingOverhangMm: z.number().min(0).optional(),
    cornerBoardWidthMm: z.number().positive().optional(),
    cornerBoardStockLengthMm: z.number().positive().optional(),
    soffitDepthMm: z.number().min(0).optional(),
    fasciaHeightMm: z.number().min(0).optional(),
    fasciaStockLengthMm: z.number().positive().optional(),
    friezeHeightMm: z.number().min(0).optional(),
  })
  .optional();

export const ENVELOPE_TAKEOFF_READ: PackReadDef = {
  id: RESIDENTIAL_READ.envelopeTakeoff,
  label: "Reactive exterior envelope takeoff (cladding, WRB, opening trim, corners & roof edges)",
  run(model: ModelState, raw: unknown, scope) {
    const parsed = envelopeReadInput.safeParse(raw);
    if (!parsed.success) {
      return { refused: parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") };
    }
    if (scope && !scope.complete) {
      return { refused: "This takeoff needs the whole model. Set reads: { all: true }." };
    }
    const defaults: EnvelopeDefaults = parsed.data ?? {};
    try {
      return computeModelEnvelopeTakeoff(model.elements, defaults, unitSystemOf(model));
    } catch (error) {
      if (error instanceof TakeoffDimensionError) return { refused: error.message };
      throw error;
    }
  },
};

export const RESIDENTIAL_PACK_READS: readonly PackReadDef[] = [
  ENVELOPE_TAKEOFF_READ,
  RESIDENTIAL_SHOWCASE_READ,
];
