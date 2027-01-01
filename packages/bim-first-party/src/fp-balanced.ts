import { drawingCaps, elementsOfKind, isLiveElement, formScheduleSupport as forms, lengthText, sameRow, unitSystemOf, type FormCellSource, type FormRoute, type FormRouteMark, type ModelState, type FormScheduleDefinition, type FormScheduleDef } from "@permitzip/bim-kernel";
import type { UnitCode } from "@permitzip/bim-units";
import { activePackSet, WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { FP_PIN, solvePinned } from "./fp-schedule";
import { formUnits } from "./fp-form-units";

export function liveBalance(model: Pick<ModelState,"elements"> & Partial<ModelState>, def: FormScheduleDefinition) {
  if (!forms.completeModel(model)) throw Error(forms.INCOMPLETE_SCOPE);
  if (!def.elementId) throw Error("Select a wet sprinkler system");
  verifyIds([def.elementId]);
  // Both forms print the same study. Share one verified result per system
  // and immutable snapshot across templates, sizing and painting.
  const studies = activePackSet().memo("fire_protection#liveBalance", () =>
    new WeakMap<ModelState, Map<string, ReturnType<typeof runStudy>>>());
  let systems = studies.get(model);
  if (!systems) {
    systems = new Map();
    studies.set(model, systems);
  }
  const prior = systems.get(def.elementId);
  if (prior) return prior;
  const result = runStudy(model, def.elementId);
  systems.set(def.elementId, result);
  return result;
}

function runStudy(model: ModelState, systemId: string) {
  const pin = FP_PIN.run(model,{systemId},WHOLE_MODEL_READ_SCOPE);
  if ("refused" in pin) throw Error(pin.refused);
  return solvePinned(model,pin);
}

export function requireColumns(def: FormScheduleDefinition, keys: string[]) {
  const columns = forms.templateColumnKeys(def);
  for (const key of keys) {
    if (columns.filter(column => column === key.slice(1,-1)).length !== 1)
      throw Error("Hydraulic schedule requires exactly one column for " + key);
  }
}

const outletTitle = "OUTLETS / SYNTHETIC WET TREE";
const fittingTitle = "FITTING LOSSES / SYNTHETIC WET TREE";

// Replace only known placeholders. User notes can use the same mark.
const legacyOutlet = "Centreline lengths. Valve and transition losses included. Tee loss omitted. No supply assessment. Study only.";
const legacyFitting = "Dimensionless body K at upstream bore. Tee losses omitted. Valve positions are study inputs.";

export function printed(value: number, places: number) {
  const fixed = value.toFixed(places);
  return value !== 0 && Number(fixed) === 0 ? value.toExponential(places) : fixed;
}

export function verifyIds(ids: string[]) {
  const seen = new Map<string,string>();
  for (const id of ids) {
    const key = drawingCaps(id);
    if (!/^[\x21-\x7e]+$/.test(id) || (seen.has(key) && seen.get(key) !== id))
      throw Error("Use distinct, printable ASCII IDs for the hydraulic schedule");
    seen.set(key,id);
  }
}

function sourceText(value: string) {
  if (!/^[\x20-\x7e]+$/.test(value)) throw Error("Use a printable ASCII study reference");
  return value;
}

/** Fixed stand-ins for a receipt's revision and digests, at least as wide as what prints. */
export const widestRevision = "0".repeat(10);
// "d" is as wide as any hexadecimal digit, in capitals too.
export const widestDigest = (digest: string) => digest.replace(/:.*$/,rest=>":"+"d".repeat(rest.length-1));

/** Which saved model the study read. Any edit to the model changes these, so they aren't the sheet's own content. */
function receiptNotes(result:Pick<ReturnType<typeof liveBalance>,"systemId"|"revision"|"receipt">, widest = false) {
  const { snapshotDigest,studyDigest,resultDigest } = result.receipt;
  const prefixes = [snapshotDigest,studyDigest,resultDigest].map(d=>d.slice(0,23));
  return [
    {mark:"R",text:"System "+result.systemId+" rev "+(widest ? widestRevision : result.revision)+". Receipt prefixes for snapshot, request, result:"},
    {mark:"D",text:prefixes.map(d=>widest ? widestDigest(d) : d).join(" / ")},
  ];
}

function studyForm(model:Pick<ModelState,"elements">, study:ReturnType<typeof withStudyNote>, rows:Parameters<typeof forms.listForm>[2], result:ReturnType<typeof liveBalance>) {
  const { paper, receiptStart } = study;
  const widest = receiptNotes(result,true);
  const provenance = Object.fromEntries(widest.map((n, i) => [receiptStart + i, `[${n.mark}] ${n.text}`]));
  return forms.fitSingleLineList({ ...forms.listForm(model,paper,rows,result.systemId),provenance },paper);
}

function withStudyNote(def: FormScheduleDefinition, title: string, result:ReturnType<typeof liveBalance>, u:ReturnType<typeof formUnits>) {
  const notes = def.template.notes.filter(n => !(n.mark === "S" && n.text === legacyOutlet) && !(n.mark === "K" && n.text === legacyFitting));
  const receiptStart = notes.length;
  notes.push(...receiptNotes(result));
  const { supplyCurve:curve, junctions } = result.audit;
  const omitted = junctions.filter(j => j.loss === "tee loss omitted").length;
  const scope = !junctions.length ? "No tees." : !omitted ? "Tee losses included." :
    omitted === junctions.length ? "Tee loss omitted." : "Some tee losses omitted.";
  notes.push({mark:"K",text:scope + " Tee K at outlet flow and bore. Body K at inlet bore. Study only."});
  if (title === outletTitle) {
    const { tiePsi, tieRelative } = result.audit.methods;
    notes.push({mark:"H",text:"Head margins display as zero for governing ties within "+(u.metric ? u.p(tiePsi).toExponential(6) : tiePsi)+" "+u.pressure+" and "+tieRelative+" relative tolerance."});
    if (!curve) notes.push({mark:"S",text:"No supply assessment."});
    else {
      const input = (n: number) => u.metric ? printed(n,3) : String(n);
      notes.push({mark:"S",text:sourceText(curve.source)+" / Static "+input(u.p(curve.staticPsi))+" "+u.pressure+
        ", residual "+input(u.p(curve.residualPsi))+" "+u.pressure+" at "+input(u.q(curve.residualGpm))+" "+u.flow+". Exponent 1.852."});
      const available = curve.availablePsi;
      const answer = available === null ? "Demand exceeds tested flow. Available pressure and margin unknown." :
        "Available "+printed(u.p(available),3)+" "+u.pressure+" at "+printed(u.q(result.totalGpm),3)+" "+u.flow+". "+
        (curve.marginPsi === null ? "Supply margin withheld because tee losses are omitted." :
          "Margin "+printed(u.p(curve.marginPsi),3)+" "+u.pressure+"."+(curve.marginPsi<0 ? " PRESSURE DEFICIT" : ""));
      notes.push({mark:"P",text:answer});
    }
  }
  return { paper: { ...def,template:{ ...def.template,title,notes } }, receiptStart };
}

// Subject lists can use elements alone. Both calculations need the complete connection graph.
export const wetSubjects: NonNullable<FormScheduleDef["subjects"]> = ({ elements }) => elementsOfKind(elements,"mep_system")
    .filter(s => isLiveElement(s) && s.systemKind === "fire_protection_wet" && s.domain === "pipe")
    .map(s => ({ id:s.id, name:s.name }));

type Study = ReturnType<typeof liveBalance>;
type Units = ReturnType<typeof formUnits>;
type Model = Parameters<FormScheduleDef["evaluate"]>[0];

type Outlet = Study["audit"]["outlets"][number];

/** One printed cell with the value it is made from, so the paper and its source can't drift apart. `cite`: whom an entered value is cited to. */
interface Cell { text: string; value: number | string; unit: UnitCode | null; basis: string; shown?: { value: number; unit: UnitCode }; rests: Rests; cite?: string }
/** What a value rests on: its row's own first record, the row's stored records, its row's solved path, that path and the outlets fed through its last pipe, the outlets that set the entry pressure, or every outlet. */
type Rests = "own" | "stored" | "path" | "fed" | "entry" | "outlets";
/** `fed`: the outlets whose water passes the row's section. */
interface Row { ids: string[]; to: string; section: number; cells: Record<string,Cell>; records: { id: string; role: string }[]; fed?: readonly Outlet[] }

const word = (text: string, basis: string): Cell => ({ text,value:text,unit:null,basis,rests:"own" });
const inUnit = (u: Units, value: number, unit: UnitCode) => u.metric ? { shown:{ value,unit } } : {};
const psi = (u: Units, value: number, places: number, basis: string, rests: Rests = "path"): Cell =>
  ({ text:printed(u.p(value),places),value,unit:"psi",basis,rests,...inUnit(u,u.p(value),"kPa") });
const gpm = (u: Units, value: number, basis: string, rests: Rests = "path"): Cell =>
  ({ text:printed(u.q(value),3),value,unit:"gpm",basis,rests,...inUnit(u,u.q(value),"L/s") });

/** A few outlets by name. More than a few: null. */
function outletNames(ids: readonly string[]) {
  return ids.length > 4 ? null : ids.length > 1 ? ids.slice(0,-1).join(", ")+" and "+ids.at(-1) : ids.join("");
}

/** Which outlets set the entry pressure, in words. Ties are all named, up to a few. */
function entryBasis({ audit }: Study) {
  const ids = audit.criticalPaths.map(p => p.headId), one = ids.length === 1;
  const names = outletNames(ids) ?? ids.length+" tied outlets";
  return "The entry pressure that gives every outlet its minimum. "+names+(one ? " sets it: its" : " set it: each one's")+
    " minimum plus the losses on its path."+(audit.outlets.length > 1 ? " Flow to the other outlets adds to those losses." : "")+" One value for the whole tree.";
}

/** What the flow in a pipe is made of. */
function flowBasis(fed: readonly Outlet[]) {
  const names = outletNames(fed.map(h => h.id));
  return fed.length === 1 ? "the solved flow of "+names+", the one outlet fed through this pipe." :
    "the sum of the "+fed.length+" outlet flows fed through it"+(names ? ": "+names : "")+".";
}

/** The outlets fed through each section, in the order they are listed. */
function outletsFed({ audit }: Study): Outlet[][] {
  const fed: Outlet[][] = audit.sections.map(() => []);
  for (const h of audit.outlets) for (let i = h.section; i >= 0;) {
    const section = audit.sections[i];
    if (!section || section.parent >= i) throw Error("Incomplete path to " + h.id);
    fed[i]?.push(h);
    i = section.parent;
  }
  return fed;
}

const OUTLET_TYPE = "Outlet type: K and minimum pressure";

function outletRows(result: Study, u: Units): Row[] {
  const paths: { valve:number; transition:number }[] = [];
  for (const section of result.audit.sections) {
    const parent = paths[section.parent];
    const sum = { valve:parent?.valve ?? 0, transition:parent?.transition ?? 0 };
    const row = result.rows[section.index];
    if (!row) throw Error("Missing hydraulic section " + section.index);
    for (const f of row.fittings ?? []) sum[f.kind] += f.psi;
    paths.push(sum);
  }
  const governing = new Set(result.audit.criticalPaths.map(p => p.headId)), sets = entryBasis(result), count = result.audit.outlets.length;
  return result.audit.outlets.map(h => {
    const losses = paths[h.section], row = result.rows[h.section];
    if (!losses || !row) throw Error("Incomplete outlet path " + h.id);
    const governs = governing.has(h.id);
    const margin = psi(u,h.marginPsi,3,"Outlet pressure less this type's minimum. A governing outlet prints as zero.");
    return { ids:[h.id,row.runId],to:h.id,section:h.section,
      records:[{ id:h.id,role:"Outlet" },{ id:h.typeId,role:OUTLET_TYPE }],
      cells:{
        head:word(h.id,"The outlet's stored id."),
        minimum:psi(u,h.minimumPsi,2,"The outlet type's stored minimum pressure.","stored"),
        flow:gpm(u,h.flowGpm,"The type's K times the square root of the solved outlet pressure."),
        pressure:psi(u,h.outletPsi,3,"Entry pressure less friction, elevation, valve, transition and tee losses on the path."),
        loss:psi(u,h.lossPsi,3,"Friction, elevation, valve, transition and tee losses added along the path."),
        margin:governs ? { ...margin,text:"0.000" } : margin,
        governs:{ ...word(governs ? "YES" : "","Whether this outlet's minimum sets the entry pressure, within the study's tie tolerances."),value:governs ? "Yes" : "No",rests:"path" },
        entry:psi(u,result.entryPsi,3,sets,"entry"),
        total:gpm(u,result.totalGpm,count === 1 ? "The solved flow of this tree's one outlet." : "All "+count+" outlet flows of this tree, each added once. One value for the whole tree.","outlets"),
        valve:psi(u,losses.valve,4,"Valve losses added along the path."),
        transition:psi(u,losses.transition,4,"Reducer losses added along the path."),
      } };
  });
}

function fittingRows(model: Model, result: Study, u: Units): Row[] {
  const cells = (f: { id:string; k:number; referenceIn:number; psi:number; markerId?:string }, flowGpm: number, fed: readonly Outlet[], kind: string, state: Cell, bore: string, by: string) => ({
    id:word(f.id,"The fitting's stored id."),kind:word(kind,"The fitting's part in the study."),state,
    factor:{ text:String(f.k),value:f.k,unit:"1" as const,basis:"The entered loss coefficient.",rests:f.markerId ? "stored" as const : "own" as const,cite:by },
    bore:{ text:printed(u.bore(f.referenceIn),4),value:f.referenceIn,unit:"in" as const,basis:bore,rests:"stored" as const,...inUnit(u,u.bore(f.referenceIn),"mm") },
    flow:gpm(u,flowGpm,"The solved flow through the reference pipe: "+flowBasis(fed),"fed"),
    loss:psi(u,f.psi,4,"K times 0.433 times velocity squared over 2g, at the reference pipe's bore and flow. That flow is "+flowBasis(fed),"fed"),
    by:{ ...word(sourceText(by),"Who or what the coefficient is cited to."),rests:f.markerId ? "stored" as const : "own" as const,cite:by },
  }), fedBy = outletsFed(result);
  const bodies = result.rows.flatMap((row,section) => (row.fittings ?? []).map((f): Row => {
    const el = model.elements[f.id];
    if (el?.kind !== "run_fitting" || !el.coefficientOverride) throw Error("Missing K " + f.id);
    const { by } = el.coefficientOverride;
    const state = f.kind === "valve" ? word("open","The valve's stored position in this study.") : word("N/A","Only a valve has a position.");
    const fed = fedBy[section] ?? [];
    return { ids:[f.id,row.runId],to:row.runId,section,fed,records:[{ id:f.id,role:"Fitting and its coefficient" },{ id:row.runId,role:"Reference pipe" }],
      cells:cells(f,row.flowGpm,fed,f.kind,state,"The listed bore of the pipe entering the fitting.",by) };
  }));
  const tees = result.rows.flatMap((row,section): Row[] => {
    const tee = row.teeLoss, fed = fedBy[section] ?? [];
    return tee ? [{ ids:[tee.id,row.runId,tee.markerId],to:row.runId,section,fed,
      records:[{ id:tee.id,role:"Tee" },{ id:tee.markerId,role:"Tee loss record" },{ id:row.runId,role:"Reference pipe" }],
      cells:cells(tee,row.flowGpm,fed,"tee "+tee.role,word("N/A","Only a valve has a position."),"The listed bore of the pipe leaving the tee.",tee.source) }] : [];
  });
  return [...bodies,...tees];
}

const listed = (rows: Row[]) => rows.map(({ ids,cells }) => ({ ids,value:(path: string) => cells[path]?.text ?? "" }));

function cellSource(model: ModelState, result: Study, rows: Row[], ids: readonly string[], field: string): FormCellSource | null {
  const row = rows.find(r => sameRow(r.ids,ids)), cell = row?.cells[field];
  if (!row || !cell) return null;
  const { audit } = result, u = formUnits(model), sections = new Set<number>();
  const pathTo = (to: string, end: number) => {
    const steps: { id: string; label: string }[] = [];
    for (let i = end; i >= 0;) {
      const at = result.rows[i], section = audit.sections[i];
      if (!at || !section || section.parent >= i) throw Error("Incomplete path to " + to);
      sections.add(i);
      steps.unshift({ id:at.runId,label:lengthText(at.toMm-at.fromMm,unitSystemOf(model))+", pressure change "+printed(u.p(at.outletPsi-at.inletPsi),3)+" "+u.pressure });
      i = section.parent;
    }
    return { to,steps };
  };
  const governing = new Set(audit.criticalPaths.map(p => p.headId)), setters = audit.outlets.filter(h => governing.has(h.id));
  const paths = cell.rests === "path" || cell.rests === "fed" ? [pathTo(row.to,row.section)] : cell.rests === "entry" ? setters.map(h => pathTo(h.id,h.section)) : [];
  const records = new Map<string,{ id: string; role: string }>();
  const add = (id: string, role: string) => { if (!records.has(id)) records.set(id,{ id,role }); };
  const solvedWith: { id: string; role: string }[] = [];
  if (cell.rests === "own" || cell.rests === "stored") {
    for (const r of row.records.slice(0,cell.rests === "own" ? 1 : undefined)) add(r.id,r.role);
  } else {
    add(result.systemId,"System: entry and pipe roughness");
    // Each solved value follows from the entry pressure, so what sets it is always named.
    if (cell.rests === "path" || cell.rests === "fed") for (const { id,role } of row.records) add(id,governing.has(id) ? role+", sets the entry pressure" : role);
    if (cell.rests === "fed") for (const h of row.fed ?? []) {
      add(h.id,governing.has(h.id) ? "Outlet fed through this pipe, sets the entry pressure" : "Outlet fed through this pipe");
      add(h.typeId,OUTLET_TYPE);
    }
    for (const h of cell.rests === "outlets" ? audit.outlets : setters) {
      add(h.id,governing.has(h.id) ? "Outlet, sets the entry pressure" : "Outlet");
      add(h.typeId,OUTLET_TYPE);
    }
    for (const f of audit.fittings ?? []) if (sections.has(f.section)) add(f.id,f.kind === "valve" ? "Valve on the path" : "Reducer on the path");
    for (const t of audit.teeLosses ?? []) if (sections.has(t.section)) { add(t.id,"Tee on the path"); add(t.markerId,"Tee loss record"); }
    for (const j of audit.junctions) if (j.children.some(i => sections.has(i))) add(j.id,"Tee on the path, loss omitted");
    // One solution balances the whole tree, so its other inputs may move this value too.
    const named = new Set([...records.keys(),...paths.flatMap(p => p.steps.map(step => step.id))]);
    const also = (id: string, role: string) => { if (!named.has(id)) { named.add(id); solvedWith.push({ id,role }); } };
    for (const h of audit.outlets) { also(h.id,"Outlet"); also(h.typeId,OUTLET_TYPE); }
    for (const { runId } of result.rows) also(runId,"Pipe");
    for (const f of audit.fittings ?? []) also(f.id,f.kind === "valve" ? "Valve" : "Reducer");
    for (const t of audit.teeLosses ?? []) { also(t.id,"Tee"); also(t.markerId,"Tee loss record"); }
    for (const j of audit.junctions) also(j.id,"Tee, loss omitted");
  }
  return { printed:cell.text,basis:cell.basis,value:cell.value,unit:cell.unit,...(cell.shown ? { shown:cell.shown } : {}),...(cell.cite ? { cite:cell.cite } : {}),
    records:[...records.values()],...(solvedWith.length ? { solvedWith } : {}),paths,snapshot:result.receipt.snapshotDigest };
}

/** The solved sections where their pipes run. Both hydraulic forms draw the same one. */
function routeOf(model: ModelState, def: FormScheduleDefinition): FormRoute {
  const result = liveBalance(model,def), u = formUnits(model), { audit,rows } = result;
  const governing = new Set(audit.criticalPaths.map(p => p.headId)), critical = new Set(audit.criticalPaths.flatMap(p => p.sectionIds));
  const along = (index: number, mm: number) => {
    const row = rows[index], pipe = row && model.elements[row.runId];
    const level = pipe?.kind === "run_segment" ? model.elements[pipe.levelId] : undefined;
    if (!row || pipe?.kind !== "run_segment" || level?.kind !== "level") throw Error("Missing hydraulic section " + index);
    const { start,end } = pipe, t = (row.fromMm+mm) / Math.hypot(end.x-start.x,end.y-start.y,end.z-start.z);
    return { x:start.x+(end.x-start.x)*t,y:start.y+(end.y-start.y)*t,z:level.elevationMm+start.z+(end.z-start.z)*t };
  };
  const lengths = rows.map(r => r.toMm-r.fromMm);
  const mark = (kind: FormRouteMark["kind"], id: string, label: string, note: string, section: number, alongMm = lengths[section] ?? 0): FormRouteMark =>
    ({ id,kind,label,note,section,alongMm,at:along(section,alongMm),governs:governing.has(id) });
  const pressure = (value: number, places = 3) => printed(u.p(value),places)+" "+u.pressure;
  return {
    snapshot:result.receipt.snapshotDigest,units:unitSystemOf(model),
    quantities:[
      { id:"flow",label:"Flow",unit:u.metric ? "L/s" : "gpm",places:2 },
      { id:"pressure",label:"Outlet pressure",unit:u.metric ? "kPa" : "psi",places:2 },
      { id:"change",label:"Pressure change",unit:u.metric ? "kPa" : "psi",places:2 },
      { id:"velocity",label:"Velocity",unit:u.metric ? "m/s" : "ft/s",places:2 },
    ],
    sections:rows.map((row,i) => {
      const section = audit.sections[i], lengthMm = lengths[i];
      if (!section || lengthMm === undefined) throw Error("Missing hydraulic section " + i);
      return { id:row.runId,parent:section.parent,from:along(i,0),to:along(i,lengthMm),lengthMm,governs:critical.has(i),
        values:{ flow:u.q(row.flowGpm),pressure:u.p(row.outletPsi),change:u.p(row.outletPsi-row.inletPsi),velocity:u.v(section.velocityFps) } };
    }),
    marks:[
      mark("entry",String(audit.entryId),"Entry",pressure(result.entryPsi),0,0),
      ...audit.junctions.map(j => mark("junction",j.id,"Tee",j.loss,j.parent)),
      ...(audit.fittings ?? []).map(f => mark("device",f.id,f.kind === "valve" ? "Valve" : "Reducer",pressure(f.psi,4)+" loss",f.section,
        f.hostStationMm === null ? undefined : f.hostStationMm-(rows[f.section]?.fromMm ?? 0))),
      ...audit.outlets.map(h => {
        const part = model.elements[h.id], named = part?.kind === "part" && part.mark && part.mark !== h.id ? "mark "+part.mark+", " : "";
        return mark("outlet",h.id,h.id,named+pressure(h.outletPsi)+", "+printed(u.q(h.flowGpm),3)+" "+u.flow,h.section);
      }),
    ],
  };
}

export const FP_BALANCED: FormScheduleDef = {
  requiresWholeModel: true,
  kind: "fp_balanced_study", label: "FP outlet scenario", boundTo: "wet sprinkler system",
  template: {
    name: "FP outlet scenario", title: outletTitle,
    header: { fields: [], columns: 1 },
    notes: [],
    body: { layout: "rows", columns: [
      { heading: "Head", value: "{head}" }, { heading: "Min psi", value: "{minimum}" },
      { heading: "Flow gpm", value: "{flow}" }, { heading: "Head psi", value: "{pressure}" },
      { heading: "Loss psi", value: "{loss}" }, { heading: "Margin psi", value: "{margin}" },
      { heading: "Governs", value: "{governs}" }, { heading: "Entry psi", value: "{entry}" },
      { heading: "Total gpm", value: "{total}" },
      { heading: "Valve psi", value: "{valve}" }, { heading: "Transition psi", value: "{transition}" }
    ] }
  },
  subjects: wetSubjects,
  routeOf,
  sourceOf(model, def, ids, field) {
    const result = liveBalance(model,def);
    return cellSource(model,result,outletRows(result,formUnits(model)),ids,field);
  },
  evaluate(model, def) {
    try {
      const result = liveBalance(model,def);
      const u = formUnits(model);
      requireColumns(def,["{head}","{minimum}","{flow}","{pressure}","{loss}","{margin}","{governs}","{entry}","{total}",
        ...(result.audit.fittings?.length ? ["{valve}","{transition}"] : [])]);
      verifyIds(result.audit.outlets.map(h=>h.id));
      const rows = listed(outletRows(result,u));
      const paper = withStudyNote(u.columns(def,FP_BALANCED),outletTitle,result,u);
      return studyForm(model,paper,rows,result);
    } catch (err) {
      return forms.empty(def,outletTitle,err instanceof Error ? err.message : "Invalid wet tree");
    }
  }
};

export const FP_LOSSES: FormScheduleDef = {
  requiresWholeModel: true,
  kind:"fp_loss_detail",label:"FP fitting loss detail",boundTo:"wet sprinkler system",
  subjects:wetSubjects,
  template:{
    name:"FP fitting loss detail",title:fittingTitle,
    header:{ fields:[],columns:1 },
    notes:[],
    body:{ layout:"rows",columns:[
      {heading:"Fitting",value:"{id}"},{heading:"Kind",value:"{kind}"},
      {heading:"State",value:"{state}"},{heading:"K",value:"{factor}"},
      {heading:"Bore in",value:"{bore}"},{heading:"Flow gpm",value:"{flow}"},
      {heading:"Loss psi",value:"{loss}"},{heading:"By",value:"{by}"}
    ] }
  },
  routeOf,
  sourceOf(model,def,ids,field) {
    const result = liveBalance(model,def);
    return cellSource(model,result,fittingRows(model,result,formUnits(model)),ids,field);
  },
  evaluate(model,def) {
    try {
      const result = liveBalance(model,def);
      const u = formUnits(model);
      requireColumns(def,["{id}","{kind}","{state}","{factor}","{bore}","{flow}","{loss}","{by}"]);
      verifyIds([...(result.audit.fittings ?? []),...(result.audit.teeLosses ?? [])].map(f=>f.id));
      const rows = listed(fittingRows(model,result,u));
      const paper = withStudyNote(u.columns(def,FP_LOSSES),fittingTitle,result,u);
      return studyForm(model,paper,rows,result);
    } catch (err) {
      return forms.empty(def,fittingTitle,err instanceof Error ? err.message : "Invalid fitting data");
    }
  }
};
