// SPDX-License-Identifier: Apache-2.0
import {
  DETAIL_LEVELS, elementSymbolId, isSolidProgramModel, length, placedSymbol, symbolById,
  type ModelState, type PartInstance, type PartTypeElement, type ResolvedSymbol, type Vec2,
} from "@permitzip/bim-kernel";
import { distributionKindOf } from "../connections/systems";

function insideRect(box: Extract<ResolvedSymbol, { kind: "rect" }>, point: Vec2): boolean {
  return box.size.x > 0 && box.size.y > 0 &&
    Math.abs(point.x - box.center.x) <= box.size.x / 2 && Math.abs(point.y - box.center.y) <= box.size.y / 2;
}

// Both registered downlights draw at the insertion point. Testing whether a
// fill covers that point works in paper or model units at any view scale.
function coversLamp(mark: ResolvedSymbol): boolean {
  if (mark.kind === "circle" && mark.fill) return mark.radius > 0 && length(mark.center) <= mark.radius;
  return mark.kind === "rect" && !!mark.fill && insideRect(mark, { x: 0, y: 0 });
}

// Compare the direct symbol in its local frame, before wall rotation. A square
// by itself (a junction box), or a square elsewhere, is not a floor-box mark.
function boxedOutlet(marks: readonly ResolvedSymbol[]): boolean {
  for (const ring of marks) {
    if (ring.kind !== "circle" || ring.fill === "solid" || ring.radius <= 0) continue;
    const units = ring.units ?? "model";
    const { x, y } = ring.center;
    const frame = marks.some(box => box.kind === "rect" && box.fill !== "solid" && (box.units ?? "model") === units &&
      box.size.x === box.size.y &&
      Math.abs(x - box.center.x) + ring.radius <= box.size.x / 2 &&
      Math.abs(y - box.center.y) + ring.radius <= box.size.y / 2);
    if (!frame) continue;
    // Blades must straddle the ring centre and cross its midline. Ignore
    // mounting stubs, a single slash and the outer edges of the enclosure.
    let left = false, right = false, above = false, below = false;
    for (const blade of marks) {
      if (blade.kind !== "line" || (blade.units ?? "model") !== units) continue;
      const { from, to } = blade;
      if (from.x === to.x && Math.abs(from.x - x) < ring.radius && (from.y - y) * (to.y - y) < 0) {
        left ||= from.x < x;
        right ||= from.x > x;
      }
      if (from.y === to.y && Math.abs(from.y - y) < ring.radius && (from.x - x) * (to.x - x) < 0) {
        above ||= from.y > y;
        below ||= from.y < y;
      }
    }
    if ((left && right) || (above && below)) return true;
  }
  return false;
}

/** Review ambiguous graphics, never infer electrical properties from lettering.
 * A class symbol wins over both sources in the plan and live legend. */
export function planSymbolConcern(type: PartTypeElement, part: PartInstance, elements: ModelState["elements"]): string | null {
  const def = type.definition;
  if (!def.symbol.length || def.model?.planDisplay === "model") return null;
  const disconnect = def.category === "electrical_equipment" && def.symbol.some(s => s.kind === "text" && /^D[SF]$/i.test(s.text.trim()))
    && distributionKindOf(type, part) === "disconnect";
  const program = def.model && isSolidProgramModel(def.model) ? def.model : undefined;
  const lamps = def.category === "lighting_fixture" ? program?.symbols.filter(s =>
    s.view === "plan" && (s.symbolId === "electrical.plan_downlight" || s.symbolId === "electrical.plan_downlight_em") && symbolById(s.symbolId)) : undefined;
  const wallDevice = def.category === "electrical_device" && (part.host?.kind ?? def.hosting) === "wall_face"
    && def.symbol.some(s => s.kind === "rect") && def.symbol.some(s => s.kind === "circle");
  if (!wallDevice && !disconnect && !lamps?.length) return null;
  const override = elementSymbolId(elements, part);
  if (override && symbolById(override)) return null;

  // A side-on mount replaces the drawn symbol with its projected outline.
  const direct = placedSymbol(type, part);
  for (const level of DETAIL_LEVELS) {
    const marks = direct.filter(s => !s.detailLevels || s.detailLevels.includes(level));
    if (wallDevice && boxedOutlet(marks)) {
      return "is wall mounted but its square around the receptacle can read as a floor box at " + level + " detail";
    }
    if (disconnect && !program?.symbols.some(s => s.view === "plan" && s.detailLevels.includes(level))) {
      const label = marks.find(s => s.kind === "text" && /^D[SF]$/i.test(s.text.trim()));
      // Allow the old mounting bar and fuse slash, but leave drawn handles alone.
      const box = marks.find(s => s.kind === "rect" && s.fill !== "solid");
      if (label?.kind === "text" && box?.kind === "rect") {
        const inside = (point: Vec2) => insideRect(box, point);
        if (inside(label.at) && marks.every(s => s.kind === "rect" || s.kind === "text" || (s.kind === "line" && inside(s.from) && inside(s.to)))) {
          return "uses a boxed " + label.text.trim() + " for its disconnect";
        }
      }
    }
    if (lamps?.some(s => s.detailLevels.includes(level)) && marks.some(coversLamp)) {
      return "layers a custom fixture body over a downlight at " + level + " detail";
    }
  }
  return null;
}
