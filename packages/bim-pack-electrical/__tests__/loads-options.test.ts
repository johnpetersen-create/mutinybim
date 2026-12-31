/** @jest-environment node */
import { ELECTRICAL_SCRIPT_READS } from "@permitzip/bim-pack-electrical";
import { referenceBuilding } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const model = referenceBuilding().head;
const read = (id: string, input: unknown) => {
  const def = ELECTRICAL_SCRIPT_READS.find((r) => r.id === id);
  if (!def) throw new Error(`no read ${id}`);
  return def.run(model, input) as { refused?: string; demand?: { demandVa: number } };
};

describe("a misspelled option on the load reads", () => {
  it("is refused, not answered with the connected load", () => {
    expect(read("electrical.loads", { panel: "H1", nec_edition: "2023" }).demand?.demandVa).toBeCloseTo(66_500, 3);
    expect(read("electrical.loads", { panel: "H1", necEdition: "2023" }).refused).toMatch(/necEdition/);
    expect(read("electrical.loads", { panel: "H1", nec_edition: "2023", occupency: "hospital" }).refused).toMatch(/occupency/);
  });

  it("is refused by the design check too", () => {
    expect(read("electrical.check", { nec_edition: "2023" }).refused).toBeUndefined();
    expect(read("electrical.check", { necEdition: "2023" }).refused).toMatch(/necEdition/);
  });
});
