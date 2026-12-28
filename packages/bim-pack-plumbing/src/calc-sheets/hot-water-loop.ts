// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { hotWaterLoopWithReads, type HotWaterOutlet } from "../plumbing/hot-water-loop-review";

/**
 * `plumbing.hot_water_loop` as a live block: one heater's return, what is on it, and the pipe to each outlet. Read from
 * the model each time the sheet draws.
 */
export const HOT_WATER_LOOP_SHEET_ID = "plumbing.hot_water_loop";

const OPTIONS = ["source", "maxLengthFt", "maxVolumeGal"] as const;
const LOOP = { complete: "back to the heater", open: "stops short of the heater", none: "none" } as const;
const STATUS: Record<HotWaterOutlet["status"], string> = { within: "Within", too_far: "Too far", no_limit: "No limit given" };

export function hotWaterLoopSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => !(OPTIONS as readonly string[]).includes(k));
  if (unknown.length > 0) return { refused: `A hot water loop takes ${OPTIONS.join(", ")}; ${unknown.join(", ")} is not an option.` };
  if (!request.subjectId) return { refused: "Place this block on a water heater." };
  const n: { maxLengthFt?: number; maxVolumeGal?: number } = {};
  for (const k of ["maxLengthFt", "maxVolumeGal"] as const) {
    const v = o[k];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return { refused: `${k} must be a number above 0.` };
    n[k] = v;
  }
  if (o.source !== undefined && (typeof o.source !== "string" || o.source.trim() === "")) return { refused: "source is text: where the limit comes from." };
  const read = hotWaterLoopWithReads(model, {
    heater: String(request.subjectId),
    ...(o.source === undefined ? {} : { source: o.source }),
    ...(n.maxLengthFt === undefined ? {} : { maxLength: measure("length", n.maxLengthFt, "ft") }),
    ...(n.maxVolumeGal === undefined ? {} : { maxVolume: measure("volume", n.maxVolumeGal, "gal") }),
  });
  if ("refused" in read) return read;
  const r = read.result;

  const units = unitSystemOf(model);
  const len = (m: Measure): string => lengthText(measureIn(m, "mm"), units);
  const vol = (m: Measure): string => (units === "metric" ? `${round(measureIn(m, "L"), 2)} L` : `${round(measureIn(m, "gal"), 2)} gal`);
  const count = (ids: readonly string[]): string => (ids.length === 0 ? "none" : String(ids.length));
  const limits = [...(n.maxLengthFt === undefined ? [] : [len(measure("length", n.maxLengthFt, "ft"))]), ...(n.maxVolumeGal === undefined ? [] : [vol(measure("volume", n.maxVolumeGal, "gal"))])];
  return {
    template: HOT_WATER_LOOP_SHEET_ID,
    title: `Hot water loop: ${r.mark}`,
    inputs: [{ key: "problems", label: "To sort out", unit: "1", bind: { from: "typed", value: r.problems.length }, basis: r.problems.length === 0 ? "nothing found" : "see below" }],
    lookups: [], steps: [], checks: [],
    citations: [
      ...(limits.length > 0 ? [{ section: "Limit", note: `${limits.join(" or ")}. ${String(o.source)}, as entered.` }] : []),
      { section: "Not checked", note: r.notChecked.join(" ") },
    ],
    sections: [
      {
        title: "Return",
        headers: ["What", "In the model"],
        rows: [
          ["Return pipe", LOOP[r.loop]],
          ...(r.loop === "complete" ? [
            ["Branches", String(r.returnBranches)], ["Pipe the water keeps moving in", len(r.loopLength)], ["Circulating pump", count(r.pumps)],
            ["Check valve on the return", count(r.checkValves)],
          ] : []),
        ],
      },
      ...(r.outlets.length > 0 ? [{
        title: "Pipe to each outlet",
        headers: ["Outlet", "Measured from", "Length", "Holds", "Limit"],
        rows: r.outlets.map((x) => [x.mark, x.from === "loop" ? "moving water" : r.mark, len(x.length), vol(x.volume), STATUS[x.status]]),
      }] : []),
      ...(r.problems.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: r.problems.map((p, i) => [String(i + 1), p.message]) }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: read.reads,
  };
}

export const HOT_WATER_LOOP_TEMPLATE: CalcSheetTemplateRow = {
  id: HOT_WATER_LOOP_SHEET_ID,
  label: "Hot water loop",
  discipline: "plumbing",
  subjectKinds: ["part"],
  build: (model, request) => hotWaterLoopSpec(model, request),
};
