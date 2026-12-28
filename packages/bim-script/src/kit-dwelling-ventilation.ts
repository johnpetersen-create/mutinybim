// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptRunError, type ScriptContext } from "./context";

export type DwellingVentilationAdjustment =
  | "infiltration_credit"
  | "filtration_credit"
  | "intermittent_or_variable_operation"
  | "energy_recovery_adjustment"
  | "indoor_air_quality_procedure"
  | "existing_building_path";

/** One dwelling unit, for `mechanical.dwellingVentilation`. */
export interface DwellingVentilationSpec {
  readonly edition: "2022";
  /** Which of the standard's two equations to use. `ip`: ft² and cfm. `si`: m² and L/s. */
  readonly unitSystem: "ip" | "si";
  /** 0 for a studio. Leave it out only if unknown: the airflow is then not calculated. */
  readonly bedrooms?: number;
  /** The dwelling's floor area as 62.2 defines it. Give this or `spaces`. */
  readonly floorArea?: Measure;
  /** The ids of the spaces that make up this one dwelling. */
  readonly spaces?: readonly string[];
  /** People known to live there. More than bedrooms + 1 raises the airflow. */
  readonly occupants?: number;
  /** Credits or methods wanted. None is supported: naming one stops the calculation and says why. */
  readonly adjustments?: readonly DwellingVentilationAdjustment[];
}

const KEYS = knownOptionKeys<DwellingVentilationSpec>({
  edition: true, unitSystem: true, bedrooms: true, floorArea: true, spaces: true, occupants: true, adjustments: true,
});

export function dwellingVentilation(ctx: ScriptContext, spec: DwellingVentilationSpec): RunResult {
  assertKnownOptions(spec, KEYS, "mechanical.dwellingVentilation");
  const { floorArea } = spec;
  if (floorArea && floorArea.kind !== "area") throw new ScriptRunError(`mechanical.dwellingVentilation: floorArea must be an area, such as units.of("area", 1000, "ft2"), not a ${floorArea.kind}.`);
  return ctx.calc({
    calc: "mech.dwelling_ventilation",
    inputs: {
      edition: spec.edition,
      unit_system: spec.unitSystem,
      bedrooms: spec.bedrooms,
      ...(spec.unitSystem === "si"
        ? { floor_area_m2: floorArea && measureIn(floorArea, "m2") }
        : { floor_area_ft2: floorArea && measureIn(floorArea, "ft2") }),
      space_ids: spec.spaces,
      occupants: spec.occupants,
      adjustments: spec.adjustments,
    },
  });
}
