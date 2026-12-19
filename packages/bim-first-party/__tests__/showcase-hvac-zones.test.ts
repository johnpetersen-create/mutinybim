/**
 * @jest-environment node
 *
 * Sheet M-305: which thermal zone each Showcase HVAC unit goes to in the
 * epJSON export (hvacMode auto), compiled at seed time.
 */
import { sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { HVAC_ZONES_NOTE, HVAC_ZONES_SHEET, showcaseHvacZones } from "../src/seed/showcase-hvac-zones";

const model = createShowcaseDemoModel();

describe("Showcase M-305: HVAC units by energy-model zone", () => {
  it("draws the sheet cleanly", () => {
    expect(model.elements[HVAC_ZONES_SHEET]).toMatchObject({ kind: "sheet", number: "M-305" });
    expect(sheetProof(model, HVAC_ZONES_SHEET, { projectName: "MutinyBIM Showcase" }).findings).toEqual([]);
  });

  it("lists every unit the compiler saw, mapped to zones or with the reason it is left out", () => {
    const { mapped, unmapped } = showcaseHvacZones(model);
    expect(mapped.length).toBeGreaterThan(0);
    for (const e of mapped) expect(e.mappedBy).toBeDefined();
    for (const e of unmapped) expect(e.unmapped).toMatch(/\S/);
    const note = JSON.stringify(model.elements[HVAC_ZONES_NOTE]);
    expect(note).toContain(`IN THE SIMULATION (${mapped.length})`);
    expect(note).toContain(`NOT IN THE SIMULATION (${unmapped.length})`);
    for (const e of mapped) expect(note).toContain(`${e.equipmentMark || e.equipmentId} (${e.kind.toUpperCase()})`);
  });

  it("carries the roof assemblies as roof types", () => {
    for (const id of ["type-roof-flat-concrete", "type-roof-standing-seam"]) {
      expect(model.elements[id]).toMatchObject({ forKinds: ["architecture.roof"] });
    }
    const typed = Object.values(model.elements).filter((e) => (e.kind as string) === "architecture.roof" && (e as { typeId?: string }).typeId);
    expect(typed.length).toBeGreaterThanOrEqual(2);
  });
});
