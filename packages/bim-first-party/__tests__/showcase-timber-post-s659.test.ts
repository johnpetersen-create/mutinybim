// SPDX-License-Identifier: Apache-2.0
import { sheetProof } from "@permitzip/bim-kernel";
import { woodDesignRecords } from "@permitzip/bim-pack-structural";
import { copyOfShowcase } from "../src/seed/showcase-copy";
import { GRAVITY_TRANSFER_IDS } from "../src/seed/showcase-gravity-transfer";
import { S659_POST_KEY, TIMBER_POST_SHEET } from "../src/seed/showcase-load-path";

/** Showcase S-659: a solid 6x6 post of the gravity path, designed as a timber with wind on both axes. */
describe("Showcase S-659: solid timber post", () => {
  const m = copyOfShowcase();

  test("the sheet prints a saved timber design that passes", () => {
    expect(sheetProof(m, TIMBER_POST_SHEET, { projectName: "Showcase" }).findings.map((f) => f.message)).toEqual([]);
    const saved = woodDesignRecords(m.elements, GRAVITY_TRANSFER_IDS.transfer).find((r) => r.memberKey === S659_POST_KEY);
    expect(saved?.status).toBe("passes");
    expect(saved?.selected).toContain("timber");
    expect(saved?.rows.some((r) => r.reason.startsWith("Bending with compression"))).toBe(true);
  });
});
