/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { searchReference } from "../src";

beforeAll(() => installFirstPartyAddOns());

it.each(["wall opening ratings", "opening-rating-check"])("%s finds the worked example and the helper that runs it", (query) => {
  const hits = searchReference(query);
  expect(hits).toContainEqual(expect.objectContaining({ kind: "example", name: "opening-rating-check" }));
  expect(hits).toContainEqual(expect.objectContaining({
    kind: "function", name: "checks.clashes", summary: expect.stringContaining("opening-rating-check"),
  }));
});

it("keeps the existing fire door rating lookup", () => {
  expect(searchReference("fire door rating", 3).map((hit) => hit.name)).toContain("building.ratedOpenings");
});
