// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import type { LinkedKind, LinkedModelIndex } from "../src";
import { FT, Model, engineFor, config } from "./fixtures";

/** Our footing pad, 100 to 500 mm below the level, through a linked element 300 mm below it. */
function padFindings(ifcClass: string, kind: LinkedKind) {
  const m = new Model();
  withUpgradePolicy(() => true, () => m.ok({
    type: "create_element", elementId: "pad", kind: "component", category: "footing", classId: "struct.footing_pad",
    levelId: "lvl-1", placement: { kind: "point", position: { x: 0, y: 0 } },
    size: { widthMm: 900, depthMm: 1200 }, baseOffsetMm: -100, values: { "struct.footing_thickness_mm": 400 },
  }));
  const linked: LinkedModelIndex = {
    modelId: "arch", label: "Architecture", discipline: "architecture", storeys: [],
    elements: [{ globalId: "deck", name: "Deck", ifcClass, kind, storey: null, box: [-10 * FT, -10 * FT, -400, 10 * FT, 10 * FT, -200] }],
  };
  return engineFor(m.head, [linked]).check({ config: config() }).filter((f) => f.rule === "clash-hard").map((f) => f.linked?.[0]?.globalId);
}

it("keeps checking our structure against the slabs a linked roof is made of, as it did when they read as floors", () => {
  expect(padFindings("IFCSLAB", "slab")).toEqual(["deck"]);
  expect(padFindings("IFCSLAB", "roof")).toEqual(["deck"]);
  expect(padFindings("IFCROOF", "roof")).toEqual([]);
});
