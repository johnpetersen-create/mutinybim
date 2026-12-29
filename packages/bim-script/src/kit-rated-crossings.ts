// SPDX-License-Identifier: Apache-2.0
import { ratedCrossings, type RatedCrossingReport } from "@permitzip/bim-pack-architecture";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

export interface RatedCrossingSpec {
  /** Only these walls and floors. Default: every one with a fire rating. */
  readonly hostIds?: readonly string[];
  /** The parameter that holds each crossing's firestop note, on the opening or on the run. */
  readonly evidenceKey?: string;
}

const OPTIONS = knownOptionKeys<RatedCrossingSpec>({ hostIds: true, evidenceKey: true });

export function readRatedCrossings(ctx: ScriptContext, spec: RatedCrossingSpec): RatedCrossingReport {
  assertKnownOptions(spec, OPTIONS, "ratedCrossings");
  return onCompleteWorking(ctx, "building.ratedCrossings", (model) => {
    const read = ratedCrossings(model, spec);
    if ("refused" in read) throw new ScriptRunError(`building.ratedCrossings: ${read.refused}`);
    return read;
  });
}
