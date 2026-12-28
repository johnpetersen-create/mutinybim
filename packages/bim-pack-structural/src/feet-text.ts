// SPDX-License-Identifier: Apache-2.0
import { lengthText, type UnitSystem } from "@permitzip/bim-kernel";

/**
 * Our own sentence, worked out in the standard's feet, as the model's units print it: "7.5 ft" reads "2286 mm" in a
 * metric model. Square feet are left alone. Only for text we generate: a source someone typed prints as typed.
 */
export const feetIn = (text: string, units: UnitSystem): string =>
  units === "imperial" ? text : text.replace(/(\d+(?:\.\d+)?) ft\b/g, (_all, feet: string) => lengthText(Number(feet) * 304.8, units));
