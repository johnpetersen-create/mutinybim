// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, buildSheetSceneFor, findImpactedSheets, sceneToSvg, sheetProof, trimStockTakeoff } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { trimStockSheetSpec, TRIM_STOCK_SHEET_ID } from "../src";

beforeAll(() => installFirstPartyAddOns());

/** 5800 × 3800 inside by default. */
function office(width = 6000, depth = 4000) {
  const m = twoLevels("trim-stock-sheet");
  const p = [[0, 0], [width, 0], [width, depth], [0, depth]] as const;
  p.forEach(([x, y], i) => {
    const [ex, ey] = p[(i + 1) % 4]!;
    m.ok({ type: "create_element", elementId: `w${i}`, kind: "wall", levelId: "L1", placement: { kind: "line", start: { x, y }, end: { x: ex, y: ey } }, size: { heightMm: 3000, thicknessMm: 200 } });
  });
  m.ok({ type: "place_space_in_walls", spaceId: "s", levelId: "L1", seed: { x: width / 2, y: depth / 2 }, number: "101", name: "Office" });
  return m;
}
const model = office().head;
const GOOD = { baseboardHeightMm: 100, stockMm: "4800, 6000", kerfMm: 3 };
const spec = (options: Record<string, unknown>, subjectId: string | null = "s") => trimStockSheetSpec(model, { ...(subjectId ? { subjectId: asElementId(subjectId) } : {}), options });
const refused = (...args: Parameters<typeof spec>) => { const s = spec(...args); return "refused" in s ? s.refused : ""; };

describe("the trim block", () => {
  it("prints what to buy and what to cut", () => {
    const s = spec(GOOD);
    if ("refused" in s) throw new Error(s.refused);
    expect(s.title).toBe("Trim to buy and cut: 101");
    expect(s.sections?.map((x) => x.title)).toEqual(["Buy", "Cut the baseboard"]);
    // Two 5800s and two 3800s, one to a length.
    expect(s.sections?.[1]?.rows).toHaveLength(4);
    expect(s.sections?.[0]?.rows[0]?.at(-1)).toBe("yes");
    expect([...(s.reads ?? [])].sort()).toEqual(expect.arrayContaining(["s", "w0", "w1", "w2", "w3"]));
  });

  it("limits the least-length claim to the listed cuts when a wall needs a joint", () => {
    // With kerf, two 1200s will not fit one 2400. Joining at the midpoint saves 1200.
    const room = office(5000, 2600).head;
    const options = { ...GOOD, stockMm: "2400, 3600", shortestJoinedMm: 1200 };
    const line = trimStockTakeoff(room.elements, { ...options, stockMm: [2400, 3600] }).lines[0];
    expect(line?.plan.least).toBe(true);
    expect(line?.plan.boughtMm).toBe(6 * 2400);
    expect(line?.buy).toEqual([{ stockMm: 2400, count: 6 }]);
    expect(line?.joints).toBe(2);
    const table = trimStockSheetSpec(room, { subjectId: asElementId("s"), options });
    if ("refused" in table) throw new Error(table.refused);
    expect(table.sections?.[0]?.headers.at(-1)).toBe("Least for these cuts?");
    expect(table.citations?.find((c) => c.section === "Least for these cuts?")?.note).toContain("joint positions");
  });

  it("follows a door and wall that leave no trim until the door narrows", () => {
    const m = office();
    m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "w0", s: 3000, side: 1, size: { widthMm: 5800, heightMm: 2100 } });
    const table = () => {
      const s = trimStockSheetSpec(m.head, { subjectId: asElementId("s"), options: GOOD });
      if ("refused" in s) throw new Error(s.refused);
      return s;
    };
    m.ok({ type: "create_sheet", sheetId: "sh", number: "A1", name: "Trim" });
    m.ok({
      type: "add_field_block", itemId: "trim", sheetId: "sh", at: { x: 20, y: 20 }, textSize: 1.8,
      block: { template: "Trim to buy and cut", subjectId: "s", title: "Trim", calc: { template: TRIM_STOCK_SHEET_ID, options: GOOD } },
    });
    const before = m.head;
    const draw = (model: typeof before) => sceneToSvg(buildSheetSceneFor(model, "sh", { projectName: "Trim" }));
    const old = draw(before);
    const full = table();
    expect(full.sections?.[1]?.rows).toHaveLength(3);
    expect(full.reads).toEqual(expect.arrayContaining(["w0", "door"]));
    m.ok({ type: "set_opening_size", elementIds: ["door"], widthMm: 900 });
    // Both pieces beside the door fit on one stick.
    const cuts = table().sections?.[1]?.rows;
    expect(cuts).toHaveLength(4);
    expect(cuts?.flatMap((row) => row[2]?.match(/101 B\d+/g) ?? []).sort()).toEqual(["101 B1", "101 B2", "101 B3", "101 B4", "101 B5"]);
    expect(findImpactedSheets(before, m.head, undefined, { sheetId: "sh" }).map((s) => s.sheetId)).toEqual(["sh"]);
    expect(draw(m.head)).not.toEqual(old);
    expect(sheetProof(m.head, "sh").findings).toEqual([]);
    expect(draw(m.head)).toEqual(draw({ ...m.head, elements: { ...m.head.elements } }));
  });

  it("prints what it left out", () => {
    const s = spec({ ...GOOD, stockMm: 4800, spaceIds: "gone" });
    if ("refused" in s) throw new Error(s.refused);
    const why = s.sections?.at(-1)?.rows.map((r) => r[1]);
    expect(why?.[0]).toMatch(/gone is not in the model/);
    expect(why?.filter((w) => /longer than every length on offer/.test(w ?? ""))).toHaveLength(2);
    expect(s.inputs.find((i) => i.key === "left")).toMatchObject({ bind: { value: 3 } });
  });

  it("refuses in words", () => {
    expect(refused({ ...GOOD, waste: 1 })).toMatch(/waste is not an option/);
    expect(refused({ ...GOOD, kerfMm: "3" })).toMatch(/kerfMm must be a number/);
    expect(refused({ baseboardHeightMm: 100, stockMm: "4800" })).toMatch(/Give kerfMm/);
    expect(refused({ baseboardHeightMm: 100, kerfMm: 3, stockMm: "4800, long" })).toMatch(/Give stockMm/);
    expect(refused({ ...GOOD, spaceIds: 5 })).toMatch(/room ids with commas/);
    expect(refused(GOOD, null)).toMatch(/Place this block on a room/);
    expect(refused({ ...GOOD, crownHeightMm: 90 })).toMatch(/needs crownTopMm/);
    expect(refused({ stockMm: "4800", kerfMm: 3 })).toMatch(/baseboard height, a crown, or both/);
  });
});
