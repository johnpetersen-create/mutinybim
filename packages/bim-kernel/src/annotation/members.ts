// SPDX-License-Identifier: Apache-2.0
import { activeCategoryRegistry } from "../categories/registry";
import type { BimElement } from "../types";

/**
 * The members of the building's frame and fabric: beams, columns, walls, slabs
 * and footings. Auto-tag tags them by mark, and a plan drawn for another
 * discipline prints them as reference, without their automatic labels.
 */
export const MEMBER_TAG_CATEGORIES = ["beam", "column", "wall", "slab", "footing"] as const;
export type MemberTagCategory = (typeof MEMBER_TAG_CATEGORIES)[number];

/** A class (or one it extends) that exports as a footing: a strip footing drawn as a wall or slab, a pad drawn as a component. */
export function isFootingClass(el: BimElement): boolean {
  return exportsAs(el, "IfcFooting");
}

function exportsAs(el: BimElement, entity: string): boolean {
  const classId = "classId" in el && typeof el.classId === "string" ? el.classId : null;
  if (!classId) return false;
  const classes = activeCategoryRegistry().classes;
  return classes.ancestors(classId).some((id) => classes.getClass(id)?.ifc?.entity === entity);
}

/** Which member an element is, or null when it is none. */
export function memberCategoryOf(el: BimElement): MemberTagCategory | null {
  switch (el.kind) {
    case "beam":
      return "beam";
    case "column":
      return "column";
    case "wall":
      return isFootingClass(el) ? "footing" : "wall";
    case "slab":
      return isFootingClass(el) ? "footing" : "slab";
    case "component":
      // A pile is part of the foundation: it takes its mark with the footings and caps.
      return el.category === "footing" || el.category === "pile" || isFootingClass(el) || exportsAs(el, "IfcPile") ? "footing" : null;
    default:
      return null;
  }
}
