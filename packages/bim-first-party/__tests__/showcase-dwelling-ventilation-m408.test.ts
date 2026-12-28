// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { sheetProof, withUpgradePolicy } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { DWELLING_VENTILATION_SHEET, DWELLING_VENTILATION_TABLE, dwellingVentilationStudy } from "../src/seed/showcase-dwelling-ventilation";

describe("Showcase M-408 dwelling ventilation", () => {
  const model = createShowcaseDemoModel();

  it("counts the apartment's floor once and gives no airflow for what it can't answer", () => {
    // Inside faces of the rounded 12,192 × 7,925 mm rectangle, with 152 mm walls.
    const areaFt2 = (12192 - 152) * (7925 - 152) / (304.8 ** 2);
    const [home, withRooms, five, metric, studio, unsaid, credit] = withUpgradePolicy(() => true, () => dwellingVentilationStudy(model)).map((c) => c.result);
    expect(home).toMatchObject({ floorArea: expect.closeTo(areaFt2, 6), airflow: expect.closeTo(0.03 * areaFt2 + 7.5 * 3, 6) });
    expect(withRooms?.airflow).toBe(home?.airflow);
    expect(five?.airflow).toBeCloseTo((home?.airflow as number) + 15, 9);
    // 93.59 m²: 0.15 × 93.59 + 3.5 × 3
    expect(metric?.airflow).toBeCloseTo(24.5, 1);
    expect(studio).toMatchObject({ bedroomsCounted: 1, airflow: 28.5 });
    expect(unsaid).toMatchObject({ status: "incomplete", airflow: null });
    expect(credit).toMatchObject({ status: "unsupported", airflow: null });
  });

  it("prints the same numbers, saves no apartment and overlaps nothing", () => {
    const table = JSON.stringify(model.elements[DWELLING_VENTILATION_TABLE]);
    for (const text of ["U.S.: ft², cfm", "52.7", "Metric: m², L/s", "24.5", "28.5", "Not calculated", "Not supported"]) expect(table).toContain(text);
    expect(Object.keys(model.elements).filter((id) => id.startsWith("m408-"))).toEqual([]);
    expect(sheetProof(model, DWELLING_VENTILATION_SHEET).findings).toEqual([]);
  });
});
