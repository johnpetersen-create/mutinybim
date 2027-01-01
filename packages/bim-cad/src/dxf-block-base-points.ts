import { Block, DxfMap, DxfProperty, DxfSubclassMarker, XYZ, XYZ_Zero } from "@node-projects/acad-ts";

/** Reads a block's base point as the library does, into a point of the block's own. */
class OwnBasePoint extends DxfProperty {
  override setValue(code: number, block: object, value: unknown): void {
    if (block instanceof Block && block.basePoint === XYZ_Zero) block.basePoint = new XYZ(0, 0, 0);
    super.setValue(code, block, value);
  }
}

/**
 * acad-ts 3.10.0 starts every block at one shared point, `XYZ_Zero`, and the DXF reader writes each base
 * point into it, so every block of a file got the last one and the next file started from it. They can't be put right
 * after the read, so this changes how the reader's own table for a block writes them. Call it before each DXF read:
 * the table is the library's cache. Drop it once a release gives each block its own point: the first test of
 * `dxf-block-base-points.test.ts` fails then.
 */
export function keepBlockBasePointsApart(): void {
  const fields = DxfMap.create(Block).subClasses.get(DxfSubclassMarker.blockBegin)?.dxfProperties;
  // Never read a file with a table this doesn't know: its symbols could land in the wrong place with no warning.
  if (!fields || ![10, 20, 30].every((code) => fields.has(code))) throw new Error("This version of the CAD reader keeps block base points somewhere else.");
  for (const code of [10, 20, 30]) if (!(fields.get(code) instanceof OwnBasePoint)) fields.set(code, new OwnBasePoint(code, "basePoint", [10, 20, 30]));
}
