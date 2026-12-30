// SPDX-License-Identifier: Apache-2.0
import { convert } from "@permitzip/bim-units";
import { disciplineAncestors } from "../disciplines/registry";
import { projectParametersOf, type ProjectParameterDef } from "../project-parameters";
import { siteOf, type SiteFrame } from "../site";
import type { ModelState, Sheet } from "../types";
import type { TitleBlockDefinition, TitleBlockGraphicSlot } from "./title-block-definition";

type Field = NonNullable<TitleBlockDefinition["projectFields"]>[number];

/** An explicit assignment always wins, even if it has no matching variant.
 * For unassigned sheets only, match a whole letter prefix (M-1, M101, never MP-1). */
export function graphicForSheet(slot: TitleBlockGraphicSlot, sheet: Sheet): TitleBlockGraphicSlot {
  const variants = slot.variants;
  if (!variants) return slot;
  const id = sheet.props?.discipline;
  const prefix = /^([A-Z]+)(?=[0-9. -])/.exec(sheet.number.trim().toUpperCase())?.[1];
  const match = id
    ? variants.find(v => v.discipline === id) ??
      disciplineAncestors(id).map(parent => variants.find(v => v.discipline === parent)).find(Boolean)
    : prefix && variants.find(v => v.numberPrefix === prefix);
  return match ? { ...slot, texts: match.texts, lines: match.lines ?? [] } : slot;
}

const fahrenheit = (c: number) => Math.round(convert(c, "degC", "degF")) + "°F";

/** Never assume sea level, select a peak-enthalpy day or guess between two sizing days. */
export function siteFieldValue(site: SiteFrame, source: NonNullable<Field["source"]>): string | undefined {
  const location = site.location;
  switch (source) {
    case "latitude": {
      if (!location) return undefined;
      const lat = location.latitudeDeg;
      return Math.abs(lat).toFixed(2) + "°" + (lat === 0 ? "" : lat < 0 ? " S" : " N");
    }
    case "elevation_ft":
      return location?.elevationMm === undefined ? undefined : Math.round(convert(location.elevationMm, "mm", "ft")) + " FT";
    case "climate_zone": return site.climate?.climateZone;
    case "summer_db_wb_f":
    case "winter_db_f": {
      const summer = source === "summer_db_wb_f";
      const season = summer ? "summer" : "winter";
      const basis = summer ? "cooling_dry_bulb" : "heating_dry_bulb";
      const days = site.designConditions?.filter(d => d.season === season && (d.basis === basis || !d.basis));
      if (days?.length !== 1 || !days[0]) return undefined;
      const { dryBulbC, wetBulbC } = days[0];
      if (!summer) return fahrenheit(dryBulbC);
      return wetBulbC === undefined ? undefined : fahrenheit(dryBulbC) + " / " + fahrenheit(wetBulbC);
    }
  }
}

/** Offer a library's custom fields before the first edit. Never rewrite saved definitions
 * or copy computed site values into the project. Only called for Project info and scripts. */
export function titleBlockProjectFields(model: Pick<ModelState, "elements" | "connections">, sheets: readonly Sheet[]) {
  const params = projectParametersOf(model);
  const defs = [...params.defs];
  const extra = new Map<string, Field>();
  const fallback: Record<string, string | undefined> = {};
  for (const sheet of sheets) {
    if (sheet.deleted) continue;
    for (const field of sheet.props?.titleBlockRow?.definition.projectFields ?? []) {
      if (extra.has(field.key)) continue;
      if (field.source) fallback[field.key] = siteFieldValue(siteOf(model), field.source);
      if (params.byKey.has(field.key)) continue;
      extra.set(field.key, field);
      const def: ProjectParameterDef = {
        key: field.key, label: field.label, group: "project",
        ...(field.choices ? { valueType: "choice", choices: field.choices } : { valueType: "text" }),
      };
      defs.push(def);
    }
  }
  return { ...params, defs, fallback, extra };
}

export function projectFieldsEdit(params: ReturnType<typeof titleBlockProjectFields>, values: Record<string, string | null>) {
  const define = Object.keys(values).flatMap(key => {
    const field = params.extra.get(key);
    if (!field) return [];
    return [{ key, label: field.label, ...(field.choices
      ? { valueType: "choice" as const, choices: field.choices }
      : { valueType: "text" as const }) }];
  });
  return { type: "set_project_parameters" as const, values, ...(define.length ? { define } : {}) };
}
