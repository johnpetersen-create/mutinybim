import type { ViewCategory } from "../documents";
import { replacedInLinks, type ReplacedBySource, type ReplacedLink } from "../import/replaced-links";
import { linkedLeftOutByShowOnly } from "../import/show-only";
import { linkedCategoryOf } from "../ifc-display-class";
import { isOverheadReferenceCategory, resolveReferenceDisplay, storedCategoryDisplay } from "../reference-display";
import type { LinkedSurfaceElement, LinkedSurfaceSource } from "../surfaces/surfaces-at";
import { p3 } from "../routing/geometry";
import type { Vec2, ViewElement } from "../types";
import type { Aabb3 } from "../view3d";
import { BUILDING_ROLE, hull2, type ElementSolid, type Piece } from "./solids";

/**
 * Linked models (an architect's IFC, a structural model) as context in a
 * printed 3D view: each linked element the host indexes (`LinkedSurfaceSource`,
 * the same index plans, clashes and `ctx.model.linked*` read) becomes an
 * upright prism over its plan hull, from the bottom to the top of its box.
 *
 * The context is for reading where the work sits, not for checking it: the
 * caller draws it halftone and see-through to the view's own elements (the
 * model's own work is never hidden by it). Volumes that would only cover the
 * work are left out: spaces and zones, opening voids, annotations, and
 * overhead slabs, roofs and ceilings (anything of those whose bottom is above
 * the middle of the view's box), unless explicitly requested by category.
 * Each linked model follows the view's
 * linked-model display (`view.props.references`): hidden models, hidden
 * IFC categories and elements the view hides one by one (by GlobalId) are
 * skipped, and so is what the view's Show only leaves out, before the limit is
 * counted. So is the linked copy of an element the model has converted
 * (`import/replaced-links.ts`): ours prints, not both.
 */

/** IFC classes that are never context: volumes, voids and drafting. */
const NEVER = new Set(["IFCSPACE", "IFCZONE", "IFCOPENINGELEMENT", "IFCANNOTATION", "IFCGRID", "IFCSITE", "IFCBUILDING", "IFCBUILDINGSTOREY", "IFCVIRTUALELEMENT", "IFCSPATIALZONE"]);
/** Linked elements one view can draw, so a whole building can't stall a print. */
export const MAX_LINKED_CONTEXT_ELEMENTS = 6000;

function categoryOf(ifcClass: string): ViewCategory {
  if (ifcClass === "IFCDOOR" || ifcClass === "IFCWINDOW") return "doors_windows";
  if (ifcClass === "IFCCOLUMN" || ifcClass === "IFCBEAM" || ifcClass === "IFCMEMBER" || ifcClass === "IFCFOOTING" || ifcClass === "IFCPILE") return "structure";
  return "walls";
}

function outlineOf(el: LinkedSurfaceElement): Vec2[] {
  const [x0, y0, , x1, y1] = el.box;
  const pts: Vec2[] = [];
  const hull = el.hull ?? [];
  for (let i = 0; i + 1 < hull.length; i += 2) {
    const x = hull[i];
    const y = hull[i + 1];
    if (x !== undefined && y !== undefined) pts.push({ x, y });
  }
  const outline = pts.length >= 3 ? hull2(pts) : [];
  return outline.length >= 3 ? outline : [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

function prismPiece(outline: readonly Vec2[], z0: number, z1: number): Piece {
  return { r0: outline.map((q) => p3(q.x, q.y, z0)), r1: outline.map((q) => p3(q.x, q.y, z1)), smooth: false, edge0: true, edge1: true };
}

/** Owner id of a linked element's solid: never collides with a model element id. */
export function linkedContextOwner(source: LinkedSurfaceSource, el: LinkedSurfaceElement): string {
  return `linked:${source.linkId ?? source.modelId}:${el.globalId}`;
}

/** What a conversion can name this link by. A host that gives no version uses the model id for it. */
function linkNames(source: LinkedSurfaceSource): ReplacedLink {
  const shown = source.versionId ?? source.modelId;
  return { referenceId: source.linkId ?? source.modelId, versionIds: [...new Set([shown, ...(source.versionIds ?? [])])] };
}

/**
 * The linked elements a 3D view shows inside `bounds` (world mm, the view's
 * crop box as an axis-aligned box), as solids for `projectSolidInBox`.
 * `replaced`: what the model has converted among these GlobalIds, left out of
 * the link it came from. Asked once, with every copy that reaches the picture,
 * and not at all when none does.
 */
export function linkedContextSolids(sources: readonly LinkedSurfaceSource[], view: Pick<ViewElement, "props">, bounds: Aabb3, replaced?: (globalIds: ReadonlySet<string>) => ReplacedBySource): ElementSolid[] {
  const found: { readonly link: ReplacedLink; readonly source: LinkedSurfaceSource; readonly el: LinkedSurfaceElement; readonly ifcClass: string }[] = [];
  const midZ = (bounds.min.z + bounds.max.z) / 2;
  // Legacy model-id settings only identify a placement when the model occurs
  // once and its id is not another placement's key.
  const keys = new Set(sources.map(s => s.linkId ?? s.modelId));
  const counts = new Map<string, number>();
  for (const { modelId } of sources) counts.set(modelId, (counts.get(modelId) ?? 0) + 1);
  const links: ReplacedLink[] = [];
  for (const source of sources) {
    const link = linkNames(source);
    links.push(link);
    const key = source.linkId ?? source.modelId;
    const uniqueAlias = counts.get(source.modelId) === 1 && !keys.has(source.modelId);
    const stored = view.props?.references?.[key] ?? (uniqueAlias ? view.props?.references?.[source.modelId] : undefined);
    const shown = resolveReferenceDisplay(stored, "drawing", source.discipline ?? "other");
    if (!shown.visible) continue;
    const hiddenOnes = shown.hiddenElements.length > 0 ? new Set(shown.hiddenElements) : null;
    for (const el of source.elements) {
      const rawClass = el.ifcClass.toUpperCase();
      const ifcClass = linkedCategoryOf(rawClass);
      if (NEVER.has(ifcClass)) continue;
      if (hiddenOnes?.has(el.globalId)) continue;
      if (shown.categories[rawClass]?.visible === false) continue;
      const [x0, y0, z0, x1, y1, z1] = el.box;
      if (![x0, y0, z0, x1, y1, z1].every(Number.isFinite)) continue;
      // Cheap reject: nothing of it reaches the box.
      if (x1 < bounds.min.x || x0 > bounds.max.x || y1 < bounds.min.y || y0 > bounds.max.y || z1 < bounds.min.z || z0 > bounds.max.z) continue;
      if (z0 > midZ && isOverheadReferenceCategory(ifcClass)) {
        // Resolved visibility also defaults to true for a colour-only override.
        // Only a stored request to show this category lifts the overhead filter.
        if (storedCategoryDisplay(stored?.categories, rawClass)?.visible !== true) continue;
      }
      if (z1 - z0 < 1 || linkedLeftOutByShowOnly(view.props, el)) continue;
      found.push({ link, source, el, ifcClass });
    }
  }
  const converted = replaced && found.length > 0 ? replacedInLinks(replaced(new Set(found.map(({ el }) => el.globalId))), links) : null;
  const out: ElementSolid[] = [];
  for (const { link, source, el, ifcClass } of found) {
    if (out.length >= MAX_LINKED_CONTEXT_ELEMENTS) break;
    if (converted?.get(link)?.has(el.globalId)) continue;
    out.push({ owner: linkedContextOwner(source, el), category: categoryOf(ifcClass), role: BUILDING_ROLE, pieces: [prismPiece(outlineOf(el), el.box[2], el.box[5])] });
  }
  return out;
}
