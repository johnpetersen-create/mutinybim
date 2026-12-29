// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * M-317: a rooftop unit's capacity tables as a maker prints them, drawn live
 * with every cell that isn't the maker's own marked.
 */
import { drawingCaps, buildSheetSceneFor, elementsOfKind, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { createShowcaseDemoModel } from "../src/seed";
import { CAPACITY_TABLE_SHEET, CAPACITY_TABLE_TYPE, CAPACITY_TABLE_UNIT } from "../src/seed/showcase-capacity-table";

describe("Showcase M-317 cooling capacity tables", () => {
  installFirstPartyAddOns();
  const model = createShowcaseDemoModel("m317");
  const textOf = (m: ModelState): string => sceneToSvg(buildSheetSceneFor(m, CAPACITY_TABLE_SHEET, { projectName: "Showcase" })).replace(/<[^>]+>/g, " ").replace(/&apos;|&#39;/g, "'").replace(/\s+/g, " ");

  it("marks the corrected and estimated cells, and fits the sheet", () => {
    const text = textOf(model);
    for (const words of [
      "STAGE 1 / NORMAL COOLING", "STAGE 2 / SUBCOOLING REHEAT", "STAGE 2 / HOT GAS REHEAT",
      // Printed at 75 °F: 60,000 × 0.39 = 23,400 total; 34,200 − 39,000 = −4,800 sensible.
      "23.4 / -4.8",
      // Carried to 85 °F: −4,800 + 1.08 × 1,900 × 0.92 × 10 = 14,078.
      "23.4 / 14.1 C",
      "Whole table: 26 published, 52 corrected, 3 estimated", "99 published, 9 can't happen",
      "3 cells of 81 are estimates", "not a manufacturer's data",
    ]) expect(text).toContain(drawingCaps(words));
    // Stage 1 runs at 1,080 cfm, and its tables start at 1,100.
    for (const table of ["Cooling stage 1", "Cooling stage 1, subcooling reheat", "Cooling stage 1, hot gas reheat"]) expect(text).toContain(`${drawingCaps(table)}: IT RUNS AT 1,080 cfm, 1.8% UNDER THE LOWEST AIRFLOW IN ITS TABLE.`);
    expect(text.match(/ E /g)?.length).toBeGreaterThanOrEqual(3);
    expect(sheetProof(model, CAPACITY_TABLE_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });

  it("is on no duct, and follows the part type", () => {
    expect(elementsOfKind(model.elements, "part").filter((p) => p.typeId === CAPACITY_TABLE_TYPE).map((p) => [p.id, p.links])).toEqual([[CAPACITY_TABLE_UNIT, undefined]]);
    const type = model.elements[CAPACITY_TABLE_TYPE];
    if (type?.kind !== "part_type") throw new Error("the M-317 part type is missing");
    // The maker sends the missing row: with no estimate on the type, the sheet stops saying so.
    const curves = Object.fromEntries(Object.entries(type.definition.curves ?? {}).filter(([key]) => key !== "hot_gas_reheat_extrapolated_cells_stage_2"));
    expect(Object.keys(curves)).toHaveLength(Object.keys(type.definition.curves ?? {}).length - 1);
    const text = textOf({ ...model, elements: { ...model.elements, [type.id]: { ...type, definition: { ...type.definition, curves } } } });
    expect(text).not.toContain("ARE ESTIMATES");
  });
});
