// SPDX-License-Identifier: Apache-2.0
import {
  detailGroupTargetId,
  elementsOfKind,
  parseDetailGroupTargetId,
  similarDetails as readSimilarDetails,
  type SimilarDetails,
  type SimilarDetailScope,
  type SimilarDetailWeights,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/**
 * `building.similarDetails`: the model's other drafting detail views or
 * drafting detail groups ranked by how like one detail they are, on the
 * properties and weights the script states (#2265). Every match explains each
 * weighted property (`components`, `categories`, `shapes`, `keynotes`, `tags`,
 * `linkedTypes`, `discipline`, `scale`) with its closeness (0 to 1) or
 * `not_compared` status and missing reason. A read: it saves nothing.
 */

export interface SimilarDetailsSpec {
  /** The detail to compare the others with: a detail view id or unique name, or a detail group id (`group:<viewId>:<group>`) or unique group name. */
  readonly to: string;
  /** Weights by property (`components`, `categories`, `shapes`, `keynotes`, `tags`, `linkedTypes`, `discipline`, `scale`), each 0 or above; at least one above 0. */
  readonly by: SimilarDetailWeights;
  /** Candidate pool: `"views"`, `"groups"`, or `"all"`. Default matches the query's kind. */
  readonly scope?: SimilarDetailScope;
  /** How many matches to return, 1 to 50. Default 5. */
  readonly limit?: number;
}

const OPTIONS = knownOptionKeys<SimilarDetailsSpec>({ to: true, by: true, scope: true, limit: true });

export function similarDetails(ctx: ScriptContext, spec: SimilarDetailsSpec): SimilarDetails {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError('building.similarDetails needs { to: "<detail view id, name, or detail group>", by: { components: 1, linkedTypes: 1 } }.');
  }
  assertKnownOptions(spec, OPTIONS, "building.similarDetails");
  if (typeof spec.to !== "string" || !spec.to.trim()) {
    throw new ScriptRunError('building.similarDetails needs to: the id, name, or detail group of the detail to compare the others with.');
  }

  return onCompleteWorking(
    ctx,
    "building.similarDetails",
    (model) => {
      const wanted = spec.to.trim();
      let targetId: string | undefined;

      if (model.elements[wanted] || parseDetailGroupTargetId(wanted)) {
        targetId = wanted;
      } else {
        const lower = wanted.toLowerCase();
        const detailViews = elementsOfKind(model.elements, "view").filter((v) => !v.deleted && v.viewType === "detail" && !v.props?.diagram);
        const byName = detailViews.filter((v) => v.name.trim().toLowerCase() === lower);
        if (byName.length > 1) {
          throw new ScriptRunError(`building.similarDetails: ${byName.length} detail views are named "${wanted}" (${byName.map((v) => v.id).join(", ")}). Give the id.`);
        }
        if (byName[0]) {
          targetId = byName[0].id;
        } else {
          const detailViewIds = new Set<string>(detailViews.map((v) => v.id));
          const groupMatches = new Map<string, string>();
          for (const item of elementsOfKind(model.elements, "drawing_item")) {
            if (item.deleted || !item.detailGroup || !detailViewIds.has(item.ownerId)) continue;
            if (item.detailGroup.trim().toLowerCase() === lower) {
              const gid = detailGroupTargetId(item.ownerId, item.detailGroup);
              groupMatches.set(gid, gid);
            }
          }
          const matchedGroups = [...groupMatches.keys()].sort();
          if (matchedGroups.length > 1) {
            throw new ScriptRunError(`building.similarDetails: ${matchedGroups.length} detail groups are named "${wanted}" (${matchedGroups.join(", ")}). Give the full group id.`);
          }
          targetId = matchedGroups[0];
        }
      }

      if (!targetId) {
        throw new ScriptRunError(`building.similarDetails: there is no detail "${wanted}" (by id, name, or detail group).`);
      }

      const read = readSimilarDetails(model.elements, targetId, {
        weights: spec.by,
        ...(spec.scope !== undefined ? { scope: spec.scope } : {}),
        ...(spec.limit !== undefined ? { limit: spec.limit } : {}),
      });
      if ("refused" in read) throw new ScriptRunError(`building.similarDetails: ${read.refused}`);
      return read;
    },
    "building.similarDetails compares a detail with every other detail in the model, so it needs the whole model: set reads: { all: true } and run the script again.",
  );
}
