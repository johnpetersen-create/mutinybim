// SPDX-License-Identifier: Apache-2.0
import { elementLevel, type BimElement } from "@permitzip/bim-kernel";
import { elementRatings, isDurationRating, ratingMayApply, ratingKindRow, type ElementRatingRead } from "@permitzip/bim-kernel/rated-routes";
import { clip, feet, type RuleDef } from "@permitzip/bim-lint";

export const OPENING_RATING_RULE = "architecture.opening_rating_below_wall";

type Elements = Readonly<Record<string, BimElement>>;

/**
 * Fire resistance is counted in time, and a code lets a door in a rated wall
 * be rated lower (a 90-minute door in a 2-hour wall); the Openings add-on
 * checks it against the rating table saved in the model. Any kind counted in
 * time is left to such a table. Compare other positive wall ratings to the opening.
 */
export function openingRatingShortfalls(elements: Elements, opening: BimElement, wall: BimElement): { readonly wall: ElementRatingRead; readonly opening: ElementRatingRead }[] {
  const wallRead = elementRatings(elements, wall);
  const openingRead = elementRatings(elements, opening);
  // A type outside the read is not "not rated": say nothing rather than guess.
  if (wallRead.unreadType !== undefined || openingRead.unreadType !== undefined) return [];
  const out: { wall: ElementRatingRead; opening: ElementRatingRead }[] = [];
  for (const w of wallRead.ratings) {
    const row = ratingKindRow(w.kind);
    if (!row || isDurationRating(row) || w.value === null || w.value <= 0) continue;
    const o = openingRead.ratings.find((r) => r.kind === w.kind);
    if (!o || (o.value !== null && o.value >= w.value)) continue;
    if (!ratingMayApply(elements, opening, row)) continue;
    out.push({ wall: w, opening: o });
  }
  return out;
}

const typeOf = (el: BimElement): string[] => ("typeId" in el && typeof el.typeId === "string" && el.typeId ? [el.typeId] : []);

/** A door or window rated below the wall it sits in, kind by kind (sound class, smoke barrier, an add-on's kind). */
export const openingRatingRule: RuleDef = {
  id: OPENING_RATING_RULE, version: 1, title: "Door or window rated below the wall it sits in",
  severity: "warning", pack: "architecture", rank: 1297,
  scope: "element", kinds: ["opening"], reads: ["wall", "element_type"],
  dependencyIds: (model, opening) => {
    if (opening.kind !== "opening") return [];
    const wall = model.elements[opening.hostId];
    return [opening.hostId, ...typeOf(opening), ...(wall ? typeOf(wall) : [])];
  },
  partialReadIssue: (model, opening, scope) => {
    if (opening.kind !== "opening") return null;
    const wall = model.elements[opening.hostId];
    if (!wall && !scope.holdsAll("wall")) return `To run ${OPENING_RATING_RULE}, include wall "${opening.hostId}" in reads.ids or add wall to reads.kinds.`;
    const missing = [...typeOf(opening), ...(wall ? typeOf(wall) : [])].find((id) => !model.elements[id]);
    return missing && !scope.holdsAll("element_type")
      ? `To run ${OPENING_RATING_RULE}, include type "${missing}" in reads.ids or add element_type to reads.kinds.` : null;
  },
  run(ctx, opening) {
    if (opening.kind !== "opening") return;
    const { elements } = ctx.model;
    const wall = elements[opening.hostId];
    if (wall?.kind !== "wall") return;
    const short = openingRatingShortfalls(elements, opening, wall);
    if (!short.length) return;
    const what = opening.openingType === "window" ? "Window" : opening.openingType === "door" ? "Door" : "Opening";
    const name = opening.mark.trim() || opening.id;
    const each = short.map(({ wall: w, opening: o }) => `${w.label}: ${o.text ?? "not rated"}, wall ${w.text}`);
    const level = ctx.levelNameOf(opening);
    ctx.emit({
      rule: OPENING_RATING_RULE, severity: "warning", elementIds: [opening.id, wall.id],
      dependencyIds: [...typeOf(opening), ...typeOf(wall)],
      message: clip(`${what} ${name} is rated below its wall. ${each.join("; ")}. Rate the ${what.toLowerCase()} or its type to match.`, 240),
      at: { level, x_ft: feet(opening.position.x, 5), y_ft: feet(opening.position.y, 5), z_ft: feet(elementLevel(elements, opening)?.elevationMm ?? ctx.elevationOfLevel(level) ?? 0, 5) },
    });
  },
};
