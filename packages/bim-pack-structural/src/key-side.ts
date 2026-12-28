import type { BimElement } from "@permitzip/bim-kernel";

/** The way a column's or a foundation's leader goes on a plan. Its words read left to right on every side. */
export type KeySide = "up_left" | "up_right" | "down_left" | "down_right";
export const KEY_SIDES: readonly KeySide[] = ["up_left", "up_right", "down_left", "down_right"];
/** The side somebody chose, on the element. Without one the key takes the first side that is clear of the others. */
export const KEY_SIDE_KEY = "struct.key_side";

/** Whether this element's plan key has a leader to turn: a column, footing, pile cap, pile, pedestal or pier. */
export const hasKeySide = (el: BimElement | undefined): boolean => el?.kind === "column" || (el?.kind === "component" && (el.category === "footing" || el.category === "pile" || el.category === "pedestal"));
