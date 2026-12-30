/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { searchReference } from "../src/reference";

describe("finding plumbing fixtures in the script reference", () => {
  beforeAll(() => installFirstPartyAddOns());

  it.each(["fixture catalog", "fixture catalogue", "water closet", "private water closet", "WC-FT-PRIV", "Kohler K-3999"])(
    "finds the starter library for %s",
    query => {
      expect(searchReference(query, 3).map(hit => hit.name)).toContain("parts.starterTypes");
    },
  );

  it.each(["plumbing fixture", "plumbing fixtures"])(
    "includes the starter library alongside layout suggestions for %s",
    query => {
      const hits = searchReference(query).map(hit => hit.name);
      expect(hits).toContain("parts.starterTypes");
      expect(hits).toContain("Suggest a washroom fixture layout as a script");
    },
  );

  it.each(["place a toilet", "place a water closet", "equipment.place"])(
    "finds placement for %s",
    query => {
      expect(searchReference(query, 3).map(hit => hit.name)).toContain("equipment.place");
    },
  );
});
