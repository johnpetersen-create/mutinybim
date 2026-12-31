import type { SymbolPrimitive } from "@permitzip/bim-kernel";

/** At the minimum 0.5× symbol scale, the S extends 0.58 mm from centre.
 * The D mask keeps 0.45 mm padding, so start D at 1.10 mm on that scale. */
export function dimmerModifier(y: number, orientation: "upright" | "with_part"): SymbolPrimitive {
  return {
    kind: "text", at: [0, y], uprightOffset: [2.2, 0.85], text: "D",
    heightMm: 1.4, anchor: "start", mask: true, orientation, units: "paper",
  };
}
