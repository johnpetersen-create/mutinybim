// SPDX-License-Identifier: Apache-2.0
import { quantityRun, roomWallFinishes, unitSystemOf, wallPaintTakeoff, type Command, type FinishRecipe, type ModelState, type WallPaintRow, type WallPaintTakeoff } from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";

/**
 * A-1116: primer and topcoat for the walls of office 219, from the faces its two halves show. The recipe is an example,
 * and the sheet says so. Nothing is added to the campus but a plan and the sheet.
 */
const FT = 304.8;
const at = (xFt: number, yFt: number) => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) });

export const WALL_PAINT_SHEET = "sheet-a1116";
export const WALL_PAINT_NOTE = "note-a1116-paint";
/** The two parts of 219. Reading 219 as well would show each wall twice. */
export const WALL_PAINT_ROOMS = ["sp-219a", "sp-219b"] as const;
const PLAN = "view-a1116-plan";

const sqft = (v: number) => measure("area", v, "ft2");
const gal = (v: number) => measure("volume", v, "gal");
const pct = (v: number) => measure("ratio", v, "%");

/** One example recipe for each material the office's walls show. */
export function showcaseWallPaintRecipes(model: ModelState): readonly FinishRecipe[] {
  const materials = new Set(roomWallFinishes(model, { spaceIds: WALL_PAINT_ROOMS }).rooms.flatMap((r) => r.byMaterial.flatMap((t) => (t.materialId !== null ? [t.materialId] : []))));
  return [...materials].sort().map((materialId) => ({
    id: `office-paint-${materialId}`, revision: "1", source: "Example inputs, not product data", materialId,
    products: [
      { product: "Wall primer", coats: 1, coverage: { area: sqft(400), volume: gal(1) }, waste: pct(5), containerVolume: gal(1) },
      { product: "Wall paint", coats: 2, coverage: { area: sqft(350), volume: gal(1) }, waste: pct(10), containerVolume: gal(1) },
    ],
  }));
}

export function showcaseWallPaint(model: ModelState): WallPaintTakeoff {
  const takeoff = wallPaintTakeoff(model, { spaceIds: WALL_PAINT_ROOMS, recipes: showcaseWallPaintRecipes(model) });
  if (!takeoff.complete) throw new Error("A-1116 needs every wall face of office 219 measured and painted");
  return takeoff;
}

export function showcaseWallPaintSheet(model: ModelState): readonly Command[] {
  const t = showcaseWallPaint(model);
  const units = unitSystemOf(model);
  const runs = (...parts: (string | Measure)[]) => parts.map((part) => (typeof part === "string" ? { text: part } : quantityRun(part, units)));
  const sum = (rows: readonly WallPaintRow[], pick: (r: WallPaintRow) => Measure | null): Measure => measure("area", rows.reduce((total, r) => total + (pick(r)?.value ?? 0), 0), "m2");
  const rooms = [...new Set(t.rows.map((r) => r.roomNumber))].map((number) => ({ number, rows: t.rows.filter((r) => r.roomNumber === number) }));
  const products = t.products.map((p, i) => {
    const { requiredVolume, wasteVolume, containers } = p;
    const recipe = showcaseWallPaintRecipes(model)[0]?.products[i];
    if (!requiredVolume || !wasteVolume || !containers || !recipe?.coverage || !recipe.waste) throw new Error("A-1116 needs both products worked");
    return runs(`${rooms.length + 1 + i}. ${p.product.toUpperCase()}: ${recipe.coats} COAT${recipe.coats === 1 ? "" : "S"}, `, recipe.coverage.area, " A COAT PER ", recipe.coverage.volume,
      `, ${Math.round(recipe.waste.value * 100)} % WASTE. REQUIRED `, requiredVolume, ". BUY ", `${containers.count} CONTAINER${containers.count === 1 ? "" : "S"} OF `, containers.containerVolume, ".");
  });
  const last = rooms.length + products.length;
  const lines = [
    ...rooms.map((r, i) => runs(`${i + 1}. ${r.number}: ${r.rows.length} WALL FACES, GROSS `, sum(r.rows, (x) => x.grossArea), ", OPENINGS ", sum(r.rows, (x) => x.openingsArea), ", NET ", sum(r.rows, (x) => x.netArea), ".")),
    ...products,
    runs(`${last + 1}. COATS, COVERAGE, WASTE AND CONTAINER SIZE ARE EXAMPLE INPUTS, NOT PRODUCT DATA. CONTAINERS ARE ROUNDED ONCE OVER BOTH ROOMS.`),
    runs(`${last + 2}. CEILINGS, TRIM, DOORS AND OPENING RETURNS ARE NOT INCLUDED. THE WALL DOWN THE MIDDLE OF THE PLAN IS A STEM WALL BELOW THE FLOOR.`),
  ];
  return [
    {
      type: "create_view", viewId: PLAN, name: "Office 219 walls to paint", viewType: "floor_plan", crop: { min: at(208, -7), max: at(236, 27) },
      props: { level: "Level 1", scale: 48, discipline: "architecture", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete", hiddenCategories: ["grids", "lighting_fixtures", "part_marks"] },
    },
    { type: "create_sheet", sheetId: WALL_PAINT_SHEET, number: "A-1116", name: "WALL PAINT TAKEOFF", discipline: "architecture", group: "Architectural", sortOrder: 1116 },
    { type: "place_viewport", viewportId: "vp-a1116-plan", sheetId: WALL_PAINT_SHEET, viewId: PLAN, center: { x: 190, y: 330 } },
    {
      type: "create_text_note", itemId: WALL_PAINT_NOTE, ownerId: WALL_PAINT_SHEET, at: { x: 330, y: 240 }, width: 400, textSize: 2.7,
      paragraphs: [
        { runs: [{ text: "WALL PAINT FOR OFFICE 219, FROM ITS WALL FACES AT SETUP", bold: true }] },
        ...lines.map((line) => ({ runs: line })),
      ],
    },
  ];
}
