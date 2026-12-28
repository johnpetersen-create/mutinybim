// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, findImpactedSheets, tileFaceOf, type Command } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { TILE_LAYOUT_SHEET_ID, tileLayoutSheetSpec } from "../src";

beforeAll(() => installFirstPartyAddOns());

const OPTIONS = { lengthMm: 300, widthMm: 300, jointMm: 0, startXMm: 0, startYMm: 0, wastePct: 10, perBox: 11, minCutMm: 150 };
const rect = (w: number, h: number) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
const floor = (elementId: string, w: number, h: number): Command => ({ type: "create_element", kind: "slab", elementId, levelId: "L1", placement: { kind: "area", outline: rect(w, h) }, size: { thicknessMm: 150 } });
/** One 3.1 x 2.5 m floor, with its layout on a sheet. */
function model({ width = 3100, other = 1000 } = {}, ...more: Command[]) {
  const m = twoLevels("tile-layout-sheet");
  m.ok(floor("f", width, 2500));
  m.ok(floor("other", other, 1000));
  m.ok({ type: "create_sheet", sheetId: "s", number: "A-1", name: "TILE", discipline: "architecture" });
  m.ok({ type: "add_field_block", itemId: "b", sheetId: "s", at: { x: 20, y: 20 }, block: { template: "Tile", subjectId: "f", calc: { template: TILE_LAYOUT_SHEET_ID, options: OPTIONS } } });
  for (const c of more) m.ok(c);
  return m.head;
}
const spec = (options: Record<string, unknown>, subjectId: string | null = "f") => tileLayoutSheetSpec(model(), { ...(subjectId ? { subjectId: asElementId(subjectId) } : {}), options });
const refused = (...args: Parameters<typeof spec>) => { const s = spec(...args); return "refused" in s ? s.refused : ""; };

describe("the tile layout block", () => {
  it("prints the hand-counted layout", () => {
    const s = spec(OPTIONS);
    if ("refused" in s) throw new Error(s.refused);
    // 10 x 8 whole, 19 cut at two edges, 99 + 10% = 109 tiles in 10 boxes of 11.
    const rows = Object.fromEntries((s.sections?.[0]?.rows ?? []).map((r) => [r[0], r[1]]));
    expect(rows).toMatchObject({ "Whole tiles": "80", "Cut tiles": "19" });
    expect(s.inputs.map((i) => i.bind)).toEqual([{ from: "typed", value: 109 }, { from: "typed", value: 10 }]);
    expect(s.sections?.[1]?.rows.map((r) => r[3])).toEqual(["10", "8", "1"]);
  });

  it("lists the two strips and two notched ends on a floor crossed by an opening", () => {
    const m = twoLevels("tile-layout-split");
    const hole = rect(400, 100).map((p) => ({ x: p.x + 250, y: p.y + 100 }));
    m.ok({ type: "create_element", kind: "slab", elementId: "f", levelId: "L1",
      placement: { kind: "area", outline: rect(900, 300), holes: [hole] }, size: { thicknessMm: 150 } });
    const s = tileLayoutSheetSpec({ ...m.head, settings: { ...m.head.settings, unitSystem: "metric" } }, {
      subjectId: asElementId("f"), options: { ...OPTIONS, wastePct: 0, perBox: 3, minCutMm: 125 },
    });
    if ("refused" in s) throw new Error(s.refused);
    expect(s.inputs.map((i) => i.bind)).toEqual([{ from: "typed", value: 4 }, { from: "typed", value: 2 }]);
    expect(Object.fromEntries(s.sections?.[0]?.rows ?? [])).toMatchObject({ "Cut tiles": "4", "Smallest cut side": "100 mm", "Cuts under 125 mm": "2" });
    expect(s.sections?.[1]?.rows).toEqual([["300 mm", "300 mm", "Notched or angled", "2"], ["300 mm", "100 mm", "Straight", "2"]]);
  });

  it("redraws its sheet when its own floor changes, and not for another floor", () => {
    const impacted = (after: ReturnType<typeof model>) => findImpactedSheets(model(), after).map((x) => x.sheetId);
    expect(impacted(model({ width: 3400 }))).toContain("s");
    expect(impacted(model({ other: 1200 }))).not.toContain("s");
  });

  it("reads a room's outline, and refuses what it can't measure", () => {
    const m = model({}, { type: "create_space", spaces: [{ spaceId: "r", number: "101", name: "Bath", levelId: "L1", outline: rect(2000, 1500) }] });
    expect(tileFaceOf(m.elements, "r")).toMatchObject({ from: "room", outline: rect(2000, 1500) });
    expect(tileFaceOf(m.elements, "gone")).toEqual({ refused: "gone isn't in the model." });
    expect(tileFaceOf(m.elements, "s")).toEqual({ refused: "s isn't a slab, a room, or a floor finish drawn as an area." });
  });

  it("refuses in words", () => {
    expect(refused({})).toMatch(/Give lengthMm, widthMm, jointMm, startXMm, startYMm, wastePct/);
    expect(refused({ ...OPTIONS, colour: 1 })).toMatch(/colour is not an option/);
    expect(refused({ ...OPTIONS, perBox: "ten" })).toMatch(/perBox must be a number/);
    expect(refused({ ...OPTIONS, jointMm: 400 })).toMatch(/narrower than the tile/);
    expect(refused(OPTIONS, null)).toMatch(/Place this block on a slab/);
  });
});
