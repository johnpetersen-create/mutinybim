// SPDX-License-Identifier: Apache-2.0
// Axis order and face orientation shared by the native solver and its readback.
export const patches = Object.freeze(["xMin","xMax","yMin","yMax","zMin","zMax"]);
export const faceAxis = index => Math.floor(index/2);
export const centreM = (index,origin,dimensions) =>
  dimensions.map((span,d) => origin[d]+span*(d === faceAxis(index) ? index%2 : 0.5));
