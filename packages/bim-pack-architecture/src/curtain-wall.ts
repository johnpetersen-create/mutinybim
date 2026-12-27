import { MATERIAL_ID_KEY, framedBlocksOf, glazingMaterialOf, type BimElement, type ClassSolidPart, type ClassSolidsRow } from "@permitzip/bim-kernel";
import { mullionFraming } from "./mullions";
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

/** The storefront a door or window stands in, or null in any other host. */
export function storefrontOf(el: BimElement, elements: Elements): BimElement | null {
  const host = "hostId" in el && typeof el.hostId === "string" ? elements[el.hostId] : undefined;
  return host && isCurtainWall(host, elements) ? host : null;
}

/** A door or window in a storefront takes the mullions' finish and any glass the storefront names, unless it or its type names its own. */
export function inStorefrontFinish(el: BimElement, elements: Elements, parts: readonly ClassSolidPart[]): readonly ClassSolidPart[] {
  const host = storefrontOf(el, elements);
  if (!host) return parts;
  const frame = valueOf(el, elements, MATERIAL_ID_KEY) === undefined ? mullionMaterialOf(host, elements) : undefined;
  const glass = glazingMaterialOf(elements, host)?.id;
  return parts.map((p) => {
    const materialId = p.look === "glazing" ? glass : frame;
    return materialId === undefined ? p : { ...p, materialId };
  });
}

/**
 * A storefront or curtain wall's body: its bars and glass (`framedBlocksOf`, the plan's layout too) in every 3D
 * view, elevation, section and still. Other walls, and a view at coarse detail, keep the wall's plain block.
 */
export const CURTAIN_WALL_BODY: ClassSolidsRow = {
  classId: "arch.wall",
  label: "Storefront frame and glass",
  framing: (el, elements) => (isCurtainWall(el, elements) ? mullionFraming(el, elements) : null),
  solids: (el, ctx): readonly ClassSolidPart[] | null => {
    if (el.kind !== "wall" || ctx.detail === "coarse" || !isCurtainWall(el, ctx.elements)) return null;
    const blocks = framedBlocksOf(ctx.elements, el, el.height, ctx.standing, mullionFraming(el, ctx.elements));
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
