// SPDX-License-Identifier: Apache-2.0
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { FOUNDATION_FOR_KEY, FOUNDATION_PART_KEY, FOUNDATION_WITH_KEY } from "./footing-links";

/** The other columns of a combined pad, `{ ids }`. */
export const FOUNDATION_ALSO_KEY = "struct.foundation_for_also";
/** What the strength check that laid it found, and what it was found from. */
export const FOUNDATION_CHECK_KEY = "struct.foundation_check";
export const FOUNDATION_SOIL_KEY = "struct.foundation_soil_psf";
export const FOUNDATION_GOVERNS_KEY = "struct.foundation_governs";
/** What was stated for the check, one subject to a value. */
export const FOUNDATION_SOIL_INPUTS_KEY = "struct.foundation_in_soil", FOUNDATION_BAR_INPUTS_KEY = "struct.foundation_in_bars", FOUNDATION_JUNCTION_INPUTS_KEY = "struct.foundation_in_junctions", FOUNDATION_LOAD_INPUTS_KEY = "struct.foundation_in_loads", FOUNDATION_EARTH_INPUTS_KEY = "struct.foundation_in_earth", FOUNDATION_FILL_INPUTS_KEY = "struct.foundation_in_fill", FOUNDATION_STEM_BARS_KEY = "struct.foundation_in_stem_bars";
export const FOUNDATION_INPUT_KEYS = [FOUNDATION_SOIL_INPUTS_KEY, FOUNDATION_BAR_INPUTS_KEY, FOUNDATION_JUNCTION_INPUTS_KEY, FOUNDATION_LOAD_INPUTS_KEY, FOUNDATION_EARTH_INPUTS_KEY, FOUNDATION_FILL_INPUTS_KEY, FOUNDATION_STEM_BARS_KEY] as const;
/** The stem walls and pedestals on a footing, `{ ids }`. */
export const FOUNDATION_PARTS_KEY = "struct.foundation_parts";
export const FOUNDATION_JUNCTION_KEY = "struct.foundation_junction";
const LAID = ["struct.footing", "struct.stem_wall"];
const input = (key: string, label: string, what: string): PackParameterSet["parameters"][number] => ({ key, label, classes: LAID, valueType: "text", maxLength: 400, group: "Structural", description: `${what} stated for this footing or stem wall when it was checked, as compact JSON, or a digest where it is longer than a value holds. Change it and struct.foundation_check_stale says the check is out of date; put it back and the check holds again. Set by structural.layFoundation.` });
export const foundationParameters = (): PackParameterSet["parameters"] => [
  foundationForParameter(),
  { key: FOUNDATION_ALSO_KEY, copyReference: { idsIn: "ids" }, label: "Also under", classes: ["struct.footing"], valueType: "text", maxLength: 2000, group: "Structural", description: "The other columns a combined pad was laid out under, as { ids }. Set by structural.layFoundation." },
  { key: FOUNDATION_WITH_KEY, copyReference: { idsIn: "ids" }, label: "Meets", classes: ["struct.footing"], valueType: "text", maxLength: 2000, group: "Structural", description: "The footings this one's end was cut to where they meet at an angle, on a curve or at a step, as { ids }. Lay the foundation again when one of them changes. Set by structural.layFoundation." },
  { key: FOUNDATION_PART_KEY, label: "Step part", classes: ["struct.footing"], valueType: "choice", choices: ["leg", "infill"], group: "Structural", description: "On the concrete that makes a step between two strips: the leg under the higher strip's end, or the piece over the lower strip's edge." },
  { key: FOUNDATION_CHECK_KEY, label: "Footing check", classes: LAID, valueType: "text", maxLength: 1000, group: "Structural", description: "What the check that laid this footing or stem wall found and a digest of what it was found from, as compact JSON. struct.foundation_check_stale reports it when the footing, its wall or column, the inputs or the gravity loads have changed since. Not a review." },
  { key: FOUNDATION_SOIL_KEY, label: "Greatest soil pressure", classes: ["struct.footing"], valueType: "quantity", kind: "area_load", unit: "psf", group: "Structural", description: "Greatest service soil pressure found when the footing was laid, footing and soil over it included." },
  { key: FOUNDATION_GOVERNS_KEY, label: "Governing check", classes: LAID, valueType: "text", maxLength: 300, group: "Structural", description: "The check with the least room when it was laid, with its load combination and demand over capacity." },
  input(FOUNDATION_SOIL_INPUTS_KEY, "Checked with: soil", "The soil's bearing, stability, stiffness and settlement values"),
  input(FOUNDATION_BAR_INPUTS_KEY, "Checked with: concrete and bars", "The concrete strength and the footing's bars"),
  input(FOUNDATION_JUNCTION_INPUTS_KEY, "Checked with: junction bars", "The bars at corners, tees, steps and pads"),
  input(FOUNDATION_LOAD_INPUTS_KEY, "Checked with: loads", "The loads"),
  input(FOUNDATION_EARTH_INPUTS_KEY, "Checked with: soil held back", "The soil, water and load the stem wall holds back,"),
  input(FOUNDATION_FILL_INPUTS_KEY, "Checked with: fill and support", "The heights of fill along the stem wall and what holds it,"),
  input(FOUNDATION_STEM_BARS_KEY, "Checked with: stem wall bars", "The stem wall's bars"),
  { key: FOUNDATION_PARTS_KEY, copyReference: { idsIn: "ids" }, label: "Carries", classes: ["struct.footing"], valueType: "text", maxLength: 400, group: "Structural", description: "The stem walls and pedestals on this footing that its check was made with, as { ids }. A long curved wall's first pieces only. Set by structural.layFoundation." },
  { key: FOUNDATION_JUNCTION_KEY, label: "Worst junction", classes: ["struct.footing"], valueType: "text", maxLength: 200, group: "Structural", description: "The corner, tee, step or run at this strip whose bars have the least room, or whose bars aren't stated." },
];
const foundationForParameter = (): PackParameterSet["parameters"][number] => ({
  key: FOUNDATION_FOR_KEY, copyReference: "elementId", label: "Laid out under", classes: ["struct.footing", "struct.pedestal"], valueType: "text", maxLength: 200, group: "Structural",
  description: "The wall or column this footing or pedestal was laid out under, by id. A check reports it when that element is gone or has moved off the footing.",
});
