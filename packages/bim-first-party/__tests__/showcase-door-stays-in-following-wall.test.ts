/**
 * @jest-environment node
 *
 * Showcase A-101: the print room's west wall is moved 300 mm after door D106 is set out in its south wall. The south
 * wall's start follows the corner, and the door stays where it was, 4'-6" from the new corner. Before the fix it slid
 * 300 mm west with the corner.
 */
import { installFirstPartyAddOns } from "../src";
import { createShowcaseDemoModel } from "../src/seed";

it("keeps D106 where it was set out when the print room's corner moves", () => {
  installFirstPartyAddOns();
  const m = createShowcaseDemoModel();
  const south = m.elements["w-l1-print-s"];
  const west = m.elements["w-l1-print-w"];
  if (south?.kind !== "wall" || west?.kind !== "wall") throw new Error("no print room walls");
  expect(south.start).toEqual(west.start);
  expect(south.start.x).toBeCloseTo(47 * 304.8, 0);
  expect(m.elements["d-106"]).toMatchObject({ kind: "opening", offset: Math.round(4.5 * 304.8) });
});
