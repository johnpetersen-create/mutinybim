// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, isLiveElement, roundBore, sightBodyOf, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { plantSizes } from "./clear-vision";

/** A site plant as an upright body, as wide as its stored spread and as tall as its stored height. */
export interface PlantShade { readonly id: string; readonly name: string; readonly outline: readonly Vec2[]; readonly bottomMm: number; readonly topMm: number }

/** Every site plant with a stored height and spread, and the ones without, with what is missing. No size is guessed from how a plant is drawn. */
export function plantShades(model: ModelState): { readonly plants: readonly PlantShade[]; readonly notAssessed: readonly { readonly id: string; readonly why: string }[] } {
  const plants: PlantShade[] = [], notAssessed: { id: string; why: string }[] = [];
  for (const el of elementsOfKind(model.elements, "part")) {
    if (!isLiveElement(el)) continue;
    const size = plantSizes(el);
    if (!size) continue;
    const base = sightBodyOf(model, el.id)?.min.z;
    const missing = [size.heightMm === null ? "height" : "", size.spreadMm === null ? "mature spread" : ""].filter((w) => w !== "");
    if (size.several) notAssessed.push({ id: el.id, why: "It stands for several plants, and where each stands isn't known." });
    else if (missing.length > 0) notAssessed.push({ id: el.id, why: `It has no stored ${missing.join(" or ")}.` });
    else if (base === undefined) notAssessed.push({ id: el.id, why: "Its foot can't be placed." });
    else if (size.heightMm !== null && size.spreadMm !== null) plants.push({ id: el.id, name: typeof el.mark === "string" && el.mark !== "" ? el.mark : el.id, outline: roundBore(size.at, size.spreadMm), bottomMm: base, topMm: base + size.heightMm });
  }
  return { plants, notAssessed };
}

export const CIVIL_PLANT_SHADE_READ: PackReadDef = {
  id: "civil.plant_shade",
  label: "Site plants as upright bodies that cast shade, from each plant's stored height and mature spread",
  run(model, _input, scope) {
    // A plant the script didn't read would look like open sky.
    if (!scope?.complete) return { refused: "This needs the whole model. Set reads: { all: true }." };
    return plantShades(model);
  },
};
