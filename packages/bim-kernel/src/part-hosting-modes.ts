// SPDX-License-Identifier: Apache-2.0
/**
 * What a part type mounts on (discipline-neutral). `ceiling`: in or on a ceiling. `suspended`: hung on rods, cables or a
 * stem at any height, with or without a ceiling (a pendant, a unit heater). `ceiling_space`: hung or set above the
 * ceiling, out of sight (a VAV box, an inline fan).
 */
export const PART_HOSTING_MODES = ["free", "wall_face", "ceiling", "floor", "suspended", "ceiling_space"] as const;
/** The modes added after the first four. A peer without the feature refuses to save them, though it reads them as blank. */
export const PARTS_HUNG_HOSTING_FEATURE = "parts:hung_hosting_1";
const HUNG_HOSTING_MODES: ReadonlySet<string> = new Set(["suspended", "ceiling_space"]);
/** Whether this mode needs `PARTS_HUNG_HOSTING_FEATURE` to be saved. */
export const isHungHosting = (mode: string | undefined): boolean => mode !== undefined && HUNG_HOSTING_MODES.has(mode);
export type PartHostingMode = (typeof PART_HOSTING_MODES)[number];

/** A stored mounting this version knows. One a newer version wrote reads as blank; it stays saved as it is. */
export function knownHostingMode(raw: unknown): PartHostingMode | undefined {
  return PART_HOSTING_MODES.find((mode) => mode === raw);
}
