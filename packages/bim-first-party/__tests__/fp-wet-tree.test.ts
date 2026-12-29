/** @jest-environment node */
import { type Command, evaluateFormSchedule, sheetProof } from "@permitzip/bim-kernel";
import { showcaseWetMarker, showcaseWetNetwork, showcaseWetSheet, showcaseWetSupplyMarkers } from "../src/seed/showcase-fp-wet";
import { FP_PIN, FP_SCHEDULE, readTree } from "../src/fp-schedule";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { commandSchema, executeCommand, withUpgradePolicy, asElementId, asRevision, canonicalJson, DEFAULT_SETTINGS, pipeDims, contentDigestOfSync, utf8Bytes, specOfSize, validateModel, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { applyCommand, fixture, pin, read, run } from "./fp-fixture";
import { fpDeviceType } from "@permitzip/bim-library";
import { measure } from "@permitzip/bim-units";

test.each([0,1000])("native wet tree at level %s mm", elevation => {
  const m = fixture(elevation);
  const before = canonicalJson(m);
  const result = run(m);
  expect(result).toMatchObject({systemId:"s",receipt:{snapshotDigest:pin(m).snapshotDigest}});
  expect(result).toHaveProperty("rows.length",4);
  expect(result).toHaveProperty("audit.criticalPaths.0.sectionIds",[0,2,3]);
  expect(result).toHaveProperty("audit.junctions.0",expect.objectContaining({
    id:"tee-b-f1",hostId:"fp-s1",stationMm:6000,parent:0,children:[1,2],loss:"tee loss omitted"
  }));
  expect(run(JSON.parse(before))).toEqual(result);
  expect(canonicalJson(m)).toBe(before);
});

test("scope, exact snapshot, receipt and unsupported inputs", () => {
  const m = fixture(1000);
  const pinned = pin(m);
  const edited = JSON.parse(JSON.stringify(m)) as ModelState;
  const type = edited.elements["QA-1-type"];
  if (type?.kind !== "part_type") throw Error("missing type");
  Object.assign(type.definition.typeValues, {fp_min_psi:14});
  expect(run(edited,pinned)).toHaveProperty("refused",expect.stringContaining("STALE_SNAPSHOT"));
  expect(run(edited)).toHaveProperty("audit.criticalPaths.0.sectionIds",[0,1]);
  const result = run(m);
  if (!result || typeof result !== "object" || !("receipt" in result)) throw Error("missing receipt");
  const {receipt,modelId,revision,...solved} = result as Record<string,unknown>;
  const snapshotDigest = pinned.snapshotDigest;
  const studyDigest = contentDigestOfSync(utf8Bytes(canonicalJson(pinned)));
  expect(receipt).toEqual({snapshotDigest,studyDigest,resultDigest:contentDigestOfSync(utf8Bytes(canonicalJson({snapshotDigest,studyDigest,solved})))});
  expect({modelId,revision}).toEqual({modelId:m.modelId,revision:m.revision});
  for (const extra of [{supply:{}},{fittings:[]},{pipes:[]},{revision:0},{modelId:"other"}])
    expect(run(m,{...pinned,...extra})).toHaveProperty("refused");
  expect(read?.run(m,pinned,{complete:false,holdsAll:()=>true})).toHaveProperty("refused");
  expect(read?.run(m,pinned,{complete:true,holdsAll:k=>k!=="level"})).toHaveProperty("refused");
});

for (const id of ["QA-1","QA-2"]) {
  test(id + " requires a compatible round inlet", () => {
    const m = fixture(1000);
    for (const [profile,accept] of [
      [{shape:"none",diameter:undefined},false], [{shape:"rect"},false],
      [{values:{"kernel.run_material":"copper"}},false],
      [{values:{"kernel.run_material":"black_steel"}},true],
      ...[undefined,0,-1,NaN,Infinity,40,25.901].map(diameter => [{diameter},false] as const),
      [{diameter:25.4},true],[{diameter:25.899},true]
    ] as const) {
      const edited = JSON.parse(JSON.stringify(m)) as ModelState;
      const type = edited.elements[id+"-type"];
      if (type?.kind !== "part_type") throw Error("missing type");
      Object.assign(type.definition.connectors[0]!,profile);
      if (accept) expect(run(edited)).toHaveProperty("receipt");
      else expect(run(edited)).toHaveProperty("refused");
    }
  });

  test(id + " resolves level-relative geometry and refuses planned or deleted heads", () => {
    const m = fixture(1000);
    const head = m.elements[id];
    const level = m.elements.deck;
    if (head?.kind !== "part" || level?.kind !== "level") throw Error("missing fixture");
    const other = {...level,id:asElementId("other"),elevationMm:2000};
    const onOther = {...head,levelId:other.id};
    for (const change of [{planned:true},{deleted:true},{levelId:other.id},{links:{}},{offsetMm:2501}]) {
      const edited = JSON.parse(JSON.stringify(m)) as ModelState;
      Object.assign(edited.elements,{other});
      Object.assign(edited.elements[id]!,change);
      expect(run(edited)).toHaveProperty("refused");
    }
    const compensated = {...m,elements:{...m.elements,other,[id]:{...onOther,offsetMm:1500}}};
    expect(run(compensated)).toHaveProperty("receipt");
  });
}

test("unsupported host, continuation or detached geometry refuses without repair", () => {
  const m = fixture(0);
  for (const [id,change] of [
    ["tee-b-f1",{host:undefined}],["tee-b-f1",{ports:[]}],["tee-b-f1",{fittingType:"accessory"}],
    ["fp-s2",{links:{}}],["fp-s2",{start:{x:6000,y:80,z:2500}}],
    ["fp-s1",{branches:[]}],["s",{design:{}}],
    ["s",{design:{pipe:{frictionMethod:"hazen_williams",hazenC:500}}}],
    ["s",{design:{pipe:{frictionMethod:"hazen_williams",hazenC:120,fixedLossesPsi:7}}}]
  ] as const) {
    const edited = JSON.parse(JSON.stringify(m)) as ModelState;
    Object.assign(edited.elements[id]!,change);
    const before = canonicalJson(edited);
    expect(run(edited)).toHaveProperty("refused");
    expect(canonicalJson(edited)).toBe(before);
  }
});

test("moving the branch and its port together cannot bypass the host station", () => {
  const m = JSON.parse(JSON.stringify(fixture(0))) as ModelState;
  const tee = m.elements["tee-b-f1"], stub = m.elements["tee-b-s1"];
  if (tee?.kind !== "run_fitting" || stub?.kind !== "run_segment") throw Error("missing tee");
  Object.assign(tee.ports[0]!.position!,{y:50});
  Object.assign(stub.start,{y:50});
  expect(run(m)).toHaveProperty("refused");
});

test("actual sprinkler inlet direction must face the pipe despite preserved reciprocal links", () => {
  for (const id of ["QA-1","QA-2"]) {
    for (const rotationDeg of [0,1,2,2.56,2.57,3,90,180,270,360]) {
      const m = JSON.parse(JSON.stringify(fixture(1000))) as ModelState;
      const head = m.elements[id];
      if (head?.kind !== "part") throw Error("missing head");
      Object.assign(head,{rotationDeg});
      if (rotationDeg <= 2.56 || rotationDeg === 360) {
        expect(run(m)).toHaveProperty("receipt");
      } else {
        expect(run(m)).toHaveProperty("refused",expect.stringContaining("does not face"));
        // Fresh native connector command refuses the same geometry after
        // removing the old reciprocal link. A saved link alone is not proof.
        const link=head.links?.inlet;
        if (!link) throw Error("missing link");
        const pipe=m.elements[link.elementId];
        if (pipe?.kind !== "run_segment") throw Error("missing pipe");
        Object.assign(head,{links:{}});
        Object.assign(pipe,{links:{...pipe.links,end:undefined}});
        const cmd=commandSchema.parse({type:"connect_runs",
          a:{elementId:pipe.id,port:"end"},b:{elementId:head.id,port:"inlet"}});
        const result=withUpgradePolicy(()=>true,()=>executeCommand(m,cmd));
        if (result.ok) throw Error("native wrong-facing connection unexpectedly succeeded");
        expect(result.error.message).toContain("don't face each other");
      }
    }
    const m=JSON.parse(JSON.stringify(fixture(1000))) as ModelState;
    const type=m.elements[id+"-type"];
    if (type?.kind!=="part_type") throw Error("missing type");
    Object.assign(type.definition.connectors[0]!,{direction:[0,0,0]});
    expect(run(m)).toHaveProperty("refused");
  }
});

test("only valid supported hosted tee geometry and listed branch sizes may enter the scenario", () => {
  for (const change of [
    {family:"pipe.valve.ball"}, {family:"unregistered.family"}, {family:undefined},
    {params:{joint:"fictional",takeout_mm:0}},
  ]) {
    const m=JSON.parse(JSON.stringify(fixture(0))) as ModelState;
    const tee=m.elements["tee-b-f1"];
    if (tee?.kind!=="run_fitting") throw Error("missing tee");
    Object.assign(tee,change);
    expect(run(m)).toHaveProperty("refused");
  }
  for (const nominalMm of [6.35,12.7,25.4,25.5,50.8]) {
    const m=JSON.parse(JSON.stringify(fixture(0))) as ModelState;
    const tee=m.elements["tee-b-f1"], stub=m.elements["tee-b-s1"], tail=m.elements["fp-s2"], type=m.elements["QA-2-type"];
    if (tee?.kind!=="run_fitting"||stub?.kind!=="run_segment"||tail?.kind!=="run_segment"||type?.kind!=="part_type")
      throw Error("missing branch");
    for (const size of [tee.ports[0]?.size,stub.size,tail.size]) {
      if (size?.shape!=="pipe") throw Error("missing pipe size");
      Object.assign(size,{nominalMm});
    }
    Object.assign(type.definition.connectors[0]!,{diameter:nominalMm});
    if (nominalMm===12.7 || nominalMm===25.4) expect(run(m)).toHaveProperty("receipt");
    else expect(run(m)).toHaveProperty("refused");
  }
  const m=JSON.parse(JSON.stringify(fixture(0))) as ModelState;
  const tee=m.elements["tee-b-f1"], stub=m.elements["tee-b-s1"], tail=m.elements["fp-s2"],
    head=m.elements["QA-2"], type=m.elements["QA-2-type"];
  if (tee?.kind!=="run_fitting"||stub?.kind!=="run_segment"||tail?.kind!=="run_segment"||
      head?.kind!=="part"||type?.kind!=="part_type") throw Error("missing branch");
  Object.assign(stub.end,{x:6075,y:0});
  Object.assign(tail.start,{x:6075,y:0});
  Object.assign(tail.end,{x:10000,y:0});
  Object.assign(head.position,{x:10000,y:0});
  Object.assign(type.definition.connectors[0]!,{direction:[-1,0,0]});
  Object.assign(tee.ports[0]!,{direction:{x:1,y:0,z:0}});
  expect(run(m)).toHaveProperty("refused",expect.stringContaining("perpendicular"));
});

test("a listed non-pressure drainage bore cannot produce a wet-tree receipt", () => {
  const wet = "fire_protection_wet";
  const nominalMm = 1.5 * 25.4;
  let model: ModelState = { modelId:"fp-straight-pipe-service",revision:asRevision(0),
    elements:{},connections:[],settings:DEFAULT_SETTINGS };
  const author = (input: unknown) => { model = applyCommand(model,input); };
  author({ type:"create_level",levelId:"deck",name:"Deck",elevationMm:1000 });
  author({ type:"route_run",idPrefix:"fp",levelId:"deck",domain:"pipe",elevationMm:2500,
    system:{id:"s",kind:wet,name:"FP wet"},
    size:{shape:"pipe",nominalMm,material:"black_steel",spec:"sch40"},
    points:[{x:0,y:0},{x:3048,y:0}] });
  author({ type:"set_system_design",systemId:"s",design:{pipe:{hazenC:120,frictionMethod:"hazen_williams"}} });
  const pipe = model.elements["fp-s1"];
  if (pipe?.kind !== "run_segment" || pipe.size.shape !== "pipe") throw Error("Missing native run");
  const base: PartTypeDefinition = {
    familyName:"QA",typeName:"Straight service fixture",category:"pipe_accessory",
    typeParams:[],typeValues:{},instanceParams:[],tagFields:["mark"],
    source:{kind:"builtin",libraryVersion:"test"},
    geometry:[{kind:"cylinder",center:[0,0,-10],axis:"z",radius:10,height:20}],
    symbol:[{kind:"circle",center:[0,0],radius:10}],
    connectors:[{id:"inlet",label:"Inlet",domain:"pipe",systemKind:wet,
      position:[0,0,0],direction:[-1,0,0],shape:"round",diameter:nominalMm,flowDirection:"in",role:"load"}],
  };
  author({type:"place_part",partId:"QA",typeId:"QA-type",levelId:"deck",mark:"QA",
    partType:fpDeviceType(base,"sprinkler",measure("k_factor",5.6,"gpm/psi^0.5"),measure("pressure",7,"psi")),
    position:{x:pipe.end.x,y:pipe.end.y},offsetMm:pipe.end.z});
  author({type:"connect_runs",a:{elementId:"fp-s1",port:"end"},b:{elementId:"QA",port:"inlet"}});
  expect(validateModel(model)).toEqual([]);
  expect(run(model)).toHaveProperty("receipt");

  // Reopen a stale material/spec edit while keeping the physically coincident,
  // equal-nominal outlet and all reciprocal native links. The catalogue does
  // have an exact bore, but explicitly identifies it as drainage-only.
  const edited = JSON.parse(JSON.stringify(model)) as ModelState;
  const r = edited.elements["fp-s1"];
  if (r?.kind !== "run_segment") throw Error("Missing reopened run");
  const drainage = {shape:"pipe",nominalMm,material:"pvc",spec:"dwv_sch40"} as const;
  expect(pipeDims(drainage).listed).toBe(true);
  const product = specOfSize(drainage);
  expect(product?.services).toEqual(["drainage"]);
  Object.assign(r,{size:drainage});
  const snapshot = canonicalJson(edited);
  expect(run(edited)).toEqual({refused:expect.stringContaining("not listed for water service")});
  expect(canonicalJson(edited)).toBe(snapshot);
  expect(run(model)).toHaveProperty("receipt");
});


// Persisted parameter containers rejected by native authoring must not silently
// inherit valid family defaults in a complete, freshly pinned wet-tree read.
test("refuse malformed saved hosted tee parameter containers", () => {
  const original = fixture(0);
  for (const params of [null, [], 0, false, ""]) {
    expect(commandSchema.safeParse({type:"swap_fitting", fittingId:"tee-b-f1", family:"pipe.tee", params}).success).toBe(false);
    const m = JSON.parse(canonicalJson(original)) as ModelState;
    const tee = m.elements["tee-b-f1"];
    if (tee?.kind !== "run_fitting") throw Error("missing hosted tee");
    Object.assign(tee,{params});
    expect(run(m)).toHaveProperty("refused",expect.stringContaining("Malformed hosted tee parameter container"));
  }
  expect(run(original)).toHaveProperty("receipt");
});

test("a stale authored side cannot be hidden by a matching port and branch", () => {
  const m = fixture(0);
  const tee = m.elements["tee-b-f1"];
  if (tee?.kind !== "run_fitting" || !tee.host) throw Error("missing tee");
  const changed = {...m,elements:{...m.elements,[tee.id]:{...tee,host:{...tee.host,side:-1 as const}}}};
  const before = canonicalJson(changed);
  expect(run(changed)).toHaveProperty("refused");
  expect(canonicalJson(changed)).toBe(before);
  expect(run(m)).toHaveProperty("receipt");
});

test("parse only a strict plain snapshot and never invoke request accessors", () => {
  const model = fixture(0);
  const valid = pin(model);
  let calls = 0;
  const accessor = Object.defineProperty({...valid},"systemId",{enumerable:true,get(){calls++;return "s";}});
  const hidden = Object.defineProperty({...valid},"extra",{value:1});
  for (const input of [accessor,hidden,Object.create(valid),{...valid,[Symbol("extra")]:true},
    {...valid,extra:undefined},{...valid,revision:"0"},{...valid,systemId:1},{...valid,systemId:""},
    {...valid,snapshotDigest:"sha256:"+"0".repeat(64)}, {...valid,snapshotDigest:"sha384:00"},
    {...valid,snapshotDigest:"0".repeat(128)}, {...valid,snapshotSha256:"legacy"}])
    expect(run(model,input)).toHaveProperty("refused");
  expect(calls).toBe(0);
  expect(run(model,valid)).toHaveProperty("receipt");
});

test.each(["sha384","sha512"] as const)("verify all %s pins on a reopened model", algorithm => {
  const m = fixture(0);
  const hash = (x:unknown) => contentDigestOfSync(utf8Bytes(canonicalJson(x)),algorithm);
  const snapshotDigest = hash(m);
  const study = {...pin(m),snapshotDigest};
  const result = run(m,study);
  if (!result || typeof result !== "object" || !("receipt" in result)) throw Error("missing receipt");
  const {receipt,modelId,revision,...solved} = result as Record<string,unknown>;
  const studyDigest = hash(study);
  expect(receipt).toEqual({snapshotDigest,studyDigest,resultDigest:hash({snapshotDigest,studyDigest,solved})});
  expect({modelId,revision}).toEqual({modelId:m.modelId,revision:m.revision});
  expect(run(JSON.parse(canonicalJson(m)),study)).toEqual(result);
});

test.each(["position","direction"])("missing saved tee port %s refuses without repair", field => {
  const m: ModelState = JSON.parse(canonicalJson(fixture(0)));
  const tee = m.elements["tee-b-f1"];
  if (tee?.kind !== "run_fitting") throw Error("Missing tee");
  Reflect.deleteProperty(tee.ports[0]!,field);
  const before = canonicalJson(m);
  expect(run(m)).toHaveProperty("refused",expect.stringMatching(/tee port (offset|direction)/));
  expect(canonicalJson(m)).toEqual(before);
});

test("FP-602 prints the actual connected wet read and both rated minimums", () => {
  const empty: ModelState = {modelId:"showcase-wet",revision:asRevision(0),elements:{},connections:[],settings:DEFAULT_SETTINGS};
  const build = (m:ModelState,c:Command) => {
    const r = withUpgradePolicy(()=>true,()=>executeCommand(m,c));
    if (!r.ok) throw Error(c.type+" "+r.error.message);
    return {...r.model,revision:asRevision(m.revision+1)};
  };
  const level = applyCommand(empty,{type:"create_level",levelId:"L1",name:"Level 1",elevationMm:0});
  const tree = showcaseWetNetwork().reduce(build,level);
  const model = showcaseWetSheet(tree).reduce(build,tree);
  const result = FP_SCHEDULE.run(model,{...pin(model),systemId:"sys-fp602"},WHOLE_MODEL_READ_SCOPE);
  if ("refused" in result) throw Error(result.refused);
  const note = canonicalJson(model.elements["note-fp602"]);
  expect(note).toContain(result.totalGpm.toFixed(3)+" gpm at "+result.entryPsi.toFixed(3)+" psi");
  expect(note).toContain("Tee losses omitted");
  expect(result.audit.criticalPaths.map(p=>p.headId)).toEqual(["FP602-B"]);
  expect(result.audit.junctions).toHaveLength(1);
  const view = model.elements["list-fp602"];
  if (view?.kind !== "view" || !view.props?.formSchedule) throw Error("Missing minimum schedule");
  expect(evaluateFormSchedule(model,view.props.formSchedule).grid.rows.map(r=>r[0])).toEqual(["FP602-A","FP602-B"]);
  expect(sheetProof(model,"sheet-fp602",{projectName:"Showcase"}).findings).toEqual([]);

  const parallel = showcaseWetNetwork("fp604").reduce(build, model);
  const marked = build(parallel, showcaseWetMarker(parallel));
  const both = showcaseWetSheet(marked, "fp604").reduce(build, marked);
  const study = FP_SCHEDULE.run(both, { ...pin(both), systemId: "sys-fp604" }, WHOLE_MODEL_READ_SCOPE);
  if ("refused" in study) throw Error(study.refused);
  expect(study.audit.teeLosses).toHaveLength(2);
  const printed = canonicalJson(both.elements["note-fp604"]);
  for (const loss of study.audit.teeLosses ?? []) {
    const k = loss.role === "main" ? 0.35 : 1.25;
    const velocity = 0.4085 * loss.flowGpm / (26.645 / 25.4) ** 2;
    expect(loss.psi).toBeCloseTo(0.433 * k * velocity ** 2 / 64.348, 10);
    expect(printed).toContain(loss.psi.toFixed(4) + " psi loss");
  }
  expect(sheetProof(both, "sheet-fp604", { projectName: "Showcase" }).findings).toEqual([]);
  const original = FP_SCHEDULE.run(both, { ...pin(both), systemId: "sys-fp602" }, WHOLE_MODEL_READ_SCOPE);
  expect(original).toMatchObject({ entryPsi: result.entryPsi, totalGpm: result.totalGpm });
  expect(original).not.toHaveProperty("audit.teeLosses");
});

test("a native demand on the entry port cannot be omitted from the pinned hydraulic study", () => {
  const m = fixture(0);
  const load = (state: ModelState, hostId: string) => {
    const command = commandSchema.parse({
      type: "create_load_point", points: [{ hostId, port: "start", values: { gpm_fixed: 20 } }],
    });
    const added = withUpgradePolicy(() => true, () => executeCommand(state, command));
    if (!added.ok) throw Error(added.error.message);
    return { ...added.model, revision: asRevision(state.revision + 1) };
  };
  const occupied = load(m, "fp-s1");
  expect(validateModel(occupied)).toEqual([]);
  expect(run(occupied, pin(m))).toHaveProperty("refused", expect.stringContaining("STALE_STUDY"));
  expect(run(occupied)).toHaveProperty("refused", expect.stringContaining("load point"));
  const other = applyCommand(m, {
    type: "route_run", idPrefix: "other", levelId: "deck", domain: "pipe", elevationMm: 2500,
    system: { id: "other-system", kind: "fire_protection_wet", name: "Other" },
    size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
    points: [{ x: 0, y: 10000 }, { x: 6000, y: 10000 }],
  });
  const elsewhere = load(other, "other-s1");
  expect(run(elsewhere)).toHaveProperty("receipt");
  // A moved point retains its old id. Occupancy follows its new anchor.
  const move = commandSchema.parse({
    type: "move_load", loadId: "lp:other-s1:start", to: { kind: "run_end", hostId: "fp-s1", port: "start" },
  });
  const moved = withUpgradePolicy(() => true, () => executeCommand(elsewhere, move));
  if (!moved.ok) throw Error(moved.error.message);
  expect(run(moved.model)).toHaveProperty("refused", expect.stringContaining("load point"));
});

test("both wet-tree reads require visibility of load-point occupancy", () => {
  const m = fixture(0);
  const partial = { complete: true, holdsAll: (kind: string) => kind !== "load_point" };
  for (const [reader, request] of [[FP_PIN, { systemId: "s" }], [FP_SCHEDULE, pin(m)]] as const) {
    expect(reader.run(m, request, partial)).toHaveProperty("refused", expect.stringContaining("INCOMPLETE_SCOPE"));
  }
});

test("FP-609 default-seed supply comparison is separate and survives reopening", () => {
  const empty: ModelState = {modelId:"showcase-supply",revision:asRevision(0),elements:{},connections:[],settings:DEFAULT_SETTINGS};
  const build = (m:ModelState,c:Command) => {
    const r = withUpgradePolicy(()=>true,()=>executeCommand(m,c));
    if (!r.ok) throw Error(c.type+" "+r.error.message);
    return {...r.model,revision:asRevision(m.revision+1)};
  };
  const level = build(empty,{type:"create_level",levelId:"L1",name:"Level 1",elevationMm:0});
  const original = showcaseWetNetwork().reduce(build,level);
  const old = showcaseWetSheet(original).reduce(build,original);
  const priorTee = showcaseWetNetwork("fp604").reduce(build,old);
  const marked = build(priorTee, showcaseWetMarker(priorTee));
  const prior = showcaseWetSheet(marked, "fp604").reduce(build,marked);
  let model = showcaseWetNetwork("fp609").reduce(build,prior);
  model = build(model,showcaseWetSupplyMarkers(model,"tee"));
  model = build(model,showcaseWetSupplyMarkers(model,"supply"));
  model = showcaseWetSheet(model,"fp609").reduce(build,model);
  const saved: ModelState = JSON.parse(canonicalJson(model));
  const result = FP_SCHEDULE.run(saved,{...pin(saved),systemId:"sys-fp609"},WHOLE_MODEL_READ_SCOPE);
  if ("refused" in result) throw Error(result.refused);
  const curve = result.audit.supplyCurve;
  if (!curve || curve.availablePsi === null || curve.marginPsi === null) throw Error("Missing complete supply comparison");
  expect(curve.availablePsi).toBeCloseTo(45-20*(curve.totalGpm/60)**1.852,10);
  expect(curve.marginPsi).toBeCloseTo(curve.availablePsi-result.entryPsi,10);
  expect(canonicalJson(saved.elements["note-fp609"])).toContain(curve.marginPsi.toFixed(3)+" psi margin");
  expect(canonicalJson(saved.elements["note-fp602"])).toEqual(canonicalJson(old.elements["note-fp602"]));
  expect(canonicalJson(saved.elements["note-fp604"])).toEqual(canonicalJson(prior.elements["note-fp604"]));
  expect(sheetProof(saved,"sheet-fp609",{projectName:"Showcase"}).findings).toEqual([]);
});


test("an occupied supply entry cannot poison a different wet system after save and reopen", () => {
  const empty: ModelState = {modelId:"independent-supply",revision:asRevision(0),elements:{},connections:[],settings:DEFAULT_SETTINGS};
  const build = (m:ModelState,c:Command) => {
    const r=withUpgradePolicy(()=>true,()=>executeCommand(m,c));
    if(!r.ok) throw Error(c.type+" "+r.error.message);
    return {...r.model,revision:asRevision(m.revision+1)};
  };
  let m=build(empty,{type:"create_level",levelId:"L1",name:"Level 1",elevationMm:0});
  m=showcaseWetNetwork("fp602").reduce(build,m);
  m=showcaseWetNetwork("fp604").reduce(build,m);
  m=build(m,showcaseWetMarker(m));
  m=showcaseWetNetwork("fp607").reduce(build,m);
  m=showcaseWetNetwork("fp609").reduce(build,m);
  m=build(m,showcaseWetSupplyMarkers(m,"tee"));
  m=build(m,showcaseWetSupplyMarkers(m,"supply"));
  const ids=["sys-fp602","sys-fp604","sys-fp607"];
  const expected=ids.map(id=>readTree(m,id));
  const occupied:ModelState=JSON.parse(canonicalJson(build(m,{type:"create_load_point",points:[{hostId:"fp609-main-s1",port:"start",values:{gpm_fixed:25}}]})));
  for(const [i,id] of ids.entries()) expect(readTree(occupied,id)).toEqual(expected[i]);
  expect(()=>readTree(occupied,"sys-fp609")).toThrow(/load point/i);
  // An ambiguous marker identity must not disappear from the global scan.
  const marker=occupied.elements["fp-supply-sys-fp609"];
  if(marker?.kind!=="part") throw Error("Missing marker");
  const forged={...occupied,elements:{...occupied.elements,[marker.id]:{...marker,values:{...marker.values,fp_supply_entry:"wrong"}}}};
  expect(()=>readTree(forged,"sys-fp602")).toThrow(/SUPPLY_BINDING/);
});
