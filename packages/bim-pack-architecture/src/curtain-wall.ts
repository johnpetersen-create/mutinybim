import { framedBlocksOf, type BimElement, type ClassSolidPart, type ClassSolidsRow } from "@permitzip/bim-kernel";
import { valueOf } from "./values";

type Elements = Readonly<Record<string, BimElement>>;

const WALL_FUNCTION_KEY = "architecture.wall_function";
const MULLION_MATERIAL_KEY = "architecture.mullion_material";

/** The bars' material when neither the wall nor its type names one. */
const DEFAULT_MULLION_MATERIAL = "architecture.bronze_mullion";

export function isCurtainWall(el: BimElement, elements: Elements): boolean {
  return el.kind === "wall" && valueOf(el, elements, WALL_FUNCTION_KEY) === "CURTAIN";
}

export function mullionMaterialOf(el: BimElement, elements: Elements): string {
  const stated = valueOf(el, elements, MULLION_MATERIAL_KEY);
  return typeof stated === "string" && stated.trim() ? stated : DEFAULT_MULLION_MATERIAL;
}

/**
 * A storefront or curtain wall's body: its bars and glass (`framedBlocksOf`, the plan's layout too) in every 3D
 * view, elevation, section and still. Other walls, and a view at coarse detail, keep the wall's plain block.
 */
export const CURTAIN_WALL_BODY: ClassSolidsRow = {
  classId: "arch.wall",
  label: "Storefront frame and glass",
  solids: (el, ctx): readonly ClassSolidPart[] | null => {
    if (el.kind !== "wall" || ctx.detail === "coarse" || !isCurtainWall(el, ctx.elements)) return null;
    const blocks = framedBlocksOf(ctx.elements, el, el.height, ctx.standing);
    if (!blocks) return null;
    const up = (list: typeof blocks.frame): ClassSolidPart["shape"] => ({
      form: "prisms",
      blocks: list.map((b) => ({ ...b, z0: ctx.floorMm + b.z0, z1: ctx.floorMm + b.z1 })),
      category: "walls",
      role: "architecture",
    });
    return [
      { shape: up(blocks.frame), materialId: mullionMaterialOf(el, ctx.elements) },
      ...(blocks.glass.length > 0 ? [{ shape: up(blocks.glass), look: "glazing" as const }] : []),
    ];
  },
};
