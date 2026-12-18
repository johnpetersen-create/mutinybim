import { CLASS_SOLIDS_POINT, type CatalogueProfile } from "../kinds/class-solids-point";
import { activePackSet } from "../packs/scope";
import type { Beam, BimElement, Column, SectionPoint } from "../types";
import { elementTypeValue } from "./types";
import { sectionOutlineBox, sectionProperties } from "./member-section";

/**
 * Compare in section coordinates, before rotation, slope and placement. A view may
 * exaggerate thin flanges for legibility. It is never the catalogue of record.
 * Centre the arithmetic near the section to keep an off-axis outline precise.
 */
function signature(points: readonly SectionPoint[]) {
  const box = sectionOutlineBox(points);
  const local = points.map(({ x, y }) => ({ x: x - box.minX, y: y - box.minY }));
  const x = sectionProperties(local.map((p) => ({ x: p.y, y: p.x })));
  const y = sectionProperties(local);
  return {
    width: box.width, depth: box.depth, area: y.areaMm2,
    cx: x.cyMm / box.width, cy: y.cyMm / box.depth,
    rx2: x.ixMm4 / x.areaMm2, ry2: y.ixMm4 / y.areaMm2,
  };
}

/** Width/depth within 2 mm, catalogue area within 5% (fillets may be chords),
 * centroid within 5% of the box, both centroidal moments per unit area within
 * 10%. A block, channel, cross or Z cannot stand in for an I of the same size. */
function matches(outline: readonly SectionPoint[], profile: CatalogueProfile): boolean {
  const own = signature(outline);
  const ref = signature(profile.outline);
  return Math.abs(own.width - ref.width) <= 2 && Math.abs(own.depth - ref.depth) <= 2
    && Math.abs(own.area - profile.areaMm2) <= own.area * 0.05
    && Math.abs(own.cx - ref.cx) <= 0.05 && Math.abs(own.cy - ref.cy) <= 0.05
    && Math.abs(own.rx2 - ref.rx2) <= own.rx2 * 0.1 && Math.abs(own.ry2 - ref.ry2) <= own.ry2 * 0.1;
}

/** Only catalogues active for this model. No registry walk per edited member. */
export function memberCatalogues() {
  return activePackSet().memo("kernel.class_solids#catalogues", (set) =>
    set.items(CLASS_SOLIDS_POINT).flatMap((row) => row.sectionCatalogue ? [row.sectionCatalogue] : []));
}

/**
 * A plain or unclassed member can take its catalogue weight from a value, its
 * type or a beam label. Check the same sources on every write. A free label
 * that no catalogue recognises supplies no mass and can stay.
 */
export function incompatibleSection(el: Beam | Column, elements: Readonly<Record<string, BimElement>> = {}): { field: string; name: string } | null {
  if (!el.sectionOutline) return null;
  for (const catalogue of memberCatalogues()) {
    if (catalogue.kind !== el.kind) continue;
    const field = catalogue.field;
    const value = elementTypeValue(elements, el, field);
    const name = typeof value === "string" && value.trim() ? value.trim() : el.kind === "beam" ? el.sectionName.trim() : "";
    if (!name) continue;
    const profile = catalogue.lookup(name);
    if (profile && !matches(el.sectionOutline, profile)) return { field, name };
  }
  return null;
}
