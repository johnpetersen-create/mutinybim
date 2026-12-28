// SPDX-License-Identifier: Apache-2.0
import { chartSeriesLabels } from "../src/charts/contract";

test("duplicate series stay distinct in either order and leave authored suffixes alone", () => {
  const names = new Map([["b", "Office"], ["a", "Office"], ["c", "Office (1)"], ["d", "July"], ["e", "July"]]);
  const result = chartSeriesLabels(names);
  expect([...result.values()]).toEqual(["Office (3)", "Office (2)", "Office (1)", "July (1)", "July (2)"]);
  expect(chartSeriesLabels(new Map([...names].reverse()))).toEqual(result);
  expect(names.get("b")).toBe("Office");
});
