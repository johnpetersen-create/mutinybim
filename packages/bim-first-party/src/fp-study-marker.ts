import { commandSchema, isReadonlyArray, type PartInstance } from "@permitzip/bim-kernel";

// The snapshot envelope preserves saved records. Empty marker relationship
// containers must actually have their native shapes, never falsy scalars or an
// array in place of a link map. A study part is not support hardware either.
function emptyMarkerMap(value:unknown) {
  if (value === undefined) return true;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) && Reflect.ownKeys(value).length === 0;
}

/** Recheck saved, portless study records at the consuming read boundary. */
export function nativeStudyMarker(p: PartInstance): boolean {
  return p.planned === undefined && p.host === undefined && p.straightSlider === undefined &&
    p.supportedRunId === undefined && emptyMarkerMap(p.links) && emptyMarkerMap(p.served) &&
    (p.feeds === undefined || (isReadonlyArray(p.feeds) && p.feeds.length === 0)) &&
    Number.isFinite(p.rotationDeg) &&
    commandSchema.safeParse({ type:"place_part", partId:p.id, typeId:p.typeId, levelId:p.levelId,
      position:p.position, offsetMm:p.offsetMm, rotationDeg:p.rotationDeg, mark:p.mark, values:p.values }).success;
}
