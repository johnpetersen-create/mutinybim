// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, fillPoints, unitSystemOf, lengthText, type Command, type FillPoint, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { LANDSCAPE_PART_TYPE_ID, SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "@permitzip/bim-pack-civil";

/**
 * C-104: ornamental grass laid out in the south parking island, as `civil.plantingLayout` places it. The island's
 * tree and shrub stay: a place closer than one spacing to either is left open and named in the note.
 */
const FT = 304.8;
export const PLANTING_BED = "ls-island-south";
const SPACING_MM = 4 * FT;
const SETBACK_MM = 2 * FT;
/** A 1 ft strip across the island kept clear for an irrigation line. */
const at = (x: number, y: number): Vec2 => ({ x: x * FT, y: y * FT });
const KEPT_CLEAR: readonly Vec2[] = [at(20, -25.5), at(32, -25.5), at(32, -24.5), at(20, -24.5)];
const PREFIX = `${PLANTING_BED}-ornamental-grass-r`;

export function showcasePlantingPlaces(model: ModelState): readonly FillPoint[] {
  const bed = model.elements[PLANTING_BED];
  if (bed?.kind !== "zone" || bed.bounds?.kind !== "outline") throw new Error(`Showcase: ${PLANTING_BED} has no outline to plant.`);
  const standing = Object.values(model.elements).flatMap((el) =>
    el.kind === "part" && el.classId === SITE_LAYOUT_CLASS.plant && !el.id.startsWith(PREFIX) ? [{ id: el.id, at: el.position }] : []);
  const fill = fillPoints({ outline: bed.bounds.outline, exclusions: [KEPT_CLEAR], standing, spacingMm: SPACING_MM, setbackMm: SETBACK_MM, pattern: "square", maxPoints: 50 });
  if (!fill.ok) throw new Error(`Showcase: ${fill.problem}`);
  return fill.points;
}

export function showcasePlantingLayout(model: ModelState): readonly Command[] {
  const typeId = LANDSCAPE_PART_TYPE_ID.ornamentalGrass;
  const partType = builtinPartType(typeId)?.definition;
  if (!partType) throw new Error("Showcase: the ornamental grass type is missing.");
  const places = showcasePlantingPlaces(model);
  const open = places.filter((p) => p.takenBy === undefined);
  const ids = open.map((p) => `${PREFIX}${p.row + 1}c${p.column + 1}`);
  const markOf = (id: string): string => {
    const el = model.elements[id];
    return el?.kind === "part" && el.mark ? el.mark : id;
  };
  const text = (mm: number): string => lengthText(mm, unitSystemOf(model));
  return [
    ...open.map((p, i): Command => ({
      type: "place_part", partId: ids[i] ?? "", typeId, partType, levelId: "L1", discipline: "civil", position: p.at, offsetMm: -130, rotationDeg: 0, mark: "MC",
      values: { plant_height: 3 * FT },
    })),
    { type: "set_element_class", elementIds: ids, classId: SITE_LAYOUT_CLASS.plant },
    {
      type: "set_element_values", elementIds: ids,
      values: {
        [SITE_LAYOUT_PARAM.botanicalName]: "Muhlenbergia capillaris",
        [SITE_LAYOUT_PARAM.commonName]: "Pink Muhly Grass",
        [SITE_LAYOUT_PARAM.plantCategory]: "shrub",
        [SITE_LAYOUT_PARAM.plantHeightFt]: 3,
        [SITE_LAYOUT_PARAM.plantQuantity]: 1,
        [SITE_LAYOUT_PARAM.plantContainer]: "#3 Cont.",
        [SITE_LAYOUT_PARAM.landscapeRole]: "interior_parking",
      },
    },
    {
      type: "create_text_note", itemId: "note-c104-planting", ownerId: "sheet-c104", at: { x: 45, y: 440 }, width: 350, textSize: 3,
      paragraphs: [
        { runs: [{ text: `PLANTING LAYOUT: SOUTH PARKING ISLAND, MC AT ${text(SPACING_MM)} O.C.`, bold: true }] },
        { runs: [{ text: `${places.length} places fit on a square pattern ${text(SETBACK_MM)} in from the edge and from the strip kept clear across the middle. ${open.length} are planted.` }] },
        { runs: [{ text: `Left open beside a plant already there: ${places.flatMap((p) => (p.takenBy === undefined ? [] : [markOf(p.takenBy)])).join(", ")}. Spacing is the designer's choice. Script: civil.plantingLayout.` }] },
      ],
    },
  ];
}
