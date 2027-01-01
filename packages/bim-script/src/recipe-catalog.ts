import { FIRST_PARTY_PACK_IDS, type FirstPartyPackId } from "@permitzip/bim-kernel/packs";
import { KIT_RECIPES, type AuthoredRecipeName, type KitRecipe } from "./reference-entries";

export const RECIPE_STAGES = ["setup", "model", "check", "document", "exchange"] as const;
export type RecipeStage = typeof RECIPE_STAGES[number];
export const RECIPE_PACKS: readonly string[] = FIRST_PARTY_PACK_IDS;
type RecipePack = FirstPartyPackId;

export interface RecipePlanning {
  readonly stage: RecipeStage;
  readonly access?: "app" | "app_and_script";
  readonly packs?: readonly RecipePack[];
}

// Keep classifications keyed by the exact worked recipe title, not a heuristic on search words.
const CLASSIFICATIONS: Readonly<Record<string, RecipePlanning>> = {
  "Meet in a project or make a personal meeting lobby": { stage: "model", access: "app_and_script" },
  "Make something people can play with": { stage: "model" },
  "Part definition": { stage: "model" },
  "Rooftop unit": { stage: "model", packs: ["mechanical"] },
  "Water heater": { stage: "model", packs: ["plumbing_gas"] },
  "Add or edit a feeder type in a feeder schedule": { stage: "document", packs: ["electrical"] },
  "Electrical panel and panel schedule": { stage: "document", packs: ["electrical"] },
  "What is on each circuit of a panel": { stage: "check", packs: ["electrical"] },
  "Drains with slope": { stage: "model", packs: ["plumbing_gas"] },
  "Walls, doors and windows": { stage: "model" },
  "Sheets per level": { stage: "document" },
  "One script for many steps": { stage: "model" },
  "Schedules": { stage: "document" },
  "Rooms from walls": { stage: "model" },
  "A refused step": { stage: "check" },
  "Levels": { stage: "setup" },
  "Duct routing": { stage: "model", packs: ["mechanical"] },
  "Cap an open duct or pipe end": { stage: "model" },
  "Choose an elbow for one turn": { stage: "model" },
  "Pipe routing": { stage: "model", packs: ["plumbing_gas"] },
  "Trim a vent dead leg back to its tee": { stage: "model", packs: ["plumbing_gas"] },
  "Join unequal drains": { stage: "model", packs: ["plumbing_gas"] },
  "Grade a vent header back to its stack": { stage: "model", packs: ["plumbing_gas"] },
  "Tap a branch next to a datum level on a riser": { stage: "model", packs: ["mechanical"] },
  "Swap a terminal for a different neck size": { stage: "model", packs: ["mechanical"] },
  "Tags": { stage: "document" },
  "Dimensions": { stage: "document" },
  "Dimension a grid and its envelope, safe to rerun": { stage: "document" },
  "Checks and lint": { stage: "check" },
  "Open ends and connector dispositions": { stage: "check" },
  "Imports": { stage: "exchange" },
  "PDF reference measurements and quantity handoff": { stage: "exchange", access: "app_and_script" },
  "No sheet values typed into generators": { stage: "check" },
  "IFC export": { stage: "exchange" },
  "IFC import (app step)": { stage: "exchange", access: "app" },
  "Calculations": { stage: "check" },
  "Schematic development pro forma from the model": { stage: "check" },
  "Seismic vertical force distribution, story shear & overturning (ASCE 7-22 §12.8.3)": { stage: "check", packs: ["struct"] },
  "Seismic story drift and P-Delta stability (ASCE 7-22 §12.8.6 & §12.8.7)": { stage: "check", packs: ["struct"] },
  "Standby and emergency generator sizing (NFPA 110 / IEEE 446 / ISO 8528)": { stage: "check", packs: ["electrical"] },
  "Harmonic distortion (IEEE 519-2022) and K-factor transformer derating (IEEE C57.110)": { stage: "check", packs: ["electrical"] },
  "Thermal expansion tank sizing (IPC §607.3 / ASHRAE Ch. 13)": { stage: "check", packs: ["plumbing_gas"] },
  "Monthly development cash flow and IRR": { stage: "check" },
  "Concrete footings and columns (ACI 318-19)": { stage: "check", packs: ["struct"] },
  "Prestressed precast member check": { stage: "check", packs: ["struct"] },
  "Wood beam, header or joist check (NDS 2018 or 2024)": { stage: "check", packs: ["struct"] },
  "Receptacles by code spacing": { stage: "model", packs: ["electrical"] },
  "Room and space schedules": { stage: "document" },
  "Stack DFU schedule": { stage: "document", packs: ["plumbing_gas"] },
  "Vent stack, vent header & VTR schedule": { stage: "document", packs: ["plumbing_gas"] },
  "Read a schedule's numbers": { stage: "document" },
  "Split a schedule too tall for its sheet": { stage: "document" },
  "Piece-mark schedule with summed quantities": { stage: "document", packs: ["struct"] },
  "Footing concrete volume": { stage: "document", packs: ["struct"] },
  "Rebalance a panel": { stage: "model", packs: ["electrical"] },
  "Room circuit templates": { stage: "model", packs: ["electrical"] },
  "Tag and dimension a plan": { stage: "document" },
  "Pack sheets": { stage: "document" },
  "Transformer secondary grounding on a live one-line": { stage: "document", packs: ["electrical"] },
  "One-line diagram": { stage: "document", packs: ["electrical"] },
  "Size ducts from airflow": { stage: "check", packs: ["mechanical"] },
  "Winter heating duty": { stage: "check", packs: ["mechanical"] },
  "Clash check": { stage: "check" },
  "Levels from a linked model": { stage: "setup" },
  "Catalogues": { stage: "setup" },
  "Ceiling and floor heights": { stage: "model" },
  "Arc-flash incident energy and boundary (IEEE 1584-2018 / NFPA 70E-2024)": { stage: "check", packs: ["electrical"] },
  "Photometrics, daylight and egress lighting": { stage: "check", packs: ["electrical"] },
  "CAD drafting detail views": { stage: "document" },
  "Sheet review markups": { stage: "document" },
  "Civil LandXML grading and cut/fill": { stage: "model", packs: ["civil"] },
  "Commercial DHW water heater & storage tank sizing (ASHRAE Ch. 50 / ASPE Vol. 2)": { stage: "check", packs: ["plumbing_gas"] },
  "Rainwater harvesting cistern sizing and monthly water balance": { stage: "check", packs: ["plumbing_gas"] },
  "Commercial plumbing and fuel gas kit": { stage: "model", packs: ["plumbing_gas"] },
  "Mechanical HVAC kit": { stage: "model", packs: ["mechanical"] },
  "Under-slab plumbing plan views (viewBottom vs viewDepth)": { stage: "document", packs: ["plumbing_gas"] },
  "Schedule column and formula syntax (documents.schedule)": { stage: "document" },
  "Write and verify a local requirement rule": { stage: "check" },
  "Provenance, locked decisions and detail staleness": { stage: "check" },
  "Verify a saved edit": { stage: "check" },
  "Export 3D/DWG": { stage: "exchange" },
  "CAD link": { stage: "exchange" },
  "Hosted model branching": { stage: "setup" },
  "Photorealistic rendering, PBR materials & walkthroughs": { stage: "document" },
  "Pool, fountain or pond (water as a material)": { stage: "model", packs: ["civil", "architecture"] },
  "A building-type starter with a rule trace": { stage: "model", packs: ["architecture"] },
  "Precast concrete framing and its concrete volume": { stage: "model", packs: ["struct"] },
  "Beam concrete volume": { stage: "document", packs: ["struct"] },
  "Steel members with their own section": { stage: "model", packs: ["struct"] },
  "A part on its side": { stage: "model" },
  "A railing of many pieces": { stage: "model" },
  "Line-of-sight study": { stage: "check" },
  "Path of travel past furniture": { stage: "check" },
  "Suggest a room layout as a script": { stage: "model" },
  "Suggest a washroom fixture layout as a script": { stage: "model" },
  "Suggest a plant room layout as a script": { stage: "model", packs: ["mechanical"] },
  "Compare two layout options side by side": { stage: "check" },
  "A chart on a sheet": { stage: "document" },
} satisfies Record<AuthoredRecipeName, RecipePlanning>;

/** Typechecking requires an entry for every title. The catalogue test also checks uniqueness. */
export function recipesForStage(stage: RecipeStage): readonly { readonly recipe: KitRecipe; readonly planning: RecipePlanning }[] {
  return KIT_RECIPES.flatMap((recipe) => {
    const planning = Object.hasOwn(CLASSIFICATIONS, recipe.name) ? CLASSIFICATIONS[recipe.name] : undefined;
    return planning?.stage === stage ? [{ recipe, planning }] : [];
  });
}
