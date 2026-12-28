// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { measure, measureIn } from "@permitzip/bim-units";
import { expansionTankReads, reviewExpansionTank } from "../plumbing/expansion-tank-review";

/**
 * `plumbing.expansion_tank` as a live block: one expansion tank, the water that heats up behind it, and the volume that
 * needs. Read from the model each time the sheet draws.
 */
export const EXPANSION_TANK_SHEET_ID = "plumbing.expansion_tank";

const OPTIONS = ["maxPressurePsi", "fillPressurePsi", "prechargePsi", "coldF", "hotF", "addedGal"] as const;
const STATUS = { enough: "Big enough by volume, as charged", too_small: "Too small, as charged", not_known: "Not known yet" } as const;

export function expansionTankSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => !(OPTIONS as readonly string[]).includes(k));
  if (unknown.length > 0) return { refused: `An expansion tank takes ${OPTIONS.join(", ")}; ${unknown.join(", ")} is not an option.` };
  if (!request.subjectId) return { refused: "Place this block on an expansion tank." };
  const r = reviewExpansionTank(model, { ...o, tank: String(request.subjectId) });
  if ("refused" in r) return r;

  const metric = unitSystemOf(model) === "metric";
  const [volumeUnit, pressureUnit, tempUnit] = metric ? ["L", "kPa", "°C"] : ["gal", "psi", "°F"];
  const volume = (gal: number): number => (metric ? round(measureIn(measure("volume", gal, "gal"), "L"), 1) : round(gal, 2));
  const pressure = (v: number): number => (metric ? round(measureIn(measure("pressure", v, "psi"), "kPa"), 0) : round(v, 1));
  const temp = (v: number): number => (metric ? round((v - 32) / 1.8, 1) : round(v, 1));
  const line = (key: string, label: string, value: number | null, unit: string, basis: string) => (value === null ? [] : [{ key, label, unit, bind: { from: "typed" as const, value }, basis }]);
  const at = (v: number | null, f: (n: number) => number): number | null => (v === null ? null : f(v));
  return {
    template: EXPANSION_TANK_SHEET_ID,
    title: `Expansion tank: ${r.mark}`,
    inputs: [
      ...line("heated", "Water that heats up", at(r.heatedGal, volume), volumeUnit, "heaters, hot and return pipe"),
      ...line("cold", "From", at(r.coldF, temp), tempUnit, "cold water"),
      ...line("hot", "To", at(r.hotF, temp), tempUnit, "stored hot water"),
      ...line("grows", "It grows by", at(r.expansionGal, volume), volumeUnit, "water's density at each"),
      ...line("fill", "Water pressure, cold", at(r.fillPressurePsi, pressure), pressureUnit, o.fillPressurePsi === undefined ? "assumed from cold supply" : "as entered"),
      ...line("max", "Most pressure allowed", at(r.maxPressurePsi, pressure), pressureUnit, "as entered"),
      ...line("charge", "Tank air charge", at(r.prechargePsi, pressure), pressureUnit, r.prechargeFrom === "type" ? "library type" : r.prechargeFrom === "part" ? "on the tank" : "as entered"),
      ...line("needs", "Needs, charged to the water", at(r.requiredGal, volume), volumeUnit, "smallest tank"),
      ...line("needsNow", "Needs, as charged now", at(r.requiredAsChargedGal, volume), volumeUnit, "smallest tank"),
      ...line("tank", "This tank", at(r.tankGal, volume), volumeUnit, STATUS[r.status]),
      ...line("problems", "To sort out", r.problems.length, "1", r.problems.length === 0 ? "nothing found" : "see below"),
    ],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Method", note: "Growth = cold volume × (cold density / hot density − 1), minimum zero. Air pressure (absolute) times volume is constant." },
      { section: "Not checked", note: r.notChecked.join(" ") },
    ],
    sections: [
      ...(r.heaters.length > 0 || r.pipes.length > 0 ? [{
        title: "Water that heats up",
        headers: ["Where", volumeUnit],
        rows: [
          ...r.heaters.map((h) => [h.mark, h.storageGal === null ? "not entered" : String(volume(h.storageGal))]),
          ...r.pipes.map((p) => [`${p.name}, drawn pipe`, String(volume(p.gal))]),
          ...(r.addedGal > 0 ? [["Added", String(volume(r.addedGal))]] : []),
        ],
      }] : []),
      ...(r.problems.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: r.problems.map((p, i) => [String(i + 1), p.message]) }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: expansionTankReads(model, r),
  };
}

export const EXPANSION_TANK_TEMPLATE: CalcSheetTemplateRow = {
  id: EXPANSION_TANK_SHEET_ID,
  label: "Expansion tank",
  discipline: "plumbing",
  subjectKinds: ["part"],
  build: (model, request) => expansionTankSpec(model, request),
};
