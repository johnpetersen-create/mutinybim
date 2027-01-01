/** @jest-environment node */
import { asRevision, sliceModel, asConnectionId, asElementId, evaluateFormSchedule, formTable, canonicalJson, type FormScheduleDef, type ModelState } from "@permitzip/bim-kernel";
import { FP_MINIMUM } from "../src/fp-minimum";
import { FP_BALANCED, FP_LOSSES } from "../src/fp-balanced";
import { fpTeeCommand } from "../src/fp-tee";
import { fpSupplyCommand } from "../src/fp-supply";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { FP_PIN, FP_SCHEDULE, readTree, solvePinned } from "../src/fp-schedule";
import { applyCommand as apply, fixture, run } from "./fp-fixture";

function definition(form: FormScheduleDef) {
  if (!form.template) throw Error("Missing native template");
  return { kind:form.kind,template:form.template,elementId:"s" };
}

function show(m: ModelState, form = FP_BALANCED) {
  return form.evaluate(m,definition(form));
}

test("live outlets retain both paths and disclose omitted fittings and supply", () => {
  const m = fixture(1350);
  const saved = canonicalJson(m);
  const result = show(m);
  expect(result.problem).toBeNull();
  expect(result.title).toContain("SYNTHETIC");
  expect(result.grid.headings).toHaveLength(11);
  const native = readTree(m,"s");
  expect(result.grid.rows.map(r => r.slice(0,4))).toEqual(native.audit.outlets.map(h =>
    [h.id,h.minimumPsi.toFixed(2),h.flowGpm.toFixed(3),h.outletPsi.toFixed(3)]));
  expect(result.notes.join(" ")).toContain("No supply assessment");
  expect(result.notes.join(" ")).toContain("Head margins display as zero for governing ties");
  expect(show(m,FP_LOSSES).grid.headings).toHaveLength(8);
  for (const form of [FP_BALANCED,FP_LOSSES]) {
    expect(show(m,form).notes.join(" ")).toContain("Tee loss omitted");
    expect(show(JSON.parse(saved),form)).toEqual(show(m,form));
  }
  expect(canonicalJson(m)).toEqual(saved);
});

test("tee paths and supply update live even on a template with stale study notes", () => {
  const m = fixture(0);
  const t = apply(m,fpTeeCommand(m,"tee-b-f1",0.35,1.25,"Synthetic T1"));
  const d = definition(FP_BALANCED);
  const old = { ...d,template:{...d.template,title:"BALANCED OUTLETS / WET TREE STUDY",
    notes:[{mark:"K",text:"Keep field note"},{mark:"S",text:"Centreline lengths. Valve and transition losses included. Tee loss omitted. No supply assessment. Study only."}]} };
  const detail = show(t,FP_LOSSES);
  // At reviewer text size, keep both bore conventions inside the printable width.
  const paper = formTable(t,{...definition(FP_LOSSES),textSizeMm:3.5});
  expect(paper.form.problem).toBeNull();
  expect(paper.size.x).toBeLessThanOrEqual(313);
  expect(detail.problem).toBeNull();
  expect(detail.grid.rows.map(r=>r.slice(0,4))).toEqual([
    ["tee-b-f1","tee main","N/A","0.35"],["tee-b-f1","tee branch","N/A","1.25"],
  ]);
  const curve = (residualGpm: number) => apply(t,fpSupplyCommand(t,"s",{
    residualGpm,staticPsi:80,residualPsi:40,source:"Synthetic A",
  }));
  const within = curve(100);
  const displayed = FP_BALANCED.evaluate(within,old);
  expect(displayed.title).not.toMatch(/balanced/i);
  expect(displayed.notes.join(" ")).toContain("Keep field note");
  expect(displayed.notes.join(" ")).toMatch(/Tee losses included.*Available.*Margin/);
  expect(displayed.notes.join(" ")).not.toMatch(/omitted|No supply/);
  const outside = FP_BALANCED.evaluate(curve(1),old);
  expect(outside.notes.join(" ")).toContain("margin unknown");
  expect(outside.notes.join(" ")).not.toMatch(/Available [0-9]/);
});

test("body loss propagates to both heads and an incomplete edit refuses both forms", () => {
  const v = apply(fixture(0),{ type:"place_run_accessory", accessoryId:"v", segmentId:"fp-s1",
    atMm:1000, family:"pipe.valve.study_gate", params:{valve_state:"open"} });
  expect(run(v)).toEqual({refused:"AUTHORED_BODY_K_REQUIRED v"});
  for (const form of [FP_BALANCED,FP_LOSSES]) expect(show(v,form).problem).toContain("AUTHORED_BODY_K_REQUIRED v");
  const m = apply(v,{type:"set_fitting_coefficient",fittingId:"v",role:"body",c:2,
    by:"Synthetic QA",at:"2026-01-01T00:00:00Z"});
  const loss = show(m,FP_LOSSES).grid.rows[0];
  expect(loss?.slice(0,4)).toEqual(["v","valve","open","2"]);
  expect(Number(loss?.[6])).toBeGreaterThan(0);
  expect(show(m).grid.rows.map(row => row[9])).toEqual([loss?.[6],loss?.[6]]);
});

test.each([FP_BALANCED,FP_LOSSES])("missing required column refuses $kind", form => {
  const d = definition(form);
  const body = d.template.body;
  const template = { ...d.template,body:{...body,columns:body.columns.slice(1)} };
  expect(form.evaluate(fixture(0),{...d,template}).problem).toContain("requires exactly one column");
});

test("retain outlet ID despite changed mark and preserve a small positive rating", () => {
  const m = fixture(0);
  const type = m.elements["QA-1-type"], part = m.elements["QA-1"];
  if (type?.kind !== "part_type" || part?.kind !== "part") throw Error("Missing fixture head");
  Object.assign(type.definition.typeValues,{fp_min_psi:0.0001});
  const row = show({...m,elements:{...m.elements,[part.id]:{...part,mark:"Changed"}}}).grid.rows[0];
  expect(row?.[0]).toBe("QA-1");
  expect(Number(row?.[1])).toBeGreaterThan(0);
});

test("reject two distinct outlet IDs that print alike in capital letters", () => {
  const m = fixture(0);
  const part = m.elements["QA-2"], pipe = m.elements["fp-s2"];
  if (part?.kind !== "part" || pipe?.kind !== "run_segment") throw Error("Missing fixture head");
  const id = asElementId("qa-1");
  const elements = {...m.elements};
  delete elements[part.id];
  elements[id] = {...part,id};
  elements[pipe.id] = {...pipe,links:{...pipe.links,end:{elementId:id,port:"inlet"}}};
  const renamed = {...m,elements};
  expect(readTree(renamed,"s").audit.outlets.map(h=>h.id)).toEqual(["QA-1","qa-1"]);
  expect(show(renamed).problem).toBeTruthy();
});

test("tiny negative supply margin stays visible as a deficit", () => {
  const base = fixture(0);
  const m = apply(base,fpTeeCommand(base,"tee-b-f1",0,0,"Explicit zero"));
  const demand = readTree(m,"s");
  const source = fpSupplyCommand(m,"s",{staticPsi:80,residualPsi:demand.entryPsi-0.0001,
    residualGpm:demand.totalGpm,source:"Synthetic deficit"});
  const notes = show(apply(m,source)).notes.join(" ");
  expect(notes).toMatch(/deficit/i);
  expect(notes).not.toMatch(/Margin -?0\.000 psi/);
});

test.each([80,8])("in-range supply at %i psi with omitted tee withholds both signs of margin", staticPsi => {
  const base = fixture(0);
  const supplied = apply(base,fpSupplyCommand(base,"s",{
    staticPsi,residualPsi:staticPsi/2,residualGpm:100,source:"Synthetic coverage",
  }));
  const curve = readTree(supplied,"s").audit.supplyCurve;
  expect(curve?.marginPsi).toBeNull();
  expect(curve?.omittedTeeIds).toEqual(["tee-b-f1"]);
  expect(Math.sign(curve!.modeledMarginPsi!)).toBe(staticPsi===80 ? 1 : -1);
  const result = show(supplied);
  expect(result.problem).toBeNull();
  const text = result.notes.join(" ");
  expect(text).toContain("Available "+curve!.availablePsi!.toFixed(3)+" psi");
  expect(text).toContain("Supply margin withheld");
  expect(text).toContain("Tee loss omitted");
  expect(text).not.toMatch(/demand exceeds|deficit|margin [+-]?\d/i);
  expect(show(JSON.parse(canonicalJson(supplied)))).toEqual(result);
});

test("above-range demand remains unknown with an omitted tee", () => {
  const m = fixture(0);
  const notes = show(apply(m,fpSupplyCommand(m,"s",{
    staticPsi:80,residualPsi:40,residualGpm:1,source:"Synthetic range",
  }))).notes.join(" ");
  expect(notes).toContain("Demand exceeds tested flow");
  expect(notes).toContain("Tee loss omitted");
  expect(notes).not.toMatch(/deficit|margin [+-]?\d|available \d/i);
});

test.each([FP_BALANCED,FP_LOSSES])("refuse a second spelling of a required column in $kind", form => {
  const d = definition(form);
  const body = d.template.body;
  const first = body.columns[0]!;
  const alias = { ...first, value:"{ " + first.value.slice(1,-1) + " }" };
  const template = { ...d.template,body:{...body,columns:[...body.columns,alias]} };
  expect(form.evaluate(fixture(0),{...d,template}).problem).toContain("requires exactly one column");
});

test.each([FP_BALANCED,FP_LOSSES])("hide deleted wet systems from $kind subjects", form => {
  const model = fixture(0);
  expect(form.subjects?.(model).map(s=>s.id)).toEqual(["s"]);
  const removed: ModelState = JSON.parse(canonicalJson(model));
  Object.assign(removed.elements.s!,{deleted:true});
  expect(form.subjects?.(removed)).toEqual([]);
});

test.each([FP_BALANCED, FP_LOSSES])("connection-only changes invalidate $kind even at the same revision", form => {
  const base = fixture(0);
  const tee = apply(base, fpTeeCommand(base,"tee-b-f1",0.35,1.25,"Synthetic T1"));
  const valid = apply(tee,fpSupplyCommand(tee,"s",{staticPsi:80,residualPsi:40,residualGpm:100,source:"Synthetic A"}));
  const d = definition(form);
  const before = evaluateFormSchedule(valid,d);
  expect(before.problem).toBeNull();
  if (form === FP_BALANCED) expect(before.notes.join(" ")).toMatch(/Margin [1-9]/);
  const a = {elementId:asElementId("QA-1"),end:"inlet"};
  const b = {elementId:asElementId("fp-supply-s"),end:"in"};
  for (const endpoints of [{a,b},{a:b,b:a}]) {
    const bad = {...valid,connections:[...valid.connections,{id:asConnectionId("illegal"),...endpoints}]};
    expect(bad.elements).toBe(valid.elements);
    expect(run(bad)).toMatchObject({refused:expect.stringContaining("SUPPLY_BINDING")});
    for (const refused of [evaluateFormSchedule(bad,d),formTable(bad,d).form]) {
      expect(refused.problem).toContain("SUPPLY_BINDING");
      expect(refused.grid.rows).toEqual([]);
      expect(refused.notes).toEqual([]);
    }
    const repaired = {...bad,connections:[...valid.connections]};
    expect(evaluateFormSchedule(repaired,d)).toEqual(before);
    const reopened: ModelState = JSON.parse(canonicalJson(repaired));
    expect(formTable(reopened,d).form).toEqual(before);
  }
  for (const incomplete of [{elements:valid.elements}, {...valid,storedFlows:new Set<string>()},
    {...valid,partialRead:true as const}, {...valid,complete:false}, {...valid,areaOnly:true}]) {
    expect(form.evaluate(incomplete,d).problem).toContain("INCOMPLETE_SCOPE");
    expect(evaluateFormSchedule(incomplete,d).problem).toContain("INCOMPLETE_SCOPE");
    expect(formTable(incomplete,d).form.notes).toEqual([]);
    expect(evaluateFormSchedule(valid,d)).toEqual(before);
  }
});

test.each([FP_BALANCED,FP_LOSSES])("refuse blank columns, relabelled quantities and clipped $kind bodies", form => {
  const m = fixture(0), d = definition(form), { body } = d.template;
  for (const columns of [
    [...body.columns,{value:"{unknown}",heading:"Unknown"}],
    body.columns.map(c => c.value === "{flow}" ? {...c,heading:"Loss psi"} : c),
    body.columns.map(c => ({...c,widthMm:2})),
  ]) {
    const template = {...d.template,body:{...body,columns}};
    const refused = formTable(m,{...d,template}).form;
    expect(refused.problem).toBeTruthy();
    expect(refused.grid.rows).toEqual([]);
    expect(refused.notes).toEqual([]);
  }
});

test("unit projection follows the model while paper identifies the native study", () => {
  const base = fixture(1200);
  const us = apply(base,fpTeeCommand(base,"tee-b-f1",0.35,1.25,"Synthetic T1"));
  const si = apply(us,{type:"set_model_unit_system",expected:"imperial",unitSystem:"metric"});
  const kg = 0.45359237, gravity = 9.80665, inch = 0.0254;
  const kPa = kg*gravity/(inch*inch*1000);
  const litres = 231*(inch**3)*1000;
  const native = readTree(us,"s");
  expect(readTree(si,"s")).toEqual(native);
  for (const form of [FP_BALANCED,FP_LOSSES]) {
    const d = definition(form);
    for (const snapshot of [us,si,us]) {
      const result = run(snapshot) as {receipt: Record<string,string>};
      const view = evaluateFormSchedule(snapshot,d);
      expect(view.problem).toBeNull();
      for (const digest of Object.values(result.receipt)) expect(view.notes.join(" ")).toContain(digest.slice(0,23));
      expect(view.grid.headings).toContain(snapshot === si ? "Flow L/s" : "Flow gpm");
    }
  }
  const head = native.audit.outlets[0]!;
  expect(show(si).grid.rows[0]?.slice(0,4)).toEqual([
    head.id,(head.minimumPsi*kPa).toFixed(2),(head.flowGpm*litres/60).toFixed(3),(head.outletPsi*kPa).toFixed(3),
  ]);
  const minimum = definition(FP_MINIMUM);
  const prior = evaluateFormSchedule(us,minimum);
  const metric = evaluateFormSchedule({...si,elements:us.elements},minimum);
  expect(metric.grid.headings).toContain("K (L/min/sqrt(bar))");
  expect(metric.grid.rows[0]?.slice(3)).toEqual([
    (5.6*litres/Math.sqrt(kPa/100)).toFixed(2),(head.minimumPsi*kPa).toFixed(2),(5.6*Math.sqrt(head.minimumPsi)*litres/60).toFixed(2),
  ]);
  expect(evaluateFormSchedule(us,minimum)).toBe(prior);
  const tee = native.audit.teeLosses![0]!;
  expect(show(si,FP_LOSSES).grid.rows[0]?.slice(4,7)).toEqual([
    (tee.referenceIn*25.4).toFixed(4),(tee.flowGpm*litres/60).toFixed(3),(tee.psi*kPa).toFixed(4),
  ]);
});

test("an area subscription cannot certify a whole-system study", () => {
  const full = fixture(0);
  const area = sliceModel(full,{areas:[{level:"Deck"}]});
  expect(area.partialRead).toBe(true);
  for (const form of [FP_BALANCED,FP_LOSSES]) {
    const d = definition(form);
    expect(evaluateFormSchedule(area,d).problem).toContain("INCOMPLETE_SCOPE");
    expect(evaluateFormSchedule(full,d).problem).toBeNull();
  }
});

test("both printed forms share a study only within one complete snapshot", () => {
  const full = fixture(0);
  const pin = jest.spyOn(FP_PIN,"run");
  try {
    for (const form of [FP_BALANCED,FP_LOSSES]) {
      const d = definition(form);
      const bound = {...d,template:{...d.template,header:{columns:1,fields:[{label:"System",value:"{name}"}]}}};
      const printed = evaluateFormSchedule(full,bound);
      expect(printed.header).toEqual([{label:"System",value:"FP wet"}]);
      expect(evaluateFormSchedule(full,bound)).toBe(printed);
      expect(evaluateFormSchedule({...full,partialRead:true},bound).problem).toContain("INCOMPLETE_SCOPE");
    }
    expect(pin).toHaveBeenCalledTimes(1);
    const newer = {...full,revision:asRevision(full.revision+1)};
    const d = definition(FP_BALANCED);
    expect(evaluateFormSchedule(newer,d).notes.join(" ")).toContain("rev "+newer.revision+".");
    expect(pin).toHaveBeenCalledTimes(2);
  } finally {
    pin.mockRestore();
  }
});

test("a live study is the same study the schedule read returns, refusals included", () => {
  const m = fixture(0);
  const pin = FP_PIN.run(m,{systemId:"s"},WHOLE_MODEL_READ_SCOPE);
  if ("refused" in pin) throw Error(pin.refused);
  expect(solvePinned(m,pin)).toEqual(FP_SCHEDULE.run(m,pin,WHOLE_MODEL_READ_SCOPE));
  // A pin made before an edit still can't reach a result through the read.
  expect(FP_SCHEDULE.run({...m,settings:{...m.settings,projectName:"Edited"} as ModelState["settings"]},pin,WHOLE_MODEL_READ_SCOPE)).toMatchObject({refused:expect.stringContaining("STALE_SNAPSHOT")});
});
