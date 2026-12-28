/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asElementId, canonicalJson, DEFAULT_SETTINGS, readModelSnapshot, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { qty } from "@permitzip/bim-units";
import { CIVIL_PACK, evaluateSweptPathTerrain, gradingSurfaceQuery, gradingSurfaceRecord, solveVehicleSweptPath, type DesignVehicleSpec, type TinFace } from "../src";
import { sampleTinSupport, SAMPLED_TIN_BUCKET_LIMIT, SAMPLED_TIN_EXACT_LIMIT, type SampleTinFace } from "../src/sampled-tin-support";

const set = PackSet.create([CIVIL_PACK]), surfaceId = asElementId("drive");
const vehicle: DesignVehicleSpec = { id: "carrier", name: "Synthetic carrier", widthFt: 2500/304.8, trackWidthFt: 2200/304.8,
  wheelbaseFt: 4000/304.8, frontOverhangFt: 800/304.8, rearOverhangFt: 900/304.8, maxSteerAngleDeg: 32 };
const plan = solveVehicleSweptPath([{x:0,y:0},{x:1200,y:0}],vehicle);
function terraces(highFirst: boolean, seam: number, upper: number, gap = 0) {
  const strips: readonly (readonly [number,number,number])[] = [[-4000,seam-gap,0],[seam,4000,upper]];
  const points = strips.flatMap(([lo,hi,z],i) =>
    ([-6500,6500] as const).flatMap((x,j) => [lo,hi].map((y,k) => ({
      id: `${i}/${j}/${k}`, easting:qty("length",x,"mm"),northing:qty("length",y,"mm"),elevation:qty("length",z,"mm"),
    }))));
  const faces: TinFace[] = [{a:0,b:2,c:3},{a:0,b:3,c:1},{a:4,b:6,c:7},{a:4,b:7,c:5}];
  if (highFirst) faces.reverse();
  return gradingSurfaceRecord(surfaceId,{id:surfaceId,name:"Seam test",role:"proposed",linearUnit:"mm",sourceLinearUnit:"mm",points,faces});
}
const check = (drive: ReturnType<typeof terraces>) => withPackSet(set,() => evaluateSweptPathTerrain(plan,{drive},{surfaceId,maxCrossSlopePct:2}));
it("uses the only exactly eligible terrace at both axles and both sides, in either face order", () => {
  for(const highFirst of [false,true]){
    const record=terraces(highFirst,1099.9995,100), q=gradingSurfaceQuery(record);
    if(!q) throw Error("valid terrain expected");
    for(const pose of plan.poses) for(const axle of [pose.rearAxle.x,pose.rearAxle.x+vehicle.wheelbaseFt*304.8]){
      const left=q.sampledSupportAt(axle,1100), right=q.sampledSupportAt(axle,-1100);
      expect(left).toMatchObject({status:"supported", elevationMm:100});
      expect(right).toMatchObject({status:"supported", elevationMm:0});
      expect(left.faces.every(f=>f.vertexIds.every(id=>id.startsWith("1/")))).toBe(true);
      expect(right.faces.every(f=>f.vertexIds.every(id=>id.startsWith("0/")))).toBe(true);
    }
    const answer=check(record);
    expect(answer.status).toBe("CONFLICT");
    expect(answer.conflicts).toHaveLength(5);
    for(const station of answer.stations) expect(station.tractor?.crossSlopePct).toBeCloseTo(100/2200*100,9);
    // Legacy surface elevations are deliberately not redefined by this scoped station fix.
    expect(q.elevationAt(0,1100)).toBeCloseTo(highFirst?100:0);
  }
});
it("separated probes, equal boundaries, conflicting boundaries and true gaps keep distinct outcomes",()=>{
  for(const highFirst of [false,true]){
    expect(check(terraces(highFirst,1100.01,100)).status).toBe("PASS");
    const equal=terraces(highFirst,1100,0);
    expect(gradingSurfaceQuery(equal)?.sampledSupportAt(0,1100)).toMatchObject({status:"supported",elevationMm:0});
    expect(check(equal).status).toBe("PASS");
    const step=terraces(highFirst,1100,100);
    expect(gradingSurfaceQuery(step)?.sampledSupportAt(0,1100)).toMatchObject({status:"ambiguous_surface"});
    expect(check(step).status).toBe("NOT_EVALUATED");
    expect(check(step).conflicts.every(c=>c.kind==="ambiguous_surface")).toBe(true);
    const gap=terraces(highFirst,1100.00025,100,0.0005);
    expect(gradingSurfaceQuery(gap)?.sampledSupportAt(0,1100)).toMatchObject({status:"off_surface"});
    expect(check(gap).status).toBe("NOT_EVALUATED");
  }
});
it("same-id regrade and serialized snapshot cannot reuse the previous support",()=>{
  const first=terraces(false,1099.9995,100);
  const start:ModelState={modelId:"sampled-seam",revision:0 as ModelState["revision"],elements:{drive:first},connections:[],settings:DEFAULT_SETTINGS};
  expect(check(first).status).toBe("CONFLICT");
  const regrade={...terraces(false,1099.9995,0),version:1};
  const next={...start,revision:1 as ModelState["revision"],elements:{drive:regrade}};
  const reopened=withPackSet(set,()=>readModelSnapshot(canonicalJson(next),"sampled-seam"));
  expect(reopened.revision).toBe(1);
  const record=reopened.elements.drive;
  if(record?.kind!=="civil.grading_surface") throw Error("missing reopened surface");
  expect(check(record).status).toBe("PASS");
  expect(gradingSurfaceQuery(record)?.sampledSupportAt(0,1100)).toMatchObject({status:"supported",elevationMm:0});
});
it("actual decoded binary64 incidence handles unequal slopes sharing a height and refuses sub-mm conflicting heights",()=>{
  const a:SampleTinFace={sourceFaceIndex:0,vertexIds:["a","b","c"],ax:0,ay:0,az:0,bx:10,by:0,bz:1,cx:0,cy:10,cz:2};
  const b:SampleTinFace={sourceFaceIndex:1,vertexIds:["b","d","c"],ax:10,ay:0,az:1,bx:10,by:10,bz:9,cx:0,cy:10,cz:2};
  expect(sampleTinSupport([a,b],5,5)).toMatchObject({status:"supported",elevationMm:1.5});
  expect(sampleTinSupport([b,a],5,5)).toMatchObject({status:"supported",elevationMm:1.5});
  expect(sampleTinSupport([a,{...b,az:1.000000000001}],5,5)).toMatchObject({status:"ambiguous_surface"});
});

it("a pathological bucket or high-valence sample cannot produce a clear from incomplete incidence",()=>{
  const one:SampleTinFace={sourceFaceIndex:0,vertexIds:["a","b","c"],ax:0,ay:0,az:0,bx:10,by:0,bz:0,cx:0,cy:10,cz:0};
  for(const count of [SAMPLED_TIN_EXACT_LIMIT+1,SAMPLED_TIN_BUCKET_LIMIT+1]) {
    const faces=Array.from({length:count},(_,i)=>({...one,sourceFaceIndex:i}));
    expect(sampleTinSupport(faces,0,0)).toEqual({status:"unsupported_surface",reason:"candidate_budget",faces:[]});
  }
});

it("a high-valence native wheel sample reports its budget separately from missing ground",()=>{
  const count=SAMPLED_TIN_EXACT_LIMIT+1;
  const point=(id:string,x:number,y:number)=>({id,easting:qty("length",x,"mm"),northing:qty("length",y,"mm"),elevation:qty("length",0,"mm")});
  const points=[point("center",0,1100),...Array.from({length:count},(_,i)=>{
    const angle=2*Math.PI*i/count;
    return point(String(i),10000*Math.cos(angle),1100+10000*Math.sin(angle));
  })];
  const faces:TinFace[]=Array.from({length:count},(_,i)=>({a:0,b:i+1,c:(i+1)%count+1}));
  const record=gradingSurfaceRecord(surfaceId,{id:surfaceId,name:"Synthetic high-valence ground",role:"proposed",linearUnit:"mm",sourceLinearUnit:"mm",points,faces});
  expect(gradingSurfaceQuery(record)?.sampledSupportAt(0,1100)).toEqual({status:"unsupported_surface",reason:"candidate_budget",faces:[]});
  const answer=check(record);
  expect(answer.status).toBe("NOT_EVALUATED");
  expect(answer.pass).toBe(false);
  expect(answer.conflicts).toEqual(expect.arrayContaining([expect.objectContaining({kind:"sampled_support_budget",marginMm:null})]));
});

it("samples a small face beyond the drawing bounds without extending legacy elevations", () => {
  const flat = terraces(false, 1100, 0);
  const query = gradingSurfaceQuery({
    ...flat,
    points: [...flat.points,
      { id: "left", easting: -0.5, northing: 4000, elevation: 0 },
      { id: "right", easting: 0.5, northing: 4000, elevation: 0 },
      { id: "tip", easting: 0, northing: 4000.75, elevation: 20 },
    ],
    faces: [...flat.faces, { a: 8, b: 9, c: 10 }],
  });
  // Halfway from the base to the tip, only the 0.375 mm² face supports the point.
  expect(query?.sampledSupportAt(0, 4000.375)).toMatchObject({ status: "supported", elevationMm: 10 });
  expect(query?.sampledSupportAt(0.5, 4000.375).status).toBe("off_surface");
  expect(query?.sampledSupportAt(0, 4001).status).toBe("off_surface");
  expect(query?.elevationAt(0, 4000.375)).toBeNull();
});

it("includes a sub-mm² incident face even when the drawing and legacy height omit it", () => {
  const flat = terraces(false, 1100, 0);
  // A 0.25 mm² triangle touches the first front wheel. Its area is below
  // the rendering threshold, but the decoded face is not collinear.
  const withPatch = (height: number, dy = 0.5) => ({
    ...flat,
    points: [...flat.points,
      { id: "tip", easting: 0, northing: 1100, elevation: height },
      { id: "l", easting: -0.5, northing: 1100 + dy, elevation: height },
      { id: "r", easting: 0.5, northing: 1100 + dy, elevation: height },
    ],
    faces: [...flat.faces, { a: 8, b: 9, c: 10 }],
  });
  const conflicting = withPatch(100);
  const q = gradingSurfaceQuery(conflicting);
  expect(q?.elevationAt(0, 1100)).toBe(0);
  expect(q?.sampledSupportAt(0, 1100).status).toBe("ambiguous_surface");
  const answer = check(conflicting);
  expect(answer.status).toBe("NOT_EVALUATED");
  expect(answer.conflicts).toContainEqual(expect.objectContaining({ stationMm: 0, kind: "ambiguous_surface", marginMm: null }));
  expect(check(withPatch(0)).status).toBe("PASS");
  expect(check(withPatch(100, 0)).status).toBe("PASS");
});
