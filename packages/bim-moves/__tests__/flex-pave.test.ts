// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, sha256HexOf, sha384Digest } from "@permitzip/bim-kernel";
import { flexBlindFixture, flexShadeFixture, proveFlexPave, type FlexPaveInput } from "../src/geometry/flex-pave";
import { checkDeclaredFlexPaveWitness, checkFlexPaveWitness } from "../src/geometry/flex-pave-witness";
const sha=(x:unknown)=>sha384Digest(new TextEncoder().encode(canonicalJson(["mutiny.flex-pave/1",x])));
function reseal(w:ReturnType<typeof proveFlexPave>){
  const {digest:_d,storedDigest:_s,tree,travel,obstacles,...head}=w;
  const declared={...head,travelDigest:sha(travel),obstacleDigest:sha(obstacles)};
  return {...declared,tree,travel,obstacles,digest:sha(declared),storedDigest:sha({...declared,tree,travel,obstacles})};
}
const accepted=(w:unknown)=>checkFlexPaveWitness(JSON.parse(JSON.stringify(w))).ok;
const met=()=>proveFlexPave(flexBlindFixture);
const short=()=>proveFlexPave({...flexBlindFixture,heightLimit:40});
const unknown=()=>proveFlexPave({...flexBlindFixture,obstacles:[[[0,3],[0,3]]]});
describe("declared driver-dependent flex paving",()=>{
  it("keeps assumptions private to each receipt even when a JavaScript caller edits one", () => {
    const saved = met();
    const edited = short();
    const original = saved.assumptions[0];
    try {
      Reflect.set(edited.assumptions, "0", "changed by a caller");
      const fresh = proveFlexPave(flexShadeFixture);
      expect(saved.assumptions[0]).toBe(original);
      expect(checkDeclaredFlexPaveWitness(saved, flexBlindFixture).ok).toBe(true);
      expect(fresh.assumptions[0]).toBe(original);
      expect(checkDeclaredFlexPaveWitness(fresh, flexShadeFixture).ok).toBe(true);
    } finally {
      Reflect.set(edited.assumptions, "0", original);
    }
  });
  it("proves both models over complete closed driver boxes",()=>{
    for(const x of [flexBlindFixture,flexShadeFixture]){
      const w=proveFlexPave(x);
      expect(w.travel.verified).toEqual(x.driver);
      expect(w.obstacles.verdict).toBe("met");
      expect(accepted(w)).toBe(true);
    }
  });
  it("does not sample only the endpoints: last fold drops from 50 to 32 mm",()=>{
    const w=short();
    expect(w.obstacles.stop).toBe("height-violation");
    expect(w.obstacles.failure?.driver[0]).toBeGreaterThan(4);
    expect(w.obstacles.failure?.driver[0]).toBeLessThan(8);
    expect(accepted(w)).toBe(true);
    const end=proveFlexPave({...flexBlindFixture,driver:[[8,8],[0,1]],heightLimit:40});
    expect(end.obstacles.verdict).toBe("met");
  });
  it("never turns an outer-envelope overlap into a concrete contact",()=>{
    const w=unknown();
    expect(w.obstacles.stop).toBe("outer-overlap");
    expect(w.travel.verified).toBeNull();
    expect(w.obstacles.failure).toBeNull();
    expect(accepted(w)).toBe(true);
  });
  it("witnesses crossed independent shade rails",()=>{
    const w=proveFlexPave({...flexShadeFixture,driver:[[15,22],[5,10]]});
    expect(w.obstacles.failure?.row).toBe("rail-order");
    expect(accepted(w)).toBe(true);
  });
  it("keeps a subdivided full-box proof distinct from single-leaf coverage",()=>{
    const w=proveFlexPave({...flexBlindFixture,driver:[[6,8],[0,1]],heightLimit:48});
    expect(w.obstacles.verdict).toBe("short");
    expect(Array.isArray(w.tree)).toBe(true);
    expect(accepted(w)).toBe(true);
  });
  const altered=[
    ["empty prefix asserted full",unknown(),{travel:{input:unknown().travel.input,verified:flexBlindFixture.driver}}],
    ["false input geometry",met(),{travel:{...met().travel,input:unknown().travel.input}}],
    ["altered driver with unseen shortage",met(),{travel:{input:short().travel.input,verified:flexBlindFixture.driver}}],
    ["removed partition child",short(),{tree:[0,"met"]}],
    ["replaced whole partition",short(),{tree:"met"}],
    ["invalid axis",short(),{tree:[2,"met","met"]}],
    ["fabricated failure",met(),{obstacles:{...met().obstacles,failure:{driver:[0,0],row:"height"}}}],
    ["overlap repurposed as contact",unknown(),{tree:"short"}],
    ["wrong verified domain",met(),{travel:{...met().travel,verified:[[0,2],[0,1]]}}],
    ["wrong verdict",met(),{obstacles:{...met().obstacles,verdict:"short"}}],
    ["wrong governing relation",met(),{obstacles:{...met().obstacles,rows:met().obstacles.rows.map(r=>({...r,relation:">"}))}}],
    ["wrong stop",met(),{obstacles:{...met().obstacles,stop:"outer-overlap"}}],
    ["missing guide assumption",met(),{assumptions:met().assumptions.slice(1)}],
    ["witness outside authored box",short(),{obstacles:{...short().obstacles,failure:{driver:[20,0],row:"height"}}}],
    ["false terminal fold witness",short(),{obstacles:{...short().obstacles,failure:{driver:[8,0],row:"height"}}}],
  ] as const;
  it.each(altered)("refuses re-sealed change: %s",(_label,w,change)=>{
    expect(accepted(reseal({...w,...change} as ReturnType<typeof proveFlexPave>))).toBe(false);
  });
});


it("requires the exact flex receipt schema and SHA384 domain before replay",()=>{
  const current=met();
  expect(current.schema).toBe("mutiny.flex-pave/1");
  for(const digest of [current.digest,current.storedDigest,current.travelDigest,current.obstacleDigest])
    expect(digest).toMatch(/^sha384:[0-9a-f]{96}$/);
  const oldSchema=reseal({...current,schema:"mutiny.spatial/2"} as unknown as ReturnType<typeof proveFlexPave>);
  expect(checkDeclaredFlexPaveWitness(oldSchema,flexBlindFixture)).toEqual({ok:false,reason:"shape"});
  const {digest:_d,storedDigest:_s,tree,travel,obstacles,...head}=current;
  const sha256=(x:unknown)=>`sha256:${sha256HexOf(canonicalJson(x))}`;
  const oldHead={...head,travelDigest:sha256(travel),obstacleDigest:sha256(obstacles)};
  const legacy={...oldHead,tree,travel,obstacles,digest:sha256(oldHead),storedDigest:sha256({...oldHead,tree,travel,obstacles})};
  expect(checkDeclaredFlexPaveWitness(legacy,flexBlindFixture)).toEqual({ok:false,reason:"shape"});
  const noDomain=(x:unknown)=>sha384Digest(new TextEncoder().encode(canonicalJson(x)));
  const undomained={...head,travelDigest:noDomain(travel),obstacleDigest:noDomain(obstacles)};
  expect(checkDeclaredFlexPaveWitness({...undomained,tree,travel,obstacles,digest:noDomain(undomained),storedDigest:noDomain({...undomained,tree,travel,obstacles})},flexBlindFixture)).toEqual({ok:false,reason:"proof"});
});
it("binds actual receiving declaration rather than trusting a self-signed witness", () => {
  const current=met();
  expect(checkDeclaredFlexPaveWitness(copy(current),flexBlindFixture)).toEqual({ok:true,verdict:"met",stop:"certified"});
  expect(checkDeclaredFlexPaveWitness(copy(current),{...flexBlindFixture,heightLimit:40})).toEqual({ok:false,reason:"stale"});
  expect(checkDeclaredFlexPaveWitness(copy(current),{...flexBlindFixture,obstacles:[]})).toEqual({ok:false,reason:"stale"});
  expect(checkDeclaredFlexPaveWitness(copy(short()),{...flexBlindFixture,heightLimit:40})).toEqual({ok:true,verdict:"short",stop:"height-violation"});
  expect(checkDeclaredFlexPaveWitness(copy(unknown()),{...flexBlindFixture,obstacles:[[[0,3],[0,3]]]})).toEqual({ok:true,verdict:"not_proven",stop:"outer-overlap"});
});
const copy=<T>(x:T):T=>JSON.parse(JSON.stringify(x));
it("rejects hidden, sparse, unexpected proof fields and accessor data before running any getter", () => {
  const current=met();let calls=0;
  const getter=Object.defineProperty({...current},"travel",{enumerable:true,get(){calls++;return current.travel;}});
  const hidden=Object.defineProperty({...current},"hidden",{enumerable:false,value:"met"});
  for(const raw of [getter,hidden,reseal({...current,travel:{...current.travel,unexpected:true}} as ReturnType<typeof proveFlexPave>),{...current,unexpected:true},{...current,tree:[0,"met",, "met"]}]) {
    expect(checkFlexPaveWitness(raw).ok).toBe(false);
    expect(checkDeclaredFlexPaveWitness(raw,flexBlindFixture).ok).toBe(false);
  }
  const hostile=Object.defineProperty({...flexBlindFixture},"heightLimit",{enumerable:true,get(){calls++;return 52;}});
  expect(()=>proveFlexPave(hostile)).toThrow(/wire data/);
  expect(checkDeclaredFlexPaveWitness(current,hostile)).toEqual({ok:false,reason:"shape"});
  expect(calls).toBe(0);
  expect(()=>proveFlexPave({...flexBlindFixture,driver:[[0,8],[,1]] as never})).toThrow(/wire data/);
  expect(()=>proveFlexPave({...flexBlindFixture,undefinedField:undefined} as never)).toThrow(/wire data/);
});
it("keeps a semantically invalid declaration distinct from malformed data and contact",()=>{
  const input={...flexBlindFixture,folds:0};
  const answer=proveFlexPave(input);
  expect(answer.obstacles).toMatchObject({verdict:"not_proven",stop:"invalid-input",failure:null});
  expect(checkDeclaredFlexPaveWitness(answer,input)).toEqual({ok:true,verdict:"not_proven",stop:"invalid-input"});
});
it("matches an independent point height and projected extent oracle across seeded boxes",()=>{
  let seed=0x051ca5e,samples=0,metBoxes=0,shortBoxes=0;
  const rnd=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/2**32;};
  for(let j=0;j<100;j++){
    const shade=j%2===1,base=shade?flexShadeFixture:flexBlindFixture;
    const a=rnd()*(shade?80:7),b=a+rnd()*(shade?20:8-a),c=shade?60+rnd()*80:rnd(),d=shade?c+rnd()*40:c+rnd()*(1-c);
    const x={...base,driver:[[a,b],[c,d]] as const,heightLimit:shade?10+rnd()*120:5+rnd()*62};
    const out=proveFlexPave(x),check=checkDeclaredFlexPaveWitness(out,x);
    expect(check.ok).toBe(true);
    // Ordinary exact formula independent of interval paving. Blind height is
    // discontinuous at the isolated complete final fold, not endpoint-only.
    const height=(u:number,v:number)=>shade?v-u:u===x.folds?x.folds*x.layer:Math.floor(u)*x.layer+Math.max(x.foldReach,x.layer);
    if(out.obstacles.verdict==="met"){
      metBoxes++;
      for(let k=0;k<30;k++){
        const u=a+(b-a)*rnd(),v=c+(d-c)*rnd(),h=height(u,v);
        expect(h).toBeLessThanOrEqual(x.heightLimit);
        if(shade)expect(h).toBeGreaterThanOrEqual(0);
        const depth=x.halfDepth+x.allowance;
        const rise=shade?0:x.halfDepth*2*v/(1+v*v);
        const lo=shade?Math.min(u,v):-rise-x.allowance;
        const hi=shade?Math.max(u,v):Math.max(h,x.deployed*(1-u/x.folds))+rise+x.allowance;
        for(const [ox,oy] of x.obstacles)expect(depth<ox[0]||-depth>ox[1]||hi<oy[0]||lo>oy[1]).toBe(true);
        samples++;
      }
    }else if(out.obstacles.verdict==="short"){
      shortBoxes++;
      const fail=out.obstacles.failure!;const h=height(fail.driver[0],fail.driver[1]);
      expect(fail.row==="height"?h>x.heightLimit:h<0).toBe(true);
    }
  }
  expect(metBoxes).toBeGreaterThan(10);expect(shortBoxes).toBeGreaterThan(10);expect(samples).toBeGreaterThan(300);
});


it("does not invent material contact in 60 seeded near-envelope projections",()=>{
  let seed=0x9e3779b9,clear=0,unresolved=0;
  const rnd=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/2**32;};
  for(let j=0;j<60;j++){
    const x0=-28+56*rnd(), y0=-32+290*rnd();
    const input:FlexPaveInput={...flexBlindFixture,obstacles:[[[x0,x0+1+8*rnd()],[y0,y0+1+16*rnd()]]]};
    const answer=proveFlexPave(input);
    expect(checkDeclaredFlexPaveWitness(answer,input).ok).toBe(true);
    expect(answer.obstacles.failure).toBeNull();
    if(answer.obstacles.verdict==="met"){
      clear++;
      for(let k=0;k<32;k++){
        const fold=8*rnd(),tan=rnd(), h=Math.floor(fold)*4+22;
        const rise=16*2*tan/(1+tan*tan), bottom=200*(1-fold/8);
        const [ox,oy]=input.obstacles[0]!;
        expect(17<ox[0]||-17>ox[1]||Math.max(h,bottom)+rise+1<oy[0]||-rise-1>oy[1]).toBe(true);
      }
    }else{
      unresolved++;
      expect(answer.obstacles).toMatchObject({verdict:"not_proven",stop:"outer-overlap",failure:null});
      expect(answer.travel.verified).toBeNull();
    }
  }
  expect(clear).toBeGreaterThan(5);expect(unresolved).toBeGreaterThan(5);
});

it("replays producer metadata covered by the receipt digests without treating it as a proof or a new input", () => {
  const original = met();
  const newer = { ...original, producer: { version: "2" } };
  const saved = reseal(newer);
  expect(accepted(saved)).toBe(true);
  expect(checkDeclaredFlexPaveWitness(saved, flexBlindFixture)).toMatchObject({ ok: true, verdict: "met" });
  expect(accepted(newer)).toBe(false);
  expect(accepted({ ...saved, producer: { version: "3" } })).toBe(false);
  const changed = { ...newer, travel: { ...newer.travel, input: { ...newer.travel.input, producer: "extra" } } };
  expect(accepted(reseal(changed))).toBe(false);
});
