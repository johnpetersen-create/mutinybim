// SPDX-License-Identifier: Apache-2.0
import { activeCellIds, angledFootprint, axisBreaks, domainColumns, roomFieldBinding, roomMesh, roomOpeningGeometry, type RoomMeshSpec } from "../src/airflow/room-mesh";
import { extractRoomShell } from "../src/airflow/room-shell";
import { boxMesh } from "../src/airflow/room-mesh";
import { DEFAULT_SETTINGS, asElementId, asRevision, type BimElement, type Column, type Component, type ModelState, type Wall } from "@permitzip/bim-kernel";
const spec: RoomMeshSpec = { spaceId: "s", maxCellM: 0.5, maxCells: 1000 };
it("builds a right-handed six-patch grid and respects the cell budget", () => {
  const result = boxMesh(spec,[0,0,2],[4,3,2.5]);
  expect(result.mesh?.counts).toEqual([8,6,5]);
  expect(result.mesh?.cells).toBe(240);
  expect(result.mesh?.blockMeshDict).toContain("xMax { type patch; faces ((1 2 6 5)); }");
  expect(boxMesh({ ...spec, maxCells: 239 },[0,0,2],[4,3,2.5]).refused).toBeTruthy();
  expect(roomMesh({ modelId: "a", revision: asRevision(1), elements: {}, connections: [], settings: DEFAULT_SETTINGS },spec).refused).toBeTruthy();
});

const levelId = asElementId("upper");
const base = {version:1,authoredRev:{}};
const partition = {level:"Upper",zone:"Z",discipline:"architecture"};
const position = {x:10500,y:-1500};
const desk: Component = {
  ...base,kind:"component",id:asElementId("desk"),category:"furniture",typeName:"Table",partition,
  size:{x:1000,y:1000},position,rotationDeg:0,height:500,
  placement:{kind:"point",levelId,offsetMm:500,position,rotationDeg:0},
};
const postPosition = {x:13500,y:-2500};
const post: Column = {
  ...base,kind:"column",id:asElementId("post"),material:"concrete",partition,
  size:{x:1000,y:1000},position:postPosition,height:3000,
  placement:{kind:"point",levelId,offsetMm:0,position:postPosition,rotationDeg:0},
};
const shape = [[0,0],[4,0],[4,1],[2,1],[2,3],[0,3]];
const box = [[0,0],[4,0],[4,3],[0,3]];
function study(coords: number[][], ...items: BimElement[]): ModelState {
  const outline = coords.map(([x=0,y=0]) => ({x:10000+x*1000,y:-3000+y*1000}));
  const elements: BimElement[] = [
    {...base,kind:"level",id:levelId,name:"Upper",elevationMm:3500},
    {...base,kind:"space",id:asElementId("s"),number:"1",name:"Study",levelId,
      origin:{kind:"drawn"},bounds:{kind:"outline",outline},ceilingHeightMm:2500,slabToSlabMm:2500},
    {...base,kind:"ceiling",id:asElementId("lid"),form:"flat",levelId,outline,heightMm:2500},
    ...items,
  ];
  return {modelId:"a",revision:asRevision(1),settings:DEFAULT_SETTINGS,connections:[],
    elements:Object.fromEntries(elements.map(e => [e.id,e]))};
}

const field = {modelId:"a",revision:1,spaceId:"s",originM:[10,-3,3.5],widths:[[1,1,1,1],[1,1,1],[0.5,0.5,1.5]]};
it("routes a box with coplanar wall segments through the fitted solver without cutting air cells", () => {
  function wall(id: string, start: {x:number;y:number}, end: {x:number;y:number}): Wall {
    return {...base,kind:"wall",id:asElementId(id),partition,start,end,height:2500,thickness:200,wallType:"Exterior",
      placement:{kind:"line",levelId,start,end,startOffsetMm:0,endOffsetMm:0,lateral:"center",vertical:"bottom"}};
  }
  const start = {x:10000,y:-3000}, split = {x:11250,y:-3000}, end = {x:14000,y:-3000};
  const away = wall("away",{x:13200,y:-6000},{x:13200,y:-5000});
  expect(roomMesh(study(box,wall("full",start,end),away),spec).mesh?.blockMeshDict).toContain("simpleGrading");
  const walls = [wall("a",start,split),wall("b",split,end)];
  const model = study(box,...walls,away);
  const {mesh,refused} = roomMesh(model,spec);
  if (!mesh?.domain) throw Error(refused ?? "Expected a fitted seam.");
  expect(mesh.domain.footprintM).toHaveLength(4);
  expect(mesh.domain.obstructions).toEqual([]);
  expect(mesh.domain.cutsM).toEqual([[0,4],[0,3],[0,2.5]]);
  const activeCells = activeCellIds(mesh.domain,field.widths);
  expect(activeCells).toHaveLength(36);
  expect(roomFieldBinding(model,{...field,activeCells})).toBeTruthy();
  expect(roomMesh(study(shape,desk,...walls),spec).mesh?.domain).toEqual(roomMesh(study(shape,desk),spec).mesh?.domain);
});

it("subtracts a concave recess and the exact heights of furniture and columns before release", () => {
  const model = study(shape,post,desk);
  const result = roomMesh(model,spec);
  const domain = result.mesh?.domain;
  if (!domain) throw Error(result.refused ?? "Expected a fitted domain.");
  expect(result.mesh?.blockMeshDict).toBeUndefined();
  expect(result.mesh?.originM).toEqual(field.originM);
  expect(axisBreaks(domain,0)).toEqual([0,1,2,3,4]);
  expect(axisBreaks(domain,2)).toEqual([0,0.5,1,2.5]);
  expect(domain.obstructions).toEqual([
    {elementId:"desk",fromM:[0,1,0.5],toM:[1,2,1]},
    {elementId:"post",fromM:[3,0,0],toM:[4,1,2.5]},
  ]);
  const activeCells = activeCellIds(domain,field.widths);
  // 4×3×3 grid, remove four cells per layer in the recess, a column in
  // all layers and the desk in just the second. Keep air below and above.
  expect(activeCells).toEqual([0,1,2,4,5,8,9,12,13,14,17,20,21,24,25,26,28,29,32,33]);
  const playback = {...field,activeCells};
  const binding = roomFieldBinding(model,playback);
  expect(roomFieldBinding(study(shape,desk,post),playback)).toEqual(binding);
  expect(() => roomFieldBinding(study(shape,post),playback)).toThrow(/active cells/);
  expect(() => roomFieldBinding(model,field)).toThrow(/active cells/);
  expect(() => roomFieldBinding(model,{...playback,activeCells:[...activeCells].reverse()})).toThrow(/active cells/);
  expect(() => roomFieldBinding(study(box),playback)).toThrow(/active cells/);
  expect(() => activeCellIds(domain,[[1,2,1],[1,1,1],[1,1.5]])).toThrow(/grid planes/);
});

it("keeps an empty box, excludes a body in the recess and refuses inexact geometry or disconnected air", () => {
  expect(roomMesh(study(box),spec).mesh?.blockMeshDict).toContain("simpleGrading");
  const outside = {...desk,position:{x:13500,y:-500}};
  expect(roomMesh(study(shape,outside),spec).mesh?.domain?.obstructions).toEqual([]);
  expect(roomMesh(study(shape,{...desk,rotationDeg:30}),spec).refused).toMatch(/desk/);
  const cabinet = {...desk,category:"casework",position:{x:11500,y:-1500},size:{x:1000,y:3000},height:2500,
    placement: {kind:"point" as const,position:{x:11500,y:-1500},levelId,offsetMm:0,rotationDeg:0}};
  const domain = roomMesh(study(box,cabinet),spec).mesh?.domain;
  if (!domain) throw Error("Expected a fitted domain.");
  expect(() => activeCellIds(domain,field.widths)).toThrow(/disconnected/);
});

it("keeps a freestanding partition but never extrudes a profiled wall to its maximum height", () => {
  const start = {x:11000,y:-2000}, end = {x:13000,y:-2000};
  const wall: Wall = {
    ...base,kind:"wall",id:asElementId("screen"),partition,start,end,height:1500,thickness:200,wallType:"Interior",
    placement:{kind:"line",levelId,start,end,startOffsetMm:0,endOffsetMm:0,lateral:"center",vertical:"bottom"},
  };
  const body = roomMesh(study(box,wall),spec).mesh?.domain?.obstructions;
  expect(body).toEqual([{elementId:"screen",fromM:[1,0.9,0],toM:[3,1.1,1.5]}]);
  const bodyProfile = [{atMm:0,baseMm:0,topMm:1000},{atMm:2000,baseMm:0,topMm:1500}];
  expect(roomMesh(study(box,{...wall,bodyProfile}),spec).refused).toMatch(/screen/);
});

it("binds clipped cells and an interior solid to the translated angled room", () => {
  const model = study([[0,0],[4,0],[3,3],[0,3]],desk);
  const {mesh,refused} = roomMesh(model,spec);
  if (!mesh?.domain) throw Error(refused ?? "Missing angled footprint.");
  expect(mesh.originM).toEqual(field.originM);
  expect(mesh.blockMeshDict).toBeUndefined();
  expect(angledFootprint(mesh.domain)).toBe(true);
  const columns = domainColumns(mesh.domain,field.widths);
  expect(columns).toHaveLength(12);
  // The centre of cell 11 falls outside the sloping edge. Its triangular
  // corner still carries heat and uses its own centroid for sampling.
  expect(columns[11]?.polygonM).toHaveLength(3);
  expect(columns[11]?.areaM2).toBeCloseTo(1/6,10);
  expect(columns[11]?.centreM[0]).toBeCloseTo(3+1/9,10);
  expect(columns[11]?.centreM[1]).toBeCloseTo(2+1/3,10);
  const activeCells = activeCellIds(mesh.domain,field.widths);
  expect(activeCells).toHaveLength(35);
  expect(activeCells).not.toContain(16);
  const volume = activeCells.reduce((sum,id) =>
    sum+(columns[id%12]?.areaM2 ?? 0)*(field.widths[2]?.[Math.floor(id/12)] ?? 0),0);
  expect(volume).toBeCloseTo((4+3)/2*3*2.5-0.5,10);
  const playback = {...field,activeCells,footprintM:mesh.domain.footprintM};
  expect(roomFieldBinding(model,playback)).toBeTruthy();
  expect(() => roomFieldBinding(model,{...field,activeCells})).toThrow(/footprint/);
  expect(() => roomFieldBinding(model,{...playback,footprintM:box})).toThrow(/footprint/);
  expect(() => roomFieldBinding(model,{...playback,activeCells:activeCells.slice(1)})).toThrow(/active cells/);
  expect(() => roomFieldBinding(study(box),playback)).toThrow(/footprint/);
});

it("clips rotated sides and a reentrant plan without filling gaps between adjacent indices", () => {
  for (const {outline,area} of [
    {outline:[[0,1],[2,0],[4,1],[2,3]],area:6},
    {outline:[[0,0],[4,0],[4,1],[3,2],[2,1],[2,3],[0,3]],area:9},
  ]) {
    const {mesh,refused} = roomMesh(study(outline),spec);
    if (!mesh?.domain) throw Error(refused ?? "Missing polygonal room.");
    const cells = domainColumns(mesh.domain,field.widths);
    expect(cells.reduce((sum,c) => sum+(c?.areaM2 ?? 0),0)).toBeCloseTo(area,10);
    expect(activeCellIds(mesh.domain,field.widths,cells)).toHaveLength(3*cells.filter(Boolean).length);
  }
});

it("fits both jambs of a diagonal window and binds its actual wall segment even when stationary", () => {
  const start = {x:14000,y:-1500}, end = {x:12000,y:500};
  const wall: Wall = {
    ...base,kind:"wall",id:asElementId("bevel"),partition,start,end,height:2500,thickness:200,wallType:"Exterior",
    placement:{kind:"line",levelId,start,end,startOffsetMm:0,endOffsetMm:0,lateral:"center",vertical:"bottom"},
  };
  const model = study([[0,0],[4,0],[4,1.5],[2,3.5],[0,3.5]],desk,wall,{
    ...base,kind:"opening",id:asElementId("window"),openingType:"window",hostId:wall.id,mark:"W",
    offset:1000*Math.SQRT2,width:1000*Math.SQRT2,height:2000,position:{x:13000,y:-500},values:{"opening.sill_mm":500},
  });
  const {mesh,refused,openingCutsM} = roomMesh(model,spec);
  const {shell} = extractRoomShell(model,spec.spaceId);
  if (!mesh?.domain || !shell || !openingCutsM) throw Error(refused ?? "Expected fitted opening.");
  const geometry = roomOpeningGeometry(shell,mesh,"window");
  expect(geometry.patch).toBe("xMax");
  expect(geometry.toM[0]).toBeCloseTo(Math.SQRT2,9);
  expect(geometry.fromM).toEqual([0,0.5]);
  expect(geometry.toM[1]).toBe(2.5);
  expect(openingCutsM[0]?.[0]).toBeCloseTo(3.5,9);
  expect(openingCutsM[0]?.[1]).toBeCloseTo(2.5,9);
  expect(openingCutsM[1]?.[0]).toBeCloseTo(2,9);
  expect(openingCutsM[1]?.[1]).toBeCloseTo(3,9);
  expect(openingCutsM[2]).toEqual([0.5,2.5,1.5]);
  const widths = [8,7,5].map(n => Array<number>(n).fill(0.5));
  const low = {...geometry,openingId:"window",band:"low",toM:[Math.SQRT2,1.5]};
  const high = {...geometry,openingId:"window",band:"high",fromM:[0,1.5]};
  const playback = {...field,widths,activeCells:activeCellIds(mesh.domain,widths),footprintM:mesh.domain.footprintM};
  expect(roomFieldBinding(model,{...playback,frames:[{terminals:[low,high]}]})).toBeTruthy();
  expect(() => roomFieldBinding(model,playback)).toThrow(/every fitted opening/);
  const shifted = {...low,wallM:[[3.25,2.25],[2.25,3.25]]};
  expect(() => roomFieldBinding(model,{...playback,frames:[{terminals:[shifted,high]}]})).toThrow(/jambs/);
  expect(() => roomOpeningGeometry(shell,mesh,"other")).toThrow(/one room wall/);
});
