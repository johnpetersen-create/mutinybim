// SPDX-License-Identifier: Apache-2.0
import { fineAreaText } from "../src/display-units";

it("keeps small positive findings visible in the model's area units", () => {
  expect(fineAreaText(3600)).toBe("5.58 in²");
  expect(fineAreaText(3600, "metric")).toBe("3,600 mm²");
  expect(fineAreaText(0.001)).toBe("<0.01 in²");
  expect(fineAreaText(0.001, "metric")).toBe("<0.01 mm²");
  expect(fineAreaText(0)).toBe("0 ft²");
  expect(fineAreaText(304.8 ** 2)).toBe("1 ft²");
  expect(fineAreaText(1_000_000, "metric")).toMatch(/^1(?:\.00)? m²$/);
});
