// SPDX-License-Identifier: Apache-2.0
import { searchReference } from "../src/reference";

it.each([
  "lift a crate", "empty truck", "loaded truck", "forklift load", "carry a pallet",
  "check a forklift with and without load", "wide load", "G-456", "crate through gate", "checks.move",
])("finds the G-456 carry-a-load worked example for %s", (query) => {
  expect(searchReference(query, 3).map(hit => hit.name)).toContain("carry-a-load");
});
