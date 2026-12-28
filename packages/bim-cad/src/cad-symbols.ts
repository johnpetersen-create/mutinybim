import type { BlockRecord } from "@node-projects/acad-ts";
import { lineWidthMm, type ModelState, type Primitive, type SheetClipRegion, type Vec2 } from "@permitzip/bim-kernel";
import { inkBox } from "./cad-box";
import { layerForPrimitive, type LayerSpec } from "./cad-layers";

interface SymbolDefinition {
  readonly layer: LayerSpec;
  block?: BlockRecord;
}

interface Placement {
  readonly origin: Vec2;
  readonly length: number;
  readonly symbol: SymbolDefinition;
}

/** Reuse only complete runs of linework. Clipping, labels and masks can change the picture at each occurrence. */
function signature(run: readonly Primitive[], origin: Vec2, regions: Readonly<Record<string, SheetClipRegion>>): string | undefined {
  // Remove floating point noise introduced when a view translates the same symbol across the paper.
  const relative = (p: Vec2) => [Math.round((p.x - origin.x) * 1e8), Math.round((p.y - origin.y) * 1e8)];
  const marks = [];
  for (const p of run) {
    if (p.source?.item || p.source?.dimension || (p.kind !== "line" && p.kind !== "circle")) return;
    const crop = p.clipId && regions[p.clipId];
    if (crop) {
      const box = inkBox(p);
      if (crop.polygon || box.min.x < crop.min.x || box.min.y < crop.min.y || box.max.x > crop.max.x || box.max.y > crop.max.y) return;
    }
    const shape = p.kind === "line" ? [relative(p.a), relative(p.b)] : [relative(p.at), p.r];
    marks.push([p.kind, shape, lineWidthMm(p), p.color, p.tone, p.dash]);
  }
  return JSON.stringify(marks);
}

/** Find translated copies within one view, where all placements share the same scale and orientation. */
export function repeatedSymbols(prims: readonly Primitive[], model: ModelState, regions: Readonly<Record<string, SheetClipRegion>>): Map<number, Placement> {
  const placements = new Map<number, Placement>();
  const first = new Map<string, { index: number; placement: Placement }>();
  for (let i = 0; i < prims.length;) {
    const index = i;
    const p = prims[i++];
    if (!p) continue;
    const id = p.source?.elementId;
    if (!id) continue;
    while (prims[i]?.source?.elementId === id) i++;
    const length = i - index;
    if (length < 2 || length > 256 || (p.kind !== "line" && p.kind !== "circle")) continue;
    const origin = p.kind === "line" ? p.a : p.at;
    const shape = signature(prims.slice(index, i), origin, regions);
    if (!shape) continue;
    const layer = layerForPrimitive(p, model, "view");
    const key = layer.name + ":" + shape;
    const found = first.get(key);
    if (!found) first.set(key, { index, placement: { origin, length, symbol: { layer } } });
    else {
      placements.set(found.index, found.placement);
      placements.set(index, { origin, length, symbol: found.placement.symbol });
    }
  }
  return placements;
}
