// SPDX-License-Identifier: Apache-2.0
import { wetAreas, type WetAreaReport } from "@permitzip/bim-pack-architecture";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/** One wet area for `building.wetAreas(ctx, spec)`. */
export interface WetAreaInput {
  /** A zone drawn round the wet area on the faces of its walls, or a room. */
  readonly id: string;
  /** How high the membrane must reach on the walls, above the area's floor. */
  readonly height: Measure;
  /** Where that height comes from. */
  readonly source: string;
  /** The assembly or detail it is built to: a document and its edition. Left out, the review list says none was named. */
  readonly assembly?: string;
}
export interface WetAreasSpec { readonly areas: readonly WetAreaInput[] }

const OPTIONS = knownOptionKeys<WetAreasSpec>({ areas: true });
const AREA = knownOptionKeys<WetAreaInput>({ id: true, height: true, source: true, assembly: true });

export function readWetAreas(ctx: ScriptContext, spec: WetAreasSpec): WetAreaReport {
  assertKnownOptions(spec, OPTIONS, "wetAreas");
  const areas = spec.areas.map((a) => {
    assertKnownOptions(a, AREA, "wetAreas");
    if (typeof a.source !== "string") throw new ScriptRunError(`building.wetAreas: Say where the height for ${a.id} comes from.`);
    return { id: a.id, heightMm: measureIn(a.height, "mm"), source: a.source, ...(a.assembly !== undefined ? { assembly: a.assembly } : {}) };
  });
  return onCompleteWorking(ctx, "building.wetAreas", (model) => {
    const read = wetAreas(model, areas);
    if ("refused" in read) throw new ScriptRunError(`building.wetAreas: ${read.refused}`);
    return read;
  });
}
