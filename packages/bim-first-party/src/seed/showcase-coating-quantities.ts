// SPDX-License-Identifier: Apache-2.0
import { coatingQuantities, quantityRun, spaceAreaM2, unitSystemOf, type CoatingProduct, type CoatingQuantity, type Command, type ModelState } from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";

/**
 * A-1115: how much floor coating office 219 takes. The two areas are measured from its rooms; the coats, coverage, waste
 * and container size are example inputs, and the sheet says so. Nothing is added to the campus but a plan and the sheet.
 */
const FT = 304.8;
const at = (xFt: number, yFt: number) => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) });

export const COATING_SHEET = "sheet-a1115";
export const COATING_NOTE = "note-a1115-coating";
export const COATING_ROOMS = ["sp-219a", "sp-219b"] as const;
const PLAN = "view-a1115-plan";

/** 219A and 219B with the sheet's example inputs. */
export function showcaseCoating(model: ModelState): CoatingQuantity {
  const input: CoatingProduct = {
    product: "Clear floor coating",
    areas: COATING_ROOMS.map((id) => {
      const space = model.elements[id];
      const m2 = space?.kind === "space" ? spaceAreaM2(model.elements, space) : null;
      if (space?.kind !== "space" || m2 === null) throw new Error("A-1115 needs both halves of office 219 measured");
      return { label: space.number, area: measure("area", m2, "m2") };
    }),
    coats: 2,
    coverage: { area: measure("area", 250, "ft2"), volume: measure("volume", 1, "gal") },
    waste: measure("ratio", 10, "%"),
    containerVolume: measure("volume", 5, "gal"),
  };
  const [quantity] = coatingQuantities([input]);
  if (!quantity) throw new Error("A-1115 needs a coating quantity");
  return quantity;
}

export function showcaseCoatingSheet(model: ModelState): readonly Command[] {
  const q = showcaseCoating(model);
  const units = unitSystemOf(model);
  const runs = (...parts: (string | Measure)[]) => parts.map(part => typeof part === "string" ? { text: part } : quantityRun(part, units));
  const [a, b] = q.areas;
  if (!a || !b || !q.containers || !q.input.containerVolume) throw new Error("A-1115 needs two rooms and a container size.");
  const lines = [
    runs(`1. MEASURED FLOOR: ${a.label} `, a.area, ` + ${b.label} `, b.area, " = ", q.area,
      ". THE WALL DOWN THE MIDDLE OF THE PLAN IS A STEM WALL BELOW THE FLOOR."),
    runs(`2. EXAMPLE INPUTS, NOT PRODUCT DATA: ${q.input.coats} COATS, `, q.input.coverage.area, " A COAT PER ", q.input.coverage.volume,
      `, ${Math.round(q.input.waste.value * 100)} % WASTE, `, q.input.containerVolume, " CONTAINERS."),
    runs("3. AREA × COATS ÷ COVERAGE = ", q.appliedVolume, ". WASTE ", q.wasteVolume, ". REQUIRED ", q.requiredVolume,
      ", NOT ROUNDED TO WHOLE CONTAINERS."),
    runs(`4. BUY ${q.containers.count} CONTAINER${q.containers.count === 1 ? "" : "S"}: `, q.containers.purchaseVolume,
      ". ROUNDED ONCE FOR THE PRODUCT. ROUNDING EACH ROOM (", a.requiredVolume, " AND ", b.requiredVolume, ") WOULD BUY ONE FOR EACH."),
  ];
  return [
    {
      type: "create_view", viewId: PLAN, name: "Office 219 floor to coat", viewType: "floor_plan", crop: { min: at(208, -7), max: at(236, 27) },
      props: { level: "Level 1", scale: 48, discipline: "architecture", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete", hiddenCategories: ["grids", "lighting_fixtures", "part_marks"] },
    },
    { type: "create_sheet", sheetId: COATING_SHEET, number: "A-1115", name: "COATING QUANTITIES", discipline: "architecture", group: "Architectural", sortOrder: 1115 },
    { type: "place_viewport", viewportId: "vp-a1115-plan", sheetId: COATING_SHEET, viewId: PLAN, center: { x: 190, y: 330 } },
    {
      type: "create_text_note", itemId: COATING_NOTE, ownerId: COATING_SHEET, at: { x: 330, y: 240 }, width: 400, textSize: 2.7,
      paragraphs: [
        { runs: [{ text: "FLOOR COATING FOR OFFICE 219, FROM THE ROOMS AT SETUP", bold: true }] },
        ...lines.map((line) => ({ runs: line })),
      ],
    },
  ];
}
