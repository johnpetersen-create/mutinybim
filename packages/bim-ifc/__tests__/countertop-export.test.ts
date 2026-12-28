// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A countertop leaves as furniture with its cutout, never as a slab.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { danglingReferences, entityCounts, exportIfc, readStep } from "../src";

installFirstPartyAddOns();
const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const exported = (withTop: boolean) => {
  const m = twoLevels("ifc-countertop");
  if (withTop) withUpgradePolicy(() => true, () => m.ok({
    type: "create_element", kind: "architecture.countertop", elementId: "top", levelId: "L1", size: { thicknessMm: 30 },
    placement: { kind: "area", outline: box(0, 0, 1800, 640), holes: [box(650, 100, 500, 400)] }, values: { "architecture.base_offset_mm": 860, mark: "CT-1" },
  }));
  const { text } = exportIfc({ model: m.head, project: { id: "4a7c9e21-8b3d-4f6a-9c12-7e5f8a2b4c6e", name: "Counter" }, timeStamp: "2026-12-28T00:00:00Z" });
  return { text, file: readStep(text) };
};

it("writes a countertop as furniture with a body", () => {
  const { text, file } = exported(true);
  expect(danglingReferences(file)).toEqual([]);
  const before = entityCounts(exported(false).file), after = entityCounts(file);
  expect(after.IFCFURNITURE).toBe((before.IFCFURNITURE ?? 0) + 1);
  expect(after.IFCSLAB).toBe(before.IFCSLAB);
  const line = /=IFCFURNITURE\(([^;]*)\);/.exec(text)?.[1] ?? "";
  expect(line).toContain("'COUNTERTOP'");
  expect(line).toContain(".USERDEFINED.");
  expect(line).toMatch(/#\d+,#\d+/);
});
