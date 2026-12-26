// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asStair, checkStairArrival } from "@permitzip/bim-pack-architecture";
import { createArchOverhaulDemoModel } from "../src/arch-overhaul-demo";

it("meets the pavilion upper slab across the full return flight with zero tolerance", () => {
  const { elements } = createArchOverhaulDemoModel();
  const stair = asStair(elements["stair-main"]!);
  if (!stair) throw new Error("Missing pavilion stair");
  expect(checkStairArrival(elements, stair, 0)).toMatchObject({
    status: "valid", slabId: "slab-l2-main", arrivalMm: 3353, slabTopMm: 3353, uncoveredWidthMm: 0,
  });
});
