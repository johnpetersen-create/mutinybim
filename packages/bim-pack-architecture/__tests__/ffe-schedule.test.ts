// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { lengthText, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { Log, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { openScheduleWithFallback, scheduleChangeFromChangeset } from "@permitzip/bim-kernel/schedules";
import {
  FFE_ITEM_CODE_KEY, FFE_LEAD_TIME_KEY, FFE_SOURCE_KEY, FFE_SOURCE_REVISION_KEY, FFE_TAG_KEY, FFE_VENDOR_WIDTH_KEY, ffeSchedule, ffeScheduleDefinition, ffeValues,
  type FfeSchedule, type FfeScheduleOptions, type FfeValuesInput,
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
    expect(stool(quoted())[0]?.procurement).toEqual({ leadTimeWeeks: 6, unsourcedLeadTimeWeeks: null, source: "Quote 118", sourceRevision: "B", sourceStatus: "not_checked", missing: [] });
    expect(s.rows.find((r) => r.name === "Desk")?.procurement).toEqual({ leadTimeWeeks: null, unsourcedLeadTimeWeeks: null, source: null, sourceRevision: null, sourceStatus: "no_source", missing: ["leadTime", "source", "sourceRevision"] });
    expect(s.procurement).toEqual({ missing: { leadTime: 3, source: 3, sourceRevision: 3 }, stale: 0 });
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
});
