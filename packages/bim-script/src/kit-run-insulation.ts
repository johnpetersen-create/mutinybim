// SPDX-License-Identifier: Apache-2.0
/** `cost.runInsulation` (#230): the insulation duct and pipe runs carry. */
import { runInsulationTakeoff } from "@permitzip/bim-calc";
import type { RunSize } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

export interface RunInsulationSpec {
  /** Only these systems. Left out: every system with duct or pipe. */
  readonly systems?: readonly string[];
  /** Your allowance, such as units.of("ratio", 10, "%"). Left out: none is added. */
  readonly waste?: Measure;
}

export interface RunInsulationLine {
  readonly systemId: string; readonly system: string; readonly domain: "duct" | "pipe";
  readonly kind: "wrap" | "liner"; readonly material: string | null; readonly rValue: number | null;
  readonly surface: "faced" | "spray_coated" | null;
  readonly thicknessMm: number;
  /** Printed size. Two different runs may round to the same label. */
  readonly size: string;
  /** The stored dimensions in mm and, for pipe, the product specification. */
  readonly runSize: RunSize;
  /** Straight duct or pipe between fitting faces. The areas are for this length. */
  readonly lengthM: number;
  /** The same runs along the centreline, through their fittings. */
  readonly centrelineM: number;
  /** Against the duct or pipe. */
  readonly onMetalM2: number;
  /** A wrap's outside, or a liner's face to the air. */
  readonly exposedM2: number;
  /** Null when you gave no waste. */
  readonly withWaste: { readonly lengthM: number; readonly onMetalM2: number; readonly exposedM2: number } | null;
  readonly segmentIds: readonly string[];
}
export interface RunInsulationTakeoff {
  readonly lines: readonly RunInsulationLine[];
  /** Duct and pipe with no insulation. Whether they need any isn't judged. */
  readonly bare: readonly { readonly systemId: string; readonly system: string; readonly domain: "duct" | "pipe"; readonly lengthM: number; readonly segmentIds: readonly string[] }[];
  /** Insulated fittings, whose insulation isn't in `lines`. */
  readonly fittingsNotMeasured: readonly { readonly systemId: string; readonly system: string; readonly fittingType: string; readonly count: number; readonly ids: readonly string[] }[];
  readonly notMeasured: readonly { readonly elementId: string; readonly reason: "demolished" | "no_size" }[];
}

const HELPER = "cost.runInsulation";
const OPTIONS = knownOptionKeys<RunInsulationSpec>({ systems: true, waste: true });

export function readRunInsulation(ctx: ScriptContext, spec: RunInsulationSpec): RunInsulationTakeoff {
  assertKnownOptions(spec, OPTIONS, HELPER);
  if (spec.waste !== undefined && spec.waste?.kind !== "ratio") throw new ScriptRunError(`${HELPER} needs waste as a ratio, such as units.of("ratio", 10, "%").`);
  if (spec.systems !== undefined && !Array.isArray(spec.systems)) throw new ScriptRunError(`${HELPER}: systems is a list of system ids.`);
  const wasteRatio = spec.waste ? measureIn(spec.waste, "1") : undefined;
  return onCompleteWorking(ctx, HELPER, (model) => {
    try {
      return runInsulationTakeoff(model.elements, { ...(spec.systems ? { systemIds: spec.systems } : {}), ...(wasteRatio !== undefined ? { wasteRatio } : {}) });
    } catch (error) {
      throw new ScriptRunError(`${HELPER}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}
