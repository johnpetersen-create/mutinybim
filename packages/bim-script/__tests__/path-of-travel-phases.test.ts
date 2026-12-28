/** @jest-environment node */
import { runInNewContext } from "node:vm";
import { API, ModuleKind, ScriptTarget } from "@typescript/native/sync";
import * as kit from "@permitzip/bim-script";
import { typeCheck } from "./support/type-check";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, validateModel, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, units, type ScriptOutput, type PathOfTravelInPhasesResult, type PathOfTravelInPhasesSpec, type ScriptDefinition } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";

installFirstPartyAddOns();
const mm = units.mm;
const at = (x:number,y:number) => ({x:mm(x),y:mm(y)});
const seed: ModelState = {modelId:"phase-route-qa",revision:asRevision(0),elements:{},connections:[],settings:DEFAULT_SETTINGS};
function step(model:ModelState,command:Command):ModelState {
  const r = withUpgradePolicy(()=>true,()=>executeCommand(model,command));
  if (!r.ok) throw Error(r.error.message);
  return {...r.model,revision:asRevision(model.revision+1)};
}
async function run(model:ModelState,script:ScriptDefinition):Promise<ScriptOutput> {
  return withUpgradePolicy(()=>true,()=>runScript(script,{slice:sliceModel(model,script.manifest.reads,[],serverProtocol().features),values:{},scriptHash:"sha256:phase-route-qa"}));
}
function outputModel(model:ModelState,out:ScriptOutput) {
  if (out.kind!=="edits") throw Error(JSON.stringify(out));
  return out.batches.reduce(step,model);
}
function report<T>(out:ScriptOutput,label:string):T {
  if (out.kind!=="edits") throw Error(JSON.stringify(out));
  const entry=out.report?.find(row=>row.label===label);
  if (!entry) throw Error("Missing report "+label);
  return entry.value as T;
}

test("same route can fail one checkpoint, then pass through an explicitly temporary crossing", async () => {
  const setup=defineScript({kind:"layout",reads:{all:true},parameters:{},run(ctx){
    const level=building.level(ctx,{name:"Level 1",elevation:mm(0)});
    const phase2=building.createPhase(ctx,{id:"phase-block",name:"Crossing work"});
    const phase3=building.createPhase(ctx,{id:"phase-final",name:"Final"});
    const wall=building.wall(ctx,{level,from:at(0,-1000),to:at(0,1000),thickness:mm(200),height:mm(3000)});
    building.setPhases(ctx,[wall],{created:phase2,demolished:phase3});
    ctx.report("ids",{level,wall,phaseIds:["phase-existing","phase-new",phase2,phase3]});
  }});
  const out=await run(seed,setup);
  const ids=report<{level:string;wall:string;phaseIds:string[]}>(out,"ids");
  const model=outputModel(seed,out);
  expect(validateModel(model)).toEqual([]);
  const spec:PathOfTravelInPhasesSpec={level:ids.level,phaseIds:ids.phaseIds,from:{at:at(0,0),label:"A"},to:{at:at(2000,0),label:"B"},
    width:mm(800),area:{min:at(-600,-1000),max:at(2600,1000)},grid:mm(100)};
  const readScript=(s:PathOfTravelInPhasesSpec)=>defineScript({kind:"check",reads:{all:true},parameters:{},run(ctx){
    ctx.report("series",building.pathOfTravelInPhases(ctx,s));
  }});
  const check=async(m:ModelState,s=spec)=>report<PathOfTravelInPhasesResult>(await run(m,readScript(s)),"series");
  const before=await check(model);
  expect(before.phases.map(p=>p.verdict)).toEqual(["clear","clear","blocked","clear"]);
  expect(before.firstNonClear).toMatchObject({phaseId:"phase-block",result:{routes:[{status:"no_route",inside:ids.wall}]}});
  expect(await check(JSON.parse(JSON.stringify(model)))).toEqual(before);
  expect(await check(model,{...spec,phaseIds:[...ids.phaseIds].reverse()})).toEqual(before);
  const mixed = { ...spec.from, space: "replacement" };
  await expect(check(model, { ...spec, from: mixed })).rejects.toThrow(/space/);
  await expect(check(model, { ...spec, to: mixed })).rejects.toThrow(/space/);
  const wall = model.elements[ids.wall];
  if (wall?.kind !== "wall") throw Error("Missing wall");
  const reversed = { ...wall, phaseDemolished: "phase-existing" };
  delete (reversed as { phaseCreated?: string }).phaseCreated;
  const badOrder = await check({ ...model, elements: { ...model.elements, [ids.wall]: reversed } });
  expect(badOrder.phases.map(p => p.verdict)).toEqual(Array(4).fill("not_proven"));
  expect(badOrder.firstNonClear?.reason).toContain(ids.wall);
  const moved=step(model,{type:"set_element_phases",ids:[ids.wall],phaseCreated:"phase-new",phaseDemolished:"phase-final"});
  expect((await check(moved)).firstNonClear?.phaseId).toBe("phase-new");
  const crossing=defineScript({kind:"layout",reads:{all:true},parameters:{},run(ctx){
    const opening=building.door(ctx,{wall:ids.wall,along:mm(1000),width:mm(1200),height:mm(2200),mark:"Temporary crossing"});
    building.setPhases(ctx,[opening],{created:"phase-block",demolished:"phase-block"});
  }});
  const opened=outputModel(model,await run(model,crossing));
  expect(validateModel(opened)).toEqual([]);
  const after=await check(opened);
  expect(after.allClear).toBe(true);
  expect(after.phases[2]?.result?.routes[0]?.through).toEqual(["Temporary crossing"]);

  const partType:PartTypeDefinition={familyName:"Synthetic obstruction",typeName:"Box",category:"generic",source:{kind:"builtin",libraryVersion:"qa"},
    typeParams:[],typeValues:{},instanceParams:[],connectors:[],tagFields:["mark"],
    geometry:[{kind:"cylinder",center:[0,0,500],axis:"z",radius:150,height:1000}],symbol:[{kind:"circle",center:[0,0],radius:150}]};
  const planned = step(opened, { type: "plan_part", partId: "unplaced", typeId: "future-type", partType });
  expect((await check(planned)).allClear).toBe(true);
  const added=step(opened,{type:"place_part",partId:"unknown-body",typeId:"unknown-body-type",levelId:ids.level,
    position:{x:900,y:700},offsetMm:0,mark:"Unknown body",partType});
  const phased=step(added,{type:"set_element_phases",ids:["unknown-body"],phaseCreated:"phase-block",phaseDemolished:"phase-block"});
  const incomplete={...phased,elements:{...phased.elements}};
  delete incomplete.elements["unknown-body-type"];
  const unknown=await check(incomplete);
  expect(unknown.phases.map(p=>p.verdict)).toEqual(["clear","clear","not_proven","clear"]);
  expect(unknown.firstNonClear?.result?.unread).toContain("unknown-body");
  const partial=defineScript({kind:"check",reads:{kinds:["wall","level","opening","organization"]},parameters:{},run(ctx){ctx.report("series",building.pathOfTravelInPhases(ctx,spec));}});
  await expect(run(phased,partial)).rejects.toThrow(/complete working model/);
},180_000);

test("the published phase route example passes the script reference contract", async () => {
  const entry = kit.KIT_ENTRIES.find(e=>e.name==="building.pathOfTravelInPhases");
  if (!entry) throw Error("Missing phase route reference");
  expect(kit.lintScript(entry.example)).toEqual([]);
  expect(typeCheck(new Map([["/kit/bim-script.d.ts",kit.kitDeclarations()],["/ex/phase-route.ts",entry.example]]))).toEqual([]);
  const api=new API();
  try {
    const program=api.transpileModule(entry.example,{compilerOptions:{target:ScriptTarget.ES2022,module:ModuleKind.CommonJS}}).outputText;
    const slot:{default?:ScriptDefinition}={};
    runInNewContext('const require = (id) => { if (id === "@permitzip/bim-script") return __kit; throw new Error("unexpected import: " + id); };\nconst exports = __exports;\n'+program,{__kit:kit,__exports:slot});
    if (!slot.default) throw Error("Missing example definition");
    const model=step(seed,{type:"create_level",levelId:"L1",name:"Level 1",elevationMm:0});
    const features=[...new Set([...Object.values(PROTOCOL_FEATURES),...serverProtocol().features])];
    const output=await kit.runScript(slot.default,{slice:kit.sliceModel(model,slot.default.manifest.reads,[],features),
      values:kit.resolveValues(slot.default.manifest),scriptHash:"sha256:phase-route-reference"});
    expect(kit.checkScriptOutput(model,output,{features,pictures:false}).ok).toBe(true);
    expect(report<PathOfTravelInPhasesResult>(output,"Checkpoints").allClear).toBe(true);
  } finally { api.close(); }
},120_000);
