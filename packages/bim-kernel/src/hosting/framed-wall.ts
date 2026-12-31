import { elementTypeOf } from "../elements/types";
import { resolveElementMaterial } from "../materials";
import { readSuffixedValue } from "../elements/suffix-value";
import type { BimElement, Wall } from "../types";

type Elements = Readonly<Record<string, BimElement>>;

/** Whether any view draws the wall as bars and glass (`framedLayoutOf`): 3D goes by its function, plans by its material. */
export function isFramedWall(elements: Elements, wall: Wall): boolean {
  if ((readSuffixedValue(wall.values, "wall_function") ?? readSuffixedValue(elementTypeOf(elements, wall)?.values, "wall_function")) === "CURTAIN") return true;
  const material = resolveElementMaterial({ elements }, wall);
  return material?.pattern === "glass" || material?.category === "glazing";
}
