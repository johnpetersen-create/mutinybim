/** @jest-environment node */
import { canonicalJson, readModelSnapshot, asConnectionId, asElementId, commandSchema, validateModel, type ModelState, type RunFitting } from "@permitzip/bim-kernel";
import { showcaseWetNetwork } from "../src/seed/showcase-fp-wet";
import { readTree } from "../src/fp-schedule";
import { fixture, pin, run, applyCommand as apply } from "./fp-fixture";

function setK(m: ModelState, fittingId: string, c: number) {
  return apply(m,{ type:"set_fitting_coefficient", fittingId, role:"body", c,
    by:"Synthetic QA", at:"2026-01-01T00:00:00Z" });
}

function edit(m: ModelState, id: string, alter: (f: RunFitting) => RunFitting) {
  const f = m.elements[id];
  if (f?.kind !== "run_fitting") throw Error("Missing fitting " + id);
  return { ...m, elements:{ ...m.elements,[id]:alter(f) } };
}

function valve(family = "pipe.valve.study_gate") {
  return apply(fixture(1350),{ type:"place_run_accessory", accessoryId:"v", segmentId:"fp-s1",
    atMm:1000, family, params:{ valve_state:"open" } });
}

test.each(["pipe.valve.study_gate","pipe.valve.study_ball"])("native open %s needs authored K", family => {
  const m = valve(family);
  expect(run(m)).toHaveProperty("refused",expect.stringMatching(/AUTHORED_BODY_K_REQUIRED/));
  const ready = setK(m,"v",2);
  expect(validateModel(ready)).toEqual([]);
  const result = run(ready);
  expect(result).toMatchObject({audit:{fittings:[{id:"v",family,state:"open",hostStationMm:1000,
    coefficient:{role:"body",c:2,by:"Synthetic QA"}}]}});
  expect(result).toHaveProperty("rows.0.fittings.0",expect.objectContaining({
    id:"v",kind:"valve",k:2,referenceIn:expect.closeTo(26.645/25.4,4),psi:expect.any(Number),
  }));
  expect(run(setK(ready,"v",0))).toHaveProperty("rows.0.fittings.0.psi",0);
});

test("reject closed, unknown, relocated and non-study valves", () => {
  const m = setK(valve(),"v",2);
  expect(run(edit(m,"v",f => ({ ...f,params:{valve_state:"closed"} })))).toHaveProperty("refused",expect.stringMatching(/VALVE_CLOSED/));
  expect(run(edit(m,"v",f => ({ ...f,params:{} })))).toHaveProperty("refused",expect.stringMatching(/VALVE_UNKNOWN/));
  expect(run(edit(m,"v",f => ({ ...f,position:{...f.position,x:1001} })))).toHaveProperty("refused",expect.stringMatching(/station/));
  expect(run(edit(m,"v",f => ({ ...f,family:"pipe.valve.gate" })))).toHaveProperty("refused",expect.stringMatching(/Unsupported/));
});

test("reject invalid provenance, wrong path and out-of-range coefficients in persisted records", () => {
  const m = setK(valve(),"v",2);
  for (const change of [{by:"  "},{by:"\u200b"},{by:"QA\nB"},{by:" QA "},{note:"QA\u202e"},{at:"2026"},{role:"branch" as const},{c:-1},{c:101}]) {
    const malformed = edit(m,"v",f => {
      const ov = f.coefficientOverride;
      if (!ov) throw Error("Missing coefficient");
      return { ...f,coefficientOverride:{...ov,...change} };
    });
    expect(run(malformed)).toHaveProperty("refused",expect.stringMatching(/AUTHORED_BODY_K_REQUIRED/));
  }
});

// Retain the full-size head inlet at both ends of a smaller stretch. Port b
// is downstream at one reducer and upstream at the other.
function pair() {
  const resized = apply(fixture(1350),{ type:"resize_stretch", idPrefix:"rs", segmentIds:["fp-s2"],
    fromMm:1000,toMm:3000, size:{shape:"pipe",nominalMm:19.05,material:"black_steel",spec:"sch40"},
    transition:{family:"pipe.water.reducer",params:{joint:"threaded"}} });
  return setK(setK(resized,"rs-f1",0.4),"rs-f2",0.6);
}

test("native stretch references the incoming bore independently at both ends", () => {
  const m = pair();
  expect(validateModel(m)).toEqual([]);
  const result = run(m);
  for (const [id,k,mm] of [["rs-f1",0.4,26.645],["rs-f2",0.6,20.930]] as const) {
    expect(result).toHaveProperty("audit.fittings",expect.arrayContaining([expect.objectContaining({
      id,kind:"transition",family:"pipe.water.reducer",
    })]));
    expect(result).toHaveProperty("rows",expect.arrayContaining([expect.objectContaining({
      fittings:[expect.objectContaining({id,kind:"transition",k,referenceIn:expect.closeTo(mm/25.4,4)})],
    })]));
  }
});

test("reject displaced or stale native reducer and missing body K", () => {
  const m = pair();
  expect(run(edit(m,"rs-f1",f => ({ ...f,position:{ ...f.position,z:2501 } })))).toHaveProperty("refused",expect.stringMatching(/mismatch/));
  expect(run(edit(m,"rs-f1",f => ({ ...f,ports:f.ports.map(p => ({
    ...p,direction:{x:0,y:0,z:1},
  })) })))).toHaveProperty("refused",expect.stringMatching(/direction/));
  expect(run(edit(m,"rs-f1",f => ({ ...f,ports:f.ports.map(p => ({
    ...p,size:{shape:"pipe",nominalMm:12.7,material:"black_steel"},
  })) })))).toHaveProperty("refused",expect.stringMatching(/size/));
  expect(run(edit(m,"rs-f1",f => {
    const { coefficientOverride, ...rest } = f;
    expect(coefficientOverride).toBeDefined();
    return rest;
  }))).toHaveProperty("refused",expect.stringMatching(/AUTHORED_BODY_K_REQUIRED/));
});


test.each(["v","rs-f1","rs-f2"])("refuse malformed or incompatible saved fitting parameters at %s", id => {
  const m = id === "v" ? setK(valve(),"v",2) : pair();
  const badParams: readonly Record<string, string | number>[] = [{joint:"unlisted"}, {joint:"sweat"}, {takeout_mm:-1}, {bogus:3}, {end_type:"unknown.addon"}];
  for (const bad of badParams) {
    const changed = edit(m,id,f => ({...f,params:{...f.params,...bad}}));
    expect(run(changed)).toHaveProperty("refused",expect.stringMatching(/Fitting native compatibility/));
  }
});

test("a stored end type cannot conceal a contradictory joint", () => {
  const changed = edit(pair(),"rs-f1",f => ({...f,params:{...f.params,joint:"sweat",end_type:"plumbing_gas.threaded"}}));
  expect(run(changed)).toHaveProperty("refused",expect.stringMatching(/Fitting native compatibility/));
});

test("transition port offsets cannot accumulate across the connection", () => {
  const changed = edit(pair(),"rs-f1",f => ({...f,ports:f.ports.map((p,i) => ({
    ...p,position:{...p.position,x:p.position.x+(i ? 0.009 : -0.009)},
  }))}));
  expect(run(changed)).toHaveProperty("refused",expect.stringMatching(/Transition port mismatch/));
});


// The native writer refuses these containers. A fresh snapshot pin must not
// let a malformed persisted reducer silently inherit the family's defaults.
test("refuse malformed saved reducer parameter containers", () => {
  const m = pair();
  for (const params of [null, [], 0, false, ""]) {
    expect(commandSchema.safeParse({type:"swap_fitting", fittingId:"rs-f1", family:"pipe.water.reducer", params}).success).toBe(false);
    const changed = edit(m,"rs-f1",f => ({...f,params:params as unknown as RunFitting["params"]}));
    expect(run(changed)).toHaveProperty("refused",expect.stringMatching(/Fitting native compatibility/));
  }
  expect(run(m)).toHaveProperty("receipt");
});

test("reject ambiguous native endpoint claims from another system or separate connection graph", () => {
  const m = pair();
  const r = m.elements["fp-s2"];
  if (r?.kind !== "run_segment") throw Error("Expected incoming segment");
  const ghost = {...r, id:asElementId("ghost"), systemId:asElementId("other")};
  expect(run({...m,elements:{...m.elements,ghost}})).toHaveProperty("refused",expect.stringMatching(/Ambiguous fitting/));
  const c = {id:asConnectionId("wire"),a:{elementId:asElementId("rs-f1"),end:"a"},b:{elementId:asElementId("ghost"),end:"end"}};
  expect(run({...m,connections:[c]})).toHaveProperty("refused",expect.stringMatching(/Ambiguous fitting/));
});

test("require native port identity and numeric geometry even for fresh pins", () => {
  const m = pair();
  const r = m.elements["fp-s2"];
  if (r?.kind !== "run_segment") throw Error("Expected incoming segment");
  const renamed = edit(m,"rs-f1",f => ({...f,ports:f.ports.map(p=>p.id === "a" ? {...p,id:"c"} : p)}));
  const incoming = {...r,links:{...r.links,end:{elementId:asElementId("rs-f1"),port:"c"}}};
  expect(run({...renamed,elements:{...renamed.elements,[r.id]:incoming}})).toHaveProperty("refused");
  const invalid = edit(m,"rs-f1",f=>({...f,position:{...f.position,x:String(f.position.x) as unknown as number}}));
  expect(run(invalid)).toHaveProperty("refused");
  const badSide = edit(setK(valve(),"v",2),"v",f=>({...f,host:f.host && {...f.host,side:0 as 1}}));
  expect(run(badSide)).toHaveProperty("refused");
});

test("a same-revision change to K invalidates the old receipt", () => {
  const m = pair();
  const changed = {...setK(m,"rs-f1",0),revision:m.revision};
  expect(run(changed,pin(m))).toHaveProperty("refused",expect.stringMatching(/STALE_SNAPSHOT/));
  expect(run(changed)).toHaveProperty("audit.fittings",expect.arrayContaining([
    expect.objectContaining({id:"rs-f1",k:0,psi:0}),
  ]));
});

test("FP-607 survives snapshot replay and agrees with SI velocity head at each incoming bore", () => {
  let m = apply(fixture(0),{type:"create_level",levelId:"L1",name:"Level 1",elevationMm:3000});
  for (const command of showcaseWetNetwork("fp607")) m = apply(m,command);
  const reopened = readModelSnapshot(canonicalJson(m),"FP-607");
  expect(validateModel(reopened)).toEqual([]);
  const report = readTree(reopened,"sys-fp607");
  expect(report).toEqual(readTree(m,"sys-fp607"));
  expect(report.audit.junctions[0]?.loss).toBe("tee loss omitted");
  expect(report.audit.fittings).toHaveLength(3);
  for (const [id,k,mm] of [["fp607-valve",2,26.645],["fp607-size-f1",0.4,26.645],["fp607-size-f2",0.6,20.93]] as const) {
    const body = report.audit.fittings?.find(b => b.id === id);
    if (!body) throw Error("Missing " + id);
    expect(body.k).toBe(k);
    expect(body.referenceIn).toBeCloseTo(mm/25.4,6);
    const q = report.rows[body.section]!.flowGpm * 0.003785411784 / 60;
    const velocity = q / (Math.PI * (mm / 2000) ** 2);
    const psi = k * 1000 * velocity ** 2 / (2 * 6894.757293);
    // The native model rounds its US velocity and water-column factors.
    const fpsPerGpm = 0.003785411784 / 60 / (Math.PI * 0.0127 ** 2) / 0.3048;
    const psiPerFoot = 1000 * 9.80665 * 0.3048 / 6894.757293;
    const conversion = (0.4085 / fpsPerGpm) ** 2 * (0.433 / psiPerFoot) * (9.80665 / 0.3048 / 32.174);
    expect(body.psi).toBeCloseTo(psi * conversion,12);
  }
});
