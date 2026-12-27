import type { PartCategory } from "@permitzip/bim-kernel";
import type { RenderGroup } from "./native-geometry";

/** How each group looks when nothing on it has a finish. No three.js: a flat drawing of a part needs these colors too. */
export const GROUP_STYLE: Record<RenderGroup, { color: number; roughness: number; metalness: number; opacity?: number }> = {
  duct: { color: 0x2f7fd8, roughness: 0.45, metalness: 0.35 },
  duct_fitting: { color: 0x2569b8, roughness: 0.45, metalness: 0.35 },
  terminal: { color: 0xe9eef5, roughness: 0.6, metalness: 0.1 },
  equipment: { color: 0xb8c2cc, roughness: 0.24, metalness: 0.82 },
  pipe: { color: 0x2ea86b, roughness: 0.4, metalness: 0.3 },
  electrical: { color: 0xd9a21b, roughness: 0.5, metalness: 0.2 },
  sprinkler: { color: 0xd8463b, roughness: 0.45, metalness: 0.3 },
  wall: { color: 0xdedbd5, roughness: 0.9, metalness: 0 },
  slab: { color: 0xc9c6c0, roughness: 0.95, metalness: 0 },
  structure: { color: 0x9aa3ab, roughness: 0.8, metalness: 0.1 },
  ground: { color: 0x9aa3ab, roughness: 0.8, metalness: 0.1 },
  riser: { color: 0x7a5bd8, roughness: 0.45, metalness: 0.3 },
  furnishing: { color: 0xb59a7a, roughness: 0.85, metalness: 0 },
  insulation: { color: 0xe8d9a8, roughness: 0.95, metalness: 0, opacity: 0.35 },
  mounting_plane: { color: 0x8fb3d9, roughness: 0.9, metalness: 0, opacity: 0.25 },
  filler: { color: 0x3c3a37, roughness: 0.42, metalness: 0.32 },
  closure: { color: 0xb7b1a6, roughness: 0.5, metalness: 0 },
  translucent: { color: 0xb8c0c8, roughness: 0.78, metalness: 0.05, opacity: 0.28 },
  glazing: { color: 0x7ba9c4, roughness: 0.06, metalness: 0.28, opacity: 0.36 },
};

/** A see-through envelope must not shadow the parts inside it, drawn alone or in a batch. */
export function castsShadow(group: RenderGroup | undefined): boolean {
  return group !== "glazing" && group !== "translucent" && group !== "mounting_plane";
}

/** What a thing with no finish of its own is made of where the picture is meant to look real. The colors above tell systems apart in a drawing. */
const REAL_LOOK: Partial<typeof GROUP_STYLE> = {
  duct: { color: 0xb4babd, roughness: 0.42, metalness: 0.85 },
  duct_fitting: { color: 0xaeb4b7, roughness: 0.45, metalness: 0.85 },
  terminal: { color: 0xeceeec, roughness: 0.5, metalness: 0 },
  equipment: { color: 0xc3c8cb, roughness: 0.42, metalness: 0.35 },
  pipe: { color: 0xe6e8e6, roughness: 0.28, metalness: 0 },
  electrical: { color: 0xe3e4e1, roughness: 0.42, metalness: 0.05 },
  sprinkler: { color: 0xb23a30, roughness: 0.45, metalness: 0.1 },
  riser: { color: 0xb4babd, roughness: 0.42, metalness: 0.85 },
};

/** How a group looks when nothing says what it is made of. */
export const groupLook = (group: RenderGroup, real: boolean) => (real ? REAL_LOOK[group] : undefined) ?? GROUP_STYLE[group];

export const PART_GROUP: Readonly<Record<PartCategory, RenderGroup>> = {
  mechanical_equipment: "equipment",
  air_terminal: "terminal",
  duct_accessory: "duct_fitting",
  pipe_accessory: "pipe",
  plumbing_fixture: "pipe",
  electrical_equipment: "electrical",
  electrical_device: "electrical",
  lighting_fixture: "electrical",
  generic: "furnishing",
};

/** How the solids of a part with no finish of their own look in 3D. */
export function bareLook(category: PartCategory): { readonly color: string; readonly roughness: number; readonly metalness: number } {
  const { color, roughness, metalness } = GROUP_STYLE[PART_GROUP[category]];
  return { color: `#${color.toString(16).padStart(6, "0")}`, roughness, metalness };
}
