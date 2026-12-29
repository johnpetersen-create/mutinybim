/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { builtinPartType } from "@permitzip/bim-kernel";
import { DISCONNECT_STOCK } from "../src/library/disconnect-stock";

it.each(DISCONNECT_STOCK)("draws $id as a paper-size switch with a handle and distinguishes fuse protection", ({ id, fused }) => {
  const symbol = builtinPartType(id)!.definition.symbol;
  expect(symbol.map(s => s.kind)).toEqual(fused ? ["rect", "line", "line", "line"] : ["rect", "line", "line"]);
  expect(symbol.every(s => s.units === "paper")).toBe(true);
  expect(symbol[0]).toMatchObject({ center: [0, 1.5], size: [1.8, 1.8], fill: "mask" });
  expect(symbol[1]).toMatchObject({ from: [0.9, 1.5], to: [1.44, 1.5] });
  expect(symbol[2]).toMatchObject({ from: [1.44, 1.5], to: [1.44, 3.3] });
  if (fused) expect(symbol[3]).toMatchObject({ from: [-0.9, 0.6], to: [0.9, 2.4] });
});
