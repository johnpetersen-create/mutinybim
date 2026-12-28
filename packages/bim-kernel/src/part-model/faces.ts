/** The sides of a part in its own frame: front is +x (the way it faces), left +y, top +z. */
export const CLEARANCE_FACES = ["front", "back", "left", "right", "top", "bottom"] as const;
export type ClearanceFace = (typeof CLEARANCE_FACES)[number];
