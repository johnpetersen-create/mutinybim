/**
 * @jest-environment node
 *
 * A wall bound to one named roof brings that roof into the slice (#434): a
 * script that reads walls but not roofs no longer gets "The wall top refers
 * to a missing roof" from `checks.clashes` for a roof the model has.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { resolveBoundBody, type ModelState } from "@permitzip/bim-kernel";
import { element, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { evaluateClashes, sliceAsModel, sliceModel } from "../src";

installFirstPartyAddOns();

const OUTLINE = [{ x: -500, y: -500 }, { x: 6500, y: -500 }, { x: 6500, y: 1000 }, { x: -500, y: 1000 }];
const LINE = { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } as const;

function boundWall(outline = OUTLINE) {
  const m = twoLevels();
  m.ok({ type: "update_level", levelId: "L1", elevationMm: 3000 });
  m.ok({ type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "L2", placement: { kind: "area", outline } });
  m.ok({ type: "create_element", kind: "architecture.roof", elementId: "other-roof", levelId: "L2", placement: { kind: "area", outline: OUTLINE } });
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: LINE, topSurface: { to: "roof", elementId: "roof" } });
  return m;
}
const junctions = (model: ModelState) => evaluateClashes(model, { types: ["junctions"] });
const boundBody = (model: ModelState) => resolveBoundBody(model, element(model, "wall"));

describe("slice-bound-surface: a wall's named roof comes with the wall", () => {
  it("a slice of walls, read by kind or by id, holds the named roof and each element's level", () => {
    for (const reads of [{ kinds: ["wall"] }, { ids: ["wall"] }]) {
      expect(Object.keys(sliceModel(boundWall().head, reads).elements).sort()).toEqual(["L1", "L2", "roof", "wall"]);
    }
  });

  it("the coordination check on that slice reports no missing roof", () => {
    const m = boundWall();
    expect(junctions(m.head)).toEqual([]);
    expect(junctions(sliceAsModel(sliceModel(m.head, { kinds: ["wall"] })))).toEqual([]);
  });

  it("preserves the full finding's raised plan marker when the roof stops short", () => {
    const m = boundWall(OUTLINE.map(p => ({ ...p, x: Math.max(2500, p.x) })));
    const sliced = sliceAsModel(sliceModel(m.head, { ids: ["wall"] }));
    const findings = junctions(m.head);
    expect(findings.map(f => f.rule)).toEqual(["wall-junction-coverage"]);
    expect(findings[0]!.at.z_ft).toBeCloseTo(3000 / 304.8, 4);
    expect(junctions(sliced)).toEqual(findings);
    expect(boundBody(m.head)?.ok).toBe(true);
    expect(boundBody(sliced)).toEqual(boundBody(m.head));
  });

  it("reports a deleted roof at the wall's raised level on the slice", () => {
    const m = boundWall();
    m.ok({ type: "delete_elements", ids: ["roof"], policy: "disconnect" });
    const slice = sliceModel(m.head, { kinds: ["wall"] });
    expect(Object.keys(slice.elements).sort()).toEqual(["L1", "wall"]);
    const findings = junctions(m.head);
    expect(findings.map(f => f.rule)).toEqual(["wall-junction-target"]);
    expect(findings[0]!.at.z_ft).toBeCloseTo(3000 / 304.8, 4);
    expect(junctions(sliceAsModel(slice))).toEqual(findings);
  });

  it("resolves a wall standing on a named slab and tied to a separate top level", () => {
    const m = twoLevels();
    m.ok({ type: "create_element", kind: "slab", elementId: "slab", levelId: "L1", placement: { kind: "area", outline: OUTLINE }, size: { thicknessMm: 200 } });
    m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: LINE, baseSurface: { to: "floor", elementId: "slab" }, topLevelId: "L2" });
    const sliced = sliceAsModel(sliceModel(m.head, { ids: ["wall"] }));
    expect(boundBody(m.head)).toMatchObject({ ok: true, heightMm: 4000 });
    expect(boundBody(sliced)).toEqual(boundBody(m.head));
  });

  it("brings both named slabs and their levels when a wall runs from one slab to the next", () => {
    const m = twoLevels();
    for (const [id, levelId] of [["lower", "L1"], ["upper", "L2"], ["unrelated", "L2"]]) {
      m.ok({ type: "create_element", kind: "slab", elementId: id, levelId,
        placement: { kind: "area", outline: OUTLINE }, size: { thicknessMm: 200 } });
    }
    m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: LINE,
      topSurface: { to: "structure", elementId: "upper" }, baseSurface: { to: "floor", elementId: "lower" } });
    const sliced = sliceAsModel(sliceModel(m.head, { ids: ["wall"] }));
    expect(Object.keys(sliced.elements).sort()).toEqual(["L1", "L2", "lower", "upper", "wall"]);
    expect(boundBody(sliced)).toEqual(boundBody(m.head));
    expect(boundBody(sliced)).toMatchObject({ ok: true, heightMm: 3800, sourceIds: ["lower", "upper"] });
  });

  it("reports a missing named base through the junctions kit filter on a wall-only slice", () => {
    const m = twoLevels();
    m.ok({ type: "create_element", kind: "slab", elementId: "slab", levelId: "L1", placement: { kind: "area", outline: OUTLINE }, size: { thicknessMm: 200 } });
    m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L2", placement: LINE, baseSurface: { to: "floor", elementId: "slab" } });
    const wallSlice = () => sliceAsModel(sliceModel(m.head, { ids: ["wall"] }));
    expect(junctions(wallSlice())).toEqual([]);
    m.ok({ type: "delete_elements", ids: ["slab"], policy: "disconnect" });
    const findings = evaluateClashes(m.head, { types: ["junctions"], level: "Level 2" });
    expect(findings.map(f => f.rule)).toEqual(["wall-junction-base-target"]);
    expect(junctions(wallSlice())).toEqual(findings);
  });
});

it("reading one wall follows reciprocal named end attachments without including unrelated walls", () => {
  const m = twoLevels();
  const end = { x: 6000, y: 0 };
  m.ok({ type: "create_element", kind: "wall", elementId: "first", levelId: "L1", placement: LINE });
  m.ok({ type: "create_element", kind: "wall", elementId: "next", levelId: "L1",
    placement: { kind: "line", start: end, end: { x: 6000, y: 3000 } } });
  m.ok({ type: "create_element", kind: "wall", elementId: "unrelated", levelId: "L2", placement: LINE });
  m.ok({ type: "set_wall_end_attachment", wallId: "first", end: "end", target: { wallId: "next", part: "start" } });
  m.ok({ type: "set_wall_end_attachment", wallId: "next", end: "start", target: { wallId: "first", part: "end" } });

  const slice = sliceModel(m.head, { ids: ["first"] });
  expect(Object.keys(slice.elements).sort()).toEqual(["L1", "first", "next"]);
  expect(junctions(sliceAsModel(slice))).toEqual([]);
});
