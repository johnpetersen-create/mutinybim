// SPDX-License-Identifier: Apache-2.0
import { projectRoomField, roomFieldGrid } from "../src/room-field";

const field = {
  modelId:"m", revision:1, spaceId:"s", caseId:"c", originM:[5,-2,1],
  widths:[[1,1],[1],[1]], activeCells:[0,1], footprintM:[[0,0],[2,0],[1,1],[0,1]],
  frames:[1,2].map(endS=>({ endS, temperaturesK:[280,300], velocitiesMps:[[0,0,0],[0,1,0]] })),
};

it("locates vectors at the clipped cell centroid and filters probes in the missing half", () => {
  const value = projectRoomField({ ...field, occupied:[{id:"inside",positionM:[6.1,-1.75,1.2]}] });
  const grid = roomFieldGrid(value);
  expect(grid.probes[0]?.cell).toBe(1);
  const first = value.frames[0];
  if (!first) throw Error("Missing frame");
  const arrow = grid.arrows(first,true)[1];
  expect(arrow?.centerMm[0]).toBeCloseTo(6000+1000/3);
  expect(arrow?.centerMm[1]).toBeCloseTo(-2000+1000/3);
  expect(() => projectRoomField({ ...field, occupied:[{id:"outside",positionM:[6.9,-1.75,1.2]}] })).toThrow(/angled room/);
  expect(() => projectRoomField({ ...field, footprintM:[[0,0],[1,0],[1,1],[0,1]] })).toThrow(/outside/);
  expect(() => projectRoomField({ ...field, activeCells:undefined })).toThrow(/outline/);
});

it("keeps a fitted wall's true width and jambs through closure, and rejects drift between frames", () => {
  const bands = (travel: number) => ["low","high"].map((band,i) => ({
    id:"band-"+i,kind:"exhaust",openingId:"door",band,travel,fraction:travel/2,flowM3s:travel*0.1,
    patch:"xMax",wallM:[[2,0],[1,1]],fromM:[0,i/2],toM:[Math.SQRT2,(i+1)/2],
  }));
  const source = { ...field,frames:field.frames.map((f,i)=>({...f,terminals:bands(1-i)})) };
  const result = projectRoomField(source);
  expect(result.frames[1]?.terminals?.[0]?.wallM).toEqual([[2,0],[1,1]]);
  const moved = structuredClone(source);
  for (const p of moved.frames[1]?.terminals ?? []) p.wallM = [[1.5,0],[0.5,1]];
  expect(() => projectRoomField(moved)).toThrow(/changed across frames/);
  const reversed = structuredClone(source);
  reversed.frames[0]?.terminals[0]?.wallM.reverse();
  expect(() => projectRoomField(reversed)).toThrow(/fitted opening/);
  const clipped = structuredClone(source);
  for (const f of clipped.frames) for (const p of f.terminals) p.toM[0] = 1;
  expect(() => projectRoomField(clipped)).toThrow(/fitted opening/);
});
