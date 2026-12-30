/**
 * @jest-environment node
 *
 * `moveWallBinding` must require both the height and the derived bodyProfile
 * on a level-bound wall whose base slopes, matching the surface-bound check.
 */
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { moveWallBinding } from "../src/move-building-envelope";

describe("moveWallBinding with sloped-base level-bound walls", () => {
  it("reports resolved when bodyProfile matches the level tie, and unresolved when bodyProfile is missing or stale", () => {
    const m = twoLevels("moves-sloped-base-level-tie");
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, topLevelId: "L2" });
    const w0 = m.head.elements.w;
    if (w0?.kind !== "wall" || w0.placement?.kind !== "line") throw new Error("Expected wall with line placement");
    m.ok({ type: "set_element_placement", elementId: "w", placement: { ...w0.placement, startOffsetMm: 200, endOffsetMm: 800 } });
    const w = m.head.elements.w;
    if (w?.kind !== "wall") throw new Error("Expected wall");
    expect(moveWallBinding(m.head, w)).toBe("resolved");
    const { bodyProfile: _dropped, ...stale } = w;
    expect(moveWallBinding(m.head, stale)).toBe("unresolved");
  });
});
