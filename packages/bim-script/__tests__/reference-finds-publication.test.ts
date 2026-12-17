import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { searchReference } from "../src/reference";

describe("site location discovery", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("finds the site claim for publication review", () => {
    expect(searchReference("physical site location", 3).map((hit) => hit.name)).toContain("documents.previewPublicationMetadata");
  });

  it("keeps coordinate edits discoverable separately", () => {
    expect(searchReference("site latitude longitude", 3).map((hit) => hit.name)).toContain("building.setSiteLocation");
  });
});
