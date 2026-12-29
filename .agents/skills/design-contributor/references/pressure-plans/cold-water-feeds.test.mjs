// Exercise the exact local BIMScript body against synthetic reciprocal ports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
const source=readFileSync(new URL("./cold-water-feeds.bimscript.js",import.meta.url),"utf8");
const scriptText=source.replace(/^import .* from "@permitzip\/bim-script";$/m,"")
  .replace("export default defineScript(","defineScript(");
const cold="domestic_cold_water";
function demo() {
  const db=new Map(),rooms=new Map();
  const put=(id,kind,fields={})=>db.set(id,{id,kind,...fields}).get(id);
  const ofKind=kind=>[...db.values()].filter(e=>e.kind===kind);
  const get=id=>db.get(id);
  const ref=(elementId,port)=>({elementId,port});
  const standard={levelId:"L",domain:"pipe",systemId:"water"};
  put("water","mep_system",{systemKind:cold,domain:"pipe"});
  put("hot","mep_system",{systemKind:"domestic_hot_water",domain:"pipe"});
  const run=id=>put(id,"run_segment",{...standard,start:{x:0,y:0,z:2200},end:{x:2400,y:0,z:2200},links:{},branches:[]});
  const fitting=(id,fittingType,portIds,extra={})=>put(id,"run_fitting",{
    ...standard,fittingType,ports:portIds.map(id=>({id})),...extra
  });
  function connect(a,p,b,q) {
    function set(id,port,to) {
      const el=get(id);
      if (el.ports) el.ports.find(f=>f.id===port).link=to;
      else el.links[port]=to;
    }
    set(a,p,ref(b,q)); set(b,q,ref(a,p));
  }
  function host(id,header,kind="tee",family) {
    const h=get(header);
    h.branches.push(id);
    return fitting(id,kind,kind==="tee"?["out"]:[],{host:{segmentId:header,s:100*h.branches.length},family});
  }
  function cap(header,end="end") {
    const id=header+"-"+end+"-cap";
    fitting(id,"cap",["in"]); connect(header,end,id,"in");
  }
  function terminal(id,x,pipe,port) {
    const typeId="type-"+id;
    put(typeId,"part_type",{definition:{category:"plumbing_fixture",connectors:[{id:"in",domain:"pipe",systemKind:cold,flowDirection:"in"}]}});
    put(id,"part",{levelId:"L",typeId,mark:id,position:{x,y:0},rotationDeg:0,links:{}});
    rooms.set(id,"a-room"); connect(id,"in",pipe,port);
  }
  function takeoff(id,x,header) {
    run("leg-"+id);
    terminal(id,x,"leg-"+id,"start");
    host("tee-"+id,header);
    connect("tee-"+id,"out","leg-"+id,"end");
  }
  function downstream(id,parent="main") {
    run(id); host("parent-"+id,parent); connect(id,"start","parent-"+id,"out");
  }
  function stop(id,segment,family="pipe.valve.ball") { return host(id,segment,"accessory",family); }
  const model={find:get,ofKind};
  const script=runInNewContext(scriptText,{
    defineScript:s=>s,units:{mm:x=>x,in_:(x,u)=>{assert.equal(u,"mm");return x}},
    schedule:{assetRegister:()=>({rows:[...rooms].map(([elementId,id])=>({elementId,space:{value:id?{id}:null}}))})}
  });
  function check(options={}) {
    const output={};
    const defaults=Object.fromEntries(Object.entries(script.parameters).map(([k,p])=>[k,p.default]));
    script.run({model,report:(key,value)=>{output[key]=structuredClone(value)}},{...defaults,...options});
    return {summary:output["Cold feed coverage"],pairs:output["Adjacent cold supplies"]};
  }
  run("main");
  function pair(header="main") { takeoff("a",0,header);takeoff("b",1000,header); }
  return {run,get,put,terminal,takeoff,pair,host,fitting,cap,connect,downstream,stop,check,rooms};
}
test("report-only, two fixture taps on the same main do not prove a common takeoff",()=>{
  assert.doesNotMatch(source,/ctx\.(edit|note|label|queue|export)\s*\(/);
  const d=demo(); d.pair();
  const {summary,pairs:[p]}=d.check();
  assert.equal(summary.sameHeader,1);
  assert.equal(p.a.tap,"tee-a");assert.equal(p.b.tap,"tee-b");
  assert.equal(p.commonTakeoff,null);
  assert.equal(p.takeoff,"separate taps on one header");
  assert.equal(summary.sharedTakeoff,0);
});
test("two distinct fixture tees on a local capped branch share its single verified parent",()=>{
  const d=demo(); d.downstream("local"); d.cap("local"); d.pair("local");
  const {summary,pairs:[p]}=d.check();
  assert.equal(p.commonTakeoff,"parent-local");
  assert.equal(p.takeoff,"shared takeoff");
  assert.equal(summary.sharedTakeoff,1);
  assert.equal(summary.sameHeader,1);
});
test("two local segments connected by a return bend resolve to one parent tee",()=>{
  const d=demo(); d.downstream("left");d.run("right");d.cap("right","start");
  d.fitting("turn","elbow",["in","out"]);
  d.connect("left","end","turn","in");d.connect("turn","out","right","end");
  d.takeoff("a",0,"left");d.takeoff("b",900,"right");
  const {summary,pairs:[p]}=d.check();
  assert.equal(summary.differentHeaders,1);
  assert.equal(p.commonTakeoff,"parent-left");
});
test("one leg ends at the fixture and the second branches from that leg",()=>{
  const d=demo();d.downstream("local");d.terminal("a",0,"local","end");d.takeoff("b",900,"local");
  const {pairs:[p]}=d.check();
  assert.equal(p.a.sideTees,1);
  assert.equal(p.commonTakeoff,"parent-local");
});
test("two separate local headers reaching distinct parent taps remain different",()=>{
  const d=demo(); d.downstream("left");d.downstream("right");d.cap("left");d.cap("right");
  d.takeoff("a",0,"left");d.takeoff("b",900,"right");
  const {pairs:[p]}=d.check();
  assert.equal(p.commonTakeoff,null);
  assert.equal(p.takeoff,"different header paths");
});
test("an open end, second parent, broken parent or unsupported upstream device never proves a shared takeoff",()=>{
  for (const mode of ["open","second","broken","valve"]) {
    const d=demo();d.downstream("local");d.pair("local");
    if (mode==="second") {d.host("other","main");d.connect("other","out","local","end");}
    if (mode==="broken") {d.cap("local");d.get("parent-local").ports[0].link.port="end";}
    if (mode==="valve") {d.cap("local");d.stop("valve","local","pipe.valve.check");}
    const {pairs:[p]}=d.check();
    assert.equal(p.commonTakeoff,null,mode);
    assert.equal(p.parentReview,true,mode);
  }
});
test("ball stops stay on their own fixture legs and can be left unresolved",()=>{
  const d=demo();d.pair();d.stop("va","leg-a");d.stop("vb","leg-b");
  const p=d.check().pairs[0];
  assert.deepEqual([p.a.stops,p.b.stops],[1,1]);
  const skipped=d.check({traceBallStops:false});
  assert.equal(skipped.summary.unresolved,2);assert.deepEqual(skipped.pairs,[]);
});
test("a non-ball valve or a mismatched stop link cannot be counted as a ball stop",()=>{
  for (const mode of ["check","wrong-system","wrong-host"]) {
    const d=demo();d.pair();const a=d.stop("stop","leg-a");
    if(mode==="check") a.family="pipe.valve.check";
    if(mode==="wrong-system") a.systemId="hot";
    if(mode==="wrong-host") a.host.segmentId="main";
    assert.equal(d.check().summary.unresolved,1,mode);assert.equal(d.check().pairs.length,0);
  }
});
test("fixture ID and product type exemptions each work independently",()=>{
  const d=demo();d.pair();
  for(const exempt of [" a ","type-b"," a, type-b "]) {
    const r=d.check({exempt});
    assert.equal(r.summary.excluded,exempt.includes(",")?2:1);
    assert.equal(r.pairs.length,0);
  }
});
test("broken segment links, absent tee backlinks and multi-outlet tees are unresolved",()=>{
  for(const mode of ["wrong-port","wrong-host","multi","open","bad-side-tee"]) {
    const d=demo();d.pair();
    if(mode==="wrong-port") d.get("leg-a").links.start.port="wrong";
    if(mode==="wrong-host") d.get("main").branches=["tee-b"];
    if(mode==="multi") d.get("tee-a").ports.push({id:"other"});
    if(mode==="open") delete d.get("leg-a").links.end;
    if(mode==="bad-side-tee") d.host("broken","leg-a");
    assert.equal(d.check().summary.unresolved,1,mode);
    assert.equal(d.check().pairs.length,0);
  }
});
test("open cold ports, dangling links and missing rooms stay visible as separate counts",()=>{
  const d=demo();d.pair();d.takeoff("c",1100,"main");
  delete d.get("a").links.in;d.get("b").links.in.elementId="missing";d.rooms.delete("unused");
  d.rooms.set("c",null);
  const {summary,pairs}=d.check();
  assert.equal(summary.openColdPorts,1);assert.equal(summary.unresolved,1);
  assert.equal(summary.noRoom,1);assert.equal(pairs.length,0);
});
test("transition and elbow can be traced in reverse, with reciprocal validation",()=>{
  const d=demo();d.pair();d.run("middle");d.fitting("turn","elbow",["x","y"]);
  d.connect("leg-a","end","turn","y");d.connect("turn","x","middle","end");
  d.fitting("step","transition",["a","b"]);d.connect("middle","start","step","b");
  d.run("last");d.connect("step","a","last","end");d.connect("last","start","tee-a","out");
  assert.equal(d.check().pairs.length,1);
  d.get("turn").ports[0].link.port="start";
  assert.equal(d.check().summary.unresolved,1);
});
test("separate rooms, mismatched faces, different directions or excessive spacing skip the pair",()=>{
  for(const mode of ["room","face","rotation","normal","distance"]) {
    const d=demo(); d.pair();
    if(mode==="room") d.rooms.set("b","next-room");
    if(mode==="face") for(const key of ["a","b"]) d.get(key).host={kind:"wall_face",elementId:"w",side:key};
    if(mode==="rotation") d.get("b").rotationDeg=90;
    if(mode==="normal") d.get("b").position.y=201;
    assert.equal(d.check({spacing:mode==="distance"?999:1500}).pairs.length,0,mode);
  }
});
test("three taps on one line produce three pairs without claiming a common takeoff",()=>{
  const d=demo();d.pair();d.takeoff("c",1200,"main");
  const r=d.check();
  assert.equal(r.summary.sameHeader,3);assert.equal(r.summary.sharedTakeoff,0);
  assert.deepEqual(r.pairs.map(p=>p.commonTakeoff),[null,null,null]);
});
test("pages preserve pair totals and do not repeat rows",()=>{
  const d=demo();for(let i=0;i<6;i++) d.takeoff("fixture"+i,i*180,"main");
  const a=d.check(),b=d.check({offset:a.summary.nextOffset});
  assert.equal(a.pairs.length,12);assert.equal(b.pairs.length,3);
  assert.equal(b.summary.sameHeader,15);assert.equal(b.summary.nextOffset,null);
  assert.equal(new Set([...a.pairs,...b.pairs].map(p=>p.a.fixture+"/"+p.b.fixture)).size,15);
});
test("a fixture outlet is not a demand inlet and a hot port on a cold path is unresolved",()=>{
  const d=demo();d.pair();
  const port=d.get("type-a").definition.connectors[0];
  port.flowDirection="out";
  assert.equal(d.check().summary.connectedInlets,1);
  assert.equal(d.check().pairs.length,0);
  port.flowDirection="in";port.systemKind="domestic_hot_water";
  assert.equal(d.check().summary.unresolved,1);
  assert.equal(d.check().pairs.length,0);
});
test("a reversed capped local feed and a shared stop do not imply individual shutoffs",()=>{
  const d=demo();d.run("header");d.cap("header","start");d.host("parent","main");
  d.connect("parent","out","header","end");d.pair("header");d.stop("common","header");
  const p=d.check().pairs[0];
  assert.equal(p.commonTakeoff,"parent");
  assert.deepEqual([p.a.stops,p.b.stops],[0,0]);
  assert.equal(d.check({traceBallStops:false}).pairs[0].parentReview,true);
});
test("a closed header loop and an isolated room never create a false shared takeoff",()=>{
  const d=demo();d.pair();
  d.fitting("loop","elbow",["in","out"]);
  d.connect("main","end","loop","in");d.connect("loop","out","main","start");
  assert.equal(d.check().pairs[0].parentReview,true);
  d.rooms.set("a","different");
  assert.equal(d.check().pairs.length,0);
});
test("a long path at the tracing bound stays unresolved",()=>{
  const d=demo();d.pair();let prev="leg-a";
  for(let i=0;i<18;i++){
    d.run("pipe"+i);d.fitting("joint"+i,"transition",["a","b"]);
    d.connect(prev,"end","joint"+i,"a");d.connect("joint"+i,"b","pipe"+i,"start");prev="pipe"+i;
  }
  d.connect(prev,"end","tee-a","out");
  assert.equal(d.check().summary.unresolved,1);
  assert.equal(d.check().pairs.length,0);
});
test("long fixture marks respect the report limit and keep paging contiguous",()=>{
  const d=demo();for(let i=0;i<6;i++){d.takeoff("fixture"+i,i*180,"main");d.get("fixture"+i).mark="界".repeat(200);}
  const {pairs,summary}=d.check();
  assert.ok(Buffer.byteLength(JSON.stringify(pairs))<14500);
  assert.equal(summary.nextOffset,pairs.length);
  assert.equal(summary.pairs,15);
});
