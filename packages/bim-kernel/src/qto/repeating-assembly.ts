// SPDX-License-Identifier: Apache-2.0
import { measure, type Measure } from "@permitzip/bim-units";
import { ceilingSlope, isOpenToStructure } from "../ceilings/read";
import { planRings } from "../placement/plan-rings";
import { slabIsSloped } from "../placement/slab-top";
import { axisRectangle } from "../spaces/rectangle-coverage";
import type { BimElement } from "../types";
import { measuredValue } from "./measure";

export interface AssemblyPattern {
  /** Axis across the repeats. Each member runs along the other axis. */
  readonly across: "x" | "y";
  readonly width: Measure;
  readonly pitch?: Measure;
  readonly convention?: "full_modules";
  /** One unspliced piece per run, with no cutting or offcut reuse. */
  readonly stockLength: Measure;
  /** Non-negative percent of installed length. Use 10 for 10%, or 0 for no waste. */
  readonly allowancePct: number;
}

export type AssemblyTakeoff = {
  readonly faceId: string;
  readonly pattern: AssemblyPattern;
} & (
  | { readonly status: "not_assessed"; readonly faceArea: Measure | null; readonly reason: string }
  | { readonly status: "assessed"; readonly faceArea: Measure; readonly count: number; readonly installedLength: Measure;
      readonly allowanceLength: Measure; readonly requiredLength: Measure; readonly stockPieces: number; readonly buyLength: Measure }
);

const sameLength = (a: number, b: number) => Math.abs(a - b) <= Number.EPSILON * b * 4;
// Only the face dimensions inherit cancellation error from subtracting site coordinates.
// Cap that allowance at a nanometre. Pattern dimensions still use the stricter unit check.
function matchesExtent(length: number, extent: number, lowMm: number, highMm: number): boolean {
  const error = Number.EPSILON * (Math.abs(lowMm) + Math.abs(highMm)) / 1000;
  return sameLength(length, extent) || Math.abs(length - extent) <= Math.min(error, 1e-9);
}
const positiveLength = (v?: Measure): v is Measure => v?.kind === "length" && Number.isFinite(v.value) && v.value > 0;

/** A separate buy quantity for one measured face. Never replace its area or element count. */
export function repeatingAssemblyTakeoff(elements: Readonly<Record<string, BimElement>>, faceId: string, pattern: AssemblyPattern): AssemblyTakeoff {
  const face = elements[faceId];
  const area = measuredValue(elements, faceId, "qto.area");
  const faceArea = area === null ? null : measure("area", area, "m2");
  const skip = (reason: string): AssemblyTakeoff => ({ faceId, pattern, faceArea, status: "not_assessed", reason });
  if (!faceArea || (face?.kind !== "ceiling" && face?.kind !== "slab")) return skip("Select a measurable ceiling or slab.");
  if (face.kind === "ceiling" && isOpenToStructure(face)) return skip("Select a ceiling with a physical surface.");
  if (face.kind === "ceiling" ? ceilingSlope(face) !== null : slabIsSloped(face)) return skip("Select a flat face.");
  const rings = planRings(face);
  const box = rings && rings.holes.length === 0 ? axisRectangle(rings.outline) : undefined;
  if (!box) return skip("Use an axis-aligned rectangle without openings.");

  const { across, width, pitch, convention, stockLength, allowancePct } = pattern;
  if (across !== "x" && across !== "y") return skip("Declare the axis across the repeats.");
  if (convention !== "full_modules") return skip("Declare the full-module convention.");
  if (!positiveLength(pitch)) return skip("Declare a positive pitch.");
  if (!positiveLength(width) || (width.value > pitch.value && !sameLength(width.value, pitch.value))) return skip("Declare a positive width no greater than the pitch.");
  if (!Number.isFinite(allowancePct) || allowancePct < 0) return skip("Declare a non-negative allowance percentage.");

  const x = (box.maxX - box.minX) / 1000, y = (box.maxY - box.minY) / 1000;
  const span = across === "x" ? x : y;
  const fitsX = (length: number) => matchesExtent(length, x, box.minX, box.maxX);
  const fitsY = (length: number) => matchesExtent(length, y, box.minY, box.maxY);
  const fitsSpan = across === "x" ? fitsX : fitsY;
  const fitsRun = across === "x" ? fitsY : fitsX;
  const count = Math.round(span / pitch.value);
  // Allow floating-point unit conversion noise, never guess how to treat a partial edge module.
  if (!Number.isSafeInteger(count) || count < 1 || !fitsSpan(count * pitch.value))
    return skip("The span must contain a whole number of modules.");
  if (!positiveLength(stockLength) || !fitsRun(stockLength.value))
    return skip("Each unspliced stock piece must match one full run.");

  const run = stockLength.value;
  const installed = count * run;
  const allowance = installed * allowancePct / 100;
  const required = installed + allowance;
  const extra = count * allowancePct / 100;
  // 375 × 8.8% evaluates just above 33. Check the percentage for the nearest
  // whole piece before rounding up, so a genuinely larger allowance still buys one more.
  const nearest = Math.round(extra);
  const stockPieces = count + (nearest * 100 / count === allowancePct ? nearest : Math.ceil(extra));
  const buy = stockPieces * run;
  if (!Number.isSafeInteger(stockPieces) || !Number.isFinite(required) || !Number.isFinite(buy))
    return skip("The stock quantity is too large.");
  return {
    faceId, pattern, faceArea, status: "assessed", count, installedLength: measure("length", installed, "m"),
    allowanceLength: measure("length", allowance, "m"), requiredLength: measure("length", required, "m"),
    stockPieces, buyLength: measure("length", buy, "m"),
  };
}
