// SPDX-License-Identifier: Apache-2.0
import { decimalBalance } from "@permitzip/bim-units";

export interface HoodTracerBalanceSpec {
  readonly hoodId: string;
  readonly applianceId: string;
  readonly source: string;
  readonly basis: "gross_tracer";
  readonly interval: string;
  readonly durationS: number;
  readonly emittedG: number;
  readonly capturedG: number;
  readonly escapedG: number;
  readonly initialG: number;
  readonly finalG: number;
  readonly toleranceG: number;
}

export interface HoodTracerBalanceResult {
  readonly hoodId: string;
  readonly applianceId: string;
  readonly source: string;
  readonly interval: string;
  readonly durationS: number;
  readonly emittedG: number;
  readonly capturedG: number;
  readonly escapedG: number;
  readonly accumulationG: number;
  readonly residualG: number;
  readonly toleranceG: number;
  readonly balanced: boolean;
  readonly captureFraction: number | null;
  readonly review: string;
}

/** Masses are integrated over the same test interval. Assume no background ingress or other tracer sinks. */
export function hoodTracerBalance(spec: HoodTracerBalanceSpec): HoodTracerBalanceResult {
  const { hoodId, applianceId, source, interval, durationS, emittedG, capturedG, escapedG, initialG, finalG, toleranceG } = spec;
  if (spec.basis !== "gross_tracer") throw Error("Use gross tracer mass. A net hooded heat gain cannot describe plume release.");
  if ([hoodId, applianceId, source, interval].some(id => typeof id !== "string" || !id.trim())) {
    throw Error("Identify the hood, appliance, test interval and data source.");
  }
  if (![emittedG, capturedG, escapedG, initialG, finalG, durationS, toleranceG].every(n => Number.isFinite(n) && n >= 0)
    || durationS === 0 || emittedG === 0 || toleranceG >= emittedG) {
    throw Error("Supply a positive duration and release, nonnegative masses and a tolerance below the release.");
  }
  const accumulationG = decimalBalance([finalG, -initialG]).total;
  const { total: residualG, withinTolerance: balanced } = decimalBalance(
    [emittedG, -capturedG, -escapedG, initialG, -finalG], toleranceG,
  );
  // An initial inventory can also reach the hood. Do not attribute it to the current release.
  const review = !balanced ? "Reconcile the tracer imbalance."
    : initialG > 0 ? "Repeat with a clean start to isolate this release."
    : capturedG > emittedG ? "Check the measured capture above the release."
    : "Confirm the measured interval, tracer-free inlet and all outlet paths.";
  const captureFraction = balanced && initialG === 0 && capturedG <= emittedG ? capturedG / emittedG : null;
  return { hoodId, applianceId, source, interval, durationS, emittedG, capturedG, escapedG, accumulationG,
    residualG, toleranceG, balanced, captureFraction, review };
}
