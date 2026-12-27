// SPDX-License-Identifier: Apache-2.0
import { importSourceOf, recordsOfKinds, type ModelState } from "@permitzip/bim-kernel";
import { clip, feet, type Finding, type LinkedModelIndex } from "@permitzip/bim-lint";
import { levelsOf } from "./building-code-geometry";
import { STAIR_KIND } from "./kinds";

const STAIR = /^IFCSTAIR(FLIGHT)?$/i;
/** A stair this close under a level still stands on it. */
const NEAR_MM = 600;
/** Most stairs one item names. Its message gives the full count, and a tower has hundreds. */
export const MAX_NAMED_STAIRS = 20;

/**
 * The stairs left in each linked model, one report per model. The
 * building-code checks can't measure them, so each report says "not checked"
 * and never pass or fail. An index lists what has a shape: a stair, its
 * flights, or both, and not which flight is whose. So flights are counted as
 * flights, and a mix isn't counted. `only`: just the ones with these GlobalIds.
 */
export function uncheckedLinkedStairs(model: ModelState, links: readonly LinkedModelIndex[], only?: ReadonlySet<string>) {
  const held = links.map((link) => ({ link, stairs: link.elements.filter((e) => (STAIR.test(e.ifcClass) || e.kind === "stair") && (!only || only.has(e.globalId))) }))
    .filter((l) => l.stairs.length > 0);
  if (held.length === 0) return [];
  const imported = recordsOfKinds(model.elements, [STAIR_KIND]).flatMap((el) => importSourceOf(el) ?? []);
  const levels = levelsOf(model.elements);
  const levelUnder = (z: number) => levels.findLast((l) => l.elevationMm <= z + NEAR_MM) ?? levels[0];
  return held.flatMap(({ link, stairs }) => {
    // A stair that came in from this version of this link is checked as ours, its flights with it. A later version can
    // change the stair and keep its ids, an older import doesn't say which link, and another copy of the file has the
    // same ids, so in those the linked stair is still reported.
    const version = link.versionId ?? link.modelId;
    const cameIn = new Set(imported.filter((s) => s.source === version && (!link.linkId || s.referenceId === link.linkId))
      .flatMap((s) => [s.globalId, ...s.partGlobalIds]));
    const left = stairs.filter((e) => !cameIn.has(e.globalId)).sort((a, b) => a.box[2] - b.box[2]);
    const [low] = left;
    if (!low) return [];
    const flights = left.filter((e) => /FLIGHT$/i.test(e.ifcClass)).length;
    const one = left.length === 1;
    const mixed = flights > 0 && flights < left.length;
    const what = mixed ? "Linked stairs and flights" : flights === 0 ? `${left.length} linked stair${one ? "" : "s"}` : `${flights} linked stair flight${one ? "" : "s"}`;
    // A host puts the class where the file gives no name.
    const name = left.find((e) => e.name.trim() && e.name !== e.ifcClass)?.name.trim();
    const start = `${what} in ${clip(link.label, 24)} not checked`;
    const more = one ? "" : mixed ? " and others" : ` and ${left.length - 1} more`;
    const end = `. Code checks can't measure linked stairs. Check ${one ? "it" : "them"} by hand.`;
    return [{
      // Different for each placement of one file. An acceptance covers this version only: a later one can change the
      // stair and keep its ids.
      subject: `linked stairs ${link.linkId ?? link.modelId} ${version}`,
      message: `${start}${name ? ` ("${clip(name, 155 - start.length - more.length - end.length)}"${more})` : ""}${end}`,
      linked: left.map((e) => ({ modelId: link.modelId, globalId: e.globalId, name: e.name, ifcClass: e.ifcClass })),
      at: { level: levelUnder(low.box[2])?.name ?? "", x_ft: feet((low.box[0] + low.box[3]) / 2, 2), y_ft: feet((low.box[1] + low.box[4]) / 2, 2), z_ft: feet(low.box[2], 2) },
      // Every level they stand on, so a check of one level lists them.
      dependencyIds: [...new Set(left.flatMap((e) => levelUnder(e.box[2])?.id ?? []))],
    } satisfies Partial<Finding>];
  });
}
