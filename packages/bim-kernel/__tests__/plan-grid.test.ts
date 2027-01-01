// SPDX-License-Identifier: Apache-2.0
import { planGridCells, signedPolygonArea } from "../src";

it("clips a plan grid to either winding and preserves local moments at survey offsets", () => {
  const x = 420_000_000, y = -120_000_000;
  const corner = (dx: number, dy: number) => ({x:x+dx,y:y+dy});
  const triangle = [corner(0,0),corner(3000,0),corner(0,3000)];
  const edges = [0,1000,2000,3000];
  for (const ring of [triangle,[...triangle].reverse()]) {
    const cells = planGridCells(ring,edges.map(n=>x+n),edges.map(n=>y+n));
    expect(cells.map(c=>c?.areaMm2 ?? 0)).toEqual([1e6,1e6,5e5,1e6,5e5,0,5e5,0,0]);
    expect(cells[2]?.centroid.x).toBeCloseTo(x+2000+1000/3,6);
    expect(cells[2]?.centroid.y).toBeCloseTo(y+1000/3,6);
    for (const c of cells) if (c) expect(signedPolygonArea(c.polygon)).toBe(c.areaMm2);
  }
});

it("keeps both sides of a recess distinct and refuses a grid spanning its gap", () => {
  const outline = [{x:0,y:0},{x:6,y:0},{x:6,y:4},{x:4,y:4},{x:3,y:2},{x:2,y:4},{x:0,y:4}];
  const cells = planGridCells(outline,[0,3,6],[0,2,4]);
  expect(cells.map(c=>c?.areaMm2)).toEqual([6,6,5,5]);
  expect(() => planGridCells(outline,[0,6],[0,2,4])).toThrow(/separate regions/);
  expect(() => planGridCells(outline,[0,3,6],[0,4])).toThrow(/corners/);
  expect(() => planGridCells(outline,[0,0,6],[0,2,4])).toThrow(/increasing/);
});
