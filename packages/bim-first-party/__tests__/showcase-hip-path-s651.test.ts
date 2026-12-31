/**
 * @jest-environment node
 *
 * Showcase S-651: a hip roof's load carried to its footings, each plane with its own area.
 */
import { sheetProof } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { gravityTransferOf } from "@permitzip/bim-pack-structural";
import { guestStudy } from "../testing/showcase";
import { COMPLEX_FRAMING_IDS as ids, SLOPED_LOADS_GROUP, SLOPED_MEMBERS_SHEET } from "../src/seed/showcase-complex-framing";

const model = guestStudy("showcase-s651", SLOPED_LOADS_GROUP);

describe("Showcase S-651: a hip roof to its footings", () => {
  it("carries 15 psf and 25 psf over 24 ft x 16 ft on plan, and no more, to the footings", () => {
    const g = withModelStatePacks(model, () => gravityTransferOf(model.elements, model.elements[ids.hipPath]!, "imperial")!);
    expect(g.findings.filter((f) => f.severity === "error").map((f) => f.message)).toEqual([]);
    expect(g.complete).toBe(true);
    expect(g.result.equilibrium.atFoundations.dead / 4.4482216152605).toBeCloseTo(5_760, -1);
    expect(g.result.equilibrium.atFoundations.snow / 4.4482216152605).toBeCloseTo(9_600, -1);
  });
  it("prints clean on its sheet", () => {
    expect(sheetProof(model, SLOPED_MEMBERS_SHEET, { projectName: "Showcase" }).findings.map((f) => f.message)).toEqual([]);
  });
});
