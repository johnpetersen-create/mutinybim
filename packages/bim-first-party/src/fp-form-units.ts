import { formScheduleSupport as forms, unitSystemOf, type ModelState, type FormScheduleDefinition, type FormScheduleDef } from "@permitzip/bim-kernel";
import { convert, type UnitCode } from "@permitzip/bim-units";

// Project solved values at the paper boundary. The native request, receipt
// and equations keep their original units. A fitting K is dimensionless.
export function formUnits(model: Partial<ModelState>) {
  const metric = unitSystemOf(model) === "metric";
  function scale(from: UnitCode, to: UnitCode) {
    return (x: number) => {
      const value = metric ? convert(x,from,to) : x;
      if (!Number.isFinite(value) || (x !== 0 && value === 0)) throw Error("Value outside display range");
      return value;
    };
  }
  const pressure = metric ? "kPa" : "psi", flow = metric ? "L/s" : "gpm";
  return {
    metric,pressure,flow,
    p:scale("psi","kPa"), q:scale("gpm","L/s"), bore:scale("in","mm"), v:scale("ft/s","m/s"), sprinkler:scale("gpm/psi^0.5","L/min/bar^0.5"),
    // A stored column names a native measurement. Never print a value
    // under a different quantity or unit, or add a blank placeholder.
    columns(def: FormScheduleDefinition, source: FormScheduleDef, strict = true): FormScheduleDefinition {
      // Keep existing user-authored minimum forms in their source units intact.
      if (!strict && !metric) return def;
      const { body } = def.template;
      if (body.layout !== "rows") throw Error("Expected row layout");
      const keys = forms.templateColumnKeys(def);
      const columns = body.columns.map((column,index) => {
        const field = keys[index];
        if (!field || (strict && keys.indexOf(field) !== index)) throw Error("Use one column per hydraulic field");
        const key = "{"+field+"}";
        const native = source.template?.body.columns.find(c => c.value === key);
        if (!strict && !["{k}","{flow}","{pressure}"].includes(key)) return column;
        if (!native || column.heading !== native.heading) throw Error("Use the standard heading for "+column.value);
        if (!metric) return column;
        const heading = key === "{k}" ? "K (L/min/sqrt(bar))" :
          native.heading.replace(/ psi$/, " "+pressure).replace(/ gpm$/, " "+flow).replace(/^Bore in$/, "Bore mm");
        return { ...column,heading };
      });
      return { ...def,template:{ ...def.template,body:{ ...body,columns } } };
    }
  };
}
