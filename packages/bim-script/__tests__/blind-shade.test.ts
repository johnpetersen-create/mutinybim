/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { checkDeclaredFlexPaveWitness, flexBlindFixture, flexShadeFixture, proveFlexPave } from "@permitzip/bim-moves";
import { qty } from "@permitzip/bim-units";
import { checks, kitDeclarations, kitExample, lintScript, runScript, searchReference, sliceModel, units, type FlexPaveInput } from "../src";
import { typeCheck } from "./support/type-check";
import example from "../examples/check-blind-shade";

jest.mock("@permitzip/bim-moves", () => {
  const actual: typeof import("@permitzip/bim-moves") = jest.requireActual("@permitzip/bim-moves");
  return { ...actual, proveFlexPave: jest.fn(actual.proveFlexPave) };
});
const mm=units.mm;
const input: FlexPaveInput={kind:"blind",driver:[[0,8],[0,1]],obstacles:[[[mm(100),mm(120)],[mm(0),mm(200)]]],folds:8,layer:mm(4),foldReach:mm(22),deployed:mm(200),halfDepth:mm(16),allowance:mm(1),heightLimit:mm(52),maxDepth:4};
const shade: FlexPaveInput={kind:"shade",driver:[[mm(15),mm(22)],[mm(120),mm(130)]],obstacles:[[[mm(50),mm(70)],[mm(0),mm(200)]]],folds:1,layer:mm(0),foldReach:mm(0),deployed:mm(0),halfDepth:mm(12),allowance:mm(2),heightLimit:mm(130),maxDepth:4};
const clone = <T>(v:T):T => JSON.parse(JSON.stringify(v));
it("finds and replays the public blind/shade script check", async()=>{
  expect(searchReference("checks.blindShade",3).map(x=>x.name)).toContain("checks.blindShade");
  expect(kitDeclarations()).toContain("export type FlexPaveInput");
  expect(kitDeclarations()).toContain("export type FlexPaveCheck");
  const answer=await checks.blindShade(input);
  expect(answer.check).toEqual({ok:true,verdict:"met",stop:"certified"});
  expect(await checks.blindShade(input,{witness:JSON.parse(JSON.stringify(answer.witness))})).toEqual(answer);
  expect((await checks.blindShade({...input,heightLimit:mm(40)})).check).toMatchObject({ok:true,verdict:"short",stop:"height-violation"});
  expect((await checks.blindShade({...input,obstacles:[[[mm(0),mm(3)],[mm(0),mm(3)]]]})).check).toMatchObject({ok:true,verdict:"not_proven",stop:"outer-overlap"});
  // Stale evidence is refused, not silently recalculated to the short answer.
  expect(await checks.blindShade({...input,heightLimit:mm(40)},{witness:answer.witness})).toEqual({witness:null,check:{ok:false,reason:"stale"}});
});
it("normalizes dimensioned declarations to the exact native receipt and refuses SI bare quantities", async()=>{
  const native=jest.mocked(proveFlexPave);
  const blind=await checks.blindShade(input), pleated=await checks.blindShade(shade);
  expect(blind.witness).toEqual(proveFlexPave(flexBlindFixture));
  expect(pleated.witness).toEqual(proveFlexPave(flexShadeFixture));
  const equivalent={...input,heightLimit:units.m(0.052),halfDepth:units.m(0.016)};
  expect(await checks.blindShade(equivalent,{witness:clone(blind.witness)})).toEqual(blind);
  // Those coherent SI values were formerly assignable to raw mm inputs.
  // Misreading them makes a physically too-tall blind appear to meet.
  const rawShort={...flexBlindFixture,layer:qty("length",4,"mm"),foldReach:qty("length",22,"mm"),heightLimit:40};
  expect(checkDeclaredFlexPaveWitness(proveFlexPave(rawShort),rawShort)).toMatchObject({ok:true,verdict:"met"});
  expect((await checks.blindShade({...input,heightLimit:mm(40)})).check).toMatchObject({ok:true,verdict:"short"});
  native.mockClear();
  const raw=qty("length",52,"mm");
  expect(raw).toBeCloseTo(0.052,12);
  const read=jest.fn(()=>mm(52));
  for(const bad of [
    {...input,heightLimit:raw},{...input,heightLimit:units.of("time",52,"s")},
    {...input,layer:{kind:"length",value:Infinity}},
    {...input,obstacles:[[[100,120],[mm(0),mm(200)]]]},
    {...shade,driver:[[15,22],[120,130]]}, {...input,driver:[[mm(0),mm(8)],[0,1]]},
    {...input,extra:true}, {...input,heightLimit:{kind:"length",value:0.052,extra:true}},
    {...input,get heightLimit(){return read();}},
  ]){
    const request=bad as unknown as FlexPaveInput;
    expect(await checks.blindShade(request)).toMatchObject({witness:null,check:{ok:false,reason:"shape"}});
    expect(await checks.blindShade(request,{witness:blind.witness})).toMatchObject({witness:null,check:{ok:false,reason:"shape"}});
  }
  expect(read).not.toHaveBeenCalled();
  expect(native).not.toHaveBeenCalled();
  const fresh=clone(input), pending=checks.blindShade(fresh);
  (fresh.heightLimit as {value:number}).value=0;
  expect(await pending).toEqual(blind);
  const replay={witness:clone(blind.witness)}, pendingReplay=checks.blindShade(input,replay);
  (replay.witness as {storedDigest:string}).storedDigest="changed";
  expect(await pendingReplay).toEqual(blind);
});
it("does not solve or invoke getters when replay shape or evidence is malformed",async()=>{
  const answer=await checks.blindShade(input), w=answer.witness as Record<string,unknown>;
  const native=jest.mocked(proveFlexPave); native.mockClear();
  const read=jest.fn(()=>w);
  const nested=Object.defineProperty({...w},"travel",{enumerable:true,get(){read();return w.travel;}});
  const hidden=Object.defineProperty({...w},"extra",{enumerable:false,value:1});
  for(const replay of [{get witness(){return read();}},Object.create({witness:w}) as {witness:unknown},{witness:undefined},{witness:nested},{witness:hidden},{witness:w,extra:true},null as never,{} as never]){
    expect(await checks.blindShade(input,replay)).toMatchObject({witness:null,check:{ok:false}});
  }
  expect(read).not.toHaveBeenCalled();
  expect(native).not.toHaveBeenCalled();
});
it("runs the authored example as report-only and reports met, short and not proven",async()=>{
  const source=kitExample("check-blind-shade")!.source;
  expect(lintScript(source)).toEqual([]);
  expect(typeCheck(new Map([["/kit/bim-script.d.ts",kitDeclarations()],["/ex/check-blind-shade.ts",source]]))).toEqual([]);
  const empty:ModelState={modelId:"blind-shade-test",revision:0 as Revision,elements:{},connections:[],settings:DEFAULT_SETTINGS};
  const out=await runScript(example,{slice:sliceModel(empty,example.manifest.reads),values:{},scriptHash:"sha256:blind-shade-example"});
  expect(out.kind==="edits"?out.batches.flatMap(b=>b.commands):[]).toEqual([]);
  const reports=out.report?.map(({label,value})=>[label,value]);
  expect(reports).toEqual([
    ["Space meets",{verdict:"met",stop:"certified"}],
    ["40 mm interior",{verdict:"short",stop:"height-violation"}],
    ["40 mm end only",{verdict:"met",stop:"certified"}],
    ["Outer envelope only",{verdict:"not_proven",stop:"outer-overlap"}],
    ["Pleated shade meets",{verdict:"met",stop:"certified"}],
    ["Crossed rails",{verdict:"short",stop:"rail-order"}],
  ]);
  // G-449 shows these actual checked script reports, recorded rather than
  // inventing drawing geometry or treating an outer envelope as contact.
  const target=join(__dirname,"../../bim-first-party/src/seed/showcase-blind-shade.recorded.ts");
  const recorded=`// SPDX-License-Identifier: Apache-2.0\n// Recorded from check-blind-shade by blind-shade.test.ts. Do not edit by hand.\nexport const SHOWCASE_BLIND_SHADE = ${JSON.stringify(reports,null,2)} as const;\n`;
  if(process.env.UPDATE_GOLDEN==="1")writeFileSync(target,recorded);
  expect(readFileSync(target,"utf8").replace(/\r\n/g,"\n")).toBe(recorded);
});
