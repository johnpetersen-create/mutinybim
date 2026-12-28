// SPDX-License-Identifier: Apache-2.0
import {canonicalJson,sha256HexOf,sha384Digest} from "@permitzip/bim-kernel";
import {proveArticulatedYard as solve,readArticulatedYardWitness as read,type ArticulatedYardInput,type ArticulatedYardReceipt} from "../src";

const f: ArticulatedYardInput = {
  frontMm:600, rearMm:900, front:[140,950,-150,150], rear:[-1160,-160,-155,155],
  limitMrad:600, maxDiameterMm:6000, budget:256,
  legs:[
    {ms:1500,mrad:[0,600,600],mmPerSec:[350,900,750]},
    {ms:2000,mrad:[600,600,600],mmPerSec:[750,800,650]},
    {ms:1500,mrad:[600,50,-350],mmPerSec:[650,450,0]},
    {ms:1000,mrad:[-350,-200,0],mmPerSec:[0,-600,-450]},
  ],
  posts:[{id:"bollard",rect:[-820,-780,580,620]}],
};


function post(x:number,y:number):ArticulatedYardInput{
  return {...f,posts:[{id:"bollard",rect:[x-20,x+20,y-20,y+20]}]};
}
function trial(data:ArticulatedYardInput){
  const result=JSON.parse(JSON.stringify(solve(data))) as ArticulatedYardReceipt;
  expect(read(result)).toBe(true);
  expect(read(result,data)).toBe(true);
  return result;
}
const free=trial(f),clip=trial(post(-680,-200)),kiss=trial(post(-825,175));
const tight=trial({...f,maxDiameterMm:5322});
const arch=(q:number):ArticulatedYardInput=>({...f,legs:[{ms:1000,mrad:[0,q,0],mmPerSec:[120,-500,0]}]});
const high=trial(arch(1202));
const partial=trial({...f,budget:65});
test("four changing-speed legs and signed reversal carry both axles through every knot",()=>{
  expect(free.obstacles).toMatchObject({clearMs:[0,6000],verdict:"Clear",hit:null});
  expect(free.travel.knots).toHaveLength(4);
  expect(free.travel.turning).toMatchObject({status:"met",minimumMm:[5322,5323],rearInwardMm:[92,93]});
  expect(free.travel.knots[3]!.rearMm[1]![0]).toBeGreaterThan(400);
});
test("both ends clear; a rear corner sweeps the bollard before the front reaches it",()=>{
  expect(clip.obstacles).toMatchObject({verdict:"Blocked",hit:{ms:234.375,body:"rear",pointMm:[-680,-200]},clearMs:[0,140.625]});
  expect(trial(post(500,200)).obstacles.hit?.body).toBe("front");
});
test("a grazing post proves neither strict penetration nor separation",()=>{
  expect(kiss.obstacles).toMatchObject({verdict:"Not proven",stop:"unresolved-overlap",clearMs:null});
});
test("circle matters independently of route clearance, both signs include unequal side widths",()=>{
  expect(tight.travel.turning.status).toBe("short");
  expect(tight.obstacles.verdict).toBe("Clear");
  const c=trial({...f,maxDiameterMm:5323,front:[140,950,-550,150]}).travel.turning;
  expect(c.leftMm[0]).toBeGreaterThan(c.rightMm[1]);expect(c.status).toBe("met");
});
test("interior hinge peak, not Bernstein control hull; exact equality admitted",()=>{
  expect(high.travel.hinge.status).toBe("short");
  expect(high.obstacles.stop).toBe("hinge-stop");
  expect(trial(arch(1200)).travel.hinge.status).toBe("met");
  expect(trial(arch(-1202)).travel.hinge.status).toBe("short");
});
test("discontinuous angle is not stop-to-steer",()=>{
  expect(trial({...f,legs:[f.legs[0]!,f.legs[3]!]}).obstacles).toMatchObject({stop:"hinge-jump",clearMs:null});
});
test("limited integration cannot earn a full clear",()=>{
  expect(partial.obstacles).toMatchObject({stop:"budget",clearMs:[0,1531.25],verdict:"Not proven"});
  expect(trial({...f,budget:0}).obstacles.clearMs).toBeNull();
});
test("steady steering benchmark: independent rigid circular orbit and wall-to-wall corner norm",()=>{
  for(const dir of [-1,1]){
    const t=trial({...f,posts:[],legs:[{ms:3000,mrad:[600*dir,600*dir,600*dir],mmPerSec:[800,800,800]}]});
    const rf=(900+600*Math.cos(.6))/Math.sin(.6),rr=(600+900*Math.cos(.6))/Math.sin(.6);
    const yaw=dir*2400/rf,psi=yaw-dir*.6;
    const pick=(r:readonly number[],v:number)=>{expect(r[0]).toBeLessThanOrEqual(v);expect(r[1]).toBeGreaterThanOrEqual(v);};
    const pose=t.travel.knots[0]!;
    pick(pose.frontMm[0]!,dir*rf*Math.sin(yaw));pick(pose.frontMm[1]!,dir*rf*(1-Math.cos(yaw)));
    pick(pose.rearMm[0]!,dir*rr*Math.sin(psi));pick(pose.rearMm[1]!,dir*(rf-rr*Math.cos(psi)));
    pick(t.travel.turning.minimumMm,2*Math.max(Math.hypot(460,rf+150),Math.hypot(740,rr+155)));
    pick(t.travel.turning.rearInwardMm,rf-rr);
  }
});
test("stationary front, equal spans: θ = tan(γ/2) and rear-inward offset exactly zero",()=>{
  const t=trial({...f,posts:[],rearMm:600,legs:[{ms:1200,mrad:[0,110,600],mmPerSec:[0,0,0]}]});
  const z=t.travel.knots[0]!.yawMrad;
  expect(z[0]).toBeLessThanOrEqual(1000*Math.tan(.3));expect(z[1]).toBeGreaterThanOrEqual(1000*Math.tan(.3));
  expect(t.travel.turning.rearInwardMm).toEqual([0,0]);
});
test("refuse malformed, outside domain, oversized and duplicate inputs",()=>{
  expect(()=>solve({...f,limitMrad:1201})).toThrow();
  expect(()=>solve({...f,legs:Array(17).fill(f.legs[0])})).toThrow();
  expect(()=>solve({...f,posts:[...f.posts,...f.posts]})).toThrow();
  for(const v of [null,{},false,[],{...free,other:true}])expect(read(v)).toBe(false);
});

// Recompute all four seals independently. Digest mismatches cannot explain these failures.
const sha=(x:unknown)=>sha384Digest(new TextEncoder().encode(canonicalJson(x)));
function reseal(w:ArticulatedYardReceipt){
  const {schema,kind,assumptions,travel,obstacles}=w;
  const {knots:_knots,turning,...rest}=travel,{hit,...ob}=obstacles;
  const head={schema,kind,assumptions,travelDigest:sha({...rest,turning:turning.status}),
    obstacleDigest:sha({...ob,hit:hit?[hit.body,hit.post]:null})};
  return {...head,travel,obstacles,digest:sha(head),storedDigest:sha({...head,travel,obstacles})};
}
type Edit=[string,ArticulatedYardReceipt,(w:ArticulatedYardReceipt)=>void];
const edits:Edit[]=[
  ["yaw carried through reversal",free,w=>{w.travel.knots[3]!.yawMrad=[0,1];}],
  ["rear on front trace",free,w=>{w.travel.knots[2]!.rearMm=w.travel.knots[2]!.frontMm;}],
  ["wrong span",free,w=>{Object.assign(w.travel.input,{rearMm:640});}],
  ["omit reverse",free,w=>{Object.assign(w.travel.input.legs[3]!,{mmPerSec:[0,600,450]});}],
  ["change steering",free,w=>{Object.assign(w.travel.input.legs[0]!,{mrad:[0,0,600]});}],
  ["jump hidden",free,w=>{Object.assign(w.travel.input.legs[1]!,{mrad:[0,600,600]});}],
  ["duration",free,w=>{Object.assign(w.travel.input.legs[2]!,{ms:1600});}],
  ["hinge stop ignored",high,w=>{w.travel.hinge.status="met";}],
  ["peak at endpoint",high,w=>{w.travel.hinge.peak!.uNum=0;}],
  ["wider body",free,w=>{Object.assign(w.travel.input,{rear:[-1160,-160,-900,155]});}],
  ["false circle pass",tight,w=>{w.travel.turning.status="met";}],
  ["omit corners",free,w=>{w.travel.turning.minimumMm=[4900,4901];}],
  ["offtrack sign",free,w=>{w.travel.turning.rearInwardMm=[-93,-92];}],
  ["assume a looser requirement",free,w=>{Object.assign(w.travel.input,{maxDiameterMm:5000});}],
  ["rear becomes front",clip,w=>{Object.assign(w.obstacles.hit!,{body:"front"});}],
  ["wrong time",clip,w=>{Object.assign(w.obstacles.hit!,{ms:0});}],
  ["wrong post",clip,w=>{Object.assign(w.obstacles.hit!,{post:"post-2"});}],
  ["outside point",clip,w=>{Object.assign(w.obstacles.hit!,{pointMm:[10,20]});}],
  ["hidden post",free,w=>{w.obstacles.items=clip.obstacles.items;}],
  ["gap promoted",kiss,w=>{w.obstacles=free.obstacles;w.obstacles={...w.obstacles,items:kiss.obstacles.items};}],
  ["prefix too long",clip,w=>{w.obstacles.clearMs=[0,200];}],
  ["budget skipped",partial,w=>{w.obstacles=free.obstacles;}],
];
test.each(edits)("reject re-sealed: %s",(_,receipt,edit)=>{
  const w=structuredClone(receipt);expect(reseal(w)).toEqual(w);
  edit(w);expect(read(reseal(w))).toBe(false);
});

// The public boundary rejects sparse, non-finite or non-wire data without invoking accessors.
test("only dense plain exact declared commands may produce a receipt",()=>{
  const sparse=Array<number>(3);sparse[0]=0;sparse[2]=600;
  const missingPosts=Array(1);
  let getterCalls=0;
  const impure={...f,get posts(){getterCalls++;return f.posts;}};
  for(const bad of [{...f,legs:[{...f.legs[0],mrad:sparse}]},{...f,posts:missingPosts},
      {...f,legs:[{...f.legs[0],ms:NaN}]},{...f,extra:0},{...f,posts:[{...f.posts[0],id:7}]},
      {...f,legs:[{...f.legs[0],ignored:"clear"}]},impure]){
    expect(()=>solve(bad as ArticulatedYardInput)).toThrow(RangeError);
  }
  expect(getterCalls).toBe(0);
});
test("wire reader refuses foreign scenes and does not invoke hidden getters",()=>{
  expect(read(free,post(-680,-200))).toBe(false);
  expect(read(free,{...f,budget:f.budget-1})).toBe(false);
  expect(read(free,f)).toBe(true);
  let called=0;
  const impure={...free,get travel(){called++;return free.travel;}};
  expect(read(impure)).toBe(false);
  expect(read(free,{...f,get legs(){called++;return f.legs;}})).toBe(false);
  expect(called).toBe(0);
  expect(read({...free,assumptions:Array(free.assumptions.length)})).toBe(false);
});
test("returned data is detached; tampering with a receipt cannot rewrite future assumptions",()=>{
  const a=solve(f);a.assumptions[0]="tamper";
  expect(read(a)).toBe(false);expect(read(solve(f),f)).toBe(true);
});

/** Independent floating reference: RK4 on the front axle and an exact
 * rectangle SAT at each sampled time. This is an adversarial regression,
 * not the continuous clearance proof; sampling cannot certify Clear. */
type P=readonly [number,number,number];
type Pair=readonly [number,number];
function evalControls(c:readonly number[],u:number){return (c[0] as number)*(1-u)**2+2*(c[1] as number)*u*(1-u)+(c[2] as number)*u*u;}
function numeric(fixture:ArticulatedYardInput,observe:(p:P,g:number,ms:number)=>void){
  let p:P=[0,0,0],elapsed=0;
  const knots:P[]=[];
  const plus=(q:P,r:P,s:number):P=>[q[0]+s*r[0],q[1]+s*r[1],q[2]+s*r[2]];
  for(const l of fixture.legs){
    const g=(u:number)=>evalControls(l.mrad,u)/1000;
    const derivative=(u:number,q:P):P=>{
      const speed=evalControls(l.mmPerSec,u)*l.ms/1000;
      const gamma=g(u),gammaPrime=2*((l.mrad[1]-l.mrad[0])*(1-u)+(l.mrad[2]-l.mrad[1])*u)/1000;
      return [speed*Math.cos(q[2]),speed*Math.sin(q[2]),(speed*Math.sin(gamma)+fixture.rearMm*gammaPrime)/(fixture.rearMm+fixture.frontMm*Math.cos(gamma))];
    };
    const steps=1024,dt=1/steps;
    for(let i=0;i<steps;i++){
      const u=i/steps;observe(p,g(u),elapsed+l.ms*u);
      const a=derivative(u,p),b=derivative(u+dt/2,plus(p,a,dt/2)),c=derivative(u+dt/2,plus(p,b,dt/2)),d=derivative(u+dt,plus(p,c,dt));
      p=[p[0]+dt/6*(a[0]+2*b[0]+2*c[0]+d[0]),p[1]+dt/6*(a[1]+2*b[1]+2*c[1]+d[1]),p[2]+dt/6*(a[2]+2*b[2]+2*c[2]+d[2])];
    }
    elapsed+=l.ms;
    observe(p,g(1),elapsed);
    knots.push(p);
  }
  return knots;
}
function intersects(fixture:ArticulatedYardInput,p:P,g:number,body:"front"|"rear"){
  const yaw=body==="front"?p[2]:p[2]-g,c=Math.cos(yaw),s=Math.sin(yaw);
  const h:Pair=[p[0]-fixture.frontMm*Math.cos(p[2]),p[1]-fixture.frontMm*Math.sin(p[2])];
  const r=fixture[body],verts:Pair[]=[];
  for(const x of [r[0],r[1]])for(const y of [r[2],r[3]])verts.push([h[0]+c*x-s*y,h[1]+s*x+c*y]);
  const projection=(pts:Pair[],axis:Pair)=>{const values=pts.map(v=>axis[0]*v[0]+axis[1]*v[1]);return [Math.min(...values),Math.max(...values)] as const;};
  return fixture.posts.some(({rect:o})=>{
    const obstacle:Pair[]=[[o[0],o[2]],[o[0],o[3]],[o[1],o[2]],[o[1],o[3]]];
    return ([[1,0],[0,1],[c,s],[-s,c]] as Pair[]).every(axis=>{
      const a=projection(verts,axis),b=projection(obstacle,axis);
      return Math.min(a[1],b[1])-Math.max(a[0],b[0])>1e-7;
    });
  });
}
test("independent fine RK4 and SAT distinguish end-clear from interior rear strike",()=>{
  const fixture=post(-680,-200),result=trial(fixture),hit=result.obstacles.hit;
  expect(hit).not.toBeNull();
  const duration=fixture.legs.reduce((s,l)=>s+l.ms,0);let checked=0,starts=false,ends=false,interior=false,atWitness=false;
  numeric(fixture,(p,g,ms)=>{
    const rear=intersects(fixture,p,g,"rear"),front=intersects(fixture,p,g,"front");checked++;
    if(ms===0)starts=rear||front;if(ms===duration)ends=rear||front;
    if(ms>0&&ms<duration&&rear)interior=true;
    if(hit&&ms===hit.ms)atWitness=rear;
    if(ms<=(result.obstacles.clearMs?.[1]??0))expect(rear||front).toBe(false);
  });
  expect([starts,ends,interior,atWitness]).toEqual([false,false,true,true]);
  expect(checked).toBe(4100);
});
test("independent RK4 knot enclosure across signed commands and unequal spans",()=>{
  let seed=0x1432026;const random=(m:number)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%m;};
  for(let i=0;i<24;i++){
    const a=300+random(400),b=500+random(400);const first=random(601)-300,mid=random(601)-300,end=random(601)-300;
    const fixture:ArticulatedYardInput={...f,frontMm:a,rearMm:b,posts:[],legs:[
      {ms:500+random(500),mrad:[first,mid,end],mmPerSec:[-250,120,600]},
      {ms:500+random(500),mrad:[end,random(601)-300,first],mmPerSec:[600,-300,-250]},
    ]};
    const result=trial(fixture),samples=numeric(fixture,()=>{});
    expect(result.obstacles.verdict).toBe("Clear");
    for(const [j,p] of samples.entries()){
      const pose=result.travel.knots[j]!;const angle=fixture.legs[j]!.mrad[2]/1000;
      const rearX=p[0]-a*Math.cos(p[2])-b*Math.cos(p[2]-angle),rearY=p[1]-a*Math.sin(p[2])-b*Math.sin(p[2]-angle);
      const vals=[p[0],p[1],rearX,rearY,p[2]*1000];
      const bounds=[pose.frontMm[0]!,pose.frontMm[1]!,pose.rearMm[0]!,pose.rearMm[1]!,pose.yawMrad];
      for(const [k,value] of vals.entries()){
        expect(bounds[k]![0]).toBeLessThanOrEqual(value);expect(bounds[k]![1]).toBeGreaterThanOrEqual(value);
      }
    }
  }
});


test("refuse a lateral midpoint outside the proven full-lock monotonic domain",()=>{
  const d:ArticulatedYardInput={...f,posts:[],front:[140,950,-1,10000]};
  expect(()=>solve(d)).toThrow(RangeError);
  expect(()=>solve({...d,maxDiameterMm:12000})).toThrow(RangeError);
  const rf=(900+600*Math.cos(.3))/Math.sin(.3),rr=(600+900*Math.cos(.3))/Math.sin(.3);
  expect(2*Math.max(Math.hypot(460,rf+1),Math.hypot(460,rf-10000),Math.hypot(740,rr+155))).toBeLessThan(12000);
  const q=trial({...f,posts:[]});
  Object.assign(q.travel.input,{front:d.front});
  Object.assign(q.travel.turning,{status:"met",leftMm:[5278,5279],rightMm:[24958,24959],minimumMm:[5278,5279]});
  expect(read(reseal(q),d)).toBe(false);
  expect(read(reseal(q))).toBe(false);
  const frontEdge:ArticulatedYardInput={...f,posts:[],front:[140,950,-1,1801]};
  trial(frontEdge);expect(()=>solve({...frontEdge,front:[140,950,-1,1802]})).toThrow(RangeError);
  const rearEdge:ArticulatedYardInput={...f,posts:[],rear:[-1160,-160,-1201,1]};
  trial(rearEdge);expect(()=>solve({...rearEdge,rear:[-1160,-160,-1202,1]})).toThrow(RangeError);
});
test("new yard receipts use SHA-384; a legacy SHA-256 seal is not accepted",()=>{
  for(const value of [free.travelDigest,free.obstacleDigest,free.digest,free.storedDigest])
    expect(value.startsWith("sha384:")).toBe(true);
  const {schema,kind,assumptions,travel,obstacles}=free;
  const {knots:_knots,turning,...rest}=travel,{hit,...ob}=obstacles;
  const old=(x:unknown)=>"sha256:"+sha256HexOf(canonicalJson(x));
  const head={schema,kind,assumptions,travelDigest:old({...rest,turning:turning.status}),
    obstacleDigest:old({...ob,hit:hit?[hit.body,hit.post]:null})};
  expect(read({...head,travel,obstacles,digest:old(head),storedDigest:old({...head,travel,obstacles})},f)).toBe(false);
});

test("wide yaw cells replay the complete trigonometric range used by steering", () => {
  const receipt = trial({
    ...f, frontMm: 100, rearMm: 200, front: [0, 200, -50, 50],
    rear: [-300, 0, -50, 50], limitMrad: 1200, posts: [],
    legs: [{ ms: 10000, mrad: [0, 1200, 1200], mmPerSec: [5000, 5000, 5000] }],
  });
  expect(receipt.obstacles.verdict).toBe("Clear");
});
