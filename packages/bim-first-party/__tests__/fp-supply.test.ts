/** @jest-environment node */
import { commandSchema, executeCommand, validateModel, withUpgradePolicy, canonicalJson, readModelSnapshot, type ModelState } from "@permitzip/bim-kernel";
import { WHOLE_MODEL_READ_SCOPE as full } from "@permitzip/bim-kernel/packs";
import { FP_PREPARE_SUPPLY, readTree } from "../src/fp-schedule";
import { evaluateFpSupply, fpSupplyCommand } from "../src/fp-supply";
import { fpTeeCommand } from "../src/fp-tee";
import { applyCommand as apply, fixture, pin, read as schedule, run } from "./fp-fixture";

const reopen = (m: ModelState): ModelState => JSON.parse(JSON.stringify(m));
const base = fixture(1000);
const data = { staticPsi: 80, residualPsi: 40, residualGpm: 100, source: "Synthetic test A" };
const cmd = fpSupplyCommand(base, "s", data);
const placed = apply(base, cmd);
const read = (m: ModelState, q = 50, p = 60) => evaluateFpSupply(m,"s",q,p);

test("the marker supplies two points at the entry datum without changing the run", () => {
  expect(read(base)).toBeNull();
  expect(placed.elements["fp-s1"]).toEqual(base.elements["fp-s1"]);
  const marker = placed.elements[cmd.partId], feed = placed.elements["fp-s1"];
  if (marker?.kind !== "part" || feed?.kind !== "run_segment") throw Error("Missing marker or feed");
  expect(marker.offsetMm).toEqual(feed.start.z);
  expect(()=>read({...placed,elements:{...placed.elements,[marker.id]:{...marker,offsetMm:feed.start.z-1000}}})).toThrow(/SUPPLY_BINDING/);
  expect(read(placed, 0)).toMatchObject({ ...data, id:cmd.partId, entryId:"fp-s1", systemId:"s", availablePsi:80, marginPsi:20 });
  expect(read(placed)).toMatchObject({ status:"evaluated" });
  expect(read(placed)?.availablePsi).toBeCloseTo(80 - 40 / 2 ** 1.852, 10);
  expect(read(placed, 100)).toMatchObject({ availablePsi:40, marginPsi:-20 });
  expect(read(placed, 100.00001)).toMatchObject({ status:"above_range", availablePsi:null, marginPsi:null });
});

test("editing a native instance persists the new curve on JSON reopen", () => {
  const edited = apply(placed, { type:"set_parameters",scope:"instance",id:cmd.partId,values:{ fp_residual_psi:50 } });
  expect(read(reopen(edited),100)).toMatchObject({ residualPsi:50,availablePsi:50,marginPsi:-10 });
  expect(read(placed,100)?.availablePsi).toBe(40);
});

test("refuse ambiguous, moved, orphaned and incorrectly bound study records", () => {
  const duplicate = apply(placed, { ...cmd,partId:"extra",partType:undefined,position:{x:400,y:200} });
  expect(() => read(duplicate)).toThrow(/SUPPLY_BINDING/);
  const marker = placed.elements[cmd.partId];
  if (marker?.kind !== "part") throw Error("Missing supply marker");
  const removed = { ...placed.elements };
  delete removed[cmd.partId];
  expect(() => read({ ...placed, elements:removed })).toThrow(/SUPPLY_BINDING/);
  for (const patch of [{ offsetMm:marker.offsetMm + 10 }, { id:marker.levelId }]) {
    expect(() => read({ ...placed,elements:{ ...placed.elements,[cmd.partId]:{ ...marker,...patch } } })).toThrow();
  }
  for (const values of [{ fp_supply_system:"other" },{ fp_supply_entry:"wrong" },{ fp_supply_source:"A\nB" },{ fp_residual_psi:85 }]) {
    const changed = apply(placed,{ type:"set_parameters",scope:"instance",id:cmd.partId,values });
    expect(() => read(changed)).toThrow(/SUPPLY_/);
  }
});

test("a stale or incompatible supply type cannot silently change units", () => {
  const type = placed.elements[cmd.typeId];
  if (type?.kind !== "part_type") throw Error("Missing supply type");
  const definition = type.definition;
  const params = definition.instanceParams.filter(f => f.name !== "fp_static_psi");
  for (const instanceParams of [params, [...params,...params], definition.instanceParams.map(f =>
    f.name === "fp_static_psi" ? { ...f,unit:"gpm" as const } : f)]) {
    const wrong = { ...type,definition:{...definition,instanceParams} };
    expect(() => read({ ...placed,elements:{ ...placed.elements,[type.id]:wrong } })).toThrow(/SUPPLY_FIELD/);
  }
});

test("reject invalid study points, provenance and demand", () => {
  for (const patch of [{staticPsi:40},{residualPsi:-1},{residualGpm:0},{staticPsi:Infinity},
    {residualGpm:NaN},{source:""},{source:"A\nB"}]) {
    expect(() => fpSupplyCommand(base,"s",{...data,...patch})).toThrow(/SUPPLY_/);
  }
  for (const bad of [-1,NaN,Infinity]) {
    expect(() => read(placed,bad)).toThrow(/SUPPLY_DEMAND/);
    expect(() => read(placed,10,bad)).toThrow(/SUPPLY_DEMAND/);
  }
});

test("native study uses full solved demand without modifying hydraulic rows", () => {
  const original = run(base);
  const result = run(placed);
  if (!original || typeof original !== "object" || !("totalGpm" in original) ||
      typeof original.totalGpm !== "number" || !("entryPsi" in original) ||
      typeof original.entryPsi !== "number" || !("rows" in original)) throw Error("Expected a solved wet tree");
  expect(original).not.toHaveProperty("audit.supplyCurve");
  const available = data.staticPsi - (data.staticPsi - data.residualPsi) *
    (original.totalGpm / data.residualGpm) ** 1.852;
  expect(result).toMatchObject({
    entryPsi: original.entryPsi, totalGpm: original.totalGpm, rows: original.rows,
    audit: { supplyCurve: { ...data, status:"evaluated", entryId:"fp-s1",
      availablePsi:available, marginPsi:null, modeledMarginPsi:available-original.entryPsi,
      marginBasis:"modeled_losses_only_tee_losses_omitted", omittedTeeIds:["tee-b-f1"] } },
  });
  const limited = apply(placed, {type:"set_parameters",scope:"instance",id:cmd.partId,values:{fp_residual_gpm:1}});
  expect(run(limited)).toHaveProperty("audit.supplyCurve",expect.objectContaining({
    status:"above_range", availablePsi:null, marginPsi:null, modeledMarginPsi:null,
    marginBasis:"modeled_losses_only_tee_losses_omitted", omittedTeeIds:["tee-b-f1"],
  }));
  expect(run(reopen(placed))).toEqual(result);
});

test("reject misidentified, inactive or port-bearing markers even after JSON edits", () => {
  const part = placed.elements[cmd.partId], type = placed.elements[cmd.typeId];
  if (part?.kind !== "part" || type?.kind !== "part_type") throw Error("Expected marker");
  for (const patch of [
    { planned:true }, {deleted:true}, {host:{id:"fp-s1"}}, {position:{x:"0",y:0}},
    {levelId:"missing"}, {links:{inlet:{elementId:"fp-s1",port:"start"}}},
    {values:{...part.values,fp_unknown:1}},
    {values:{...part.values,fp_supply_source:"A\u2028B"}},
    {values:{...part.values,fp_supply_entry:"wrong"}},
    {values:{...part.values,fp_supply_system:"wrong"}},
  ]) {
    const copy = reopen(placed);
    Object.assign(copy.elements[part.id]!,patch);
    expect(run(copy)).toHaveProperty("refused");
  }
  for (const patch of [
    {typeValues:{fp_static_psi:38}}, {connectors:[{id:"out"}]},
    {source:{kind:"script",key:"fp.study.supply",version:"2"}},
    {instanceParams:type.definition.instanceParams.map(p => ({...p,formula:"10"}))},
  ]) {
    const copy = reopen(placed);
    const altered = copy.elements[type.id];
    if (altered?.kind !== "part_type") throw Error("Missing marker type");
    Object.assign(altered.definition,patch);
    expect(run(copy)).toHaveProperty("refused");
  }
  const removed = { ...placed, elements:{ ...placed.elements } };
  delete removed.elements[part.id];
  expect(run(removed)).toHaveProperty("refused");
  const stray = reopen(base);
  Object.assign(stray.elements,{stray:{...part,id:"stray",typeId:"unknown",values:{fp_residual_psi:45}}});
  expect(run(stray)).toHaveProperty("refused");
  expect(() => fpSupplyCommand(placed,"s",data)).toThrow(/SUPPLY_BINDING/);
});

test("reject abnormal interpolation and never extrapolate at positive excess flow", () => {
  expect(() => read(placed,Number.MIN_VALUE)).toThrow(/SUPPLY_RANGE/);
  expect(read(placed,100+Number.EPSILON*100)).toMatchObject({
    status:"above_range",availablePsi:null,marginPsi:null,
  });
});


test("an explicit zero tee pair preserves modeled margin; omitted loss never does", () => {
  const zero = apply(placed, fpTeeCommand(placed, "tee-b-f1", 0, 0, "Synthetic zero K"));
  const result = run(zero);
  const zeroReopened = run(reopen(zero));
  expect(zeroReopened).toEqual(result);
  expect(result).toMatchObject({
    audit: { junctions: [{ id:"tee-b-f1",loss:"tee losses included" }], supplyCurve: {
      status:"evaluated", marginBasis:"all_supported_losses_modeled", omittedTeeIds:[],
      marginPsi:expect.any(Number), modeledMarginPsi:expect.any(Number),
    } },
  });
  const omitted = run(placed);
  if (!omitted || typeof omitted !== "object" || !("audit" in omitted) || !result || typeof result !== "object" || !("audit" in result))
    throw Error("Expected both modeled loss studies");
  const a = omitted.audit as {supplyCurve:{marginPsi:number|null;modeledMarginPsi:number|null}};
  const b = result.audit as {supplyCurve:{marginPsi:number|null;modeledMarginPsi:number|null}};
  expect(a.supplyCurve.marginPsi).toBeNull();
  expect(a.supplyCurve.modeledMarginPsi).toEqual(b.supplyCurve.modeledMarginPsi);
  expect(b.supplyCurve.marginPsi).toEqual(b.supplyCurve.modeledMarginPsi);
});

test("the last in-range increment preserves the sign of a supply deficit", () => {
  const m = apply(base,fpSupplyCommand(base,"s",{...data,staticPsi:1e18,residualPsi:1,residualGpm:1}));
  const result = read(m,1-Number.EPSILON/2,230);
  expect(result?.availablePsi).toBeCloseTo(206.613304160579,8);
  expect(result?.marginPsi).toBeLessThan(0);
});

test("reject substituted marker identity even with unchanged unit declarations", () => {
  for (const patch of [{familyName:"Other"},{typeName:"Other"}]) {
    const copy = reopen(placed);
    const type = copy.elements[cmd.typeId];
    if (type?.kind !== "part_type") throw Error("Missing marker type");
    Object.assign(type.definition,patch);
    expect(() => read(copy)).toThrow(/SUPPLY_TYPE/);
  }
});

test("positive subnormal study points are outside the calculation range", () => {
  for (const patch of [{residualGpm:Number.MIN_VALUE},{residualPsi:Number.MIN_VALUE},
    {staticPsi:Number.MIN_VALUE,residualPsi:0}])
    expect(() => fpSupplyCommand(base,"s",{...data,...patch})).toThrow(/SUPPLY_/);
});

test("a supply reference cannot act as a service connection or pipe support", () => {
  for (const patch of [{served:{inlet:"phantom"}},{feeds:["phantom"]},
    {supportedRunId:"fp-s1"},{straightSlider:{}}]) {
    const copy = reopen(placed);
    Object.assign(copy.elements[cmd.partId]!,patch);
    expect(() => read(copy)).toThrow(/SUPPLY_BINDING/);
  }
});

test("both native connection directions invalidate a pinned margin even with unchanged elements", () => {
  const before = apply(placed,fpTeeCommand(placed,"tee-b-f1",0.35,1.25,"Synthetic pair"));
  expect(run(before)).toHaveProperty("audit.supplyCurve.marginPsi",expect.any(Number));
  const target = {elementId:cmd.partId,end:"in"};
  const from = {elementId:"QA-1",end:"out"};
  for (const connections of [
    [{id:"edge",a:from,b:target}], [{id:"edge",a:target,b:from}],
    [{id:"edge",a:from,b:{elementId:cmd.typeId,end:"in"}}],
    [{id:"edge",a:{elementId:"fp-s1",end:"start"},b:from}],
  ]) {
    const m = Object.assign({...before},{connections});
    const raw = canonicalJson(m);
    expect(run(m,pin(before))).toHaveProperty("refused",expect.stringMatching(/^STALE_SNAPSHOT/));
    expect(run(m)).toHaveProperty("refused",expect.stringMatching(/^SUPPLY_BINDING/));
    expect(canonicalJson(m)).toBe(raw);
  }
  // Isolate missing connection evidence from the tee marker's own refusal.
  for (const connections of [[{id:"edge",a:from}],null]) {
    const malformed = Object.assign({...placed},{connections});
    expect(run(malformed)).toHaveProperty("refused",
      expect.stringMatching(connections === null ? /^INCOMPLETE_SCOPE/ : /^SUPPLY_BINDING/));
    expect(() => read(malformed)).toThrow(/SUPPLY_BINDING/);
  }
  const missing = reopen(placed);
  Reflect.deleteProperty(missing,"connections");
  expect(run(missing)).toHaveProperty("refused",expect.stringMatching(/^INCOMPLETE_SCOPE/));
  expect(() => read(missing)).toThrow(/SUPPLY_BINDING/);
  expect(schedule?.run(before,pin(before),{complete:true,holdsAll:k => k !== "service_link"}))
    .toHaveProperty("refused",expect.stringMatching(/^INCOMPLETE_SCOPE/));
  expect(run(reopen(before))).toEqual(run(before));
});

test("a foreign pipe, part, fitting or service cannot point back to the supply", () => {
  const target = {elementId:cmd.partId,port:"fake"};
  for (const added of [
    {kind:"run_segment",systemId:"other",links:{start:target},branches:[]},
    {kind:"run_segment",systemId:"other",links:{end:{elementId:"fp-s1",port:"start"}},branches:[]},
    {kind:"run_fitting",systemId:"other",ports:[{link:target}]},
    {kind:"part",typeId:"QA-1-type",values:{},links:{inlet:target}},
    {kind:"service_link",source:target,members:[]},
    {kind:"service_link",source:{elementId:"elsewhere"},members:[{elementId:cmd.partId,connector:"inlet"}]},
    {kind:"mep_system",entryId:"fp-s1"},
  ]) {
    const m = reopen(placed);
    Object.assign(m.elements,{external:{...added,id:"external"}});
    expect(run(m)).toHaveProperty("refused",expect.stringMatching(/^SUPPLY_BINDING/));
  }
});

test("a supply command copies strict plain data without evaluating the source", () => {
  let calls = 0;
  const getter = { ...data, get source() { calls++; return data.source; } };
  for (const input of [getter, Object.defineProperty({...data},"hidden",{value:true}),
    {...data,[Symbol("extra")]:true}, {...data,extra:1}]) {
    expect(() => fpSupplyCommand(base,"s",input)).toThrow(/SUPPLY_POINTS/);
  }
  expect(calls).toBe(0);
});

test("supply authoring and direct evaluation refuse a native load point at the recorded entry", () => {
  const command = {type:"create_load_point",points:[{hostId:"fp-s1",port:"start",values:{gpm_fixed:25}}]};
  const occupied = apply(base,command);
  expect(() => fpSupplyCommand(occupied,"s",data)).toThrow(/SUPPLY_ENTRY/);
  const marked = apply(placed,command);
  expect(() => read(marked)).toThrow(/SUPPLY_ENTRY/);
  expect(run(marked)).toHaveProperty("refused",expect.stringContaining("Unsupported load point lp:fp-s1:start on fp-s1 start"));
  expect(() => fpSupplyCommand(base,"s",data)).not.toThrow();
});

test("saved supply markers must remain native, disconnected study records", () => {
  const marker = placed.elements[cmd.partId], type = placed.elements[cmd.typeId];
  if (marker?.kind !== "part" || type?.kind !== "part_type") throw Error("Missing study");
  const check = (id: string, patch: object) => {
    const saved = canonicalJson({...placed,elements:{...placed.elements,[id]:{...placed.elements[id],...patch}}});
    const model = readModelSnapshot(saved,"malformed supply");
    expect(() => read(model)).toThrow(/SUPPLY_/);
    expect(run(model)).toHaveProperty("refused",expect.stringMatching(/^SUPPLY_/));
    expect(canonicalJson(model)).toBe(saved);
  };
  for (const key of ["links","served","host","straightSlider","planned","supportedRunId","feeds"]) {
    for (const bad of [null,false,0,"",key === "feeds" ? {} : []]) check(marker.id,{[key]:bad});
  }
  for (const bad of [{mark:null},{rotationDeg:"0"},{supportedRunId:"fp-s1"}]) check(marker.id,bad);
  for (const bad of [{typeValues:[]},{typeParams:""},{connectors:""},{geometry:false},{tagFields:0}]) {
    check(type.id,{definition:{...type.definition,...bad}});
  }
  const empty = {...placed,elements:{...placed.elements,[marker.id]:{...marker,links:{},served:{},feeds:[]}}};
  expect(read(empty)).toEqual(read(placed));
  expect(run(empty)).toHaveProperty("receipt");
});

test("native load movement to and from the entry changes supply eligibility after reopen", () => {
  const save = (m: ModelState) => readModelSnapshot(canonicalJson(m),"supply occupancy");
  const route = {type:"route_run",idPrefix:"other",levelId:"deck",domain:"pipe",elevationMm:2500,
    system:{id:"other-system",kind:"fire_protection_wet",name:"Other"},
    size:{shape:"pipe",nominalMm:25.4,material:"black_steel",spec:"sch40"},
    points:[{x:0,y:10000},{x:6000,y:10000}]};
  const load = {type:"create_load_point",points:[{hostId:"other-s1",port:"start",values:{gpm_fixed:25}}]};
  const id = "lp:other-s1:start";
  const move = {type:"move_load",loadId:id,to:{kind:"run_end",hostId:"fp-s1",port:"start"}};
  const remove = {type:"delete_load_points",loadPointIds:[id]};
  const checkFree = (m: ModelState) => {
    expect(() => fpSupplyCommand(m,"s",data)).not.toThrow();
    const marked = save(apply(m,cmd));
    expect(read(marked)).toEqual(read(placed));
    expect(run(marked)).toHaveProperty("receipt");
  };
  const elsewhere = save(apply(apply(base,route),load));
  checkFree(base);
  checkFree(elsewhere);
  const occupied = save(apply(elsewhere,move));
  expect(() => fpSupplyCommand(occupied,"s",data)).toThrow(/SUPPLY_ENTRY/);
  const marked = save(apply(apply(elsewhere,cmd),move));
  expect(() => read(marked)).toThrow(/SUPPLY_ENTRY/);
  expect(run(marked)).toHaveProperty("refused",expect.stringContaining("load point"));
  checkFree(save(apply(occupied,remove)));
  const restored = save(apply(marked,remove));
  expect(read(restored)).toEqual(read(placed));
  expect(run(restored)).toHaveProperty("receipt");
});

test("prepare_supply requires a complete wet read and strictly snapshots the request", () => {
  const spec = {...data,systemId:"s"};
  const before = canonicalJson(base);
  let calls = 0;
  for (const input of [{...spec,residualGpm:0},{...spec,staticPsi:39},{...spec,source:" "},
    {...spec,systemId:"other"},{...spec,unknown:true},{...spec,get source(){ calls++; return "invalid"; }}]) {
    expect(FP_PREPARE_SUPPLY.run(base,input,full)).toHaveProperty("refused");
  }
  expect(calls).toBe(0);
  for (const missing of ["service_link","load_point","run_fitting","part_type"]) {
    expect(FP_PREPARE_SUPPLY.run(base,spec,{complete:true,holdsAll:k=>k!==missing}))
      .toHaveProperty("refused",expect.stringMatching(/^INCOMPLETE_SCOPE/));
  }
  const occupied = apply(base,{type:"create_load_point",points:[{hostId:"fp-s1",port:"start",values:{gpm_fixed:25}}]});
  expect(FP_PREPARE_SUPPLY.run(occupied,spec,full)).toHaveProperty("refused",expect.stringMatching(/^SUPPLY_ENTRY/));
  const result = FP_PREPARE_SUPPLY.run(base,spec,full);
  if (!("command" in result)) throw Error(result.refused);
  expect(canonicalJson(base)).toBe(before);
  expect(result.markerId).toBe(cmd.partId);
  const marked = apply(base,result.command);
  expect(run(marked)).toEqual(run(placed));
  expect(FP_PREPARE_SUPPLY.run(marked,spec,full)).toHaveProperty("refused");
});

test("a native load anchored or attached to the study marker invalidates a fresh hydraulic pin", () => {
  const marked = placed;
  const markerId = cmd.partId;
  const edit = (model: ModelState, command: unknown) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
    if (!result.ok) throw Error(result.error.message);
    return result.model;
  };
  const load = (anchor: unknown) => edit(marked, {
    type: "create_load", loads: [{ id: "load1", anchor, values: { gpm_fixed: 12 } }],
  });
  const anchored = load({ kind: "part", partId: markerId });
  const row = load({ kind: "none" });
  expect(run(row)).toHaveProperty("receipt");
  const attached = edit(row, { type: "attach_part_to_load_point", loadPointId: "load1", partId: markerId });
  for (const model of [anchored, attached]) {
    expect(validateModel(model)).toEqual([]);
    const saved = readModelSnapshot(canonicalJson(model),"supply study with load");
    expect(run(saved)).toHaveProperty("refused", expect.stringMatching(/^SUPPLY_BINDING/));
  }
});

test("tee and supply markers share one connection snapshot per read", () => {
  const model = apply(placed,fpTeeCommand(placed,"tee-b-f1",0.35,1.25,"Synthetic T1"));
  let reads = 0;
  const report = readTree({ ...model, get connections() { reads++; return model.connections; } },"s");
  expect(report.audit.teeLosses).toHaveLength(2);
  expect(report.audit.supplyCurve?.marginPsi).toEqual(expect.any(Number));
  expect(reads).toBe(1);
});
