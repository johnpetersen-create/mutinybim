/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { searchReference } from "../src/reference";

describe("finding sheet printing in the script reference", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("finds PDF export when asked to print sheets", () => {
    expect(searchReference("print sheets", 3).map(hit => hit.name)).toContain("documents.exportModel");
  });

  it("still finds the checker for print proof", () => {
    expect(searchReference("print proof", 3).map(hit => hit.name)).toContain("documents.proofSheet");
  });
});
