/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { searchReference } from "../src/reference";

beforeAll(() => installFirstPartyAddOns());

it("finds both defining a power connector and reading its load", () => {
  const top = (query: string) => searchReference(query, 3).map((hit) => hit.name);
  expect(top("power connector")).toContain("PartBuilder.connector");
  expect(top("power connector VA")).toContain("electrical.deviceLoadVa");
  expect(top("power connector load")).toContain("electrical.deviceLoadVa");
  expect(top("device circuit load")).toContain("electrical.deviceLoadVa");
});
