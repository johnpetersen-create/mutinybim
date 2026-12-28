import { surfaceGroupOfPart, surfaceGroupLook, type PartCategory } from "@permitzip/bim-kernel";
import type { RenderGroup } from "./native-geometry";

/** A see-through envelope must not shadow the parts inside it, drawn alone or in a batch. */
export function castsShadow(group: RenderGroup | undefined): boolean {
  return group !== "glazing" && group !== "translucent" && group !== "mounting_plane";
}

/** How the solids of a part with no finish of their own look in 3D. No three.js: a flat drawing of a part needs these colors too. */
export function bareLook(category: PartCategory): { readonly color: string; readonly roughness: number; readonly metalness: number } {
  const { color, roughness, metalness } = surfaceGroupLook(surfaceGroupOfPart(category));
  return { color: `#${color.toString(16).padStart(6, "0")}`, roughness, metalness };
}
