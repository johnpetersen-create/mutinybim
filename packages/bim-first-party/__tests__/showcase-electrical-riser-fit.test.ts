// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase sheet E-206: the service from MDP as a live electrical riser no wider than asked.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { evaluateDiagram, sheetViewportOverhangs, sheetViewportOverlaps, unitSystemOf, type DiagramHints } from "@permitzip/bim-kernel";
import { ELECTRICAL_RISER_FIT_SHEET, ELECTRICAL_RISER_FIT_VIEW, ELECTRICAL_RISER_FIT_WIDTH_MM } from "../src/seed/showcase-electrical-riser-fit";

installFirstPartyAddOns();

describe("Showcase E-206: an electrical riser fitted to its sheet", () => {
  const m = createShowcaseDemoModel();
  const view = m.elements[ELECTRICAL_RISER_FIT_VIEW];
  if (view?.kind !== "view") throw new Error("the riser view is missing");
  const draw = (hints: DiagramHints | undefined) => {
    const ev = evaluateDiagram(m.elements, { ...view, props: { ...view.props, diagram: { kind: "electrical_riser", ...(hints ? { hints } : {}) } } }, unitSystemOf(m));
    if (!ev) throw new Error("the riser did not draw");
    return ev;
  };

  it("fits the width asked with every load, where the same riser is wider as drawn", () => {
    const hints = view.props?.diagram?.hints;
    const fitted = draw(hints);
    expect(fitted.extent.max.x - fitted.extent.min.x).toBeLessThanOrEqual(ELECTRICAL_RISER_FIT_WIDTH_MM);
    const { maxWidthMm: _fit, ...rest } = hints ?? {};
    const natural = draw(rest);
    expect(natural.extent.max.x - natural.extent.min.x).toBeGreaterThan(ELECTRICAL_RISER_FIT_WIDTH_MM);
    expect(fitted.equipment).toEqual(natural.equipment);
  });

  it("sits inside the sheet's drawing area", () => {
    expect(sheetViewportOverhangs(m, ELECTRICAL_RISER_FIT_SHEET)).toEqual([]);
    expect(sheetViewportOverlaps(m, ELECTRICAL_RISER_FIT_SHEET)).toEqual([]);
  });
});
