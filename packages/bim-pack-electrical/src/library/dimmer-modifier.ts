import type { SymbolPrimitive } from "@permitzip/bim-kernel";

/** The 2.5 mm S extends 1.16 mm from centre in the standard sheet font.
 * Start D beyond that edge and its 0.45 mm mask padding, with a small gap. */
export function dimmerModifier(y: number, orientation: "upright" | "with_part"): SymbolPrimitive {
  return {
    kind: "text", at: [0, y], uprightOffset: [1.9, 0.85], text: "D",
    heightMm: 1.4, anchor: "start", mask: true, orientation, units: "paper",
  };
}
