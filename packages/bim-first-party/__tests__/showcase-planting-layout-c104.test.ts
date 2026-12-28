// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { evaluateLandscaping } from "@permitzip/bim-pack-civil";
import { PLANTING_BED, showcasePlantingPlaces } from "../src/seed/showcase-planting-layout";
import { createShowcaseDemoModel } from "../src/seed/showcase";

const FT = 304.8;

describe("Showcase C-104 planting layout", () => {
  const model = createShowcaseDemoModel();

  it("plants the open places of the south island, leaves two beside standing plants, and counts them in the plant schedule", () => {
    const grass = Object.values(model.elements).filter((el) => el.id.startsWith(`${PLANTING_BED}-ornamental-grass-`));
    const places = showcasePlantingPlaces(model);
    expect(places).toHaveLength(9);
    expect(places.filter((p) => p.takenBy).map((p) => [Math.round(p.at.x / FT), Math.round(p.at.y / FT), p.takenBy])).toEqual([
      [26, -28, "plant-tr-1"],
      [26, -20, "plant-sh-3"],
    ]);
    expect(grass).toHaveLength(7);
    const row = evaluateLandscaping(model).plantSchedule.find((r) => r.botanicalName === "Muhlenbergia capillaris");
    // The schedule covers the whole project: 7 here and 10 in the mixed bed on C-128.
    expect(row).toMatchObject({ quantity: 17, commonName: "Pink Muhly Grass", category: "shrub" });
    expect(JSON.stringify(model.elements["note-c104-planting"])).toContain("9 places fit");
    expect(JSON.stringify(model.elements["note-c104-planting"])).toContain("AR-1, IG-3");
  });
});
