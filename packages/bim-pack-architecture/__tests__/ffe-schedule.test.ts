// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { lengthText, partDefinition, withLeadTime, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { Log, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { openScheduleWithFallback, scheduleChangeFromChangeset } from "@permitzip/bim-kernel/schedules";
import {
  FFE_FINISH_LEGEND_SHEET, FFE_FINISH_LEGEND_SHEET_ID, FFE_ITEM_CODE_KEY, FFE_LEAD_TIME_KEY, FFE_SOURCE_KEY, FFE_SOURCE_REVISION_KEY, FFE_TAG_KEY, FFE_VENDOR_WIDTH_KEY,
  ffeFinishLegend, ffeSchedule, ffeScheduleDefinition, ffeValues,
  type FfeFinishLegend, type FfeSchedule, type FfeScheduleOptions, type FfeValuesInput,
} from "../src";

beforeAll(() => installFirstPartyAddOns());

function values(input: FfeValuesInput) {
  const out = ffeValues(input);
  if ("refused" in out) throw new Error(out.refused);
  return out.values;
}

const CHAIR = values({ tag: "CH-1", vendor: "Example Seating Co.", itemCode: "TC-200", finish: "Graphite mesh", fabric: "Charcoal knit", vendorWidthMm: 660.4, vendorDepthMm: 635, vendorHeightMm: 1016 });
// No item code, on purpose.
const TABLE = values({ tag: "TB-1", vendor: "Example Tables Ltd.", finish: "White oak" });

const piece = (elementId: string, label: string, x: number, y: number, more: { typeId?: string; category?: string; values?: object } = {}) => ({
  type: "create_element", kind: "component", elementId, levelId: "G", category: more.category ?? "furniture", label, placement: { kind: "point", position: { x, y } },
  size: { widthMm: 600, depthMm: 600, heightMm: 950 }, ...(more.typeId ? { typeId: more.typeId } : {}), ...(more.values ? { values: more.values } : {}),
});
const room = (spaceId: string, number: string, name: string, x0: number) =>
  ({ spaceId, number, name, levelId: "G", outline: [{ x: x0, y: 0 }, { x: x0 + 5000, y: 0 }, { x: x0 + 5000, y: 4000 }, { x: x0, y: 4000 }] });

/** Two rooms. Three task chairs (two in 201, one in 202), one table in 202, a chair outside both, a cabinet and a desk with no type. */
function model(...more: object[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    const t = twoLevels("ffe-schedule");
    for (const c of [
      { type: "create_level", levelId: "G", name: "Ground", elevationMm: 20_000 },
      { type: "create_space", spaces: [room("R201", "201", "Open office", 0), room("R202", "202", "Meeting", 5000)] },
      { type: "create_element_type", typeId: "chair", name: "Task chair", forKinds: ["component"], values: CHAIR },
      { type: "create_element_type", typeId: "table", name: "Meeting table", forKinds: ["component"], values: TABLE },
      piece("c1", "Task chair", 1000, 1000, { typeId: "chair" }), piece("c2", "Task chair", 2000, 1000, { typeId: "chair" }),
      piece("c3", "Task chair", 6000, 1000, { typeId: "chair" }), piece("c4", "Task chair", 20_000, 1000, { typeId: "chair" }),
      piece("t1", "Meeting table", 7000, 2000, { typeId: "table" }),
      piece("k1", "Base cabinet", 3000, 3000, { category: "casework" }),
      piece("d1", "Desk", 4000, 2000),
      ...more,
    ]) t.ok(c as Command);
    return t.head;
  });
}
function read(m: ModelState, options: FfeScheduleOptions = {}): FfeSchedule {
  const out = ffeSchedule(m, options);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}

describe("ffeValues", () => {
  it("keys the values by parameter, trimmed, sizes in mm", () => {
    expect(values({ tag: " CH-1 ", vendorWidthMm: 660.44 })).toEqual({ [FFE_TAG_KEY]: "CH-1", [FFE_VENDOR_WIDTH_KEY]: 660.4 });
  });

  it("requires a positive stored size and checks the maximum before rounding", () => {
    expect(ffeValues({ vendorWidthMm: 0.04 })).toEqual({ refused: expect.stringMatching(/above zero/) });
    expect(values({ vendorWidthMm: 0.05 })[FFE_VENDOR_WIDTH_KEY]).toBe(0.1);
    expect(values({ vendorWidthMm: 20_000 })[FFE_VENDOR_WIDTH_KEY]).toBe(20_000);
    expect(ffeValues({ vendorWidthMm: 20_000.01 })).toHaveProperty("refused");
  });

  it("refuses a blank, an unknown field, a control character, a bad size and nothing at all", () => {
    expect(ffeValues({ itemCode: "  " })).toEqual({ refused: expect.stringMatching(/a blank is never stored/) });
    expect(ffeValues({ sku: "X" } as FfeValuesInput)).toEqual({ refused: expect.stringMatching(/sku isn't an FF&E value/) });
    expect(ffeValues({ finish: "Oak\u0007" })).toEqual({ refused: expect.stringMatching(/control character/) });
    expect(ffeValues({ vendorDepthMm: 0 })).toEqual({ refused: expect.stringMatching(/above zero/) });
    const limit = `${lengthText(20_000, "metric")} (${lengthText(20_000, "imperial", { round: "down" })})`;
    expect(ffeValues({ vendorHeightMm: 25_000 })).toEqual({ refused: expect.stringContaining(`at most ${limit}`) });
    expect(ffeValues({ vendor: "x".repeat(121) })).toEqual({ refused: expect.stringMatching(/at most 120 characters/) });
    expect(ffeValues({})).toEqual({ refused: "Give at least one FF&E value." });
  });
});

describe("ffeSchedule", () => {
  it("gives one row per item with its quantity, inferred rooms and every field, and counts the blanks", () => {
    const s = read(model());
    expect(s.quantity).toBe(6);
    expect(s.rows.map((r) => [r.tag, r.name, r.quantity, r.inNoRoom, r.rooms.map((x) => [x.number, x.quantity, x.basis])])).toEqual([
      ["CH-1", "Task chair", 4, 1, [["201", 2, "inferred"], ["202", 1, "inferred"]]],
      ["TB-1", "Meeting table", 1, 0, [["202", 1, "inferred"]]],
      [null, "Desk", 1, 0, [["201", 1, "inferred"]]],
    ]);
    const [chair, table, desk] = s.rows;
    expect(chair).toMatchObject({ typeId: "chair", vendor: "Example Seating Co.", itemCode: "TC-200", finish: "Graphite mesh", fabric: "Charcoal knit", missing: [], ids: ["c1", "c2", "c3", "c4"] });
    expect(table).toMatchObject({ itemCode: null, fabric: null, missing: ["itemCode", "fabric", "vendorSize"] });
    expect(desk).toMatchObject({ typeId: null, missing: ["tag", "vendor", "itemCode", "finish", "fabric", "vendorSize"] });
    expect(s.missing).toEqual({ tag: 1, vendor: 1, itemCode: 2, finish: 1, fabric: 2, vendorSize: 2 });
  });

  it("keeps the vendor's size apart from the modelled box", () => {
    const [chair] = read(model()).rows;
    expect(chair?.vendorSizeMm).toEqual({ width: 660.4, depth: 635, height: 1016 });
    expect(chair?.modelledSizeMm).toEqual({ width: 600, depth: 600, height: 950 });
  });

  it("gives a piece whose own value overrides its type's a row of its own", () => {
    const s = read(model(piece("c5", "Task chair", 3000, 1000, { typeId: "chair", values: { [FFE_ITEM_CODE_KEY]: "TC-200-ARM" } })));
    expect(s.rows.filter((r) => r.tag === "CH-1").map((r) => [r.itemCode, r.ids])).toEqual([["TC-200", ["c1", "c2", "c3", "c4"]], ["TC-200-ARM", ["c5"]]]);
  });

  it("narrows to rooms, and refuses one that isn't a room", () => {
    expect(read(model(), { roomIds: ["R202"] }).rows.map((r) => [r.tag, r.quantity])).toEqual([["CH-1", 1], ["TB-1", 1]]);
    expect(ffeSchedule(model(), { roomIds: ["c1"] })).toEqual({ refused: "c1 isn't a room (space) in this model." });
  });

  it("matches room IDs exactly even when they differ only in case", () => {
    const m = model(
      { type: "create_space", spaces: [room("r201", "203", "Studio", 10_000)] },
      piece("c5", "Task chair", 11_000, 1000, { typeId: "chair" }),
    );
    const options = { roomIds: ["R201"] };
    const grid = openScheduleWithFallback(m, ffeScheduleDefinition(options), { viewId: "v", revision: m.revision }).rows();
    expect(read(m, options).quantity).toBe(3);
    expect(grid.rowElementIds?.flat().sort()).toEqual(["c1", "c2", "d1"]);
  });

  it("updates a filtered grid when only the selected room outline changes", () => {
    const t = new Log(model(piece("u1", "Stool", 11_000, 1000)));
    const options = { roomIds: ["R202"] };
    const open = () => openScheduleWithFallback(t.head, ffeScheduleDefinition(options), { viewId: "v", revision: t.head.revision });
    const live = open();
    expect(live.rows().rowElementIds?.flat().sort()).toEqual(["c3", "t1"]);
    for (const right of [21_000, 10_000, 21_000]) {
      const outline = [{ x: 5000, y: 0 }, { x: right, y: 0 }, { x: right, y: 4000 }, { x: 5000, y: 4000 }];
      const edit = t.ok({ type: "edit_space", spaceId: "R202", outline });
      live.apply(scheduleChangeFromChangeset(edit, t.head));
      const ids = live.rows().rowElementIds;
      expect(ids?.flat().sort()).toEqual(right === 21_000 ? ["c3", "c4", "t1", "u1"] : ["c3", "t1"]);
      expect(ids).toEqual(open().rows().rowElementIds);
      expect(ids?.flat().length).toBe(read(t.head, options).quantity);
    }
  });

  it("keeps separate room counts when different room numbers and names print the same label", () => {
    const m = model({ type: "edit_space", spaceId: "R202", number: "201 Open", name: "office" });
    const def = ffeScheduleDefinition({ roomIds: ["R201", "R202"] });
    const grid = openScheduleWithFallback(m, def, { viewId: "v", revision: m.revision }).rows();
    const labels = grid.values.get("room");
    expect(labels?.type === "text" && [...labels.values]).toEqual(Array(4).fill("201 Open office"));
    expect(grid.rowElementIds?.map((ids) => [...ids].sort().join(",")).sort()).toEqual(["c1,c2", "c3", "d1", "t1"]);
  });

  it("prints the same items as a live schedule, a row per item and room, furniture only", () => {
    const m = model();
    const grid = openScheduleWithFallback(m, ffeScheduleDefinition(), { viewId: "v", revision: m.revision }).rows();
    const ids = (grid.rowElementIds ?? []).map((r) => [...r].sort());
    // The chairs split by room (201, 202 and none); the casework isn't listed.
    expect(ids.map((r) => r.join(",")).sort()).toEqual(["c1,c2", "c3", "c4", "d1", "t1"]);
    const code = grid.values.get("item_code");
    expect(code?.type === "text" && [...code.values].filter((v) => v === "TC-200")).toHaveLength(3);
    expect(ffeScheduleDefinition().columns.map((c) => c.heading)).toEqual(["TAG", "ITEM", "VENDOR", "ITEM CODE", "FINISH", "FABRIC", "W (VENDOR)", "D (VENDOR)", "H (VENDOR)", "ROOM (BY LOCATION)", "QTY"]);
  });
});

// #263: lead times, and whether the quote behind them is still current.
describe("procurement values", () => {
  const QUOTED = values({ tag: "CH-1", vendor: "Example Seating Co.", itemCode: "TC-200", leadTimeWeeks: 6, source: "Quote 118", sourceRevision: "B" });
  /** Two stools on one type, beside the furniture `model` places. */
  const quoted = (...more: object[]) => model(
    { type: "create_element_type", typeId: "stool", name: "Stool", forKinds: ["component"], values: QUOTED },
    piece("s1", "Stool", 1000, 3000, { typeId: "stool" }), piece("s2", "Stool", 6000, 3000, { typeId: "stool" }), ...more,
  );
  const stool = (m: ModelState, options: FfeScheduleOptions = {}) => read(m, options).rows.filter((r) => r.name === "Stool");

  it("stores a lead time only with its source, and a revision only with the source it belongs to", () => {
    expect(QUOTED).toMatchObject({ [FFE_LEAD_TIME_KEY]: 6, [FFE_SOURCE_KEY]: "Quote 118", [FFE_SOURCE_REVISION_KEY]: "B" });
    expect(values({ leadTimeWeeks: 520, source: "Q" })[FFE_LEAD_TIME_KEY]).toBe(520);
    expect(ffeValues({ leadTimeWeeks: 6 })).toEqual({ refused: expect.stringMatching(/needs its source/) });
    expect(ffeValues({ sourceRevision: "B" })).toEqual({ refused: expect.stringMatching(/needs the source/) });
    for (const leadTimeWeeks of [0, -1, 520.5, NaN, Infinity]) expect(ffeValues({ leadTimeWeeks, source: "Q" })).toEqual({ refused: expect.stringMatching(/more than 0 and at most 520/) });
  });

  it("reads them back, and leaves an item that gives none as missing", () => {
    const s = read(quoted());
    expect(stool(quoted())[0]?.procurement).toEqual({ leadTimeWeeks: 6, unsourcedLeadTimeWeeks: null, source: "Quote 118", sourceRevision: "B", sourceStatus: "not_checked", longLead: false, missing: [] });
    expect(s.rows.find((r) => r.name === "Desk")?.procurement).toEqual({ leadTimeWeeks: null, unsourcedLeadTimeWeeks: null, source: null, sourceRevision: null, sourceStatus: "no_source", longLead: false, missing: ["leadTime", "source", "sourceRevision"] });
    expect(s.procurement).toEqual({ missing: { leadTime: 3, source: 3, sourceRevision: 3 }, stale: 0, longLead: 0, longLeadOverWeeks: null });
  });

  it("calls a source stale only against a revision the caller gives", () => {
    const at = (revision: string) => read(quoted(), { current: [{ source: "Quote 118", revision }] });
    expect(at("B").rows.find((r) => r.name === "Stool")?.procurement.sourceStatus).toBe("current");
    expect(at("C").rows.find((r) => r.name === "Stool")?.procurement.sourceStatus).toBe("stale");
    expect(at("C").procurement.stale).toBe(1);
    expect(stool(quoted(), { current: [{ source: "Another quote", revision: "C" }] })[0]?.procurement.sourceStatus).toBe("not_checked");
    expect(ffeSchedule(quoted(), { current: [{ source: "Quote 118", revision: " " }] })).toEqual({ refused: expect.stringMatching(/its name and its revision/) });
    expect(ffeSchedule(quoted(), { current: [{ source: "Quote 118", revision: "B" }, { source: "Quote 118", revision: "C" }] })).toEqual({ refused: expect.stringMatching(/listed twice/) });
  });

  it("shows a stored lead time with no source, and never uses it", () => {
    const m = quoted(piece("s3", "Loose", 2000, 3000, { values: { [FFE_LEAD_TIME_KEY]: 4 } }));
    expect(read(m).rows.find((r) => r.name === "Loose")?.procurement).toMatchObject({ leadTimeWeeks: null, unsourcedLeadTimeWeeks: 4, sourceStatus: "no_source", missing: ["leadTime", "source", "sourceRevision"] });
  });

  it("follows a revised type everywhere, and gives a piece with its own lead time its own row", () => {
    const revised = quoted({ type: "set_element_values", elementIds: ["stool"], values: { [FFE_LEAD_TIME_KEY]: 9, [FFE_SOURCE_REVISION_KEY]: "C" } });
    expect(stool(revised).map((r) => [r.quantity, r.procurement.leadTimeWeeks, r.procurement.sourceRevision])).toEqual([[2, 9, "C"]]);
    const one = quoted({ type: "set_element_values", elementIds: ["s2"], values: { [FFE_LEAD_TIME_KEY]: 12 } });
    expect(stool(one).map((r) => [r.ids, r.procurement.leadTimeWeeks])).toEqual([[["s1"], 6], [["s2"], 12]]);
  });

  it("names a tag that more than one item carries", () => {
    // The stools and the task chairs are both CH-1.
    expect(read(quoted()).sharedTags).toEqual([{ tag: "CH-1", items: 2 }]);
    expect(read(model()).sharedTags).toEqual([]);
  });

  it("prints the values only when asked", () => {
    const m = quoted();
    const def = ffeScheduleDefinition({ procurement: true });
    expect(def.columns.map((c) => c.heading)).toEqual(expect.arrayContaining(["LEAD TIME", "SOURCE", "SOURCE REV."]));
    const grid = openScheduleWithFallback(m, def, { viewId: "v", revision: m.revision }).rows();
    expect(grid.rowElementIds?.map((ids) => ids.join(",")).filter((k) => k.includes("s"))).toEqual(["s1", "s2"]);
    const source = grid.values.get("source");
    expect(source?.type === "text" && [...source.values].filter((v) => v === "Quote 118")).toHaveLength(2);
    expect(ffeScheduleDefinition().columns.some((c) => c.heading === "LEAD TIME")).toBe(false);
  });

  it("flags long-lead items strictly over threshold without guessing missing or unsourced lead times", () => {
    const longChair = values({ tag: "LC-1", vendor: "Example Seating Co.", leadTimeWeeks: 12, source: "Quote 500", sourceRevision: "A" });
    const m = quoted(
      { type: "create_element_type", typeId: "lounge", name: "Lounge chair", forKinds: ["component"], values: longChair },
      piece("lc1", "Lounge chair", 1500, 2000, { typeId: "lounge" }),
      // Unsourced lead time of 20 weeks must NEVER be flagged long-lead.
      piece("u1", "Unsourced piece", 2500, 2000, { values: { [FFE_LEAD_TIME_KEY]: 20 } }),
    );
    const s = read(m, { longLeadOverWeeks: 8 });
    expect(s.procurement.longLeadOverWeeks).toBe(8);
    expect(s.procurement.longLead).toBe(1);
    expect(s.rows.find((r) => r.tag === "LC-1")?.procurement.longLead).toBe(true);
    expect(s.rows.find((r) => r.name === "Stool")?.procurement.longLead).toBe(false);
    expect(s.rows.find((r) => r.name === "Desk")?.procurement.longLead).toBe(false);
    expect(s.rows.find((r) => r.name === "Unsourced piece")?.procurement).toMatchObject({ leadTimeWeeks: null, unsourcedLeadTimeWeeks: 20, longLead: false });
    expect(ffeSchedule(m, { longLeadOverWeeks: -1 })).toEqual({ refused: expect.stringMatching(/0 to 520/) });
    expect(ffeSchedule(m, { longLeadOverWeeks: 600 })).toEqual({ refused: expect.stringMatching(/0 to 520/) });
    expect(() => ffeScheduleDefinition({ longLeadOverWeeks: -2 })).toThrow(/0 to 520/);

    const def = ffeScheduleDefinition({ longLeadOverWeeks: 8 });
    expect(def.columns.map((c) => c.heading)).toEqual(expect.arrayContaining(["LEAD TIME", "SOURCE", "SOURCE REV.", "LONG LEAD (OVER 8 WK)"]));
    const grid = openScheduleWithFallback(m, def, { viewId: "v", revision: m.revision }).rows();
    const flags = grid.values.get("long_lead");
    expect(flags?.type === "text" && [...flags.values].filter((v) => v === "LONG LEAD")).toHaveLength(1);
  });
});

describe("FF&E on placed library parts", () => {
  const shelfDef = withLeadTime(
    partDefinition("Open-shelf cabinet", {
      typeName: "Two-bay oak",
      category: "generic",
      typeParams: [
        { name: "manufacturer", label: "Manufacturer", kind: "text" },
        { name: "model_number", label: "Model", kind: "text" },
      ],
      typeValues: { manufacturer: "Example Millwork Co.", model_number: "MW-120" },
      instanceParams: [],
      connectors: [],
      geometry: [{ kind: "box", center: [0, 0, 450], size: [350, 1200, 900] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [350, 1200] }],
      tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: "test" },
    }),
    { weeks: 12, source: "Millwork quote Q-310" },
  );
  const plainGenericDef = withLeadTime(
    partDefinition("Utility box", {
      typeName: "Standard",
      category: "generic",
      typeParams: [{ name: "manufacturer", label: "Manufacturer", kind: "text" }],
      typeValues: { manufacturer: "Box Corp." },
      instanceParams: [],
      connectors: [],
      geometry: [{ kind: "box", center: [0, 0, 200], size: [400, 400, 400] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
      tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: "test" },
    }),
    { weeks: 14, source: "Box quote B-1" },
  );
  const typedFfePartDef = partDefinition("Lounge sofa", {
    typeName: "Three-seat",
    category: "generic",
    typeParams: [
      { name: "ffe_tag", label: "FF&E tag", kind: "text" },
      { name: "ffe_finish", label: "Finish", kind: "text" },
      { name: "ffe_fabric", label: "Fabric", kind: "text" },
      { name: "manufacturer", label: "Manufacturer", kind: "text" },
      { name: "model_number", label: "Model", kind: "text" },
    ],
    typeValues: { ffe_tag: "SF-1", ffe_finish: "Walnut legs", ffe_fabric: "Oatmeal linen", manufacturer: "Example Soft Seating", model_number: "LS-300" },
    instanceParams: [],
    connectors: [],
    geometry: [{ kind: "box", center: [0, 0, 400], size: [900, 2200, 800] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [900, 2200] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test" },
  });

  it("includes placed FF&E library parts alongside native furniture, excludes plain generic and planned parts, and avoids silent duplicates", () => {
    const m = model(
      { type: "save_part_types", label: "FF&E parts", types: [{ typeId: "pt-shelf", definition: shelfDef }, { typeId: "pt-box", definition: plainGenericDef }, { typeId: "pt-sofa", definition: typedFfePartDef }] },
      { type: "place_part", partId: "p-shelf-1", typeId: "pt-shelf", levelId: "G", position: { x: 1500, y: 2000 }, mark: "SH-1" },
      { type: "set_element_values", elementIds: ["p-shelf-1"], values: values({ tag: "SH-1", finish: "White oak", vendorWidthMm: 1220, vendorDepthMm: 360, vendorHeightMm: 910 }) },
      // Second placed part inheriting FF&E metadata straight from its part_type.
      { type: "place_part", partId: "p-sofa-1", typeId: "pt-sofa", levelId: "G", position: { x: 6500, y: 2500 }, mark: "SF-1" },
      // Plain generic part with manufacturer + lead time only (NOT FF&E) must stay excluded.
      { type: "place_part", partId: "p-box-1", typeId: "pt-box", levelId: "G", position: { x: 2500, y: 2000 }, mark: "BX-1" },
      // Planned (unplaced) FF&E part must stay excluded until placed.
      { type: "plan_part", partId: "p-sofa-planned", typeId: "pt-sofa", levelHint: "G", mark: "SF-2" },
    );
    const s = read(m, { longLeadOverWeeks: 8 });
    expect(s.quantity).toBe(8);
    const shelf = s.rows.find((r) => r.tag === "SH-1");
    expect(shelf).toMatchObject({
      sourceKind: "library_part",
      typeId: "pt-shelf",
      name: "Open-shelf cabinet: Two-bay oak",
      vendor: "Example Millwork Co.",
      itemCode: "MW-120",
      finish: "White oak",
      vendorSizeMm: { width: 1220, depth: 360, height: 910 },
      modelledSizeMm: { width: 1200, depth: 350, height: 900 },
      quantity: 1,
      ids: ["p-shelf-1"],
      procurement: { leadTimeWeeks: 12, source: "Millwork quote Q-310", longLead: true },
    });
    expect(shelf?.rooms.map((r) => [r.number, r.quantity])).toEqual([["201", 1]]);
    const sofa = s.rows.find((r) => r.tag === "SF-1");
    expect(sofa).toMatchObject({
      sourceKind: "library_part",
      name: "Lounge sofa: Three-seat",
      vendor: "Example Soft Seating",
      itemCode: "LS-300",
      finish: "Walnut legs",
      fabric: "Oatmeal linen",
      ids: ["p-sofa-1"],
      procurement: { leadTimeWeeks: null, longLead: false },
    });
    expect(s.rows.some((r) => r.ids.includes("p-box-1" as never))).toBe(false);
    expect(s.rows.some((r) => r.ids.includes("p-sofa-planned" as never))).toBe(false);
    expect(s.rows.find((r) => r.tag === "CH-1")?.sourceKind).toBe("furniture");

    // Live v2 schedule agrees 100% with ffeSchedule on element ids, values and LONG LEAD flag.
    const def = ffeScheduleDefinition({ longLeadOverWeeks: 8 });
    const grid = openScheduleWithFallback(m, def, { viewId: "v", revision: m.revision }).rows();
    expect(grid.rowElementIds?.flat().sort()).toEqual(["c1", "c2", "c3", "c4", "d1", "p-shelf-1", "p-sofa-1", "t1"]);
    const flags = grid.values.get("long_lead");
    expect(flags?.type === "text" && [...flags.values].filter((v) => v === "LONG LEAD")).toHaveLength(1);
  });

  it("keeps native furniture and a placed library part with the same tag and name separate and flags sharedTags", () => {
    const dupChair = partDefinition("Task chair", {
      typeName: "Standard",
      category: "generic",
      typeParams: [{ name: "ffe_tag", label: "FF&E tag", kind: "text" }],
      typeValues: { ffe_tag: "CH-1" },
      instanceParams: [],
      connectors: [],
      geometry: [{ kind: "box", center: [0, 0, 500], size: [600, 600, 1000] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
      tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: "test" },
    });
    const m = model(
      { type: "save_part_types", label: "Chair part", types: [{ typeId: "pt-chair", definition: dupChair }] },
      { type: "place_part", partId: "p-ch-1", typeId: "pt-chair", levelId: "G", position: { x: 1500, y: 1500 }, mark: "CH-1" },
    );
    const s = read(m);
    const chRows = s.rows.filter((r) => r.tag === "CH-1");
    expect(chRows.map((r) => [r.sourceKind, r.ids])).toEqual([
      ["furniture", ["c1", "c2", "c3", "c4"]],
      ["library_part", ["p-ch-1"]],
    ]);
    expect(s.sharedTags).toEqual([{ tag: "CH-1", items: 2 }]);
    const grid = openScheduleWithFallback(m, ffeScheduleDefinition({ roomIds: ["R201"] }), { viewId: "v", revision: m.revision }).rows();
    expect(grid.rowElementIds?.map((ids) => [...ids].sort().join(",")).sort()).toEqual(["c1,c2", "d1", "p-ch-1"]);
  });
});

describe("ffeFinishLegend and live finish legend calc block", () => {
  const legendOf = (m: ModelState, roomIds?: readonly string[]): FfeFinishLegend => {
    const out = ffeFinishLegend(m, roomIds ? { roomIds } : {});
    if ("refused" in out) throw new Error(out.refused);
    return out;
  };

  it("aggregates unique finishes across native furniture and placed library parts, flagging missing finishes and case mismatches", () => {
    const shelfDef = partDefinition("Open-shelf cabinet", {
      typeName: "Standard",
      category: "generic",
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      connectors: [],
      geometry: [{ kind: "box", center: [0, 0, 450], size: [350, 1200, 900] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [350, 1200] }],
      tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: "test" },
    });
    const m = model(
      { type: "save_part_types", label: "Shelf", types: [{ typeId: "pt-shelf", definition: shelfDef }] },
      { type: "place_part", partId: "p-shelf", typeId: "pt-shelf", levelId: "G", position: { x: 1500, y: 2000 }, mark: "SH-1" },
      // Different casing ("white oak" vs table's "White oak") should group and warn.
      { type: "set_element_values", elementIds: ["p-shelf"], values: values({ tag: "SH-1", vendor: "Example Millwork Co.", itemCode: "MW-120", finish: "white oak" }) },
    );
    const legend = legendOf(m);
    expect(legend.totalQuantity).toBe(7);
    expect(legend.finishedQuantity).toBe(6);
    expect(legend.missingFinishQuantity).toBe(1);
    expect(legend.missingFinishItems).toEqual([{ tag: null, name: "Desk", quantity: 1, ids: ["d1"] }]);
    expect(legend.entries.map((e) => [e.finish, e.tags, e.vendors, e.itemCodes, e.quantity])).toEqual([
      ["Graphite mesh", ["CH-1"], ["Example Seating Co."], ["TC-200"], 4],
      ["White oak", ["SH-1", "TB-1"], ["Example Millwork Co.", "Example Tables Ltd."], ["MW-120"], 2],
    ]);
    expect(legend.warnings.map((w) => w.kind)).toEqual(["missing_finish", "finish_case_differs"]);

    const block = FFE_FINISH_LEGEND_SHEET.build(m, { options: { roomIds: "R201,R202" } });
    if ("refused" in block) throw new Error(block.refused);
    expect(block.template).toBe(FFE_FINISH_LEGEND_SHEET_ID);
    expect(block.sections?.map((s) => s.title)).toEqual(["Finishes", "Warnings"]);
    expect(block.sections?.[0]?.rows.map((r) => r[0])).toEqual(["Graphite mesh", "White oak"]);
    expect(FFE_FINISH_LEGEND_SHEET.build(m, { options: { bogus: "x" } })).toEqual({ refused: expect.stringMatching(/not an option/) });
  });
});
