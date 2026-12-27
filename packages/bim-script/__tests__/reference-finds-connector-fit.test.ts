/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { searchReference } from "../src/reference";

beforeAll(() => installFirstPartyAddOns());

it.each(["connector position", "connector direction", "equipment fit", "plug", "socket", "circuit board", "PCB", "KiCad", "G-457"])(
  "finds the G-457 connector placement example for %s",
  (query) => {
    expect(searchReference(query, 3).map((hit) => hit.name)).toContain("equipment-interface-registration");
  },
);

it("still finds the connector-routing example for its dedicated query", () => {
  expect(searchReference("pipe square to a turned unit", 3).map((hit) => hit.name)).toContain("connector-square-route");
});

it("finds host supply for a busway plug, while plug alone still finds connector fit", () => {
  expect(searchReference("busway plug", 3).map((hit) => hit.name)).toContain("electrical.supplyFromHost");
});
