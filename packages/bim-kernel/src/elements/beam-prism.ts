import { perp, sub } from "../geometry";
import type { KindSolidContext, KindSolidShape } from "../registry/kind-row-faces";
import type { Beam } from "../types";
import { beamDimensions } from "./read";

type PrismBlock = Extract<KindSolidShape, { form: "prisms" }>["blocks"][number];

/** Plain rectangular beams have plumb ends. Their depth is measured vertically,
 * even when both faces slope between different placement offsets. */
export function rectangularBeamPrism(beam: Beam, { elements, floorMm }: KindSolidContext): PrismBlock | null {
  const d = sub(beam.end, beam.start);
  const len = Math.hypot(d.x, d.y);
  if (len < 1e-6) return null;
  const u = { x: d.x / len, y: d.y / len };
  const n = perp(u);
  const { widthMm, depthMm: depth } = beamDimensions(elements, beam);
  const halfW = widthMm / 2;
  const p = beam.placement?.kind === "line" ? beam.placement : null;
  const startOff = p?.startOffsetMm ?? 0;
  const endOff = p?.endOffsetMm ?? 0;
  const vAlign = p?.vertical ?? "top";
  const zShift = vAlign === "bottom" ? depth : vAlign === "center" ? depth / 2 : 0;
  const zTopStart = floorMm + startOff + zShift;
  const dz = endOff - startOff;
  const tilt = Math.abs(dz) > 1e-6 ? { at: beam.start, rise: { x: (dz / len) * u.x, y: (dz / len) * u.y } } : undefined;
  const outline = [
    { x: beam.start.x + n.x * halfW, y: beam.start.y + n.y * halfW },
    { x: beam.end.x + n.x * halfW, y: beam.end.y + n.y * halfW },
    { x: beam.end.x - n.x * halfW, y: beam.end.y - n.y * halfW },
    { x: beam.start.x - n.x * halfW, y: beam.start.y - n.y * halfW },
  ];
  return { outline, z0: zTopStart - depth, z1: zTopStart, ...(tilt ? { tilt0: tilt, tilt1: tilt } : {}) };
}
