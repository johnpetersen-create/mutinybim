// SPDX-License-Identifier: Apache-2.0
import { planGridCells } from "@permitzip/bim-kernel";
import * as THREE from "three";

// A refined mesh has >=14 cells per axis and <=50k dense cells, hence
// <=255 on its longest axis. Upload the actual upper edges in metres as
// fractions of each span. A uniform display grid would erase narrow solids.
export function fluidEdges(widths: readonly (readonly number[])[]) {
  const edges = new Float32Array(256*4).fill(1);
  widths.forEach((axis,d) => {
    if (axis.length>256) throw Error("Check refined room grid dimensions.");
    const span = axis.reduce((s,w) => s+w,0);
    let edge = 0;
    axis.forEach((w,i) => {
      const index = 4*i+d;
      edges[index] = (edge += w)/span;
      if (!(Number(edges[index]) > (edges[index-4] ?? 0))) throw Error("Check room cell resolution.");
    });
  });
  const texture = new THREE.DataTexture(edges,256,1,THREE.RGBAFormat,THREE.FloatType);
  texture.needsUpdate = true;
  return texture;
}

// Use the same physical polygon moments as the solver. Only partial
// columns need the more expensive ray/footprint test in the fragment shader.
export function clippedColumns(ring: readonly (readonly [number,number])[], x: readonly number[], y: readonly number[]) {
  if (ring.length<3 || ring.length>64) throw Error("Check the angled room perimeter.");
  function edges(axis: readonly number[]) {
    let edge = 0;
    return [0,...axis.map(w => (edge+=w)*1000)];
  }
  const outline = ring.map(([a,b]) => ({x:1000*a,y:1000*b}));
  return planGridCells(outline,edges(x),edges(y)).map((cell,i) => {
    const area = (x[i%x.length] ?? 0)*(y[Math.floor(i/x.length)] ?? 0);
    const fraction = cell ? cell.areaMm2 / 1e6 / area : 0;
    if (!(fraction>=0 && fraction<=1+1e-7)) throw Error("Check the clipped cell area.");
    return Math.min(1,fraction);
  });
}

export const fluidLookup = /* glsl */ `
#ifdef FLUID_CELLS
uniform highp sampler2D edges;
#ifdef WALL_COUNT
uniform vec2 outline[WALL_COUNT];
bool insidePlan(vec2 p) {
  vec2 a = outline[WALL_COUNT-1];
  bool hit = false;
  for (int i=0; i<WALL_COUNT; ++i) {
    vec2 b = outline[i];
    if ((a.y>p.y)!=(b.y>p.y) && p.x < (b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) hit = !hit;
    a = b;
  }
  return hit;
}
#endif
int cellAt(float x, int axis) {
  int cell = 0;
  for (int stride=128; stride>0; stride/=2) {
    int nextCell = cell + stride;
    if (x >= texelFetch(edges, ivec2(nextCell-1,0),0)[axis]) cell = nextCell;
  }
  return cell;
}
#endif
`;

// Use cell-constant finite-volume samples and interpolate only in time.
// The blue channel marks fluid. A zero temperature byte can still be air.
export function writeFluid(out: Uint8Array, indices: readonly number[], a: readonly number[], b: readonly number[],
  low: number, high: number) {
  const encode = (t: number) => low===high ? 128 : Math.round(255*(t-low)/(high-low));
  indices.forEach((cell,i) => {
    out[cell*4] = encode(a[i] ?? low);
    out[cell*4+1] = encode(b[i] ?? low);
    out[cell*4+2] = 255;
  });
}
