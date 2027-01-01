// SPDX-License-Identifier: Apache-2.0
// Host only. All locations are measured from the room's lower corner in metres.
import { z } from "zod";
import { insideFootprint } from "./field-plane.mjs";

const count = z.int().min(1).max(16);
const seat = z.strictObject({
  id:z.string().min(1).max(64).refine(s => s.trim() === s),
  localM:z.array(z.number().positive()).length(3),
});
export const occupiedSelection = z.union([
  z.strictObject({columns:count,rows:count,heightsM:z.array(z.number().positive()).min(1).max(8)}),
  z.strictObject({seats:z.array(seat).min(1).max(128)}),
]);

/** Resolve the exact probes before review. Keep them fixed across refinements. */
export function occupiedPoints(selection,dimensionsM) {
  const [width,depth,height] = dimensionsM;
  const defaults = [0.1,0.6,1.1,1.7].filter(z => z < height);
  const spec = selection === undefined
    ? {columns:3,rows:3,heightsM:defaults.length ? defaults : [height/2]}
    : occupiedSelection.parse(selection);
  let points = spec.seats;
  if (!points) {
    const {columns,rows,heightsM} = spec;
    const n = columns*rows*heightsM.length;
    if (n < 1 || n > 128) throw Error("Select 1 to 128 occupied points inside the room.");
    points = Array.from({length:n},(_,i) => {
      const x = i%columns, y = Math.floor(i/columns)%rows, k = Math.floor(i/(columns*rows));
      return {id:`grid-${x+1}-${y+1}-${k+1}`,
        localM:[width*(x+0.5)/columns,depth*(y+0.5)/rows,heightsM[k]]};
    });
  }
  const ids = new Set(), locations = new Set();
  for (const {id,localM} of points) {
    const key = localM.join(",");
    if (ids.has(id) || locations.has(key) || localM.some((v,i) => !(v>0 && v<dimensionsM[i]))) {
      throw Error("Give distinct occupied IDs and locations strictly inside the room.");
    }
    ids.add(id);
    locations.add(key);
  }
  return points;
}

// One serial blockMesh hex block, X fastest. An internal face belongs to the
// higher cell. Use the actual wall grading, not fractions of the total count.
export function occupiedCells(points,widths,originM,dimensionsM) {
  if (originM.length !== 3 || ![0,1,2].every(i => Number.isFinite(originM[i]))) throw Error("Invalid sampling origin.");
  const seats = occupiedPoints({seats:points},dimensionsM);
  const [nx,ny] = widths.map(axis => axis.length);
  return seats.map(({id,localM}) => {
    const centreM = [];
    const cell = widths.map((axis,d) => {
      let edge = 0;
      for (const [i,span] of axis.entries()) {
        if (localM[d] < edge+span-1e-12 || i === axis.length-1) {
          centreM.push(originM[d]+edge+span/2);
          return i;
        }
        edge += span;
      }
      throw Error("Missing occupied cell.");
    });
    const index = (cell[2]*ny+cell[1])*nx+cell[0];
    const positionM = localM.map((v,i) => v+originM[i]);
    return {id,index,cell,positionM,centreM};
  });
}

export function sampleOccupied(cells,temperatures,velocities) {
  return cells.map(({index,...point}) => {
    const airK = temperatures[index], velocityMps = velocities[index];
    const speedMps = Math.hypot(...velocityMps);
    if (!Number.isFinite(airK) || !Number.isFinite(speedMps)) throw Error("Invalid occupied air sample.");
    return {...point,airK,velocityMps,speedMps};
  });
}

// A point on a cut belongs to air only if every adjacent cell is fluid.
// Drop outside samples from generated grids. Never silently move or drop
// an explicitly named probe on a solid, a wall, or a reentrant corner.
export function domainProbes(points,grid,originM,dimensionsM,explicit) {
  const {widths,activeCells} = grid;
  const labels = new Map(activeCells.map((cell,i)=>[cell,i]));
  const strides = [1,widths[0].length,widths[0].length*widths[1].length];
  const resolved = [];
  for (const point of occupiedCells(points,widths,originM,dimensionsM)) {
    const touching = [point.index];
    for (const [d,idx] of point.cell.entries()) {
      const edge = widths[d].slice(0,idx).reduce((s,v)=>s+v,0);
      if (Math.abs(point.positionM[d]-originM[d]-edge)<1e-10) {
        touching.push(...touching.map(i=>i-strides[d]));
      }
    }
    const local = point.positionM.map((v,d)=>v-originM[d]);
    if (touching.every(i=>labels.has(i)) && (!grid.footprintM || insideFootprint(local,grid.footprintM))) {
      const column = grid.columns?.[point.index%strides[2]];
      if (column) for (const d of [0,1]) point.centreM[d] = originM[d]+column.centreM[d];
      resolved.push({...point,index:labels.get(point.index)});
    } else if (explicit) throw Error("Place each named probe inside the room air and clear of obstructions.");
  }
  if (!resolved.length) throw Error("Choose occupied points inside the room air.");
  return resolved;
}
