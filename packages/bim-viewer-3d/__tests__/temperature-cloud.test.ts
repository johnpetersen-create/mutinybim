// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import { TemperatureCloud, cloudAxis } from "../src/temperature-cloud";
import { drawTemperatureContext } from "../src/temperature-context";

const series = {
  originM: [10,20,3], widths: [[1,3],[2],[1]],
  frames: [{endS:3,temperaturesK:[280,300]}, {endS:9,temperaturesK:[290,310]}, {endS:18,temperaturesK:[310,280]}],
};

it("interpolates in metres between graded centres and holds the nearest wall value", () => {
  const axis = cloudAxis([1,3],2);
  expect(axis.span).toBe(4);
  expect(axis.lookup[0]?.f).toBe(0);
  // x=1.375 m lies 43.75% of the way from 0.5 to 2.5 m.
  expect(axis.lookup[16]).toEqual({a:0,b:2,f:.4375});
  expect(axis.lookup.at(-1)).toEqual({a:2,b:2,f:0});
});

it("uses the registered origin, one scale and actual solver seconds without uploading on every tick", () => {
  const view = new TemperatureCloud(series);
  expect(view.bounds.min.distanceTo(new THREE.Vector3(10,3,-22))).toBeLessThan(1e-6);
  expect(view.bounds.max.distanceTo(new THREE.Vector3(14,4,-20))).toBeLessThan(1e-6);
  expect([view.low,view.high]).toEqual([280,310]);
  const box = view.scene.children[0] as THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial>;
  const texture = box.material.uniforms.voxels?.value as THREE.Data3DTexture;
  expect(view.seek(2)).toBe(false);
  expect(view.seek(6)).toBe(true);
  expect(view.blend.value).toBe(.5);
  const version = texture.version;
  const bytes = texture.image.data;
  if (!bytes) throw Error("Missing display grid");
  expect([bytes[0],bytes[1],bytes[94],bytes[95]]).toEqual([0,85,170,255]);
  expect(bytes[32]).toBe(74);
  view.seek(7);
  expect(texture.version).toBe(version);
  view.seek(12);
  expect(view.blend.value).toBeCloseTo(1/3);
  expect(texture.version).toBeGreaterThan(version);
  expect(view.seek(18)).toBe(true);
  expect(view.blend.value).toBe(1);
  expect(view.seek(19)).toBe(false);
  view.dispose();
  expect(view.scene.children).toHaveLength(0);
});

it("keeps a uniform temperature visible and refuses incomplete samples", () => {
  const flat = new TemperatureCloud({...series,frames:series.frames.map(f=>({...f,temperaturesK:[290,290]}))});
  expect(flat.seek(3)).toBe(true);
  expect(flat.low).toBe(flat.high);
  flat.dispose();
  expect(()=>new TemperatureCloud({...series,widths:[[1],[2],[3]]})).toThrow();
  expect(()=>new TemperatureCloud({...series,widths:[[1,-1],[2],[3]]})).toThrow();
});

it("restores focused and linked surfaces after a failed pass and keeps services opaque", () => {
  const material = new THREE.MeshBasicMaterial({transparent:true,opacity:.14,depthWrite:false});
  const duct = new THREE.MeshBasicMaterial();
  const edge = new THREE.LineBasicMaterial({visible:false});
  const refs = new THREE.Group(), linked = new THREE.MeshBasicMaterial();
  refs.add(new THREE.Mesh(new THREE.BoxGeometry(),linked));
  expect(()=>drawTemperatureContext([{material,group:"wall"},{material:duct,group:"duct"}],[],refs,edge,()=>{
    expect(material.opacity).toBeLessThan(.14);
    expect(linked.transparent).toBe(true);
    expect(duct.opacity).toBe(1);
    expect(edge.visible).toBe(true);
    throw Error("abort draw");
  })).toThrow("abort draw");
  expect([material.opacity,material.transparent,material.depthWrite]).toEqual([.14,true,false]);
  expect([linked.opacity,linked.transparent,linked.depthWrite,edge.visible]).toEqual([1,false,true,false]);
});

it("keeps measured grilles and hides an opening outline at the recorded zero-flow sample", () => {
  const port = {patch:"yMax" as const,fromM:[1,0] as const,toM:[2,1] as const,flowM3s:.01};
  const view = new TemperatureCloud({...series,frames:series.frames.map((f,i)=>({...f,
    terminals:[port,{...port,openingId:"sash",flowM3s:i === 0 ? .01 : 0}]}))});
  const lines = view.scene.children[1] as THREE.LineSegments;
  view.seek(8);
  expect(lines.geometry.drawRange.count).toBe(28);
  const pos = lines.geometry.getAttribute("position");
  expect([pos.getX(0),pos.getY(0),pos.getZ(0)]).toEqual([1,2,0]);
  view.seek(9);
  expect(lines.geometry.drawRange.count).toBe(20);
  view.dispose();
});

it("uses actual cell edges and skips the exterior of a concave room", () => {
  const field = { ...series, widths:[[1,3],[1,1],[1]], activeCells:[0,2] };
  const view = new TemperatureCloud(field);
  expect(view.seek(4)).toBe(true);
  const mesh = view.scene.children[0] as THREE.Mesh<THREE.BoxGeometry,THREE.ShaderMaterial>;
  const cells = mesh.material.uniforms.voxels?.value as THREE.Data3DTexture;
  expect(Array.from(cells.image.data ?? [])).toEqual([0,85,255,0,0,0,0,0,170,255,255,0,0,0,0,0]);
  const edges = mesh.material.uniforms.edges?.value as THREE.DataTexture;
  expect(edges.image.data?.[0]).toEqual(.25);
  expect(mesh.material.uniforms.reference?.value).toBeCloseTo(1/3);
  expect(() => new TemperatureCloud({...field,activeCells:[2,2]})).toThrow(/cell order/);
  view.dispose();
});

it("clips the diagonal fragments and weights the reference by true air volume", () => {
  const ring = [[0,0],[2,0],[1,1],[0,1]] as const;
  const field = { ...series, widths:[[1,1],[1],[1]], activeCells:[0,1], footprintM:ring };
  const view = new TemperatureCloud(field);
  view.seek(4);
  const mesh = view.scene.children[0] as THREE.Mesh<THREE.BoxGeometry,THREE.ShaderMaterial>;
  const cells = mesh.material.uniforms.voxels?.value as THREE.Data3DTexture;
  expect(mesh.material.defines.WALL_COUNT).toBe(4);
  expect(mesh.material.uniforms.outline?.value).toContainEqual(new THREE.Vector2(.5,1));
  expect(mesh.material.uniforms.reference?.value).toBeCloseTo(2/9);
  expect(cells.image.data?.[3]).toBe(0);
  expect(cells.image.data?.[7]).toBe(255);
  view.seek(12);
  expect(cells.image.data?.[7]).toBe(255);
  view.dispose();
});

it("outlines a flowing band at the actual diagonal jambs in room coordinates", () => {
  const opening = {patch:"xMax" as const,openingId:"sash",flowM3s:.01,
    wallM:[[3,1],[2,2]] as const,fromM:[0,0.25] as const,toM:[Math.SQRT2,0.75] as const};
  const view = new TemperatureCloud({...series,frames:series.frames.map(f=>({...f,terminals:[opening]}))});
  view.seek(8);
  const lines = view.scene.children[1] as THREE.LineSegments;
  const pos = lines.geometry.getAttribute("position");
  expect(lines.geometry.drawRange.count).toBe(8);
  expect([0,1,3,5].map(i=>[pos.getX(i),pos.getY(i),pos.getZ(i)])).toEqual([
    [3,1,.25],[2,2,.25],[2,2,.75],[3,1,.75],
  ]);
  view.dispose();
});
