import { handShapeWithin, type HandShape } from "../src/walk-hand-shape";

/** The shape of a walker's hands, made now. In the app it is made over many frames, and hands show from then on. */
export function madeHands(): HandShape {
  const shape = handShapeWithin(() => true);
  if (!shape) throw new Error("the hands should be made");
  return shape;
}
