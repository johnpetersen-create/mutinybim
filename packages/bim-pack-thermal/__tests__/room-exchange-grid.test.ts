// SPDX-License-Identifier: Apache-2.0
import { roomExchangeGrid } from "../src/airflow/room-exchange-grid";

it("checks the same room at both refinements before starting either solver", () => {
  const dims = [0.001, 3, 100];
  expect(roomExchangeGrid(dims, [4, 3, 3], 0)).toEqual({ counts: [4, 3, 3], cells: 36 });
  expect(roomExchangeGrid(dims, [4, 3, 3], 4)).toEqual({ counts: [12, 11, 11], cells: 1452 });
  expect(roomExchangeGrid(dims, [4, 3, 3], 6)).toEqual({ counts: [16, 15, 15], cells: 3600 });
  expect(roomExchangeGrid(dims, [13, 28, 38], 6)).toMatchObject({ cells: 50000 });
  expect(roomExchangeGrid(dims, [13, 28, 39], 6)).toHaveProperty("refused");
});

it("refuses unsupported rooms, malformed counts and unrecognized refinements", () => {
  const valid = [3, 3, 3];
  for (const bad of [[3, 3], [3, 3, NaN], [3, 3, 0.00099], [3, 3, 100.001]]) {
    expect(roomExchangeGrid(bad, valid, 4)).toHaveProperty("refused");
  }
  for (const bad of [[3, 3], [3, 3, NaN], [3, 3, 1], [3, 3, 2.5]]) {
    expect(roomExchangeGrid(valid, bad, 4)).toHaveProperty("refused");
  }
  expect(roomExchangeGrid(valid, valid, 5)).toHaveProperty("refused");
});
