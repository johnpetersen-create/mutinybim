import { drawingCaps, elementsOfKind, formScheduleSupport as forms, type FormScheduleDef } from "@permitzip/bim-kernel";
import { formUnits } from "./fp-form-units";
import { readFpDevices } from "./fp-devices";
import { demandGpm } from "./fp-water";

// Keep a positive tiny minimum distinct from a zero result on paper.
const rating = (value: number | null) => value === null ? "Unknown" :
  Number(value.toFixed(2)) === 0 ? value.toExponential(2) : value.toFixed(2);

/** Standard-font paper can substitute unsupported glyphs, and drawing capitals
 * can make two distinct stored IDs look the same. Restrict the initial form,
 * not the model or other forms, to visible ASCII identity strings. */
function identityProblem(ids: readonly string[], label: string, unique = false): string | null {
  const drawn = new Map<string,string>();
  for (const id of ids) {
    if (!/^[\x21-\x7e]+$/.test(id))
      return "Use non-blank printable ASCII " + label + " IDs without spaces to preserve paper identity";
    const shown = drawingCaps(id);
    const prior = drawn.get(shown);
    if (prior !== undefined && (unique || prior !== id))
      return "Ambiguous " + label + " IDs in drawing capitals";
    drawn.set(shown,id);
  }
  return null;
}

export const FP_MINIMUM: FormScheduleDef = {
  kind: "fp_minimum_demand", label: "FP linked outlet minimums", boundTo: "wet sprinkler system",
  template: {
    name: "FP linked outlet minimums", title: "LINKED OUTLET MINIMUMS / NOT BALANCED FLOW",
    header: { fields: [], columns: 1 }, notes: [],
    body: { layout: "rows", columns: [
      { heading: "Outlet", value: "{device}" }, { heading: "Run", value: "{run}" },
      { heading: "Kind", value: "{kind}" }, { heading: "K (gpm/sqrt(psi))", value: "{k}" },
      { heading: "Min psi", value: "{pressure}" }, { heading: "Min gpm", value: "{flow}" }
    ] }
  },
  subjects: ({ elements }) => elementsOfKind(elements, "mep_system")
    .filter(s => s.systemKind === "fire_protection_wet" && s.domain === "pipe")
    .map(s => ({ id: s.id, name: s.name })),
  evaluate(model, def) {
    const sys = def.elementId && model.elements[def.elementId];
    if (!sys || sys.kind !== "mep_system" || sys.systemKind !== "fire_protection_wet" || sys.domain !== "pipe")
      return forms.empty(def, def.template.title, "Choose a wet sprinkler system");
    try {
      const devices = readFpDevices(model, sys.id);
      const problem = identityProblem(devices.map(d=>d.id),"outlet",true) ??
        identityProblem(devices.map(d=>d.runId),"run");
      if (problem) return forms.empty(def,def.template.title,problem);
      const columns = forms.templateColumnKeys(def);
      if (!columns.includes("device") || !columns.includes("run"))
        return forms.empty(def, def.template.title, "Include separate {device} and {run} columns to identify each outlet and its stored link");
      const u = formUnits(model);
      const paper = u.columns(def,FP_MINIMUM,false);
      const rows = devices.map(d => {
        const values: Record<string,string> = { device: d.id, run: d.runId, kind: d.kind,
          k: rating(d.kGpmSqrtPsi === null ? null : u.sprinkler(d.kGpmSqrtPsi)), pressure: rating(d.minPsi === null ? null : u.p(d.minPsi)),
          flow: d.kind !== "sprinkler" ? "N/A" : d.kGpmSqrtPsi && d.minPsi ?
            rating(u.q(demandGpm(d.kGpmSqrtPsi,d.minPsi))) : "Unrated" };
        return { ids: [d.id,d.runId], value: (path: string) => values[path] ?? "" };
      });
      const form = forms.listForm(model,paper,rows,sys.id);
      return forms.fitSingleLineList({ ...form, notes: [...form.notes,
        "Stored reciprocal links only; physical fit not checked.",
        "Per linked outlet at authored minimum only. Not a balanced system demand."] },paper);
    } catch (error) {
      const message = error instanceof Error && error.message.startsWith("Use the standard heading") ?
        error.message : "Check linked device roles, ratings, units and numerical range";
      return forms.empty(def, def.template.title, message);
    }
  }
};
