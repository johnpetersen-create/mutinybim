// SPDX-License-Identifier: Apache-2.0
import { decimalBalance } from "../src";

it("balances opposite signs and decimal exponents independently of order", () => {
  expect(decimalBalance([0.3, -0.1, -0.2])).toEqual({ total: 0, negative: false, withinTolerance: true });
  expect(decimalBalance([-0])).toEqual({ total: 0, negative: false, withinTolerance: true });
  for (const amounts of [[1e24, -1e-7, -1e24], [1e24, -1e24, -1e-7]]) {
    expect(decimalBalance(amounts, 1e-7)).toEqual({ total: -1e-7, negative: true, withinTolerance: true });
  }
});

it("compares at full precision before rounding the returned total", () => {
  expect(decimalBalance([1, 1e-18], 1)).toEqual({ total: 1, negative: false, withinTolerance: false });
  expect(decimalBalance([-1, -1e-18], 1)).toEqual({ total: -1, negative: true, withinTolerance: false });
});

it("rejects malformed amounts, tolerance and overflow", () => {
  for (const invalid of [NaN, Infinity, -Infinity]) {
    expect(() => decimalBalance([invalid])).toThrow(RangeError);
    expect(() => decimalBalance([0], invalid)).toThrow(RangeError);
  }
  expect(() => decimalBalance([0], -1)).toThrow(RangeError);
  expect(() => decimalBalance([Number.MAX_VALUE, Number.MAX_VALUE])).toThrow(/range/);
});
