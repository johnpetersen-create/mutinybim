/** @jest-environment node */
import { showcaseFpMinimum } from "../src/seed/showcase-fp-minimum";
import { asRevision, buildSheetSceneFor, canonicalJson, commandSchema, DEFAULT_SETTINGS, drawingCaps,
  evaluateFormSchedule, executeCommand, formScheduleKinds, formScheduleSchema, paperTextWidth, sheetProof,
  partTypeDefinitionSchema, withDrawingCapitals, withUpgradePolicy, type FormScheduleDefinition,
  type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { measure, measureIn } from "@permitzip/bim-units";
import { installFirstPartyAddOns, fpDeviceType, type FpDeviceKind } from "../src/index";
import { readFpDevices } from "../src/fp-devices";
import { FP_MINIMUM } from "../src/fp-minimum";
import { demandGpm } from "../src/fp-water";

installFirstPartyAddOns();
function ratedType(type: PartTypeDefinition, kind: FpDeviceKind, k?: number, pressure?: number) {
  return fpDeviceType(type, kind,
    k === undefined ? undefined : measure("k_factor", k, "gpm/psi^0.5"),
    pressure === undefined ? undefined : measure("pressure", pressure, "psi"));
}

const wet = "fire_protection_wet" as const;
const long = "Qa-ffffffffffffffffffffffffffffffff";
const kName = "fp_k_gpm_sqrt_psi", pName = "fp_min_psi";
const base: PartTypeDefinition = {
  familyName: "QA", typeName: "Outlet", category: "pipe_accessory", typeParams: [], typeValues: {},
  instanceParams: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
  geometry: [{ kind: "cylinder", center: [0,0,-10], axis: "z", radius: 10, height: 20 }],
  symbol: [{ kind: "circle", center: [0,0], radius: 10 }],
  connectors: [{ id: "inlet", label: "Inlet", domain: "pipe", systemKind: wet,
    position: [0,0,0], direction: [-1,0,0], shape: "round", diameter: 25.4, flowDirection: "in", role: "load" }],
};
const def: FormScheduleDefinition = { kind: FP_MINIMUM.kind, elementId: "s", template: FP_MINIMUM.template! };
function edit(m: ModelState, input: unknown): ModelState {
  const c = commandSchema.parse(input);
  const r = withUpgradePolicy(() => true, () => executeCommand(m,c));
  if (!r.ok) throw Error(c.type + ": " +r.error.message);
  return { ...r.model, revision: asRevision(m.revision+1) };
}
function fixture(ids = [long,"QA-unrated","QA-suppression"], runIds = ["run0","run1","run2"]): ModelState {
  let m: ModelState = { modelId: "fp-minimum", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const add = (input: unknown) => { m = edit(m,input); };
  add({ type:"create_level", levelId:"deck", name:"Deck", elevationMm:1000 });
  for (const [i,id] of ids.entries()) {
    const run=runIds[i]!;
    add({type:"route_run", idPrefix:run, levelId:"deck", domain:"pipe", elevationMm:2500,
      system:{id:"s",kind:wet,name:"FP wet"}, size:{shape:"pipe",nominalMm:25.4,material:"black_steel",spec:"sch40"},
      points:[{x:0,y:1000*i},{x:6000,y:1000*i}]});
    const p=m.elements[run+"-s1"];
    if (p?.kind !== "run_segment") throw Error("Missing run");
    const { x,y,z } = p.end;
    add({type:"place_part",partId:id,typeId:id+"-type",levelId:"deck",mark:id,
      partType:ratedType({...base,typeName:id},i===2?"suppression":"sprinkler",i===0?5.6:undefined,i===0?7:undefined),
      position:{x,y},offsetMm:z});
    add({type:"connect_runs",a:{elementId:p.id,port:"end"},b:{elementId:id,port:"inlet"}});
  }
  return m;
}
function withDefinition(m: ModelState, definition: PartTypeDefinition): ModelState {
  const type=m.elements[long+"-type"];
  if (type?.kind !== "part_type") throw Error("Missing type");
  return {...m,elements:{...m.elements,[type.id]:{...type,definition}}};
}
const evaluate = (m: ModelState, d=def) => evaluateFormSchedule(m,d);
const expectedRows = [
  ["QA-suppression","run2-s1","suppression","Unknown","Unknown","N/A"],
  ["QA-unrated","run1-s1","sprinkler","Unknown","Unknown","Unrated"],
  [long,"run0-s1","sprinkler","5.60","7.00","14.82"],
];
test("the native minimum form remains registered alongside the study forms, with live typed linked rows and no system total", () => {
  expect(formScheduleKinds().filter(k=>k.startsWith("fp_")).sort()).toEqual(["fp_balanced_study","fp_loss_detail","fp_minimum_demand"]);
  formScheduleSchema.parse(def);
  const rated=partTypeDefinitionSchema.parse(ratedType(base,"sprinkler",5.6,7));
  expect(rated.typeParams).toEqual(expect.arrayContaining([
    expect.objectContaining({name:kName,kind:"number",unit:"gpm/psi^0.5"}),
    expect.objectContaining({name:pName,kind:"number",unit:"psi"}),
  ]));
  expect(base.typeValues).toEqual({});
  const m=fixture(), before=canonicalJson(m);
  const form=evaluate(m);
  expect(form.problem).toBeNull();
  expect(form.grid.rows).toEqual(expectedRows);
  expect(form.grid.rowIds).toEqual([["QA-suppression","run2-s1"],["QA-unrated","run1-s1"],[long,"run0-s1"]]);
  expect(form.notes.join(" ")).toMatch(/not a balanced system demand/i);
  expect(readFpDevices(m,"s").find(r=>r.id==="QA-unrated")).toMatchObject({kGpmSqrtPsi:null,minPsi:null});
  expect(canonicalJson(m)).toBe(before);
  const edited=edit(m,{type:"set_parameters",id:long,scope:"type",values:{fp_min_psi:9}});
  expect(evaluate(edited).grid.rows).toEqual([...expectedRows.slice(0,2),[long,"run0-s1","sprinkler","5.60","9.00","16.80"]]);
  expect(evaluate(JSON.parse(JSON.stringify(edited))).grid).toEqual(evaluate(edited).grid);
  const unlinked=edit(m,{type:"disconnect_run",elementId:"run0-s1",port:"end"});
  expect(evaluate(unlinked).grid.rows).toEqual(expectedRows.slice(0,2));
});
test("genuinely omitted/partial values remain Unrated; invalid and underflow/overflow never produce zero", () => {
  const m=fixture();
  const partial=withDefinition(m,ratedType(base,"sprinkler",5.6));
  expect(evaluate(partial).grid.rows[2]).toEqual([long,"run0-s1","sprinkler","5.60","Unknown","Unrated"]);
  const small=withDefinition(m,ratedType(base,"sprinkler",0.0001,0.0001));
  expect(evaluate(small).grid.rows[2]?.slice(3)).toEqual(["1.00e-4","1.00e-4","1.00e-6"]);
  expect(demandGpm(5.6,7)).toBeCloseTo(14.816207341962,10);
  for(const bad of [0,-1,NaN,Infinity,Number.MIN_VALUE]){
    expect(()=>demandGpm(bad,7)).toThrow();
    expect(()=>demandGpm(5.6,bad)).toThrow();
  }
  expect(()=>demandGpm(Number.MAX_VALUE,9)).toThrow();
  expect(()=>ratedType(base,"sprinkler",-1)).toThrow();
  expect(() => ratedType(base, "sprinkler", Number.MIN_VALUE, 7)).toThrow();
  const valid = ratedType(base, "sprinkler", 5.6, 9);
  for(const k of [Number.MAX_VALUE, Number.MIN_VALUE]){
    const type = { ...valid, typeValues: { ...valid.typeValues, [kName]: k } };
    const result=evaluate(withDefinition(m,type));
    expect(result.problem).toBeTruthy();expect(result.grid.rows).toEqual([]);
  }
});
test("malformed linked rating declarations refuse, both asymmetric links refuse, other system is excluded", () => {
  const m=fixture(), rated=ratedType(base,"sprinkler",5.6,7);
  const mutParam=(change: object)=>rated.typeParams.map(p=>p.name===kName?{...p,...change}:p);
  const malformed: PartTypeDefinition[] = [
    {...rated,typeParams:mutParam({unit:"mm"})},
    {...rated,typeParams:mutParam({formula:"1"})},
    {...rated,typeParams:[...rated.typeParams,...rated.typeParams.filter(p=>p.name===kName)]},
    {...rated,typeValues:{...rated.typeValues,[kName]:"5.6"}},
    {...rated,typeValues:{...rated.typeValues,[kName]:NaN}},
    {...rated,typeValues:{...rated.typeValues,[kName]:-1}},
    {...rated,typeValues:{...rated.typeValues,[kName]:0}},
    {...rated,typeParams:rated.typeParams.filter(p=>p.name!==kName)},
    {...rated,typeValues:{fp_device_kind:"sprinkler",[pName]:7}},
    {...rated,instanceParams:[...rated.typeParams.filter(p=>p.name===kName)]},
    {...rated,connectors:[{...rated.connectors[0]!,role:"source"}]},
    {...rated,connectors:[{...rated.connectors[0]!,flowDirection:"out"}]},
  ];
  for(const d of malformed){const out=evaluate(withDefinition(m,d));expect(out.problem).toBeTruthy();expect(out.grid.rows).toEqual([]);}
  const p=m.elements[long], run=m.elements["run0-s1"], type=m.elements[long+"-type"];
  if(p?.kind!=="part"||run?.kind!=="run_segment"||type?.kind!=="part_type")throw Error("Missing fixture");
  for(const e of [
    {...m.elements,[p.id]:{...p,values:{...p.values,[kName]:4}}},
    {...m.elements,[p.id]:{...p,links:{}}},
    {...m.elements,[run.id]:{...run,links:{}}},
    {...m.elements,[p.id]:{...p,deleted:true}},
    {...m.elements,[type.id]:{...type,deleted:true}},
  ]){const out=evaluate({...m,elements:e});expect(out.problem).toBeTruthy();expect(out.grid.rows).toEqual([]);}
  const separate=edit(m,{type:"route_run",idPrefix:"other",levelId:"deck",domain:"pipe",elevationMm:2500,
    system:{id:"other",kind:wet,name:"Other"},size:{shape:"pipe",nominalMm:25.4,material:"black_steel",spec:"sch40"},
    points:[{x:0,y:5000},{x:6000,y:5000}]});
  expect(evaluate(separate).grid.rows).toEqual(expectedRows);
  expect(evaluate(m,{...def,elementId:"missing"}).problem).toBeTruthy();
});
test("both case modes fit the same cached form, even with a prior plain evaluation, explicit width cannot lose text", () => {
  const m=fixture();
  const a=withDrawingCapitals(false,()=>evaluate(m));
  const b=withDrawingCapitals(true,()=>evaluate(m));
  const cold:ModelState=JSON.parse(JSON.stringify(m));
  const c=withDrawingCapitals(true,()=>evaluate(cold));
  const d=withDrawingCapitals(false,()=>evaluate(cold));
  expect(a).toBe(b);expect(c).toBe(d);
  expect(a.grid.widths).toEqual(c.grid.widths);
  expect(a.grid.widths[0]).toBeGreaterThanOrEqual(withDrawingCapitals(true,()=>paperTextWidth(long,2))+2.4);
  const narrow:FormScheduleDefinition={...def,template:{...def.template,body:{layout:"rows",columns:def.template.body.columns.map((col,i)=>i===0?{...col,widthMm:40}:col)}}};
  expect(evaluate(m,narrow).problem).toBeTruthy();
  expect(evaluate(m,narrow).grid.rows).toEqual([]);
  expect(evaluate(m,{...def,graphics:{maxWidthMm:40}}).problem).toBeTruthy();
  expect(def.template.body.columns[0]?.widthMm).toBeUndefined();
  let sheet=edit(m,{type:"create_sheet",sheetId:"sheet",number:"FP-601",name:"Minimum outlets"});
  sheet=edit(sheet,{type:"create_view",viewId:"view",name:"Minimum outlets",viewType:"schedule",props:{formSchedule:def}});
  sheet=edit(sheet,{type:"place_viewport",viewportId:"vp",sheetId:"sheet",viewId:"view",center:{x:300,y:250}});
  sheet=edit(sheet,{type:"set_print_capitals",capitals:true});
  const view=sheet.elements.view;
  if(view?.kind!=="view"||!view.props?.formSchedule)throw Error("Missing form");
  evaluate(sheet,view.props.formSchedule); // warm in normal mode before actual paper layout
  const scene=buildSheetSceneFor(sheet,"sheet",{projectName:"Synthetic FP review"});
  expect(scene.printCapitals).toBe(true);
  const texts=scene.primitives.flatMap(p=>p.kind==="text"?[p.text]:[]);
  expect(texts).toEqual(expect.arrayContaining([long,"14.82","Unrated","N/A"]));
  expect(drawingCaps(long)).toBe(long.toUpperCase());
});

test("paper identity refuses unsupported glyphs, whitespace and distinct IDs that collide in capitals", () => {
  for (const [ids, runs, problem] of [
    [["QA-🙂","QA-b","QA-c"],["run0","run1","run2"],/printable ASCII outlet IDs/],
    [["  ","QA-b","QA-c"],["run0","run1","run2"],/printable ASCII outlet IDs/],
    [["QA-A","qa-a","QA-c"],["run0","run1","run2"],/Ambiguous outlet IDs/],
    [["QA-a","QA-b","QA-c"],["RunA","runa","runC"],/Ambiguous run IDs/],
    [["QA-a","QA-b","QA-c"],["Run-🙂","runB","runC"],/printable ASCII run IDs/],
  ] as const) {
    const m=fixture([...ids],[...runs]);
    for (const caps of [false,true]) {
      const result=withDrawingCapitals(caps,()=>evaluate(m));
      expect(result.problem).toMatch(problem);
      expect(result.grid.rows).toEqual([]);
      expect(result.grid.rowIds).toEqual([]);
    }
  }
});

test("convert typed metric ratings exactly once and reject unitless or wrong-kind inputs", () => {
  const k = measure("k_factor", 80, "L/min/bar^0.5");
  const pressure = measure("pressure", 0.5, "bar");
  const type = fpDeviceType(base, "sprinkler", k, pressure);
  expect(type.typeParams).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: pName, label: "Minimum pressure", unit: "psi" }),
    expect.objectContaining({ name: kName, label: "K-factor", unit: "gpm/psi^0.5" }),
  ]));
  expect(measureIn(measure("pressure", Number(type.typeValues[pName]), "psi"), "bar")).toBeCloseTo(0.5, 8);
  expect(measureIn(measure("k_factor", Number(type.typeValues[kName]), "gpm/psi^0.5"), "L/min/bar^0.5")).toBeCloseTo(80, 8);
  const row = evaluate(withDefinition(fixture(), type)).grid.rows[2];
  expect(row?.slice(3)).toEqual(["5.55", "7.25", "14.94"]);
  expect(() => fpDeviceType(base, "sprinkler", pressure, k)).toThrow();
  expect(() => fpDeviceType(base, "sprinkler", k, measure("stress", 7, "psi"))).toThrow();
  // @ts-expect-error Untyped scripts cannot pass bare pressure magnitudes either.
  expect(() => fpDeviceType(base, "sprinkler", k, 0.5)).toThrow();
});

test("keep title and header placeholders live on the bound wet system", () => {
  const m = fixture();
  const system = m.elements.s;
  if (system?.kind !== "mep_system") throw Error("Missing system");
  const bound = { ...def, template: { ...def.template, title: "SYSTEM {name}",
    header: { columns: 1, fields: [{ label: "System", value: "{name}" }] } } };
  for (const name of ["FP wet", "Sprinkler wing"]) {
    const form = evaluate({ ...m, elements: { ...m.elements, s: { ...system, name } } }, bound);
    expect(form.problem).toBeNull();
    expect(form.title).toBe("SYSTEM " + name.toUpperCase());
    expect(form.header).toEqual([{ label: "System", value: name }]);
    expect(form.grid.rows).toEqual(expectedRows);
  }
});

test.each([false, true])("prints the entire bound name with compact header padding, capitals %s", (capitals) => {
  const m = fixture();
  const system = m.elements.s;
  if (system?.kind !== "mep_system") throw Error("Missing system");
  const name = "W".repeat(60);
  const bound = { ...def, graphics: { cellPaddingMm: 0.4 }, template: { ...def.template, title: "FP",
    header: { columns: 2, fields: [{ label: "System", value: "{name}" }] } } };
  let sheet = edit({ ...m, elements: { ...m.elements, s: { ...system, name } } },
    { type: "create_sheet", sheetId: "sheet", number: "FP-601", name: "Minimum outlets" });
  sheet = edit(sheet, { type: "create_view", viewId: "view", name: "Minimum outlets", viewType: "schedule", props: { formSchedule: bound } });
  sheet = edit(sheet, { type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "view", center: { x: 350, y: 250 } });
  if (capitals) sheet = edit(sheet, { type: "set_print_capitals", capitals });
  const scene = buildSheetSceneFor(sheet, "sheet", { projectName: "Synthetic FP review" });
  const texts = scene.primitives.flatMap(p => p.kind === "text" ? [p.text] : []);
  expect(texts).toContain(name);
  expect(texts).toContain(long);
  expect(texts).toContain("14.82");
});

test("FP-601 shows each rating case from its linked wet branch", () => {
  const empty: ModelState = { modelId: "fp-601", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = edit(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const m = showcaseFpMinimum().reduce(edit, level);
  const view = m.elements["list-fp601"];
  if (view?.kind !== "view" || !view.props?.formSchedule) throw Error("Missing FP-601 schedule");
  expect(evaluate(m, view.props.formSchedule).grid.rows.map(row => row[5])).toEqual(["14.82", "Unrated", "N/A"]);
  expect(sheetProof(m, "sheet-fp601", { projectName: "Showcase" }).findings).toEqual([]);
});

test("custom templates must still expose the printed outlet and its run", () => {
  const model = fixture();
  for (const missing of ["{device}", "{run}"]) {
    const columns = def.template.body.columns.filter(column => column.value !== missing);
    const result = evaluate(model, { ...def, template: { ...def.template, body: { layout: "rows", columns } } });
    expect(result.problem).toMatch(/identify each outlet/);
    expect(result.grid.rowIds).toEqual([]);
  }
});
