/**
 * @jest-environment node
 *
 * The live plan dashes an upper cabinet by the view's own cut height, as the printed plan does.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { livePlanSymbols } from "../src/live-plan-graphics";

installFirstPartyAddOns();

function cabinets(cutHeightMm?: number) {
  const m = twoLevels("live-footprints");
  const piece = (elementId: string, more: object) => m.ok({ type: "create_element", elementId, levelId: "L1", kind: "component", category: "casework", placement: { kind: "point", position: { x: 2000, y: 2000 }, rotationDeg: 0 }, size: { widthMm: 1200, depthMm: 600, heightMm: 800 }, ...more });
  piece("base", {});
  piece("upper", { baseOffsetMm: 1400 });
  const props = { level: "L1", componentFootprints: { casework: true }, ...(cutHeightMm ? { cutHeightMm } : {}) };
  const { segments } = livePlanSymbols(m.head as ModelState, { levelId: "L1", scale: 50, detail: "medium", levels: null, hasBody: () => true, view: { props } });
  return (id: string) => segments.filter((s) => s.owner === id).map((s) => s.dashed);
}

describe("furniture and casework in the live plan", () => {
  it("dashes the cabinet above the usual cut and draws the one below it solid", () => {
    const dashed = cabinets();
    expect(dashed("base")).toEqual([false, false, false, false]);
    expect(dashed("upper")).toEqual([true, true, true, true]);
  });
  it("draws the upper cabinet solid when the view cuts above its base", () => {
    expect(cabinets(1500)("upper")).toEqual([false, false, false, false]);
  });
});
