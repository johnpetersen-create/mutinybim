/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { searchReference } from "../src";

it.each(["G-920", "duct branches"])("finds the imported fitting example for %s", (query) => {
  expect(searchReference(query, 3).map((hit) => hit.name)).toContain("ifc-fittings");
});

it("distinguishes reading an IFC end cap from adding one", () => {
  expect(searchReference("end cap", 3).map((hit) => hit.name)).toContain("routes.capEnd");
  expect(searchReference("IFC end cap", 3).map((hit) => hit.name)).toContain("ifc.fittings");
});
