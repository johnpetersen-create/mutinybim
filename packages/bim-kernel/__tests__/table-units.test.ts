// SPDX-License-Identifier: Apache-2.0
import { tableUnits } from "../src/blocks/table-units";

test("computed columns follow the model and keep the heading paired with the cell", () => {
  const metric = tableUnits({ elements: {}, settings: { unitSystem: "metric" } });
  const area = metric("ft2", "area", 0);
  expect([area.symbol, area.text(100), area.text(null)]).toEqual(["m²", "9.3", "—"]);
  const length = metric("ft", "length", 2);
  expect([length.symbol, length.text(1)]).toEqual(["m", "0.305"]);
  expect(metric("ft", "length", 2, 2).text(1)).toBe("0.30");
  const original = tableUnits({ elements: {} })("ft", "length", 3, 2);
  expect([original.same, original.text(1200)]).toEqual([true, "1,200.000"]);
});
