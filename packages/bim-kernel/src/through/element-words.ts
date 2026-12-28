import { ceilingThicknessMm, asCeiling } from "../ceilings/read";
import { elementClass } from "../categories/element";
import { activeCategoryRegistry } from "../categories/registry";
import { lengthText, paperLengthText, unitSystemOf, type UnitSystem } from "../display-units";
import { kindRowOf } from "../kinds/rows";
import { elementKindTable } from "../registry/element-kind-point";
import { domainWord, sizeLabel } from "../routing/rules";
import { systemKindLabel } from "../routing/system-label";
import { partLabelOf } from "../routing/validate";
import type { BimElement, ModelState } from "../types";

/** How thick something is, in inches or millimetres: feet belong to longer things. */
const across = (sizes: readonly number[], units: UnitSystem): string => sizes.map((mm) => paperLengthText(mm, units)).join(" x ");
const sentence = (text: string): string => text.replace(/_/g, " ").replace(/\s+/g, " ").trim().replace(/^[a-z]/, (c) => c.toUpperCase());
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** What kind of thing it is, in the words of whatever defines it: the kernel's for its own kinds, else its class's. */
function kindWords(model: ModelState, el: BimElement): string {
  const own = kindRowOf(el.kind)?.label;
  if (own && el.kind !== "component") return own;
  const id = elementClass(model.elements, el);
  const cls = id ? activeCategoryRegistry().classes.getClass(id)?.label : undefined;
  return cls ?? own ?? elementKindTable().row(el.kind)?.label ?? el.kind.split(".").pop() ?? el.kind;
}

/**
 * An element's own name and size, as someone looking at it is told them, in
 * the project's units. `pieceMm`: for an element made of several pieces, the
 * size across the one asked about. The size is null when nothing says it.
 */
export function elementWords(model: ModelState, el: BimElement, pieceMm: readonly number[] | null = null): { readonly name: string; readonly size: string | null } {
  const units = unitSystemOf(model);
  const { elements } = model;
  const mark = "values" in el ? text((el.values as Readonly<Record<string, unknown>> | undefined)?.mark) : "";
  const named = (name: string, size: string | null) => ({ name: sentence(name) || sentence(kindWords(model, el)), size });
  switch (el.kind) {
    case "wall":
      return named(`${/wall/i.test(el.wallType) ? el.wallType : `${el.wallType} wall`} ${mark}`, across([el.thickness], units));
    case "slab":
      return named(kindWords(model, el), across([el.thickness], units));
    case "column":
      return named(kindWords(model, el), across([el.size.x, el.size.y], units));
    case "beam":
      return named(text(el.sectionName) || kindWords(model, el), text(el.sectionName) || el.widthMm === undefined || el.depthMm === undefined ? null : across([el.widthMm, el.depthMm], units));
    case "opening":
      return named(`${el.openingType} ${text(el.mark)}`, [el.width, el.height].map((mm) => lengthText(mm, units)).join(" x "));
    case "run_segment": {
      const system = elements[el.systemId];
      const service = system?.kind === "mep_system" ? systemKindLabel(system).toLowerCase() : "";
      return named(`${service} ${el.flex ? "flex" : domainWord(el.domain)}`, sizeLabel(el.size, units));
    }
    case "run_fitting": {
      const size = el.ports[0]?.size;
      return named(text(el.label) || `${domainWord(el.domain)} fitting`, size ? sizeLabel(size, units) : null);
    }
    case "part":
      return named(partLabelOf(elements, el), pieceMm && across(pieceMm, units));
    default: {
      const ceiling = asCeiling(el);
      if (ceiling) return named(kindWords(model, el), across([ceilingThicknessMm(ceiling)], units));
      return named(`${kindWords(model, el)} ${mark}`, pieceMm && across(pieceMm, units));
    }
  }
}
