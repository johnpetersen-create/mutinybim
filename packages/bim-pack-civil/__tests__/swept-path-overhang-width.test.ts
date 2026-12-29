/** @jest-environment node */
// Millimetres. A steering-free 300 mm drive over a real Civil grading TIN.
import assert from "node:assert/strict";
import {asElementId,DEFAULT_SETTINGS,type ModelState} from "@permitzip/bim-kernel";
import {PackSet,runPackCalc,withPackSet} from "@permitzip/bim-pack";
import {qty} from "@permitzip/bim-units";
import {CIVIL_PACK,DESIGN_VEHICLES,solveVehicleSweptPath,evaluateSweptPathTerrain,
        gradingSurfaceRecord,gradingSurfaceQuery,type TinFace} from "../src";

const set=PackSet.create([CIVIL_PACK]),mm=(n:number)=>qty("length",n,"mm");
const vehicle={...DESIGN_VEHICLES.su_30,frontOverhangFt:1200/304.8,rearOverhangFt:1200/304.8,
 trackWidthFt:2000/304.8};
const route=[{x:0,y:0},{x:300,y:0}];
const limits={surfaceId:"pad",groundClearanceMm:100,approachAngleDeg:10,departureAngleDeg:10};

// A flat rectangle with one 180 mm high tent, confined to a 240 x 240 mm square.
function pad(cx:number,cy:number,h:number,transform=(x:number,y:number)=>({x,y})){
 const xs=[-12000,cx-120,cx,cx+120,4000],ys=[-3000,cy-120,cy,cy+120,3000];
 const points=xs.flatMap((x,i)=>ys.map((y,j)=>{const at=transform(x,y);return {id:i+"-"+j,easting:mm(at.x),northing:mm(at.y),
  elevation:mm(i===2&&j===2?h:0)};}));
 const faces:TinFace[]=[];
 for(let i=0;i<4;i++)for(let j=0;j<4;j++){
  const a=5*i+j;
  faces.push({a,b:a+5,c:a+6},{a,b:a+6,c:a+1});
 }
 return gradingSurfaceRecord(asElementId("pad"),{
  id:"pad",name:"pad",role:"proposed",linearUnit:"mm",sourceLinearUnit:"mm",points,faces
 });
}

test.each([300,150])("full-width overhang detects an off-axis peak at %i mm pose spacing", stepMm=>{
 const plan=solveVehicleSweptPath(route,vehicle,{stepMm});
 function read(cx:number,cy:number,h=180){
  const surface=pad(cx,cy,h);
  const measured=gradingSurfaceQuery(surface)!.sampledSupportAt(cx,cy);
  assert(measured.status==="supported");assert.equal(measured.elevationMm,h);
  const r=withPackSet(set,()=>evaluateSweptPathTerrain(plan,{pad:surface},limits));
  assert(r.stations.every(s=>s.evaluated&&s.tractor?.gradePct===0&&s.tractor.crossSlopePct===0));
  if(stepMm===300){
   const model:ModelState={modelId:"test",revision:0 as ModelState["revision"],settings:DEFAULT_SETTINGS,
    connections:[],elements:{pad:surface}};
   const calc=runPackCalc(set,{calc:"civil.swept_path",model,inputs:{vehicle,terrain:limits,
    centerlineFt:route.map(p=>({xFt:p.x/304.8,yFt:0}))}});
   if(!calc.ok)throw Error(calc.reason);
   const detail=calc.run.detail as {pass:boolean;terrain:{status:string}};
   assert.equal(detail.terrain.status,r.status);assert.equal(detail.pass,r.pass);
  }
  return r;
 }
 const flat=read(600,500,0),centre=read(600,0),side=read(600,500),belly=read(-600,500);
 const rearX=-vehicle.wheelbaseFt*304.8-600;
 const rearCentre=read(rearX,0),rearSide=read(rearX,500);
 assert.equal(flat.status,"PASS");
 assert.equal(centre.conflicts[0]?.kind,"front_overhang_strike");
 assert.equal(rearCentre.conflicts[0]?.kind,"rear_overhang_strike");
 assert.equal(belly.conflicts[0]?.kind,"high_centred");
 const marginMm=600*Math.tan(10*Math.PI/180)-180;
 assert(Math.abs(centre.conflicts[0]!.marginMm!-marginMm)<1e-6);
 assert(Math.abs(rearCentre.conflicts[0]!.marginMm!-marginMm)<1e-6);
 assert(marginMm<0);
 console.log(JSON.stringify({stepMm,stations:plan.poses.map(p=>p.stationMm),flat:flat.status,
  centre:centre.conflicts[0]?.kind,underbody:belly.conflicts[0]?.kind,side:side.status,
  rearCentre:rearCentre.conflicts[0]?.kind,rearSide:rearSide.status,
  sideReportedAtStartMm:side.stations[0]?.tractor?.approachMarginMm,
  rearSideReportedAtStartMm:rearSide.stations[0]?.tractor?.departureMarginMm,sideWitnessAtStartMm:marginMm}));
 assert.equal(side.status,"CONFLICT");
 const fc=side.conflicts.find(c=>c.kind==="front_overhang_strike")!;
 assert(Math.abs(fc.marginMm!-marginMm)<1e-6);
 assert.deepEqual(fc.witnessAt,{x:600,y:500});
 assert.equal(rearSide.status,"CONFLICT");
 const rc=rearSide.conflicts.find(c=>c.kind==="rear_overhang_strike")!;
 assert(Math.abs(rc.marginMm!-marginMm)<1e-6);
 assert(Math.abs(rc.witnessAt!.x-rearX)<1e-6 && Math.abs(rc.witnessAt!.y-500)<1e-6);
 const reflected=read(600,-500);
 assert.equal(reflected.status,"CONFLICT");
 const reflectedStrike=reflected.conflicts.find(c=>c.kind==="front_overhang_strike")!;
 assert(Math.abs(reflectedStrike.marginMm!-marginMm)<1e-6);
 assert.deepEqual(reflectedStrike.witnessAt,{x:600,y:-500});
});

function twistedPad(crestMm = 0) {
  const wheelbase=vehicle.wheelbaseFt*304.8;
  const xs=[-12000,-wheelbase-4000,-wheelbase-2000,-wheelbase,0,1200,4000], ys=[-3000,-1219.2,-1000,0,1000,1219.2,3000];
  const z=(x:number,y:number)=>x===-wheelbase-2000 ? crestMm : x<=0 ? (Math.max(0,1+x/wheelbase))*y/10 : y/10+Math.min(0,y/10)*x/wheelbase;
  const points=xs.flatMap((x,i)=>ys.map((y,j)=>({id:i+"-"+j,easting:mm(x),northing:mm(y),elevation:mm(z(x,y))})));
  const faces:TinFace[]=[];
  for(let i=0;i<xs.length-1;i++)for(let j=0;j<ys.length-1;j++){
    const a=ys.length*i+j;
    faces.push({a,b:a+ys.length,c:a+ys.length+1},{a,b:a+ys.length+1,c:a+1});
  }
  return gradingSurfaceRecord(asElementId("pad"),{id:"pad",name:"pad",role:"proposed",linearUnit:"mm",sourceLinearUnit:"mm",points,faces});
}

test("different axle cross slopes cannot turn a negative conservative bound into a strike or a clear", () => {
  const ground = twistedPad();
  const plan=solveVehicleSweptPath(route,vehicle,{stepMm:300});
  const pose=plan.poses[0]!;
  const single={...plan,poses:[pose]};
  const read=withPackSet(set,()=>evaluateSweptPathTerrain(single,{pad:ground},{surfaceId:"pad",approachAngleDeg:0}));
  expect(read.status).toBe("NOT_EVALUATED");
  expect(read.conflicts).toMatchObject([{kind:"overhang_clearance_unproven",stationMm:0,marginMm:null}]);
});


test.each([0, 500])("an unproven tractor approach preserves hitch support above a %i mm trailer crest", crestMm => {
  // The kingpin sits over the flat rear axle. Its 4 m span has a crest exactly halfway to the trailer axle.
  const trailer = { widthFt: 8, wheelbaseFt: 4000 / 304.8, frontOverhangFt: 0, rearOverhangFt: 1, kingpinOffsetFt: 0 };
  const plan = solveVehicleSweptPath(route, { ...vehicle, trailer });
  const read = withPackSet(set, () => evaluateSweptPathTerrain(
    { ...plan, poses: [plan.poses[0]!] }, { pad: twistedPad(crestMm) },
    { surfaceId: "pad", approachAngleDeg: 0, groundClearanceMm: 300 },
  ));
  expect(read.status).toBe(crestMm ? "CONFLICT" : "NOT_EVALUATED");
  expect(read.stations[0]).toMatchObject({ evaluated: false, tractor: { approachMarginMm: null } });
  expect(read.stations[0]?.trailer?.breakOverMarginMm).toBeCloseTo(300 - crestMm);
  expect(read.peakWheelMismatch?.gapMm).toBeCloseTo(200);
  expect(read.conflicts).toContainEqual(expect.objectContaining({
    body: "tractor", kind: "overhang_clearance_unproven", stationMm: 0, marginMm: null,
  }));
  if (crestMm) expect(read.conflicts).toContainEqual(expect.objectContaining({
    body: "trailer", kind: "high_centred", stationMm: 0, marginMm: expect.closeTo(-200, 5),
  }));
});

test("rotated and translated grading TIN retains the actual off-axis witness", () => {
 const theta=.73, c=Math.cos(theta), s=Math.sin(theta);
 const transformed=(x:number,y:number)=>({x:1000000+c*x-s*y,y:2000000+s*x+c*y});
 const transformedRoute=route.map(p=>transformed(p.x,p.y));
 const plan=solveVehicleSweptPath(transformedRoute,vehicle,{stepMm:300});
 const ground=pad(600,500,180,transformed);
 const r=withPackSet(set,()=>evaluateSweptPathTerrain(plan,{pad:ground},limits));
 expect(r.status).toBe("CONFLICT");
 const hit=r.conflicts.find(c=>c.kind==="front_overhang_strike")!;
 expect(hit.marginMm).toBeCloseTo(600*Math.tan(10*Math.PI/180)-180,6);
 const want=transformed(600,500);
 expect(hit.witnessAt?.x).toBeCloseTo(want.x,6);
 expect(hit.witnessAt?.y).toBeCloseTo(want.y,6);
});
