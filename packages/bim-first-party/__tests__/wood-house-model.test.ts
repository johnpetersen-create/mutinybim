/**
 * @jest-environment node
 *
 * The status and takeoff of the example's room: what was never started says
 * so, what changed reads as stale, a design that fails fails the house, and
 * nothing is counted twice or written as zero.
 */
import type { BimElement } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildSheetBaseScene, DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, elementsOfKind, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, GRAPH_DETERMINATIONS_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { cutBoxesOf, framingSetsByWall, HOUSE_STAGES, lumberOrderOf, lumberOrders, woodDesignRecords, woodFabricationOf, woodFabrications, woodHouseStatus, woodTakeoffOf, WOOD_HOUSE_STATUS_SHEET_ID, woodHouseStatusSheet, woodTakeoffSheet } from "@permitzip/bim-pack-structural";
import { defineScript, structural, runScript, sliceModel, type ScriptContext } from "@permitzip/bim-script";
import example from "../../bim-script/examples/wood-house-status";
import designExample from "../../bim-script/examples/wood-header-stud-design";

installFirstPartyAddOns();
const FEATURES = [GRAPH_DETERMINATIONS_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text"] as Parameters<typeof sliceModel>[3];
interface Ran { readonly model: ModelState; readonly report: Readonly<Record<string, unknown>> }
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>): Promise<Ran> {
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:wood-house" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 800));
  const next = withUpgradePolicy(() => true, () => output.batches.reduce((cur, cmd) => {
    const res = executeCommand(cur, cmd);
    if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
    return { ...res.model, revision: (cur.revision + 1) as Revision };
  }, model));
  return { model: next, report: Object.fromEntries((output.report ?? []).map((r) => [r.label, r.value])) };
}
const run = (model: ModelState, body: (ctx: ScriptContext) => void) => runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }));
const empty: ModelState = { modelId: "wood-house", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const setsIn = (m: ModelState) => [...framingSetsByWall(m.elements).values()].flat().map((s) => s.id).sort();
const stateOf = (m: ModelState, stage: string, sets = setsIn(m)) => woodHouseStatus(m.elements, sets).rows.filter((r) => r.stage === stage).map((r) => r.state);

let room: Ran;
beforeAll(async () => { room = await runOn(empty, example); }, 90_000);

describe("a wood house's status", () => {
  it("reports a box through a stud without any runs", async () => {
    const m = room.model;
    expect(elementsOfKind(m.elements, "run_segment")).toHaveLength(0);
    const set = setsIn(m)[0]!;
    const stud = cutBoxesOf(m.elements, m.elements[set]!).boxes.find((b) => b.role === "stud")!;
    const center = (axis: "x" | "y" | "z") => Math.round(stud.corner[axis] + (stud.l[axis] * stud.length + stud.d[axis] * stud.depth + stud.t[axis] * stud.thickness) / 2);
    const type = { type: "save_part_types", label: "box", types: [{ typeId: "t-box", definition: { familyName: "Box", typeName: "4 in box", category: "electrical_equipment", hosting: "free", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [{ kind: "box", center: [0, 0, 50], size: [100, 100, 100] }], symbol: [{ kind: "rect", center: [0, 0], size: [100, 100], pen: "thin" }], tagFields: ["type_mark"], source: { kind: "script" } } }] } as unknown as Command;
    const place = { type: "place_part", partId: "electrical-box", typeId: "t-box", levelId: elementsOfKind(m.elements, "level")[0]!.id, position: { x: center("x"), y: center("y") }, rotationDeg: 0, offsetMm: center("z") } as Command;
    const placed = withUpgradePolicy(() => true, () => [type, place].reduce((model, cmd) => {
      const result = executeCommand(model, cmd);
      if (!result.ok) throw new Error(result.error.message);
      return result.model;
    }, m));
    const status = woodHouseStatus(placed.elements, [set]);
    expect(status.rows.find((r) => r.stage === "services")).toMatchObject({ state: "fail", reasons: [expect.stringContaining("electrical-box")] });
    const { model } = await run(placed, (ctx) => { structural.woodPieces(ctx, { framing: [set] }); });
    const list = woodFabricationOf(model.elements, woodFabrications(model.elements)[0]!)!;
    expect(list.dependsOn).toContain("electrical-box");
    expect(list.findings).toContainEqual(expect.objectContaining({ code: "service-cuts", severity: "error" }));
    expect(list.complete).toBe(false);
    expect(status.dependsOn).toContain("electrical-box");
    const id = woodFabrications(model.elements)[0]!.id;
    const issue = (ctx: ScriptContext) => structural.issueWoodPieces(ctx, id, { revision: "A", date: "2026-12-26" });
    await expect(run(model, issue)).rejects.toThrow(/can't be issued yet/);
    const moved = withUpgradePolicy(() => true, () => executeCommand(model, { type: "move_elements", ids: ["electrical-box"], delta: { x: 10000, y: 0 } } as Command));
    if (!moved.ok) throw new Error(moved.error.message);
    const issued = await run(moved.model, issue);
    expect(woodFabricationOf(issued.model.elements, issued.model.elements[id]!)!.complete).toBe(true);
  });

  it("gives every stage a row with a reason, and a stage nobody started is not a pass", () => {
    const bare: ModelState = { ...room.model, elements: Object.fromEntries(Object.entries(room.model.elements).filter(([id]) => id !== lumberOrders(room.model.elements)[0]!.id)) };
    const s = woodHouseStatus(bare.elements, setsIn(bare));
    expect([...new Set(s.rows.map((r) => r.stage))]).toEqual([...HOUSE_STAGES]);
    for (const r of s.rows) expect(r.reasons.join("").length).toBeGreaterThan(10);
    for (const stage of ["member_design", "gravity", "lateral", "connections", "anchors", "concealed_spaces", "services", "lumber", "panels", "purchase", "fabrication"]) expect([stage, stateOf(bare, stage)]).toEqual([stage, ["not_started"]]);
  });
  it("turns stale when the model leaves the saved framing behind, and says the worst state for the house", () => {
    const framing = stateOf(room.model, "framing");
    expect(framing.filter((s) => s === "stale")).toHaveLength(1);
    expect(framing.filter((s) => s === "pass")).toHaveLength(3);
    expect(woodHouseStatus(room.model.elements, setsIn(room.model)).state).toBe("stale");
  });
  it("says what the script said at each step", () => {
    expect(room.report["1. Framed, and nothing else"]).toMatchObject({ house: "not_started" });
    expect(room.report["3. Parts saved, then the window widened"]).toMatchObject({ house: "stale" });
  });
  it("reports a set that is gone instead of leaving it out", () => {
    const [gone = "", ...rest] = setsIn(room.model).map(String);
    const elements = Object.fromEntries(Object.entries(room.model.elements).filter(([id]) => id !== gone));
    expect(woodHouseStatus(elements, [gone, ...rest]).rows.find((r) => r.id === gone)).toMatchObject({ stage: "framing", state: "incomplete" });
  });
  it("has nothing to pass where nothing is listed", () => {
    expect(woodHouseStatus({}, [])).toMatchObject({ state: "not_started" });
    expect(woodHouseStatus({}, []).rows.some((r) => r.state === "pass")).toBe(false);
  });
});

describe("designs in the status", () => {
  it("passes a saved design, fails a failing one, and goes stale with the opening", async () => {
    const { model } = await runOn(empty, designExample);
    const sets = setsIn(model);
    expect(stateOf(model, "member_design", sets)).toEqual(["pass"]);
    const record = woodDesignRecords(model.elements).find((r) => r.member === "stud")!;
    const failing = { ...model.elements, [record.id]: Object.assign({}, model.elements[record.id], { status: "fails" }) };
    expect(woodHouseStatus(failing, sets).rows.find((r) => r.stage === "member_design")).toMatchObject({ state: "fail" });
    const window = woodDesignRecords(model.elements).find((r) => r.openingId)!.openingId!;
    const wide = await run(model, (ctx) => { ctx.edit({ type: "set_opening_size", elementIds: [window], widthMm: 2 * 304.8 }); });
    expect(stateOf(wide.model, "member_design", sets)).toEqual(["stale"]);
  }, 60_000);
});

describe("a wood house's takeoff", () => {
  it("repeats the lumber order's own totals and measures the walls less their openings", () => {
    const { elements } = room.model;
    const t = woodTakeoffOf(elements, setsIn(room.model));
    const order = lumberOrderOf(elements, lumberOrders(elements)[0]!)!;
    expect(t.lines.filter((l) => l.group === "lumber").map((l) => l.quantity)).toEqual(order.groups.map((g) => g.orderedBoardFeet));
    // Walls by hand: 2 x (24 + 12) ft x 9 ft, less a 3 ft x 6 ft 8 in. door and a 6 ft x 4 ft window.
    const wall = t.lines.find((l) => l.item === "Framed walls")!;
    expect(wall.quantity / 92903.04).toBeCloseTo(648 - 20 - 24, 1);
  });
  it("counts overlapping orders once and re-cuts only the selected framing", () => {
    const { elements } = room.model;
    const original = lumberOrders(elements)[0]!;
    const ids = setsIn(room.model);
    const total = (takeoff: ReturnType<typeof woodTakeoffOf>) => takeoff.lines.filter((l) => l.group === "lumber").reduce((sum, l) => sum + l.quantity, 0);
    const full = total(woodTakeoffOf(elements, ids));
    const twice = woodTakeoffOf({ ...elements, second: { ...original, id: "second" } as BimElement }, ids);
    expect(total(twice)).toBe(full);
    expect(twice.missing.some((m) => /repeats framing/.test(m.why))).toBe(true);
    const partial = total(woodTakeoffOf(elements, ids.slice(0, 1)));
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(full);
    expect(total(woodTakeoffOf(elements, ids))).toBe(full);
  });

  it("counts net lengths and says so when no order is stated", () => {
    const id = lumberOrders(room.model.elements)[0]!.id;
    const elements = Object.fromEntries(Object.entries(room.model.elements).filter(([k]) => k !== id));
    const t = woodTakeoffOf(elements, setsIn(room.model));
    expect(t.lines.filter((l) => l.group === "lumber").every((l) => l.unit === "mm" && l.quantity > 0)).toBe(true);
    expect(t.missing.some((m) => m.group === "lumber" && /No lumber order/.test(m.why))).toBe(true);
  });
  it("lists what it can't count, and never writes a zero", () => {
    const t = woodTakeoffOf(room.model.elements, setsIn(room.model));
    expect(t.lines.every((l) => l.quantity > 0 && l.from.length > 0)).toBe(true);
    for (const g of ["connectors", "anchors", "fire_blocking", "panels", "fasteners"]) expect(t.missing.map((m) => m.group)).toContain(g);
  });
});

describe("on a sheet", () => {
  const order = () => lumberOrders(room.model.elements)[0]!.id;
  it("prints both, in either unit system, and refuses anything that lists no wood", () => {
    const metric = { ...room.model, settings: { ...room.model.settings, unitSystem: "metric" as const } };
    for (const build of [woodHouseStatusSheet, woodTakeoffSheet]) {
      expect(build(room.model, { subjectId: order(), options: {} })).toMatchObject({ sections: expect.any(Array) });
      expect(build(room.model, { subjectId: elementsOfKind(room.model.elements, "wall")[0]!.id, options: {} })).toHaveProperty("refused");
    }
    expect(JSON.stringify(woodTakeoffSheet(room.model, { subjectId: order(), options: {} }))).toMatch(/sq ft/);
    expect(JSON.stringify(woodTakeoffSheet(metric, { subjectId: order(), options: {} }))).toMatch(/"m2"/);
  });
  it("redraws for a part of the house its own subject never names", () => {
    const wall = setsIn(room.model)[0]!;
    const sheet = (id: string, calc: string) => [
      { type: "create_sheet", sheetId: id, number: id, name: id, discipline: "structure" },
      { type: "add_field_block", itemId: `${id}-block`, sheetId: id, at: { x: 24, y: 24 }, textSize: 1.8, block: { template: "x", subjectId: wall, calc: { template: calc } } },
    ];
    const drawn = withUpgradePolicy(() => true, () => executeCommand(room.model, { type: "batch_edits", commands: [...sheet("S1", WOOD_HOUSE_STATUS_SHEET_ID)] } as Parameters<typeof executeCommand>[1]));
    if (!drawn.ok) throw new Error(drawn.error.message);
    const model = drawn.model;
    const text = (m: ModelState, id: string) => JSON.stringify(buildSheetBaseScene(m, id as Parameters<typeof buildSheetBaseScene>[1], { projectName: "P" }).primitives);
    expect(text(model, "S1")).not.toMatch(/No lumber order/);
    const order = lumberOrders(model.elements)[0]!.id;
    const without: ModelState = { ...model, revision: (model.revision + 1) as Revision, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== order)) };
    expect(text(without, "S1")).toMatch(/No lumber order/);
    // Put back, it is an element the drawing could not have named.
    expect(text({ ...model, revision: (model.revision + 2) as Revision }, "S1")).not.toMatch(/No lumber order/);
  });
});
