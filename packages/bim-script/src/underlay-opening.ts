// SPDX-License-Identifier: Apache-2.0
import { planUnderlayOpening, type ModelState, type UnderlayOpeningPlan } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export interface OpeningFromCadSpec {
  /** The linked DXF or DWG underlay's id (from `documents.underlays`). */
  readonly underlay: string;
  /** The line's two ends in drawing units, exactly as the drawing gives them; either order. */
  readonly line: { readonly from: { readonly x: number; readonly y: number }; readonly to: { readonly x: number; readonly y: number } };
  /** The wall the opening goes in. */
  readonly wall: string;
  /** Layers the person names as opening layers. The line must be on one of them; a layer name alone never makes an opening. */
  readonly openingLayers: readonly string[];
  /** The line gives only the span: say how tall the opening is and how high its bottom sits above the wall's floor. */
  readonly height: Measure;
  readonly sill: Measure;
  /** How far each line end may sit off the wall's line. Default 5 mm. */
  readonly tolerance?: Measure;
  readonly id?: string;
  readonly mark?: string;
}

export type OpeningFromCadResult =
  | { readonly status: "staged"; readonly openingId: string; readonly wall: string; readonly layer: string; readonly along: Measure; readonly width: Measure }
  | { readonly status: "not_placed"; readonly reason: string };

const CAD_LINE_OPTIONS = knownOptionKeys<OpeningFromCadSpec["line"]>({ from: true, to: true });
const CAD_END_OPTIONS = knownOptionKeys<OpeningFromCadSpec["line"]["from"]>({ x: true, y: true });

/** The kernel plan for `documents.openingFromCad`, with the script's measures turned into millimetres. */
export function planOpeningFromCad(model: ModelState, spec: OpeningFromCadSpec, openingId: string): UnderlayOpeningPlan {
  const { line, tolerance, mark } = spec;
  assertKnownOptions(line, CAD_LINE_OPTIONS, "documents.openingFromCad.line");
  const { from, to } = line;
  assertKnownOptions(from, CAD_END_OPTIONS, "documents.openingFromCad.line.from");
  assertKnownOptions(to, CAD_END_OPTIONS, "documents.openingFromCad.line.to");
  return planUnderlayOpening(model, {
    underlayId: spec.underlay, line: { from, to }, wallId: spec.wall, openingLayers: spec.openingLayers,
    heightMm: measureIn(spec.height, "mm"), sillMm: measureIn(spec.sill, "mm"),
    ...(tolerance !== undefined ? { toleranceMm: measureIn(tolerance, "mm") } : {}),
    ...(mark ? { mark } : {}),
  }, openingId);
}

export const asMeasure = (valueMm: number): Measure => measure("length", valueMm, "mm");
