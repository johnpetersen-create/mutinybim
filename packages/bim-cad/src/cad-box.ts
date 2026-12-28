import { paperTextWidth, type Primitive, type Vec2 } from "@permitzip/bim-kernel";

export interface Box {
  readonly min: Vec2;
  readonly max: Vec2;
}

/** A loop, because a sheet can have more boxes than a call can have arguments. */
export function union(boxes: readonly Box[]): Box {
  const min = { x: Infinity, y: Infinity };
  const max = { x: -Infinity, y: -Infinity };
  for (const b of boxes) {
    min.x = Math.min(min.x, b.min.x);
    min.y = Math.min(min.y, b.min.y);
    max.x = Math.max(max.x, b.max.x);
    max.y = Math.max(max.y, b.max.y);
  }
  return { min, max };
}
export const around = (points: readonly Vec2[]): Box => union(points.map((p) => ({ min: p, max: p })));
export const cornersOf = ({ min, max }: Box): Vec2[] => [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];
export const within = (box: Box, limit: Box): Box => ({
  min: { x: Math.max(box.min.x, limit.min.x), y: Math.max(box.min.y, limit.min.y) },
  max: { x: Math.min(box.max.x, limit.max.x), y: Math.min(box.max.y, limit.max.y) },
});
export const meet = (a: Box, b: Box, gap: number) => a.min.x < b.max.x + gap && b.min.x < a.max.x + gap && a.min.y < b.max.y + gap && b.min.y < a.max.y + gap;

/** The paper a primitive marks, before any clip. */
export function inkBox(prim: Primitive): Box {
  switch (prim.kind) {
    case "line":
      return around([prim.a, prim.b]);
    case "rect":
      return around([prim.at, { x: prim.at.x + prim.size.x, y: prim.at.y + prim.size.y }]);
    case "circle":
      return { min: { x: prim.at.x - prim.r, y: prim.at.y - prim.r }, max: { x: prim.at.x + prim.r, y: prim.at.y + prim.r } };
    case "fill":
    case "stroke":
      return around(prim.points);
    case "text": {
      const width = paperTextWidth(prim.text, prim.size, prim.bold);
      const from = prim.anchor === "start" ? 0 : prim.anchor === "middle" ? -width / 2 : -width;
      const turn = ((prim.rotate ?? 0) * Math.PI) / 180;
      const at = (x: number, y: number) => ({ x: prim.at.x + x * Math.cos(turn) - y * Math.sin(turn), y: prim.at.y + x * Math.sin(turn) + y * Math.cos(turn) });
      return around([at(from, -prim.size), at(from + width, -prim.size), at(from, prim.size), at(from + width, prim.size)]);
    }
  }
}
