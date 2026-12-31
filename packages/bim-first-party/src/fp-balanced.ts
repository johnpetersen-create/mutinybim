import { drawingCaps, elementsOfKind, isLiveElement, formScheduleSupport as forms, type ModelState, type FormScheduleDefinition, type FormScheduleDef } from "@permitzip/bim-kernel";
import { activePackSet, WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { FP_PIN, FP_SCHEDULE } from "./fp-schedule";
import { formUnits } from "./fp-form-units";

function liveBalance(model: Pick<ModelState,"elements"> & Partial<ModelState>, def: FormScheduleDefinition) {
  if (!forms.completeModel(model)) throw Error("INCOMPLETE_SCOPE Complete model and connections required");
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
  const report = FP_SCHEDULE.run(model,pin,WHOLE_MODEL_READ_SCOPE);
  if ("refused" in report) throw Error(report.refused);
  return report;
}

function requireColumns(def: FormScheduleDefinition, keys: string[]) {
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

function printed(value: number, places: number) {
  const fixed = value.toFixed(places);
  return value !== 0 && Number(fixed) === 0 ? value.toExponential(places) : fixed;
}

function verifyIds(ids: string[]) {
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

function withStudyNote(def: FormScheduleDefinition, title: string, result:ReturnType<typeof liveBalance>, u:ReturnType<typeof formUnits>) {
  const notes = def.template.notes.filter(n => !(n.mark === "S" && n.text === legacyOutlet) && !(n.mark === "K" && n.text === legacyFitting));
  const { snapshotDigest,studyDigest,resultDigest } = result.receipt;
  notes.push({mark:"R",text:"System "+result.systemId+" rev "+result.revision+". Receipt prefixes for snapshot, request, result:"});
  notes.push({mark:"D",text:[snapshotDigest,studyDigest,resultDigest].map(d=>d.slice(0,23)).join(" / ")});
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
  return { ...def,template:{ ...def.template,title,notes } };
}

// Subject lists can use elements alone. Both calculations need the complete connection graph.
const wetSubjects: NonNullable<FormScheduleDef["subjects"]> = ({ elements }) => elementsOfKind(elements,"mep_system")
    .filter(s => isLiveElement(s) && s.systemKind === "fire_protection_wet" && s.domain === "pipe")
    .map(s => ({ id:s.id, name:s.name }));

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
  evaluate(model, def) {
    try {
      const result = liveBalance(model,def);
      const u = formUnits(model);
      requireColumns(def,["{head}","{minimum}","{flow}","{pressure}","{loss}","{margin}","{governs}","{entry}","{total}",
        ...(result.audit.fittings?.length ? ["{valve}","{transition}"] : [])]);
      const paths: { valve:number; transition:number }[] = [];
      for (const section of result.audit.sections) {
        const parent = paths[section.parent];
        const sum = { valve:parent?.valve ?? 0, transition:parent?.transition ?? 0 };
        const row = result.rows[section.index];
        if (!row) throw Error("Missing hydraulic section " + section.index);
        for (const f of row.fittings ?? []) sum[f.kind] += f.psi;
        paths.push(sum);
      }
      const governing = new Set(result.audit.criticalPaths.map(p => p.headId));
      verifyIds(result.audit.outlets.map(h=>h.id));
      const rows = result.audit.outlets.map(h => {
        const losses = paths[h.section], row = result.rows[h.section];
        if (!losses || !row) throw Error("Incomplete outlet path " + h.id);
        const values: Record<string,string> = {
          valve:printed(u.p(losses.valve),4), transition:printed(u.p(losses.transition),4),
          head:h.id,minimum:printed(u.p(h.minimumPsi),2),flow:printed(u.q(h.flowGpm),3),
          pressure:printed(u.p(h.outletPsi),3),loss:printed(u.p(h.lossPsi),3),
          margin:governing.has(h.id) ? "0.000" : printed(u.p(h.marginPsi),3),governs:governing.has(h.id) ? "YES" : "",
          entry:printed(u.p(result.entryPsi),3),total:printed(u.q(result.totalGpm),3)
        };
        return { ids:[h.id,row.runId], value:(path: string) => values[path] ?? "" };
      });
      const paper = withStudyNote(u.columns(def,FP_BALANCED),outletTitle,result,u);
      return forms.fitSingleLineList(forms.listForm(model,paper,rows,result.systemId),paper);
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
  evaluate(model,def) {
    try {
      const result = liveBalance(model,def);
      const u = formUnits(model);
      requireColumns(def,["{id}","{kind}","{state}","{factor}","{bore}","{flow}","{loss}","{by}"]);
      verifyIds([...(result.audit.fittings ?? []),...(result.audit.teeLosses ?? [])].map(f=>f.id));
      const rows = result.rows.flatMap(row => (row.fittings ?? []).map(f => {
        const el = model.elements[f.id];
        if (el?.kind !== "run_fitting" || !el.coefficientOverride) throw Error("Missing K " + f.id);
        const values: Record<string,string> = { id:f.id,kind:f.kind,state:f.kind==="valve"?"open":"N/A",
          factor:String(f.k),bore:printed(u.bore(f.referenceIn),4),flow:printed(u.q(row.flowGpm),3),
          loss:printed(u.p(f.psi),4),by:sourceText(el.coefficientOverride.by) };
        return { ids:[f.id,row.runId],value:(path: string)=>values[path] ?? "" };
      }));
      for (const row of result.rows) {
        const tee = row.teeLoss;
        if (!tee) continue;
        const values: Record<string,string> = { id:tee.id,kind:"tee "+tee.role,state:"N/A",
          factor:String(tee.k),bore:printed(u.bore(tee.referenceIn),4),flow:printed(u.q(row.flowGpm),3),
          loss:printed(u.p(tee.psi),4),by:sourceText(tee.source) };
        rows.push({ids:[tee.id,row.runId,tee.markerId],value:(path:string)=>values[path] ?? ""});
      }
      const paper = withStudyNote(u.columns(def,FP_LOSSES),fittingTitle,result,u);
      return forms.fitSingleLineList(forms.listForm(model,paper,rows,result.systemId),paper);
    } catch (err) {
      return forms.empty(def,fittingTitle,err instanceof Error ? err.message : "Invalid fitting data");
    }
  }
};
