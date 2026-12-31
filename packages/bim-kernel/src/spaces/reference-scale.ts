// SPDX-License-Identifier: Apache-2.0
import type { UnderlayCalibration } from "./types";

/** A page or region without an independent vertical scale uses its own horizontal scale. */
export function referenceScaleY(scale: Pick<UnderlayCalibration, "mmPerUnit" | "mmPerUnitY">): number {
  return scale.mmPerUnitY ?? scale.mmPerUnit;
}
