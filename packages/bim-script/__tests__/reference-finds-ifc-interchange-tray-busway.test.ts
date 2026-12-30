/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { searchReference } from "../src";

beforeAll(() => installFirstPartyAddOns());

it.each(["export a cable tray to IFC4", "export busway to IFC4"])("%s finds the worked example and the helper that runs it", (query) => {
  const hits = searchReference(query);
  expect(hits).toContainEqual(expect.objectContaining({ kind: "example", name: "ifc-interchange-tray-busway" }));
  expect(hits).toContainEqual(expect.objectContaining({
    kind: "function", name: "documents.exportModel", summary: expect.stringContaining("ifc-interchange-tray-busway"),
  }));
});
