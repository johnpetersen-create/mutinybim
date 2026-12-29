import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Execute the same fixed, local BIMScript. Replace only its import and default export.
// The synthetic adapter provides no editing methods. No BIM server or SDK is required.
const source = readFileSync(new URL("./pressure-plan-qa.bimscript.js", import.meta.url),"utf8");
const program = source.replace(/^import .* from "@permitzip\/bim-script";$/m,"")
  .replace("export default defineScript(", "defineScript(");
const service = ["domestic_cold_water","domestic_hot_water","domestic_hot_water_return"];
const link = (elementId,port)=>({elementId,port});
const point = (x,y,z)=>({x,y,z});
const rule = {service:"all", maxSpanMm:1200, maxEndMm:600, toleranceMm:5, source:"Synthetic schedule"};
const wall = {runId:"drop",wallId:"wall",offsetMm:100,toleranceMm:5,source:"Synthetic signed offset"};
function fixture() {
  const levelId="floor";
  const data = new Map();
  const put = (kind,id,fields={})=>data.set(id,{kind,id,...fields}).get(id);
  const segment = (id,systemId,start,end,links={})=>put("run_segment",id,{
    domain:"pipe",systemId,start,end,links,levelId,size:{nominalMm:25,material:"copper",shape:"pipe"}
  });
  put("level",levelId,{name:"Deck",elevationMm:3000});
  const view=put("view","plan",{name:"Utilities",viewType:"floor_plan",props:{symbolScale:1},
    cropMin:{x:-100,y:-100},cropMax:{x:3000,y:2000}});
  ["cold","hot","return"].forEach((id,i)=>put("mep_system",id,{systemKind:service[i],domain:"pipe"}));
  put("mep_system","other",{systemKind:"sanitary",domain:"pipe"});
  put("part_type","fixture-type",{definition:{category:"plumbing_fixture",connectors:[{id:"in",systemKind:service[0]}]}});
  put("part","basin",{mark:"F1",typeId:"fixture-type",levelId,links:{in:link("supply","end")}});
  put("part_type","heater-type",{definition:{category:"equipment",typeValues:{heater_kind:"tank"},
    connectors:[{id:"in",systemKind:service[0]},{id:"out",systemKind:service[1]}]}});
  put("part","heater",{mark:"H1",typeId:"heater-type",levelId,position:{x:0,y:100},
    links:{in:link("supply","start"),out:link("drop","start")}});
  segment("supply","cold",point(0,0,1000),point(2400,0,1000),{start:link("heater","in"),end:link("basin","in")});
  segment("drop","hot",point(0,100,1100),point(0,100,2600),{start:link("heater","out"),end:link("turn","a")});
  const port=(id,el,where,z)=>({id,link:link(el,where),direction:{z}});
  put("run_fitting","turn",{systemId:"hot",fittingType:"elbow",ports:[port("a","drop","end",-1),port("b","feed","start",0)]});
  segment("feed","hot",point(0,100,2600),point(2400,100,2600),{start:link("turn","b")});
  segment("back","return",point(0,200,1500),point(2400,200,1500));
  segment("waste","other",point(0,300,1500),point(2400,300,1500));
  put("part_type","ring",{definition:{category:"generic",connectors:[]}});
  for(const [i,x] of [600,1800].entries()) put("part","support"+i,{
    typeId:"ring",position:{x,y:0},offsetMm:1000,levelId,supportedRunId:"supply"
  });
  put("wall","wall",{partition:{level:"Deck"},start:{x:-100,y:0},end:{x:2600,y:0}});
  put("drawing_item","fixture-tag",{ownerId:view.id,tag:{elementId:"basin",template:"mark"}});
  for(const id of ["feed","back","supply"]) put("drawing_item",id+"-tag",{
    ownerId:view.id,tag:{elementId:id,template:"pipe_size",styleId:"size-code",leader:true,mask:true}
  });
  const styles = [{id:"size-code",lines:["{pipe.size} {system_code}"],textSizeMm:3.5,leader:true}];
  const settings={scale:48,detailLevel:"medium",lockedGroups:[],hiddenCategories:["part_marks","run_labels"],categoryOverrides:{},
    viewRange:{viewTopRef:"associated_level"},level:"Deck"};
  const labels={labels:[{text:"F1"}],overlaps:[],scale:48};
  const hidden=new Set();
  const range={lowMm:3000,highMm:5800,mode:"bounded"};
  const branch={id:"sandbox",revision:1};
  const model={find:id=>data.get(id),ofKind:k=>Array.from(data.values()).filter(x=>x.kind===k)};
  const api={
    defineScript:v=>v,branches:{current:()=>branch},parts:{connectorAt:(_,id,p)=>({joinedTo:data.get(id).links?.[p]})},
    documents:{
      viewSettings:()=>settings, tagStyles:()=>styles, planLabels:()=>labels,
      planVisibility:()=>({range,elements:Array.from(data.keys(),id=>({id,drawn:!hidden.has(id)})),
        tags:model.ofKind("drawing_item").map(i=>({itemId:i.id,drawn:!hidden.has(i.id)}))})
    }
  };
  const script=runInNewContext(program,api);
  const defaults=Object.fromEntries(Object.entries(script.parameters).map(([k,v])=>[k,v.default]));
  const run=(values={})=>{
    const report={};
    script.run({model,report:(k,v)=>{report[k]=structuredClone(v)}},
      {...defaults,expectedBranch:"sandbox",plan:"plan",...values});
    return {...report,f:report.Review?.findings};
  };
  return {run,get:model.find,settings,view,labels,styles,branch,hidden,segment,put,range};
}

test("declares full reads and uses only reporting commands",()=>{
  assert.match(source,/reads:\s*\{"all":true\}/);
  assert.doesNotMatch(source,/ctx\.(edit|note|label|queue|export)\s*\(/);
  assert.equal(fixture().run().Scope.view,"plan");
});
test("mismatched branch, main and unknown plans stop before inspection",()=>{
  const a=fixture();
  assert.ok(a.run({expectedBranch:"elsewhere"}).Stopped);
  assert.ok(a.run({plan:"missing"}).Stopped);
  a.branch.id="main";
  assert.ok(a.run({expectedBranch:"main"}).Stopped);
});
test("visible fixture needs an actual mark, a visible host and matching print text",()=>{
  const a=fixture();
  assert.equal(a.run()["Fixture marks"].hosted,1);
  a.hidden.add("fixture-tag");
  assert.equal(a.run().f.fixtureMarkTagMissing.count,1);
  a.settings.hiddenCategories=[];
  assert.equal(a.run()["Fixture marks"].possibleAuto,1);
  a.hidden.clear(); a.labels.labels=[];
  assert.equal(a.run().f.fixtureMarkTextUnconfirmed.count,1);
  a.get("basin").mark="";
  assert.equal(a.run().f.fixtureMarkMissing.count,1);
  a.hidden.add("basin");
  assert.equal(a.run()["Fixture marks"].visible,0);
});
test("nonreciprocal links are caught even for fixtures outside the crop",()=>{
  const a=fixture();
  a.hidden.add("basin"); a.get("supply").links.end=link("other","in");
  assert.equal(a.run().f.nonreciprocalPortLinks.count,1);
});
test("classifies three water services and excludes sanitary",()=>{
  const r=fixture().run()["Water graphics"];
  assert.deepEqual(r.branchRuns,{CW:1,HW:2,HWR:1});
  assert.deepEqual(r.visibleSizeAndService,{CW:1,HW:1,HWR:1});
});
test("service thresholds override pipe thresholds, with strict inequality",()=>{
  const a=fixture();
  a.settings.categoryOverrides={pipe:{singleLineBelowMm:0},
    ["service:"+service[0]]:{singleLineBelowMm:25.01},
    ["service:"+service[1]]:{singleLineBelowMm:25}};
  assert.deepEqual(a.run()["Water graphics"].estimatedSingleLine,{CW:1,HW:0,HWR:0});
  a.settings.detailLevel="fine";
  a.settings.categoryOverrides={["service:"+service[2]]:{detailLevel:"medium"}};
  assert.deepEqual(a.run()["Water graphics"].estimatedSingleLine,{CW:0,HW:0,HWR:1});
});
test("missing fields, unmasked small tags, hidden tags and plan text overlaps are separate",()=>{
  const a=fixture();
  a.get("feed-tag").tag.mask=false; a.styles[0].lines=["{pipe.size}"];
  a.styles[0].textSizeMm=2; a.hidden.add("back-tag"); a.labels.overlaps.push({a:"left",b:"right"});
  const f=a.run().f;
  assert.equal(f.checkSizeAndServiceFields.count,2);
  assert.equal(f.checkMaskLeaderOrHeight.count,2);
  assert.equal(f.suppressedWaterTags.count,1);
  assert.equal(f.planTextOverlap.count,1);
});
test("projected opposite elbows and neighboring drops need independent review",()=>{
  const a=fixture();
  a.put("run_fitting","lower",{systemId:"hot",fittingType:"elbow",ports:[{direction:{z:1}}]});
  a.get("drop").links.start=link("lower","top");
  a.segment("second","cold",point(120,100,1000),point(120,100,2100));
  assert.equal(a.run().f.bothEndsProjected.count,1);
  assert.equal(a.run().f.nearbyVerticals.count,1);
  a.hidden.add("lower"); a.view.props.symbolScale=0.5;
  assert.equal(a.run().f.bothEndsProjected,undefined);
  assert.equal(a.run().f.nearbyVerticals,undefined);
});
test("heater height is global, traces through elbow to hidden horizontal and respects crop",()=>{
  const a=fixture();
  assert.equal(a.run()["Heater plan"].tracedToFirstHorizontal,2);
  a.range.highMm=5400; a.hidden.add("feed"); a.view.cropMax.x=1800;
  const f=a.run().f;
  assert.match(f.heaterAboveTop.examples[0],/feed \+200 mm/);
  assert.equal(f.heaterCrossesTop.count,1);
  assert.equal(f.heaterRunCropReview.count,2);
  assert.equal(f.heaterRunNotDrawn.count,1);
  a.range.highMm=5750; a.view.props.cropView=false;
  assert.equal(a.run().f.heaterAboveTop,undefined);
  assert.equal(a.run().f.heaterRunCropReview,undefined);
});
test("explicit heater selection exposes a hidden or absent unit",()=>{
  const a=fixture(); a.hidden.add("heater");
  const f=a.run({heaterIds:"heater,absent"}).f;
  assert.equal(f.heaterNotDrawn.count,1);
  assert.equal(f.heaterNotFoundOrUnplaced.count,1);
});
test("unconfigured spacing never defaults to a passing value",()=>{
  const a=fixture(),r=a.run();
  assert.equal(r.f.supportCriteriaMissing.count,3);
  assert.equal(r["Branch pipe supports"].checked,0);
  assert.ok(a.run({supportRules:"[{}]"}).Stopped);
  assert.ok(a.run({supportRules:"{bad"}).Stopped);
});
test("verified native stations count only when on host, including z and level",()=>{
  const a=fixture(), cfg={supportRules:JSON.stringify([{...rule,service:"CW",material:"copper",maxNominalMm:25}])};
  let r=a.run(cfg);
  assert.equal(r["Branch pipe supports"].validStations,2);
  assert.equal(r["Branch pipe supports"].structuralVerificationRequired,true);
  assert.equal(r.f.supportSpanGap,undefined);
  assert.equal(r.f.supportEndGap,undefined);
  assert.equal(r.f.supportCriteriaMissing.count,2);
  a.get("support0").offsetMm+=6;
  a.get("support1").levelId="other-floor";
  r=a.run(cfg);
  assert.equal(r.f.supportOffHost.count,1);
  assert.equal(r.f.supportLocationUnknown.count,1);
  assert.equal(r.f.noValidPipeSupport.count,1);
});
test("end overhang and spacing violations are independent",()=>{
  const a=fixture(),cfg={supportRules:JSON.stringify([rule])};
  a.get("support0").position.x=100;
  assert.equal(a.run(cfg).f.supportSpanGap.count,1);
  a.get("support0").position.x=1000;
  assert.equal(a.run(cfg).f.supportSpanGap,undefined);
  assert.equal(a.run(cfg).f.supportEndGap.count,1);
});
test("no wall evidence, missing source or a wall on another floor never pass",()=>{
  const a=fixture();
  assert.equal(a.run().f.wallEvidenceRequired.count,1);
  assert.ok(a.run({wallChecks:JSON.stringify([{...wall,source:""}])}).Stopped);
  a.get("wall").partition.level="Other";
  assert.equal(a.run({wallChecks:JSON.stringify([wall])}).f.wallEvidenceRequired.count,1);
});
test("wall comparison uses finite extent, signed offset and both endpoints",()=>{
  const a=fixture(),cfg={wallChecks:JSON.stringify([wall])};
  assert.equal(a.run(cfg)["Wall alignment"].inTolerance,1);
  a.get("wall").start.x=20;
  assert.equal(a.run(cfg).f.outsideWallExtent.count,1);
  a.get("wall").start.x=-100;
  const flip={wallChecks:JSON.stringify([{...wall,offsetMm:-100}])};
  assert.equal(a.run(flip).f.wallAlignmentDeviation.count,1);
  a.get("feed").end.y=130;
  assert.equal(a.run({wallChecks:JSON.stringify([{...wall,runId:"feed"}])}).f.wallAlignmentDeviation.count,1);
});
test("parallel work can crowd at overall scale and be separate in an enlargement",()=>{
  const a=fixture();
  a.settings.scale=96;
  assert.equal(a.run().f.parallelProjectionReview.count,2);
  a.settings.scale=16;
  assert.equal(a.run().f.parallelProjectionReview,undefined);
  a.get("feed").start.y=0; a.get("feed").end.y=0;
  assert.equal(a.run({projectionGapMm:0}).f.parallelProjectionReview.count,1);
  a.get("feed").start.x=2400; a.get("feed").end.x=2800;
  assert.equal(a.run({projectionGapMm:0}).f.parallelProjectionReview,undefined);
});
test("curved and justified walls require manual geometry checks",()=>{
  const a=fixture(),cfg={wallChecks:JSON.stringify([wall])};
  a.get("wall").placement={kind:"path",levelId:"floor"};
  assert.equal(a.run(cfg).f.wallEvidenceRequired.count,1);
  a.get("wall").placement={kind:"line",levelId:"floor",lateral:"left"};
  assert.equal(a.run(cfg).f.wallEvidenceRequired.count,1);
});
test("large issue sets retain totals and paged examples",()=>{
  const a=fixture();
  for(let i=0;i<100;i++) a.segment("same"+i,"return",point(0,500,1000),point(1400,500,1000));
  const r=a.run({offset:"4"});
  assert.equal(r.f.parallelProjectionReview.count,4950);
  assert.equal(r.f.parallelProjectionReview.examples.length,3);
  assert.ok(Buffer.byteLength(JSON.stringify(r.Review))<16384);
});
