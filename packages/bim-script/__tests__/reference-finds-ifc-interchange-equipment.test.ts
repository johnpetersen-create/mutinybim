/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { searchReference } from "../src";

beforeAll(() => installFirstPartyAddOns());

it.each(["IFC handoff", "save an air handler to IFC"])("%s finds the worked example and the helper that runs it", (query) => {
  const hits = searchReference(query);
  expect(hits).toContainEqual(expect.objectContaining({ kind: "example", name: "ifc-interchange-equipment" }));
  expect(hits).toContainEqual(expect.objectContaining({
    kind: "function", name: "documents.exportModel", summary: expect.stringContaining("ifc-interchange-equipment"),
  }));
});

it("keeps the existing IFC export lookup", () => {
  expect(searchReference("IFC export", 3).map((hit) => hit.name)).toContain("IFC export");
});

it.each(["return air IFC4", "pipe equipment IFC4", "water heater IFC4"])("%s finds ifc-interchange-mep-equipment", (query) => {
  const hits = searchReference(query);
  expect(hits).toContainEqual(expect.objectContaining({ kind: "example", name: "ifc-interchange-mep-equipment" }));
});
