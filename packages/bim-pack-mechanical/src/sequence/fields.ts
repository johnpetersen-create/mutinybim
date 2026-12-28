// SPDX-License-Identifier: Apache-2.0
import { locked, type BimElement, type ElementKind, type FieldProvider, type ProviderField } from "@permitzip/bim-kernel";
import { CONTROL_POINT_KIND, readControlPoint, type ControlPoint } from "../controls/points";
import { economizerLimits, economizerLimitText, unitOperatingModel } from "@permitzip/bim-pack-thermal";
import { unitFactsOf, type UnitFacts } from "./unit";

/** The short field names a sequence step's text uses: `{csp.setpoint}`, `{sf.tag}`, `{unit.supply_air}`. */

type Elements = Readonly<Record<string, BimElement>>;
const DEPS = { elementKinds: [CONTROL_POINT_KIND as ElementKind, "part", "part_type"] as ElementKind[] };

const point = (path: string, label: string, read: (p: ControlPoint) => string): ProviderField => ({
  path, label, classes: [CONTROL_POINT_KIND], valueType: "text", group: "Control point", writer: locked("Read from the control point."), deps: DEPS,
  read: (el) => {
    const p = readControlPoint(el);
    return p ? read(p) || null : null;
  },
});

const withUnits = (value: string, units: string): string => (!value ? "" : !units || value.toLowerCase().endsWith(units.toLowerCase()) ? value : units.startsWith("%") ? `${value}${units}` : `${value} ${units}`);

const unit = (path: string, label: string, read: (f: UnitFacts, elements: Elements) => string | null): ProviderField => ({
  path, label, classes: ["mep.equipment"], valueType: "text", group: "Sequence of operation", writer: locked("Read from the unit's own values and sections."), deps: DEPS,
  read: (el, ctx) => {
    const f = unitFactsOf(ctx.elements, el.id);
    return f ? read(f, ctx.elements) : null;
  },
});
export const cfmText = (cfm: number | null): string | null => (cfm === null ? null : `${Math.round(cfm).toLocaleString("en-US")} CFM`);
const countText = (n: number | null): string | null => (n === null ? null : `${n} ${n === 1 ? "stage" : "stages"}`);

/** Every limit the unit's energy model closes free cooling at, whether the unit or its sequence states it. */
function limitText(f: UnitFacts, elements: Elements): string | null {
  if (!f.economizer) return null;
  const model = unitOperatingModel(elements, f.unit.id);
  // A unit whose data doesn't say it has an economizer has no limits in its operating model.
  return economizerLimitText(model?.economizer.present === true ? economizerLimits(model) : f.economizerLimit);
}

export const SEQUENCE_FIELD_PROVIDER: FieldProvider = {
  id: "mechanical.sequence",
  fields: [
    point("name", "Point name", (p) => p.name),
    point("tag", "Point mark", (p) => p.tag),
    point("setpoint", "Setpoint with units", (p) => withUnits(p.setpoint, p.units)),
    point("limits", "Alarm limits", (p) => p.alarmLimits),
    unit("supply_air", "Supply airflow", (f) => cfmText(f.airflow.supply.cfm)),
    unit("outdoor_air", "Occupied minimum outdoor airflow", (f) => cfmText(f.airflow.outdoor.cfm)),
    ...[1, 2, 3, 4].map((n) => unit(`stage_${n}_air`, `Supply airflow, cooling stage ${n}`, (f) => cfmText(f.airflow.stages[n - 1] ?? null))),
    unit("economizer_limit", "Economizer high limit", limitText),
    unit("cooling_stages", "Cooling stages", (f) => countText(f.coolingStages)),
    unit("heating_stages", "Heating stages", (f) => countText(f.heatStages)),
  ],
};
