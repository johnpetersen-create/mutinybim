// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, similarSpaces as readSimilarSpaces, type SimilarSpaces, type SimilarSpaceWeights } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/**
 * `building.similarSpaces`: the model's other rooms ranked by how like one
 * room they are, on the properties and weights the script states (#2265).
 * Every match lists each property's value beside the query's and how close
 * it is (0 to 1); a property either room can't give is named as missing with
 * the reason, and counts as no match. `assemblies` compares the layer sets
 * of the walls, the slab under and the slab or roof over each room. `weighted` is the order, printed: the
 * weighted mean of the closeness figures. A read: it saves nothing.
 */

export interface SimilarSpacesSpec {
  /** The room to compare the others with: its id, or its number when only one space has it. */
  readonly to: string;
  /** Weights by property (`use`, `area`, `aspect`, `ceilingHeight`, `exteriorWallLength`, `doors`, `assemblies`), each 0 or above; at least one above 0. None ship as the right ones. */
  readonly by: SimilarSpaceWeights;
  /** How many matches to return, 1 to 50. Default 5. */
  readonly limit?: number;
}

const OPTIONS = knownOptionKeys<SimilarSpacesSpec>({ to: true, by: true, limit: true });

export function similarSpaces(ctx: ScriptContext, spec: SimilarSpacesSpec): SimilarSpaces {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptRunError('building.similarSpaces needs { to: "<room id or number>", by: { use: 1, area: 1 } }.');
  assertKnownOptions(spec, OPTIONS, "building.similarSpaces");
  if (typeof spec.to !== "string" || !spec.to.trim()) throw new ScriptRunError('building.similarSpaces needs to: the id or number of the room to compare the others with, e.g. to: "219A".');
  return onCompleteWorking(
    ctx,
    "building.similarSpaces",
    (model) => {
      const wanted = spec.to.trim();
      let id = model.elements[wanted]?.id;
      if (!id) {
        const byNumber = elementsOfKind(model.elements, "space").filter((s) => s.number.trim().toLowerCase() === wanted.toLowerCase());
        if (byNumber.length > 1) throw new ScriptRunError(`building.similarSpaces: ${byNumber.length} spaces are numbered "${wanted}" (${byNumber.map((s) => s.id).join(", ")}). Give the id.`);
        id = byNumber[0]?.id;
      }
      if (!id) throw new ScriptRunError(`building.similarSpaces: there is no space "${wanted}" (by id or number).`);
      const read = readSimilarSpaces(model.elements, id, { weights: spec.by, ...(spec.limit !== undefined ? { limit: spec.limit } : {}) });
      if ("refused" in read) throw new ScriptRunError(`building.similarSpaces: ${read.refused}`);
      return read;
    },
    "building.similarSpaces compares a room with every other room in the model, so it needs the whole model: set reads: { all: true } and run the script again.",
  );
}
