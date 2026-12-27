// SPDX-License-Identifier: Apache-2.0
import { measuredRuns, type Command, type ModelState } from "@permitzip/bim-kernel";
import { reviewPlantSpread, SITE_LAYOUT_CLASS } from "@permitzip/bim-pack-civil";

/** C-104: which mature spreads overlap or cross the parcel line, read from the plants as `civil.plantSpread` reads them. */
export function showcasePlantSpreadNote(model: ModelState): Command {
  // The plants this sheet schedules.
  const plantIds = Object.values(model.elements).flatMap((el) => (el.kind === "part" && el.classId === SITE_LAYOUT_CLASS.plant ? [el.id] : []));
  const review = reviewPlantSpread(model, { plantIds });
  if ("refused" in review) throw new Error(`Showcase: ${review.refused}`);
  const nameOf = (id: string): string => review.assessed.find((p) => p.plantId === id)?.mark ?? id;
  const [widest] = review.overlaps;
  const [farthest] = review.boundary.crossings;
  const masses = review.unassessed.filter((p) => p.reason === "several_plants").length;
  const missing = review.unassessed.filter((p) => p.reason === "no_spread").length;
  const lines = [
    [{ text: `${review.assessed.length} plants have one stored spread each. ${review.overlaps.length} pairs overlap` },
      ...(widest ? [{ text: `, most at ${nameOf(widest.a)} and ${nameOf(widest.b)}: ` }, ...measuredRuns`${widest.overlapMm}`] : []), { text: "." }],
    [{ text: `${review.boundary.crossings.length} reach over the parcel line` },
      ...(farthest ? [{ text: `, most at ${nameOf(farthest.plantId)}: ` }, ...measuredRuns`${farthest.beyondMm}`] : []), { text: "." }],
    [{ text: `${masses} not assessed: one symbol stands for several plants. ${missing} have no stored spread. Run civil.plantSpread after edits.` }],
  ];
  return {
    type: "create_text_note", itemId: "note-c104-plant-spread", ownerId: "sheet-c104", at: { x: 45, y: 465 }, width: 350, textSize: 3,
    paragraphs: [{ runs: [{ text: "MATURE SPREAD", bold: true }] }, ...lines.map((runs) => ({ runs }))],
  };
}
