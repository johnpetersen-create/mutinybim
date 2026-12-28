// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Panes of a storefront, worked by hand: 7200 long, 3300 high, 50 mm bars at 1800, 3600 and 5400, one transom at 2400.
 */
import { asElementId, findImpactedSheets, framedBlocksOf, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { curtainWallPanels, curtainWallPanelSheetSpec, CURTAIN_WALL_PANELS_SHEET_ID, mullionValues, type CurtainWallPanels } from "../src";
import { mullionFraming } from "../src/mullions";

beforeAll(() => installFirstPartyAddOns());

const FRAMING = Object.fromEntries(Object.entries(mullionValues({ positionsMm: [1800, 3600, 5400], widthMm: 50, transomsMm: [2400] })).flatMap(([k, v]) => (v === null ? [] : [[k, v] as const])));
const DOOR: Command = { type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 3600, side: 1, size: { widthMm: 1000, heightMm: 2100 } };

function front(...more: Command[]): ModelState {
  const m = twoLevels("curtain-wall-panels");
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 7200, y: 0 } }, size: { heightMm: 3300, thicknessMm: 127 }, values: { "architecture.wall_function": "CURTAIN", ...FRAMING } });
  for (const c of more) m.ok(c);
  return m.head;
}
function framed(positionsMm: number[], transomsMm: number[], widthMm = 50): ModelState {
  return front({ type: "set_element_values", elementIds: ["w"], values: mullionValues({ positionsMm, transomsMm, widthMm }) } as unknown as Command);
}
function panes(model: ModelState, options?: { glassBiteMm: number }): CurtainWallPanels {
  const t = curtainWallPanels(model.elements, model.elements.w as BimElement, options);
  if ("problem" in t) throw new Error(t.problem);
  return t;
}
const size = (s: CurtainWallPanels["sizes"][number]) => [s.mark, s.count, s.widthMm, s.heightMm];

describe("curtainWallPanels", () => {
  it("lists the clear panes by size, bay and height", () => {
    const t = panes(front());
    // End bays: 1775 − 50. Middle bays: 1800 − 50. Below the transom: 2375 − 50. Above it: 3250 − 2425.
    expect(t.sizes.map(size)).toEqual([["G1", 2, 1725, 2325], ["G2", 2, 1725, 825], ["G3", 2, 1750, 2325], ["G4", 2, 1750, 825]]);
    expect(t.panels.map((p) => `${p.at} ${p.mark}`)).toEqual(["1.1 G1", "1.2 G2", "2.1 G3", "2.2 G4", "3.1 G3", "3.2 G4", "4.1 G1", "4.2 G2"]);
    // 6.95 m of glass in four bays × 3.15 m in two rows.
    expect(t.clearAreaM2).toBeCloseTo(21.8925, 9);
  });

  it("keeps the full spread of each mark below 1 mm in both directions", () => {
    // Clear widths 2333.33, 2332.43, 2334.24 and heights 1033.33, 1032.43, 1034.24.
    // Each is within 1 mm of the first, but the second and third differ by 1.81 mm.
    const model = framed([2408.33, 4790.76], [1108.33, 2190.76]);
    const t = panes(model);
    expect(t.panels.map((p) => p.mark)).toEqual(["G1", "G1", "G2", "G1", "G1", "G2", "G3", "G3", "G4"]);
    expect(t.sizes.map((s) => s.count)).toEqual([4, 2, 2, 1]);
    expect(panes(model, { glassBiteMm: 12 }).sizes).toHaveLength(9);
  });

  it.each([
    [3600.45, 3590.45, 3589.55],
    [3599.55, 3589.55, 3590.45],
  ])("keeps the two touching cuts distinct with a mullion at %s mm", (at, left, right) => {
    const model = framed([at], [], 20);
    expect(panes(model).sizes.map((s) => s.count)).toEqual([2]);
    const t = panes(model, { glassBiteMm: 10 });
    expect(t.panels.map((p) => p.mark)).toEqual(["G1", "G2"]);
    expect(t.sizes.map((s) => s.count)).toEqual([1, 1]);
    expect(t.sizes[0]?.glassWidthMm).toBeCloseTo(left, 6);
    expect(t.sizes[1]?.glassWidthMm).toBeCloseTo(right, 6);
  });

  it("checks the gap between panes in both directions and allows edges to meet", () => {
    const across = framed([3600], [], 20);
    const touching = panes(across, { glassBiteMm: 10 });
    expect(touching.panels).toHaveLength(2);
    expect(touching.sizes).toMatchObject([{ count: 2, glassWidthMm: 3590 }]);
    expect(curtainWallPanels(across.elements, across.elements.w!, { glassBiteMm: 12 })).toEqual({ problem: "overlapping_glass" });
    expect(panes(across).sizes[0]).not.toHaveProperty("glassWidthMm");

    // Two touching 50 mm uprights leave 100 mm between panes. Only the 50 mm transom is too narrow here.
    expect(panes(framed([3600, 3650], []), { glassBiteMm: 30 }).panels).toHaveLength(2);
    const up = framed([3600, 3650], [2400]);
    expect(curtainWallPanels(up.elements, up.elements.w!, { glassBiteMm: 30 })).toEqual({ problem: "overlapping_glass" });
  });

  it("measures the bars: five full-height uprights, and three rails in each bay", () => {
    expect(panes(front())).toMatchObject({ uprights: { count: 5, lengthMm: 16500 }, rails: { count: 12, lengthMm: 20850 } });
  });

  it("adds the bite on all four edges only when one is given", () => {
    expect(panes(front()).sizes[0]).not.toHaveProperty("glassWidthMm");
    expect(panes(front(), { glassBiteMm: 12 }).sizes[0]).toMatchObject({ widthMm: 1725, heightMm: 2325, glassWidthMm: 1749, glassHeightMm: 2349 });
    expect(() => panes(front(), { glassBiteMm: -1 })).toThrow(/bite/);
  });

  it("leaves a door out, puts a pane over it, and re-sizes the panes beside it", () => {
    const t = panes(front(DOOR));
    expect(t.openingIds).toEqual(["d"]);
    // Jambs at 3050–3100 and 4100–4150. Beside the door: 3050 − 1825. Over it: 2150 to 2375, then 2425 to 3250.
    expect(t.panels.filter((p) => p.alongMm > 1800 && p.alongMm < 4100).map((p) => [p.widthMm, p.heightMm])).toEqual([[1225, 2325], [1225, 825], [1000, 225], [1000, 825]]);
  });

  it("matches the glass the 3D view draws", () => {
    const model = front(DOOR);
    const wall = model.elements.w as BimElement;
    const drawn = framedBlocksOf(model.elements, wall, 3300, null, mullionFraming(wall, model.elements));
    const areaM2 = (drawn?.glass ?? []).reduce((sum, b) => sum + ((Math.max(...b.outline.map((p) => p.x)) - Math.min(...b.outline.map((p) => p.x))) * (b.z1 - b.z0)) / 1e6, 0);
    expect(panes(model).clearAreaM2).toBeCloseTo(areaM2, 9);
    expect(panes(model).panels).toHaveLength(drawn?.glass.length ?? 0);
  });

  it("refuses what it can't list as rectangles", () => {
    const model = front(DOOR);
    const problem = (values: Record<string, unknown>, id = "w") => curtainWallPanels({ ...model.elements, [id]: { ...model.elements[id], ...values } as BimElement }, { ...(model.elements.w as BimElement), ...(id === "w" ? values : {}) } as BimElement);
    expect(problem({ values: {} })).toEqual({ problem: "not_a_curtain_wall" });
    expect(problem({ bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 7200, baseMm: 0, topMm: 3600 }] })).toEqual({ problem: "sloped_or_stepped" });
    expect(problem({ width: Number.NaN }, "d")).toEqual({ problem: "opening_not_known" });
  });
});

describe("the live block", () => {
  const spec = (model: ModelState, options: Record<string, unknown> = {}, subjectId = "w") => curtainWallPanelSheetSpec(model, { subjectId: asElementId(subjectId), options });

  it.each(["metric", "imperial"] as const)("prints the two touching cuts at stock precision in %s", (unitSystem) => {
    const model = framed([3600.45], [], 20);
    const s = spec({ ...model, settings: { ...model.settings, unitSystem } }, { glassBiteMm: 10 });
    if ("refused" in s) throw new Error(s.refused);
    const rows = s.sections?.[0]?.rows;
    expect(rows?.map((row) => row.at(-1))).toEqual(["1.1", "2.1"]);
    expect(rows?.map((row) => row[4])).toEqual(unitSystem === "metric" ? ["3 590.45 mm", "3 589.55 mm"] : ['141.3563"', '141.3209"']);
    expect(s.citations[1]?.note).toContain(unitSystem === "metric" ? "10 mm" : '0.3937"');
  });

  it("prints the sizes, where they go and the bars", () => {
    const s = spec(front(), { glassBiteMm: 12 });
    if ("refused" in s) throw new Error(s.refused);
    expect(s.title).toBe("w: 8 panes in 4 sizes");
    expect(s.sections?.[0]?.rows[0]?.[0]).toBe("G1");
    expect(s.sections?.[0]?.rows[0]?.at(-1)).toBe("1.1, 4.1");
    expect(s.sections?.[0]?.rows[0]).toHaveLength(8);
    expect(s.sections?.[1]?.rows.map((r) => r.slice(0, 2))).toEqual([["Glass, clear area", "8"], ["Uprights", "5"], ["Rails, by bay", "12"]]);
  });

  it("redraws its sheet when a door goes in, a mullion moves or the wall grows", () => {
    const sheet: Command[] = [
      { type: "create_sheet", sheetId: "s", number: "A-1", name: "PANES", discipline: "architecture" },
      { type: "add_field_block", itemId: "b", sheetId: "s", at: { x: 20, y: 20 }, block: { template: "Panes", subjectId: "w", calc: { template: CURTAIN_WALL_PANELS_SHEET_ID } } },
    ];
    const before = front(...sheet);
    const after = [
      front(...sheet, DOOR),
      front(...sheet, { type: "set_element_values", elementIds: ["w"], values: { "architecture.mullion_width": 60 } } as unknown as Command),
    ];
    for (const model of after) expect(findImpactedSheets(before, model).map((s) => s.sheetId)).toContain("s");
    expect(findImpactedSheets(after[0]!, before).map((s) => s.sheetId)).toContain("s");
  });

  it("refuses in words", () => {
    const refused = (...args: Parameters<typeof spec>) => { const s = spec(...args); return "refused" in s ? s.refused : ""; };
    expect(refused(front(), { bite: 1 })).toMatch(/glassBiteMm only; bite/);
    expect(refused(front(), { glassBiteMm: "1" })).toMatch(/0 to 100/);
    expect(refused(front(), { glassBiteMm: 26 })).toMatch(/overlap/);
    expect(refused(front(), {}, "gone")).toMatch(/not in the model/);
    expect(refused(front(DOOR), {}, "d")).toMatch(/is not a storefront/);
  });
});
