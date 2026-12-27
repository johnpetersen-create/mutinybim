// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { roomWallFinishes, sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { WALL_FINISHES_NOTE, WALL_FINISHES_ROOMS, WALL_FINISHES_SHEET } from "../src/seed/showcase-room-wall-finishes";

describe("Showcase A-1106 room wall finishes", () => {
  const model = createShowcaseDemoModel();
  const { rooms, notRead } = roomWallFinishes(model, { spaceIds: WALL_FINISHES_ROOMS });

  it("measures office 219 up to its own ceiling height, and its halves add up to it", () => {
    expect(notRead).toEqual([]);
    const [whole, a, b] = rooms;
    expect(whole?.faces.length).toBeGreaterThan(3);
    for (const room of rooms) {
      expect(room.notMeasured).toEqual([]);
      for (const f of room.faces) expect(f).toMatchObject({ heightMm: expect.closeTo(3048, 6), heightSource: "room_ceiling_height", material: { source: "type_material" } });
    }
    for (const total of whole?.byMaterial ?? []) {
      const halves = [a, b].map((r) => r?.byMaterial.find((t) => t.materialId === total.materialId));
      expect(halves.reduce((sum, t) => sum + (t?.grossM2 ?? 0), 0)).toBeCloseTo(total.grossM2, 6);
      expect(halves.reduce((sum, t) => sum + (t?.netM2 ?? 0), 0)).toBeCloseTo(total.netM2 ?? -1, 6);
    }
    expect([whole?.virtualMm, (a?.virtualMm ?? 0) > 0]).toEqual([0, true]);
  });

  it("prints the figures on a sheet with nothing overlapping", () => {
    const note = JSON.stringify(model.elements[WALL_FINISHES_NOTE]);
    for (const total of rooms[0]?.byMaterial ?? []) expect(note).toContain(total.name?.toUpperCase());
    expect(note).toContain("SEPARATION LINE");
    expect(sheetProof(model, WALL_FINISHES_SHEET).findings).toEqual([]);
  });
});
