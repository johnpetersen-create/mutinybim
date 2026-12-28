// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, fineLengthText, partBaseMm, unitSystemOf } from "@permitzip/bim-kernel";
import { clip, feet, type RuleDef } from "@permitzip/bim-lint";

import { standsInWall } from "./hollow-metal-follow";
import { readHollowMetal } from "./hollow-metal-part";
import { hollowMetalTypeIs } from "./hollow-metal-pieces";

export const HOLLOW_METAL_WALL_RULE = "architecture.hollow_metal_wall";
/** The model keeps a wall's thickness to a tenth of a millimeter. */
const SAME_MM = 0.05;

/** A wall changed on its own leaves the frame in it, its steel and its shop drawing at the old size. */
export const hollowMetalWallRule: RuleDef = {
  id: HOLLOW_METAL_WALL_RULE, version: 1, title: "Hollow metal frame worked for another wall thickness than the wall it stands in",
  pack: "architecture", rank: 1296, severity: "warning", scope: "element", kinds: ["part"], reads: ["wall", "part_type", "level", "organization"],
  run(ctx, part) {
    if (part.kind !== "part") return;
    const { elements } = ctx.model, type = elements[part.typeId];
    if (type?.kind !== "part_type" || hollowMetalTypeIs(type.definition) !== "opening") return;
    const read = readHollowMetal(type.definition);
    if (!read.ok) return;
    const { size, opening } = read.detail, madeFor = opening.wall.thicknessMm;
    const walls = elementsOfKind(elements, "wall").filter((wall) => standsInWall(elements, wall, part, size.wallY, size.frameHeight));
    // Two walls over each other: the frame may be made for either.
    const [wall] = walls;
    if (!wall || walls.some(({ thickness }) => Math.abs(thickness - madeFor) < SAME_MM)) return;
    const units = unitSystemOf(ctx.model), say = (mm: number) => fineLengthText(mm, units), level = ctx.levelNameOf(part);
    ctx.emit({
      rule: HOLLOW_METAL_WALL_RULE, severity: "warning", elementIds: [part.id, wall.id],
      message: clip(`${part.mark || type.definition.typeName} was worked for a ${say(madeFor)} wall and stands in a ${say(wall.thickness)} one. Its steel, cut list and shop drawing are for the old size.`),
      at: { level, x_ft: feet(part.position.x, 5), y_ft: feet(part.position.y, 5), z_ft: feet(partBaseMm(ctx.model, part), 5) },
    });
  },
};
