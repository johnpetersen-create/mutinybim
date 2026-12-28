// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { elementsOfKind } from "@permitzip/bim-kernel";
import example from "../examples/central-european-letters";
import { modelMadeBy } from "./support/record-part";

it("draws the outline once and one partition between two rooms", async () => {
  const model = await modelMadeBy(example);
  const metres = elementsOfKind(model.elements, "wall").map((w) => Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y) / 1000);
  expect(metres.sort((a, b) => a - b)).toEqual([3, 3, 3, 3, 12, 12]);
  expect(elementsOfKind(model.elements, "room").map((r) => r.name)).toEqual(["KUCHYNĚ", "ŁAZIENKA", "ELŐSZOBA"]);
});
