// SPDX-License-Identifier: Apache-2.0
import {
  asElementId,
  elementsOfKind,
  extractLinkedSpaces,
  linkedSpaceId,
  similarSpaces as readSimilarSpaces,
  type SimilarSpaces,
  type SimilarSpaceWeights,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError } from "./slice";
import { onCompleteWorking, sliceOf } from "./working";

/**
 * `building.similarSpaces`: the model's other rooms (and optionally rooms from
 * linked IFC models) ranked by how like one room they are, on the properties
 * and weights the script states (#2265). Every match lists each property's
 * value beside the query's and how close it is (0 to 1); a property either
 * room can't give is named as missing with the reason, and counts as no match.
 * `assemblies` compares the layer sets of the walls, the slab under, the slab
 * or roof over, and any drawn ceiling over each room. `weighted` is the order,
 * printed: the weighted mean of the closeness figures. A read: it saves nothing.
 */

export interface SimilarSpacesSpec {
  /** The room to compare the others with: its id or number (or `linked:<modelId>:<GlobalId>` when `includeLinked` is set). */
  readonly to: string;
  /** Weights by property (`use`, `area`, `aspect`, `ceilingHeight`, `exteriorWallLength`, `doors`, `assemblies`), each 0 or above; at least one above 0. None ship as the right ones. */
  readonly by: SimilarSpaceWeights;
  /** How many matches to return, 1 to 50. Default 5. */
  readonly limit?: number;
  /** Opt in to compare rooms from linked IFC models (`reads: { all: true, linked: true }`) alongside native rooms. */
  readonly includeLinked?: boolean;
  /** Restrict linked comparison to specific linked model or placement IDs (implies `includeLinked: true`). */
  readonly linkedModelIds?: readonly string[];
}

const OPTIONS = knownOptionKeys<SimilarSpacesSpec>({ to: true, by: true, limit: true, includeLinked: true, linkedModelIds: true });

export function similarSpaces(ctx: ScriptContext, spec: SimilarSpacesSpec): SimilarSpaces {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptRunError('building.similarSpaces needs { to: "<room id or number>", by: { use: 1, area: 1 } }.');
  assertKnownOptions(spec, OPTIONS, "building.similarSpaces");
  if (typeof spec.to !== "string" || !spec.to.trim()) throw new ScriptRunError('building.similarSpaces needs to: the id or number of the room to compare the others with, e.g. to: "219A".');
  if (spec.includeLinked !== undefined && typeof spec.includeLinked !== "boolean") {
    throw new ScriptRunError("building.similarSpaces: includeLinked must be true or false.");
  }
  if (spec.linkedModelIds !== undefined && !Array.isArray(spec.linkedModelIds)) {
    throw new ScriptRunError("building.similarSpaces: linkedModelIds must be an array of linked model ids.");
  }
  const wantLinked = spec.includeLinked === true || (spec.linkedModelIds !== undefined && spec.linkedModelIds.length > 0);
  if (spec.includeLinked === false && spec.linkedModelIds !== undefined) {
    throw new ScriptRunError("building.similarSpaces: includeLinked: false cannot be combined with linkedModelIds.");
  }

  return onCompleteWorking(
    ctx,
    "building.similarSpaces",
    (model) => {
      const slice = sliceOf(ctx);
      if (wantLinked && slice && !slice.reads.linked && !slice.reads.linkedRevisions && !(slice.linkedSources && slice.linkedSources.length > 0)) {
        throw new ScriptReadError("building.similarSpaces with includeLinked reads linked IFC models: set reads: { all: true, linked: true } and run the script again.");
      }

      const wanted = spec.to.trim();
      let id = model.elements[wanted]?.id;
      if (!id) {
        const byNumber = elementsOfKind(model.elements, "space").filter((s) => s.number.trim().toLowerCase() === wanted.toLowerCase());
        if (byNumber.length > 1) throw new ScriptRunError(`building.similarSpaces: ${byNumber.length} spaces are numbered "${wanted}" (${byNumber.map((s) => s.id).join(", ")}). Give the id.`);
        id = byNumber[0]?.id;
      }
      if (!id && wantLinked) {
        const linkedSpaces = extractLinkedSpaces(slice?.linkedSources ?? []);
        const exactLinked = linkedSpaces.find((ls) => linkedSpaceId(ls) === wanted || ls.globalId === wanted);
        if (exactLinked) {
          id = linkedSpaceId(exactLinked);
        } else {
          const byLinkedNumber = linkedSpaces.filter((ls) => (ls.number ?? "").trim().toLowerCase() === wanted.toLowerCase());
          if (byLinkedNumber.length > 1) {
            throw new ScriptRunError(`building.similarSpaces: ${byLinkedNumber.length} linked spaces are numbered "${wanted}" (${byLinkedNumber.map((ls) => linkedSpaceId(ls)).join(", ")}). Give the linked id.`);
          }
          if (byLinkedNumber[0]) id = linkedSpaceId(byLinkedNumber[0]);
        }
      }
      if (!id) throw new ScriptRunError(`building.similarSpaces: there is no space "${wanted}" (by id or number).`);

      const read = readSimilarSpaces(model.elements, asElementId(id), {
        weights: spec.by,
        ...(spec.limit !== undefined ? { limit: spec.limit } : {}),
        ...(spec.includeLinked !== undefined ? { includeLinked: spec.includeLinked } : {}),
        ...(spec.linkedModelIds !== undefined ? { linkedModelIds: spec.linkedModelIds } : {}),
        ...(wantLinked ? {
          linkedSources: slice?.linkedSources ?? [],
          ...(slice?.linkedIncomplete ? { linkedIncomplete: true } : {}),
          ...(slice?.linkedUnread ? { linkedUnread: slice.linkedUnread } : {}),
        } : {}),
      });
      if ("refused" in read) throw new ScriptRunError(`building.similarSpaces: ${read.refused}`);
      return read;
    },
    "building.similarSpaces compares a room with every other room in the model, so it needs the whole model: set reads: { all: true } and run the script again.",
  );
}
