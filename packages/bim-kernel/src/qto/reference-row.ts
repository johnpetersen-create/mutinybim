// SPDX-License-Identifier: Apache-2.0
import { referenceMeasurementStatus } from "../spaces/reference-measurement";
import type { DrawingUnderlay, ReferenceMeasurement } from "../spaces/types";

/** Project a single piece of PDF evidence without running the whole model takeoff. */
export function referenceHandoffRow(u: DrawingUnderlay, r: ReferenceMeasurement, observedDigest?: string) {
  return {
    underlayId: u.id as string,
    id: r.id,
    label: r.label,
    source: { provider: r.source.provider, ref: r.source.ref, page: r.source.page, name: r.source.name, digest: r.source.sourceDigest },
    calibration: {
      sourceOrigin: r.calibration.sourceOrigin, modelOrigin: r.calibration.modelOrigin,
      mmPerUnit: r.calibration.mmPerUnit, rotationDeg: r.calibration.rotationDeg, method: r.calibration.method,
    },
    pageSize: r.pageSize,
    points: r.points,
    ...(r.otherOutlines ? { otherOutlines: r.otherOutlines } : {}),
    ...(r.deductions ? { deductions: r.deductions } : {}),
    kind: r.kind,
    value: r.quantity.value,
    ...(r.gross && r.deducted ? { gross: r.gross.value, deducted: r.deducted.value } : {}),
    unit: r.kind === "count" ? "ea" as const : r.kind === "length" ? "m" as const : "m2" as const,
    status: referenceMeasurementStatus(u, r, observedDigest),
    ...(r.reviewNote ? { reviewNote: r.reviewNote } : {}),
  };
}
