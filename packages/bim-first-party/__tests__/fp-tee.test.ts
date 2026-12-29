/** @jest-environment node */
import { asElementId, collectBranchElements, commandSchema, executeCommand, withUpgradePolicy, canonicalJson, partTypeDefinitionSchema, readModelSnapshot, segmentLength3, validateModel, type ModelState } from "@permitzip/bim-kernel";
import { fpTeeCommand, readTee } from "../src/fp-tee";
import { readTree } from "../src/fp-schedule";
import { showcaseWetMarker, showcaseWetNetwork } from "../src/seed/showcase-fp-wet";
import { applyCommand as apply, fixture, pin, read, run } from "./fp-fixture";

const id = "tee-b-f1";
const markerId = "fp-tee-study-" + id;
const source = "Synthetic T1";
function mark(m: ModelState, main = 0.35, branch = 1.25) {
  return apply(m, fpTeeCommand(m,id,main,branch,source));
}

// Independent pressure-space balance for this fixture's two equal-rated heads.
// The branch has the longer path and the larger K, so it governs at 7 psi.
test.each([0,1000])("hydraulic_schedule charges each outgoing tee path once at deck %s mm", elevation => {
  const m = mark(fixture(elevation));
  expect(validateModel(m)).toEqual([]);
  const snapshot = canonicalJson(m);
  const tee = m.elements[id], marker = m.elements[markerId];
  if (tee?.kind!=="run_fitting" || !tee.host || marker?.kind!=="part") throw Error("Missing study");
  expect(marker.offsetMm).toBe(tee.position.z);
  expect(readTee(m,id)).toEqual({id:markerId,mainK:0.35,branchK:1.25,source});
  const length = (key:string) => {
    const pipe = m.elements[key];
    if (pipe?.kind!=="run_segment") throw Error("Missing pipe");
    return segmentLength3(pipe);
  };
  const common = tee.host.s, main = length("fp-s1") - common, branch = length("tee-b-s1") + length("fp-s2");
  const bore = 26.645/25.4;
  const friction = (q:number,mm:number) => 4.52 * (q/120)**1.852 * (mm/304.8) / bore**4.8704;
  const loss = (q:number,k:number) => 0.433*k*(0.4085*q/bore**2)**2/64.348;
  const sideQ = 5.6*Math.sqrt(7);
  const splitPsi = 7 + friction(sideQ,branch) + loss(sideQ,1.25);
  let lower = 7, upper = splitPsi;
  for (let i=0; i<60; i++) {
    const mid = (lower+upper)/2;
    const q = 5.6*Math.sqrt(mid);
    if (mid+friction(q,main)+loss(q,0.35)<splitPsi) lower=mid;
    else upper=mid;
  }
  const mainQ = 5.6*Math.sqrt(lower);
  const report = run(m);
  expect(report).toMatchObject({entryPsi:expect.closeTo(splitPsi+friction(mainQ+sideQ,common),7),
    totalGpm:expect.closeTo(mainQ+sideQ,7)});
  expect(report).toHaveProperty("audit.junctions.0.loss","tee losses included");
  expect(report).toHaveProperty("audit.teeLosses.length",2);
  for (const [index,role,q,k] of [[1,"main",mainQ,0.35],[2,"branch",sideQ,1.25]] as const) {
    const path = {id,markerId,role,k,source,referenceIn:expect.closeTo(bore,8),psi:expect.closeTo(loss(q,k),8)};
    expect(report).toHaveProperty("rows."+index+".teeLoss",expect.objectContaining(path));
    expect(report).toHaveProperty("audit.teeLosses",expect.arrayContaining([expect.objectContaining(path)]));
  }
  expect(report).not.toHaveProperty("rows.0.teeLoss");
  expect(report).not.toHaveProperty("rows.3.teeLoss");
  expect(run(JSON.parse(snapshot))).toEqual(report);
  expect(canonicalJson(m)).toBe(snapshot);
});

test("explicit zero tee K remains distinct from omitted losses", () => {
  const base = fixture(0);
  const omitted = run(base), zero = run(mark(base,0,0));
  expect(readTee(base,id)).toBeNull();
  expect(omitted).toHaveProperty("audit.junctions.0.loss","tee loss omitted");
  expect(zero).toHaveProperty("audit.junctions.0.loss","tee losses included");
  expect(zero).toHaveProperty("rows.1.teeLoss.psi",0);
  expect(zero).toHaveProperty("rows.2.teeLoss.psi",0);
  if (!omitted || typeof omitted!=="object" || !("entryPsi" in omitted) || !("totalGpm" in omitted))
    throw Error("Missing reference result");
  expect(zero).toMatchObject({entryPsi:omitted.entryPsi,totalGpm:omitted.totalGpm});
});

test("writer refuses untraceable K and non-tee targets", () => {
  const m = fixture(0);
  for (const bad of [-1,101,NaN,Infinity]) {
    expect(()=>fpTeeCommand(m,id,bad,0,source)).toThrow("Invalid tee K");
    expect(()=>fpTeeCommand(m,id,0,bad,source)).toThrow("Invalid tee K");
  }
  for (const bad of ["","  ","T1\nT2","A".repeat(513)])
    expect(()=>fpTeeCommand(m,id,0,1,bad)).toThrow("Missing tee source");
  expect(()=>fpTeeCommand(m,"fp-s1",0,1,source)).toThrow("Invalid tee loss target");
});

test("fresh snapshot cannot legitimize stale, orphaned or malformed tee studies", () => {
  const m = mark(fixture(1000));
  const part = m.elements[markerId], tee = m.elements[id];
  if (part?.kind!=="part" || tee?.kind!=="run_fitting" || !tee.host) throw Error("Missing study");
  const t = m.elements[part.typeId];
  if (t?.kind!=="part_type") throw Error("Missing study type");
  function refuse(model:ModelState) {
    const snapshot = canonicalJson(model);
    expect(run(model)).toEqual({refused:expect.any(String)});
    expect(canonicalJson(model)).toBe(snapshot);
  }
  for (const change of [{fp_tee_geometry:"stale"},{fp_tee_system:"wrong"},{fp_tee_id:"wrong"},
    {fp_tee_main:-1},{fp_tee_branch:101},{fp_tee_branch:"1"},{fp_tee_source:" "},{fp_tee_extra:1}]) {
    const values = {...part.values};
    Object.assign(values,change);
    refuse({...m,elements:{...m.elements,[markerId]:{...part,values}}});
  }
  const values = {...part.values};
  delete values.fp_tee_branch;
  refuse({...m,elements:{...m.elements,[markerId]:{...part,values}}});
  const orphan = {...m.elements};
  delete orphan[markerId];
  refuse({...m,elements:orphan});
  refuse({...m,elements:{...m.elements,[markerId]:{...part,offsetMm:part.offsetMm+1000}}});
  refuse({...m,elements:{...m.elements,[t.id]:{...t,definition:{...t.definition,
    source:{kind:"script",key:"unrelated",version:"1"}}}}});
  const changed = {...m,elements:{...m.elements,[id]:{...tee,params:{...tee.params,joint:"changed"}}}};
  expect(()=>readTee(changed,id)).toThrow("Stale or mismatched tee study");
  refuse(changed);
  const detached = {...m,elements:{...m.elements,[id]:{...tee,host:undefined}}};
  expect(()=>fpTeeCommand(detached,id,1,1,source)).toThrow("Invalid tee loss target");
  refuse(detached);
});

test("a changed native angle invalidates the cited pair even inside the geometry tolerance", () => {
  const m = mark(fixture(1000));
  const tee = m.elements[id];
  if (tee?.kind !== "run_fitting") throw Error("Missing tee");
  const edited = {...m,elements:{...m.elements,[id]:{...tee,angleDeg:90.25}}};
  expect(() => readTee(edited,id)).toThrow("Stale or mismatched");
  expect(run(edited)).toHaveProperty("refused");
});

test("reserved type defaults cannot shadow the instance study", () => {
  const m = mark(fixture(0));
  const t = m.elements[markerId+"-type"];
  if (t?.kind !== "part_type") throw Error("Missing study type");
  const changed = {...t,definition:{...t.definition,typeValues:{fp_tee_extra:3}}};
  expect(run({...m,elements:{...m.elements,[t.id]:changed}})).toHaveProperty("refused");
});

test("reject multiline source text including Unicode line and paragraph separators", () => {
  const m = fixture(0);
  for (const source of ["A\u2028B","A\u2029B"]) {
    expect(()=>fpTeeCommand(m,id,1,1,source)).toThrow("Missing tee source");
  }
});

test("tee geometry uses a tagged pin and never accepts an obsolete bare marker", () => {
  const m = mark(fixture(1000));
  const marker = m.elements[markerId];
  if (marker?.kind !== "part") throw Error("Missing marker");
  expect(marker.values.fp_tee_geometry).toMatch(/^sha512:[0-9a-f]{128}$/);
  const stale = {...marker,values:{...marker.values,fp_tee_geometry:"0".repeat(64)}};
  const bad = {...m,elements:{...m.elements,[markerId]:stale}};
  const before = canonicalJson(bad);
  expect(run(bad)).toHaveProperty("refused",expect.stringContaining("Stale or mismatched"));
  expect(canonicalJson(bad)).toBe(before);
  expect(run(m)).toHaveProperty("receipt");
});

test("a portless tee study refuses native wires to either end and missing evidence", () => {
  const m = mark(fixture(1000));
  const from = {elementId:"QA-1",end:"out"}, to = {elementId:markerId,end:"in"};
  for (const connections of [
    [{id:"edge",a:from,b:to}], [{id:"edge",a:to,b:from}],
    [{id:"edge",a:from,b:{elementId:markerId+"-type",end:"in"}}],
    [{id:"edge",a:from}], null
  ]) {
    const bad = Object.assign({...m},{connections});
    const before = canonicalJson(bad);
    expect(() => readTee(bad,id)).toThrow(/^TEE_BINDING/);
    expect(run(bad)).toHaveProperty("refused",expect.stringMatching(connections === null ? /^INCOMPLETE_SCOPE/ : /^TEE_BINDING/));
    expect(canonicalJson(bad)).toBe(before);
    expect(bad.elements).toBe(m.elements);
  }
  const missing = {...m};
  Reflect.deleteProperty(missing,"connections");
  expect(() => readTee(missing,id)).toThrow(/^TEE_BINDING/);
  expect(run(missing)).toHaveProperty("refused",expect.stringMatching(/^INCOMPLETE_SCOPE/));
  const outlet = m.elements["QA-1"];
  if (outlet?.kind !== "part") throw Error("Missing outlet");
  const extra = {elementId:markerId,port:"fake"};
  const changed = Object.assign({...outlet},{links:{...outlet.links,extra}});
  expect(run({...m,elements:{...m.elements,[outlet.id]:changed}})).toHaveProperty("refused",expect.stringMatching(/^TEE_BINDING/));
  expect(run(JSON.parse(canonicalJson(m)))).toEqual(run(m));
  expect(run(m)).toHaveProperty("receipt");
});

test("a detached service cannot reference a portless tee study", () => {
  const m = mark(fixture(0));
  const target = {elementId:markerId,connector:"inlet"};
  const source = {elementId:"elsewhere",connector:"out"};
  for (const added of [{source:target,members:[]},{source,members:[target]},{source,members:[],realizedBy:[markerId]}]) {
    const bad: ModelState = JSON.parse(canonicalJson(m));
    Object.assign(bad.elements,{external:{kind:"service_link",id:"external",...added}});
    expect(run(bad)).toHaveProperty("refused",expect.stringMatching(/^TEE_BINDING/));
  }
  expect(read?.run(m,pin(m),{complete:true,holdsAll:k=>k!=="service_link"}))
    .toHaveProperty("refused",expect.stringMatching(/^INCOMPLETE_SCOPE/));
});

test("a native supported run is never a tee study marker relation, ordinary supports remain valid", () => {
  const m = mark(fixture(1000));
  const original = run(m);
  if (!original || typeof original !== "object" || !("entryPsi" in original) || !("totalGpm" in original))
    throw Error("Missing valid tee result");
  const supported = apply(m,{type:"set_run_support",partId:markerId,segmentId:"fp-s1"});
  expect(validateModel(supported)).toEqual([]);
  const reopened = readModelSnapshot(canonicalJson(supported),"tee marker support");
  expect(run(reopened)).toHaveProperty("refused",expect.stringMatching(/^TEE_BINDING/));
  const cleared = apply(supported,{type:"set_run_support",partId:markerId,segmentId:null});
  expect(run(readModelSnapshot(canonicalJson(cleared),"cleared tee marker support"))).toMatchObject({
    entryPsi:original.entryPsi,totalGpm:original.totalGpm
  });
  const markerType = m.elements[markerId+"-type"];
  if (markerType?.kind !== "part_type") throw Error("Missing tee study type");
  const partType = {...markerType.definition,familyName:"Unrelated synthetic support",typeName:"Support",
    source:{kind:"builtin" as const,libraryVersion:"test"},instanceParams:[]};
  const ordinary = apply(m,{type:"place_part",partId:"ordinary-support",typeId:"ordinary-support-type",
    partType,mark:"Support",levelId:"deck",position:{x:1000,y:0},offsetMm:2500});
  const bearing = apply(ordinary,{type:"set_run_support",partId:"ordinary-support",segmentId:"fp-s1"});
  expect(validateModel(bearing)).toEqual([]);
  expect(run(readModelSnapshot(canonicalJson(bearing),"ordinary support"))).toMatchObject({
    entryPsi:original.entryPsi,totalGpm:original.totalGpm
  });
});

test("reject malformed saved marker relations and non-native type fields before creating a receipt", () => {
  const m = mark(fixture(1000));
  for (const field of ["links","host","served","straightSlider","planned","supportedRunId","feeds"]) {
    for (const value of [false,0,"",[],null]) {
      if (field==="feeds" && Array.isArray(value)) continue; // a genuine empty feed array is valid
      const copy = readModelSnapshot(canonicalJson({...m,elements:{...m.elements,
        [markerId]:{...m.elements[markerId],[field]:value}}}),"malformed tee marker relation");
      const before = canonicalJson(copy);
      expect(run(copy)).toHaveProperty("refused",expect.stringMatching(/^TEE_BINDING/));
      expect(canonicalJson(copy)).toBe(before);
    }
  }
  const typeId = markerId+"-type";
  const type = m.elements[typeId];
  if (type?.kind!=="part_type") throw Error("Missing tee study type");
  for (const change of [
    {connectors:false},{connectors:0},{connectors:""},{typeParams:false},{typeParams:0},
    {typeParams:""},{typeValues:false},{typeValues:0},{typeValues:""},{typeValues:[]},
    {geometry:null},{tagFields:null},
  ]) {
    const definition = {...type.definition,...change};
    expect(partTypeDefinitionSchema.safeParse(definition).success).toBe(false);
    const copy = readModelSnapshot(canonicalJson({...m,elements:{...m.elements,[typeId]:{...type,definition}}}),"malformed tee marker type");
    expect(run(copy)).toHaveProperty("refused",expect.stringMatching(/^TEE_TYPE/));
  }
  const empty = readModelSnapshot(canonicalJson({...m,elements:{...m.elements,
    [markerId]:{...m.elements[markerId],links:{},served:{},feeds:[]}}}),"actual empty relation containers");
  expect(run(empty)).toHaveProperty("receipt");
});


test("a native load anchored or attached to the study marker invalidates a fresh hydraulic pin", () => {
  const marked = mark(fixture(0));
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
    expect(run(model)).toHaveProperty("refused", expect.stringMatching(/^TEE_BINDING/));
  }
});

test("checks incoming relationships once for two marked tees in one hydraulic read", () => {
  let model = apply(fixture(0), { type: "route_run", idPrefix: "spur", levelId: "deck", domain: "pipe", elevationMm: 2500,
    system: { id: "s", kind: "fire_protection_wet", name: "FP wet" },
    size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
    from: { kind: "run_branch", segmentId: "fp-s1" }, points: [{ x: 2500, y: 0 }, { x: 2500, y: 2000 }] });
  model = apply(model, { type: "place_part", partId: "QA-3", typeId: "QA-2-type", levelId: "deck", mark: "QA-3",
    position: { x: 2500, y: 2000 }, offsetMm: 2500 });
  model = apply(model, { type: "connect_runs", a: { elementId: "spur-s1", port: "end" }, b: { elementId: "QA-3", port: "inlet" } });
  model = mark(model);
  model = apply(model, fpTeeCommand(model, "spur-f1", 0.3, 0.85, "Synthetic T2"));
  let reads = 0;
  const counted = { ...model, get connections() { reads++; return model.connections; } };
  const result = readTree(counted, "s");
  expect(result.audit.teeLosses?.map(l => l.k).sort()).toEqual([0.3, 0.35, 0.85, 1.25]);
  expect(reads).toBe(1);
});

test("removing a marked branch invalidates its own tree but leaves another wet tree readable after reopen", () => {
  let m = apply(mark(fixture(0)), { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 3600 });
  for (const command of showcaseWetNetwork("fp604")) m = apply(m, command);
  m = apply(m, showcaseWetMarker(m));
  const before = readTree(m, "s");
  expect(before.audit.teeLosses).toHaveLength(2);
  const branch = collectBranchElements(m.elements, asElementId("fp604-arm-f1"));
  const edited = apply(m, { type: "delete_elements", ids: branch.elementIds, policy: "disconnect" });
  const reopened = readModelSnapshot(canonicalJson(edited), "removed wet branch");
  const orphan = reopened.elements["fp-tee-study-fp604-arm-f1"];
  if (orphan?.kind !== "part") throw Error("Expected the disconnected study to remain");
  expect(reopened.elements["fp604-arm-f1"]).toBeUndefined();
  expect(() => readTree(reopened, "sys-fp604")).toThrow(/Invalid tee loss target/);
  expect(readTree(reopened, "s")).toEqual(before);
  expect(run(reopened)).toHaveProperty("receipt");
  const unowned = { ...orphan, values: { ...orphan.values, fp_tee_system: "missing-system" } };
  expect(run({ ...reopened, elements: { ...reopened.elements, [orphan.id]: unowned } })).toHaveProperty("refused");
  const type = reopened.elements[orphan.typeId];
  if (type?.kind !== "part_type") throw Error("Missing marker type");
  for (const invalid of [
    { ...orphan, values: { ...orphan.values, fp_tee_geometry: "stale" } },
    { ...orphan, values: { ...orphan.values, fp_tee_source: "" } },
    { ...orphan, values: { ...orphan.values, fp_tee_main: -1 } },
    { ...orphan, supportedRunId: asElementId("fp-s1") },
    { ...type, definition: { ...type.definition, familyName: "Not a study" } },
  ]) {
    expect(run({ ...reopened, elements: { ...reopened.elements, [invalid.id]: invalid } })).toHaveProperty("refused");
  }
  const loaded = withUpgradePolicy(() => true, () => executeCommand(reopened, commandSchema.parse({
    type: "create_load", loads: [{ id: "tee-load", anchor: { kind: "part", partId: orphan.id }, values: { gpm_fixed: 12 } }],
  })));
  if (!loaded.ok) throw Error(loaded.error.message);
  expect(run(loaded.model)).toHaveProperty("refused", expect.stringMatching(/^TEE_BINDING/));
});
