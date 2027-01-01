// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import {domainFaces} from "./domain-faces.mjs";

test("match a translated L, its reentrant walls and its real floor area by geometry",()=>{
  const footprintM = [[0,0],[4,0],[4,2],[2,2],[2,4],[0,4]];
  const surface = points=>({vertices:points.map(([x,y,z])=>({
    vertex_x_coordinate:10+x,vertex_y_coordinate:y-2,vertex_z_coordinate:z+5,
  }))});
  const walls = footprintM.map((a,i)=>{
    const b = footprintM[(i+1)%footprintM.length];
    return surface([[...a,0],[...b,0],[...b,3],[...a,3]]);
  });
  const floor = surface(footprintM.map(p=>[...p,0]).reverse());
  const roof = surface(footprintM.map(p=>[...p,3]));
  const map = ()=>domainFaces({"BuildingSurface:Detailed":{...walls,floor,roof}},{footprintM},[4,4,3]);
  const {faces,locate}=map();
  assert.equal(faces[locate([3,2,1],3)].id,"2");
  assert.equal(faces[locate([2,3,1],1)].areaM2,6);
  assert.equal(faces[locate([1,1,0],4)].areaM2,12);
  roof.vertices.reverse();
  assert.throws(map,/outward/);
  roof.vertices.reverse();
  walls[1].vertices[0].vertex_x_coordinate-=0.1;
  assert.throws(map,/outward/);
});
