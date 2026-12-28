// SPDX-License-Identifier: Apache-2.0
import { searchReference } from "../src";

it.each(["fuel gas sizing", "inches of water", "gas pressure pair", "pressure drop"])("finds plumbing.gasPressurePair for %s", (query) => {
  expect(searchReference(query, 3).map((hit) => hit.name)).toContain("plumbing.gasPressurePair");
});
