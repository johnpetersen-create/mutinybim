// SPDX-License-Identifier: Apache-2.0
import { searchReference } from "../src";

it.each(["view-annotations", "annotation IDs", "sheet annotations", "list view annotations"])("finds view-annotations for %s", (query) => {
  expect(searchReference(query, 3).map((hit) => hit.name)).toContain("view-annotations");
});
