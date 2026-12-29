// SPDX-License-Identifier: Apache-2.0
import type { Measure } from "@permitzip/bim-units";
import { elementsOfKind, lengthText, segmentLength3, unitSystemOf, type ModelState, type RunSegment, type UnitSystem } from "@permitzip/bim-kernel";
import type { RouteHandle } from "./kit-routes";
import { ScriptRunError, type ScriptContext } from "./context";
import { lengthOptionIn } from "./length-option";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { sliceOf } from "./working";

/** One straight piece of a run, as a kit call takes it: its segment id, the handle a route call returned, or the run's id. */
export type RunPieceRef = string | RouteHandle;

/**
 * The straight piece `ref` names in the working model, which holds everything
 * this script has drawn so far. A run with one straight piece can be named by
 * its handle or its id; with several, the refusal lists them, because a
 * distance along the run would be measured along one of them.
 */
export function runPiece(ctx: ScriptContext, model: ModelState, ref: RunPieceRef, helper: string, domain?: "pipe"): RunSegment {
  const id = typeof ref === "string" ? ref : ref?.prefix;
  const what = domain ? `straight ${domain}` : "straight run";
  if (typeof id !== "string" || !id.trim()) throw new ScriptRunError(`${helper} needs \`segment\`: a ${what} segment id, or what the route call returned.`);
  // Only a string identifies a segment directly. A handle's prefix can be the id of another segment.
  const named = typeof ref === "string" && Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
  const fits = (s: RunSegment): boolean => !s.flex && (domain === undefined || s.domain === domain);
  if (named?.kind === "run_segment" && fits(named)) return named;
  // A route names its pieces <prefix>-s1, -s2, ... . A longer id such as
  // main-s1-other-s1 belongs to a different route, even when it is the only match.
  const prefix = `${id}-s`;
  const pieces = named ? [] : elementsOfKind(model.elements, "run_segment").filter((el) => el.id.startsWith(prefix) && /^[1-9]\d*$/.test(el.id.slice(prefix.length)));
  const [only] = pieces;
  if (only && pieces.length === 1 && fits(only)) {
    const slice = sliceOf(ctx);
    if (slice && Object.hasOwn(slice.elements, only.id) && !sliceHoldsAll(slice, "run_segment")) {
      throw new ScriptReadError(`${helper}: only part of the model was read. Pass the exact segment id, or load all run_segment elements to identify a run by name.`);
    }
    return only;
  }
  if (only && pieces.length === 1) throw new ScriptRunError(`${helper}: "${only.id}" is not a ${what} segment.`);
  if (only) {
    const units = unitSystemOf(model);
    const list = pieces.slice(0, 6).map((s) => `${s.id} (${lengthText(segmentLength3(s), units)})`).join(", ");
    throw new ScriptRunError(`${helper}: run "${id}" has ${pieces.length} straight pieces. Pass the one to use as \`segment\`: ${list}${pieces.length > 6 ? ", …" : ""}.`);
  }
  throw new ScriptRunError(
    named
      ? `${helper}: "${id}" is a ${named.kind.replace(/_/g, " ")}, not a ${what} segment.`
      : `${helper}: no ${what} segment "${id}" in the working model. Draw the run earlier in this script and pass route.segment(n), or add \`run_segment\` to \`reads.kinds\` for one already in the model. A run from another preview isn't in the model until it is applied.`,
  );
}

/** Stations use the straight segment in three dimensions, including its grade. */
export function resolveStationMm(
  seg: RunSegment,
  spec: { readonly at?: Measure | number; readonly fromEnd?: Measure | number; readonly fraction?: number },
  what: string,
  units: UnitSystem,
): number {
  const lengthMm = (value: Measure | number, label: string) => Math.round(lengthOptionIn(value, "mm", label) * 1000) / 1000;
  const totalMm = segmentLength3(seg);
  if (spec.at !== undefined) return lengthMm(spec.at, `${what} station (at)`);
  if (spec.fromEnd !== undefined) {
    const dist = lengthMm(spec.fromEnd, `${what} offset from end (fromEnd)`);
    const station = Math.round((totalMm - dist) * 1000) / 1000;
    if (!(station > 0 && station < totalMm)) {
      throw new ScriptRunError(`${what} fromEnd (${lengthText(dist, units)}) falls outside segment ${seg.id} (length ${lengthText(totalMm, units)}).`);
    }
    return station;
  }
  const frac = spec.fraction ?? 0.5;
  if (!(Number.isFinite(frac) && frac > 0 && frac < 1)) {
    throw new ScriptRunError(`${what} fraction must be strictly between 0 and 1 (got ${frac}).`);
  }
  return Math.round(totalMm * frac * 1000) / 1000;
}
