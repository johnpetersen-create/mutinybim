/** @jest-environment node */
import {DEFAULT_SETTINGS,planCommit,withUpgradePolicy,applyChangeset,canonicalJson,type ModelState,type Command,type Changeset,type Actor,validateModel,paramValue} from "../src";

it("records competing parameter writes, clears and undo tombstones by client session", () => {
  const A:Actor={id:"a",name:"A",kind:"human"}, B:Actor={id:"b",name:"B",kind:"human"};
  let id=0, failures=0, count=0;
  const failed: unknown[]=[];
  const partOf=(m:ModelState)=>{const p=m.elements.p;if(p?.kind!=="part")throw Error("missing part");return p;};
  const typeOf=(m:ModelState)=>{const t=m.elements.t;if(t?.kind!=="part_type")throw Error("missing type");return t;};
  const now=()=> "2026-12-27T00:00:00.000Z";
  const commit=(head:ModelState,since:readonly Changeset[],base:ModelState["revision"],actor:Actor,command:Command,session=actor.id,history=since)=>withUpgradePolicy(()=>true,()=>planCommit(head,since,{actor,idempotencyKey:"k"+(++id),baseRevision:base,clientSessionId:session,command},now,history));
  const fresh=(name:string):ModelState=>({modelId:"fp-kqa-"+name+"-"+(++id),revision:0 as ModelState["revision"],elements:{},connections:[],settings:DEFAULT_SETTINGS});
  function setup(name:string){let head=fresh(name);
   const add=(command:Command)=>{const d=commit(head,[],head.revision,A,command);if(!d.ok)throw Error(JSON.stringify(d.error));head=d.model;};
   add({type:"create_level",levelId:"L1",name:"Level 1",elevationMm:0});
   add({type:"place_part",partId:"p",typeId:"t",levelId:"L1",position:{x:0,y:0},mark:"P1",partType:{familyName:"Fixture",typeName:"Fixture",category:"generic",typeParams:[{name:"ta",label:"TA",kind:"text",default:"defaultA"},{name:"tb",label:"TB",kind:"text"},{name:"tc",label:"TC",kind:"text",default:"defaultC"}],typeValues:{ta:"a0",tb:"b0"},instanceParams:[{name:"ia",label:"IA",kind:"text",default:"defaultA"},{name:"ib",label:"IB",kind:"text"},{name:"ic",label:"IC",kind:"text",default:"defaultC"}],geometry:[{kind:"box",center:[0,0,250],size:[500,500,500]}],symbol:[{kind:"rect",center:[0,0],size:[500,500]}],connectors:[],tagFields:["mark"],source:{kind:"builtin",libraryVersion:"test"}}});
   add({type:"set_parameters",id:"p",scope:"instance",values:{ia:"a0",ib:"b0"}});
   return head;
  }
  function run(name:string,head:ModelState,cmdA:Command,cmdB:Command,conflict:boolean,read:(m:ModelState)=>Record<string,unknown>,sessions?:{actor:Actor,client:string}){
   count++;
   const first=commit(head,[],head.revision,A,cmdA);if(!first.ok)throw Error("fixture first "+name+JSON.stringify(first.error));
   const result=commit(first.model,[first.changeset],head.revision,sessions?.actor??B,cmdB,sessions?.client??B.id);
   const actual=result.ok?"accepted":result.error.code;
   const desired=conflict?"conflict":"accepted";
   const firstReplay=canonicalJson(applyChangeset(head,first.changeset))===canonicalJson(first.model);
   const secondReplay=!result.ok||canonicalJson(applyChangeset(first.model,result.changeset))===canonicalJson(result.model);
   const authoredMatches=(cmd:Command, cs:Changeset,before:ModelState)=>{
     if(cmd.type!=="set_parameters"&&cmd.type!=="set_element_values")return false;
     const prefix=cmd.type==="set_parameters"&&cmd.scope==="type"?"typeValues.":"values.";
     return Object.entries(cmd.values??{}).every(([k,v])=>{
       const noOpClear=cmd.type==="set_parameters"&&v===null&&!Object.hasOwn(read(before),k);
       const matching=cs.authored.filter(w=>w.field===prefix+k);
       return noOpClear?matching.length===0:matching.some(w=>w.value===v);
     });
   };
   const firstWrites=authoredMatches(cmdA,first.changeset,head),secondWrites=!result.ok||authoredMatches(cmdB,result.changeset,first.model);
   const applyValues=(prior:Record<string,unknown>,cmd:Command)=>{const next={...prior};if(cmd.type==="set_parameters"||cmd.type==="set_element_values")for(const [k,v] of Object.entries(cmd.values??{})){if(v===null)delete next[k];else next[k]=v;}return next;};
   const wantFirst=applyValues(read(head),cmdA),wantTerminal=conflict?wantFirst:applyValues(wantFirst,cmdB);
   const valuesCorrect=canonicalJson(read(first.model))===canonicalJson(wantFirst)&&canonicalJson(read(result.ok?result.model:first.model))===canonicalJson(wantTerminal);
   const passed=actual===desired&&firstReplay&&secondReplay&&firstWrites&&secondWrites&&valuesCorrect;
   if(!passed)failures++;
   if(!passed)failed.push({name,actual,desired,firstWrites,secondWrites,firstReplay,secondReplay,valuesCorrect});
  }
  for(const scope of ["instance","type"] as const){
   const head=setup(scope), keys=scope==="type"?["ta","tb"] as const:["ia","ib"] as const, [a,b]=keys;
   const p=(key:string,v:string|null):Command=>({type:"set_parameters",id:"p",scope,values:{[key]:v}});
   const read=(m:ModelState)=>scope==="type"?typeOf(m).definition.typeValues:partOf(m).values;
   const cases:[string,Command,Command,boolean][]=[
     ["same key competing populated",p(a,"a1"),p(a,"a2"),true],
     ["same key same value",p(a,"a1"),p(a,"a1"),false],
     ["distinct populated",p(a,"a1"),p(b,"b1"),false],
     ["clear then stale write",p(a,null),p(a,"a2"),true],
     ["write then stale clear",p(a,"a1"),p(a,null),true],
     ["both clear",p(a,null),p(a,null),false],
     ["clear then distinct",p(a,null),p(b,"b1"),false],
     ["distinct then clear",p(b,"b1"),p(a,null),false],
   ];
   for(const [name,c1,c2,conflict] of cases)run(scope+" "+name,head,c1,c2,conflict,read);
   const absent=scope==="type"?"tc":"ic";
   run(scope+" absent fallback clear then write",head,p(absent,null),p(absent,"c1"),false,read);
   run(scope+" same actor separate client clear then write",head,p(a,null),p(a,"a2"),true,read,{actor:A,client:"other-tab"});
   run(scope+" same actor same client clear then write",head,p(a,null),p(a,"a2"),false,read,{actor:A,client:A.id});
   const clear=commit(head,[],head.revision,A,p(a,null));if(!clear.ok)throw Error("clear fixture refused");
   const part=partOf(clear.model), def=typeOf(clear.model).definition;
   const effective=paramValue(def,part.values,a), absentEffective=paramValue(def,part.values,absent);
   const undone=commit(clear.model,[],clear.model.revision,A,{type:"undo",revision:clear.changeset.revision},A.id,[clear.changeset]);
   if(!undone.ok)throw Error("undo refused "+JSON.stringify(undone.error));
   const redone=commit(undone.model,[],undone.model.revision,A,{type:"undo",revision:undone.changeset.revision},A.id,[clear.changeset,undone.changeset]);
   if(!redone.ok)throw Error("redo refused "+JSON.stringify(redone.error));
   const undoReplay=canonicalJson(applyChangeset(clear.model,undone.changeset))===canonicalJson(undone.model);
   const redoReplay=canonicalJson(applyChangeset(undone.model,redone.changeset))===canonicalJson(redone.model);
   const passed=effective==="defaultA"&&absentEffective==="defaultC"&&canonicalJson(read(head))===canonicalJson(read(undone.model))&&canonicalJson(read(clear.model))===canonicalJson(read(redone.model))&&undoReplay&&redoReplay;
   count++;if(!passed)failures++;if(!passed)failed.push({name:scope+" clear fallback undo redo",effective,absentEffective,undoReplay,redoReplay});
  }
  // A synthetic saved straight and connected cap, not a route-authoring claim.
  {
   const head=setup("fitting"),size={shape:"rect",width:200,height:200} as const;
   const meta={version:1,authoredRev:{},partition:{level:"L1"}};
   const system={...meta,id:"sys",kind:"mep_system",domain:"duct",systemKind:"supply_air",name:"Air",values:{}};
   const straight={...meta,id:"s",kind:"run_segment",domain:"duct",systemId:"sys",levelId:"L1",start:{x:2000,y:1000,z:1000},end:{x:3000,y:1000,z:1000},size,links:{end:{elementId:"cap",port:"a"}},branches:[],flow:0,values:{}};
   const cap={...meta,id:"cap",kind:"run_fitting",fittingType:"cap",label:"Cap",domain:"duct",systemId:"sys",levelId:"L1",position:{x:3000,y:1000,z:1000},ports:[{id:"a",position:{x:3000,y:1000,z:1000},direction:{x:-1,y:0,z:0},size,link:{elementId:"s",port:"end"}}],values:{"material.uv_scale_u":1,"material.uv_scale_v":1}};
   const saved={...head,elements:{...head.elements,sys:system,s:straight,cap}} as unknown as ModelState;
   expect(validateModel(saved)).toEqual([]);
   const a="material.uv_scale_u",b="material.uv_scale_v";
   const p=(key:string,value:number|null):Command=>({type:"set_element_values",elementIds:["cap"],values:{[key]:value}});
   const read=(m:ModelState)=>{const el=m.elements.cap;if(el?.kind!=="run_fitting")throw Error("missing cap");return el.values??{};};
   for(const [name,c1,c2,conflict] of [
     ["same key competing populated",p(a,2),p(a,3),true],
     ["same key same value",p(a,2),p(a,2),false],
     ["distinct populated",p(a,2),p(b,3),false],
     ["clear then stale write",p(a,null),p(a,3),true],
     ["write then stale clear",p(a,2),p(a,null),true],
     ["both clear",p(a,null),p(a,null),false],
     ["clear then distinct",p(a,null),p(b,3),false],
     ["distinct then clear",p(b,3),p(a,null),false],
   ] as [string,Command,Command,boolean][])run("fitting "+name,saved,c1,c2,conflict,read);
  }

  // A removal made by undo must also carry the key's absent value in authored metadata.
  for (const scope of ["instance","type"] as const) {
    const head=setup("undo-tombstone-"+scope);
    const a=scope==="type"?"ta":"ia", c=scope==="type"?"tc":"ic";
    const p=(key:string,value:string|null):Command=>({type:"set_parameters",id:"p",scope,values:{[key]:value}});
    const key=(k:string)=> (scope==="type"?"typeValues.":"values.")+k;
    const step=(h:ModelState,cmd:Command,history:Changeset[]=[])=>{
      const r=commit(h,[],h.revision,A,cmd,A.id,history);
      if(!r.ok)throw Error(JSON.stringify(r.error));return r;
    };
    const added=step(head,p(c,"c1"));
    const undone=step(added.model,{type:"undo",revision:added.changeset.revision},[added.changeset]);
    const cleared=step(head,p(a,null));
    const restored=step(cleared.model,{type:"undo",revision:cleared.changeset.revision},[cleared.changeset]);
    const redone=step(restored.model,{type:"undo",revision:restored.changeset.revision},[cleared.changeset,restored.changeset]);
    for (const [name,before,after,k] of [["add then undo",added,undone,c],["clear undo redo",restored,redone,a]] as const) {
      const stale=commit(after.model,[after.changeset],before.model.revision,B,p(k,"competing"));
      const same=commit(after.model,[after.changeset],before.model.revision,A,p(k,"same"),A.id);
      const tombstone=after.changeset.authored.some(w=>w.field===key(k)&&w.value===null);
      const replay=canonicalJson(applyChangeset(before.model,after.changeset))===canonicalJson(after.model);
      const passed=tombstone&&!stale.ok&&stale.error.code==="conflict"&&same.ok&&replay;
      count++;if(!passed)failures++;
      if(!passed)failed.push({name:scope+" "+name,tombstone,stale:stale.ok?"accepted":stale.error.code,same:same.ok,replay});
    }
  }
  for (const scope of ["instance","type"] as const) {
    const head=setup("batch-"+scope);
    const a=scope==="type"?"ta":"ia";
    const key=(scope==="type"?"typeValues.":"values.")+a;
    const set=(value:string|null):Extract<Command,{type:"set_parameters"}>=>({type:"set_parameters",id:"p",scope,values:{[a]:value}});
    for (const [name,steps,final] of [["write then clear",[set("next"),set(null)],null],["clear then write",[set(null),set("next")],"next"]] as const) {
      const first=commit(head,[],head.revision,A,{type:"batch_edits",commands:[...steps]});
      if(!first.ok)throw Error(JSON.stringify(first.error));
      const stale=commit(first.model,[first.changeset],head.revision,B,set("competing"));
      const authored=first.changeset.authored.filter(w=>w.field===key);
      const passed=authored.length===1&&authored[0]?.value===final&&!stale.ok&&stale.error.code==="conflict"&&canonicalJson(applyChangeset(head,first.changeset))===canonicalJson(first.model);
      count++;if(!passed){failures++;failed.push({name:scope+" batch "+name,authored,stale:stale.ok?"accepted":stale.error.code});}
    }
  }
  expect(count).toBe(40);
  expect(failed).toEqual([]);
  expect(failures).toBe(0);
});
