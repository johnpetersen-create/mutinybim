import { isUnitCode, type UnitCode } from "@permitzip/bim-units";
import type { UnitSystem } from "../../display-units";
import { withDefaultModelStatePacks } from "../../packs/scope";
import type { ModelState, RunPoint } from "../../types";
import { formScheduleRow } from "./evaluate";
import { completeModel, INCOMPLETE_SCOPE } from "./support";
import type { FormScheduleDefinition } from "./types";

/** One solved piece of run. A run with a branch along it is several pieces of one record. */
export interface FormRouteSection {
  /** The stored run. */
  readonly id: string;
  /** Index of the piece that feeds it, always an earlier one; -1 at the entry. */
  readonly parent: number;
  /** World points in mm, in the direction of flow. */
  readonly from: RunPoint;
  readonly to: RunPoint;
  readonly lengthMm: number;
  /** On the path that sets the result. */
  readonly governs: boolean;
  /** By quantity id, in that quantity's unit. */
  readonly values: Readonly<Record<string, number>>;
}

export interface FormRouteMark {
  readonly id: string;
  readonly kind: "entry" | "junction" | "device" | "outlet";
  /** What a person calls it. An outlet goes by the name the form prints for it. */
  readonly label: string;
  /** Its own figures in a few words, with units. */
  readonly note: string;
  readonly section: number;
  /** From the start of its section. */
  readonly alongMm: number;
  readonly at: RunPoint;
  readonly governs: boolean;
}

/** What a form schedule solved, as pieces of run to draw. Plain data: a later model never changes it. */
export interface FormRoute {
  /** Digest of the whole model snapshot it was solved on. */
  readonly snapshot: string;
  readonly units: UnitSystem;
  readonly quantities: readonly { readonly id: string; readonly label: string; readonly unit: UnitCode; readonly places: number }[];
  readonly sections: readonly FormRouteSection[];
  readonly marks: readonly FormRouteMark[];
}

const finite = (p: RunPoint) => [p.x, p.y, p.z].every(Number.isFinite);

/** Nothing missing from a list. `every` alone skips a hole. */
const whole = (items: readonly unknown[]) => Array.from(items).every((item) => item !== undefined && item !== null);

function drawable({ snapshot, units, quantities, sections, marks }: FormRoute): boolean {
  return typeof snapshot === "string" && snapshot.trim() !== "" && (units === "imperial" || units === "metric") && quantities.length > 0 && sections.length > 0
    && [quantities, sections, marks].every(whole)
    && new Set(quantities.map((q) => q.id)).size === quantities.length
    && quantities.every((q) => q.id.trim() !== "" && isUnitCode(q.unit)
      && Number.isInteger(q.places) && q.places >= 0 && q.places <= 100)
    && sections.every((s, i) => Number.isInteger(s.parent) && s.parent < i && s.parent >= -1 && s.lengthMm > 0 && Number.isFinite(s.lengthMm) && finite(s.from) && finite(s.to) && quantities.every((q) => Number.isFinite(s.values[q.id])))
    && marks.every((m) => {
      const section = sections[m.section];
      return Number.isInteger(m.section) && section !== undefined && finite(m.at)
        && Number.isFinite(m.alongMm) && m.alongMm >= 0 && m.alongMm <= section.lengthMm;
    });
}

/** The route a form schedule solved at this model state, from the add-on that evaluates the form, or why there is none. */
export function formRoute(model: ModelState, def: FormScheduleDefinition): { readonly route: FormRoute } | { readonly refused: string } {
  return withDefaultModelStatePacks(model, () => {
    const row = formScheduleRow(def.kind);
    if (!row?.routeOf) return { refused: "This schedule has no route to draw." };
    if (row.requiresWholeModel && !completeModel(model)) return { refused: INCOMPLETE_SCOPE };
    try {
      const route = row.routeOf(model, def);
      return drawable(route) ? { route } : { refused: "This route can't be drawn from the model." };
    } catch (err) {
      return { refused: err instanceof Error ? err.message : "This route can't be read." };
    }
  });
}
