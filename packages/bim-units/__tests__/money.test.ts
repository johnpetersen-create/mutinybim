/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { money, moneyFromMajor, multiplyMoney } from "../src/money";

it("rounds decimal ties away from zero, without nudging almost-ties", () => {
  for (const sign of [-1, 1]) {
    expect(moneyFromMajor(sign * 1.005, "USD")).toEqual(money(sign * 101, "USD"));
    expect(multiplyMoney(money(sign * 100, "USD"), 1.005)).toEqual(money(sign * 101, "USD"));
    expect(multiplyMoney(money(100, "USD"), sign * 1.0049999999999997)).toEqual(money(sign * 100, "USD"));
    expect(multiplyMoney(money(5_000_000, "JPY"), sign * 1e-7)).toEqual(money(sign, "JPY"));
  }
  expect(() => multiplyMoney(money(100, "USD"), Number.MAX_VALUE)).toThrow();
});
