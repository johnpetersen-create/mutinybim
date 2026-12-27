// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { roomTrimTakeoff, sheetProof } from "@permitzip/bim-kernel";
import { ROOM_TRIM_NOTE, ROOM_TRIM_SIZES, ROOM_TRIM_SPACES } from "../src/seed/showcase-room-trim";
import { createShowcaseDemoModel } from "../src/seed/showcase";

describe("Showcase A-103 room trim", () => {
  const model = createShowcaseDemoModel();
  const { rooms, notMeasured } = roomTrimTakeoff(model.elements, { spaceIds: ROOM_TRIM_SPACES, ...ROOM_TRIM_SIZES });

  it("measures office 219, and its two halves add up to it once their separation line is left out", () => {
    expect(notMeasured).toEqual([]);
    const [whole, a, b] = rooms;
    expect(whole?.virtualMm).toBe(0);
    expect(a?.virtualMm).toBeGreaterThan(0);
    for (const key of ["baseboard", "crown"] as const) {
      expect((a?.[key]?.grossMm ?? 0) + (b?.[key]?.grossMm ?? 0)).toBeCloseTo(whole?.[key]?.grossMm ?? -1, 3);
      expect(whole?.[key]?.netMm).toBeCloseTo((whole?.[key]?.grossMm ?? 0) - (whole?.[key]?.deductedMm ?? 0), 6);
    }
    expect(whole?.baseboard?.openings.length).toBeGreaterThan(0);
  });

  it("prints the figures on the sheet", () => {
    const note = model.elements[ROOM_TRIM_NOTE];
    expect(note).toMatchObject({ kind: "drawing_item", ownerId: "sheet-a103" });
    const text = JSON.stringify(note);
    expect(text).toContain("ROOM TRIM LENGTHS");
    expect(text).toContain("Separation line");
    expect(text).toContain("mm");
    const { findings } = sheetProof(model, "sheet-a103", { projectName: "Showcase" });
    expect(findings.filter((f) => f.kind === "collision" && f.ids.includes(ROOM_TRIM_NOTE))).toEqual([]);
  });
});
