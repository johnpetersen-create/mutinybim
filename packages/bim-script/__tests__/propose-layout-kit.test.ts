// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
/** building.proposeLayout (#262): places that fit, places that don't, a door that moves, a second run and an undo. */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/propose-room-layout";
import { building, defineScript, runScript, sliceModel, units, type LayoutItemSpec, type LayoutProposalResult, type LayoutProposalSpec, type RoomLayoutResult, type ScriptDefinition, type ScriptOutput } from "../src";
import { searchReference } from "../src/reference";

const { mm } = units;
beforeAll(() => installFirstPartyAddOns());

const apply = (model: ModelState, commands: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
  const done = executeCommand(m, command);
  if (!done.ok) throw new Error(done.error.message);
  return done.model;
}, model));
async function run(script: ScriptDefinition, model: ModelState): Promise<ScriptOutput> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:propose-layout-kit" }));
}
const edits = (out: ScriptOutput): Command[] => (out.kind === "edits" ? out.batches.flatMap((b) => [...b.commands]) : []);
const empty: ModelState = { modelId: "propose-layout-kit", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

/** A 4 m by 3 m room inside 200 mm walls, with one door in the south wall that opens in. */
async function room(doorAlong = 600, unitSystem?: "metric"): Promise<ModelState> {
  const out = await run(defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "One", elevation: mm(0) });
      const walls = building.walls(ctx, { level, points: [at(0, 0), at(4200, 0), at(4200, 3200), at(0, 3200)], closed: true, thickness: mm(200), height: mm(2700) });
      building.door(ctx, { wall: walls.element(1), along: mm(doorAlong), width: mm(900), height: mm(2100), mark: "D-1", swing: "inward" });
      building.space(ctx, { level, number: "101", name: "Office", outline: [at(100, 100), at(4100, 100), at(4100, 3100), at(100, 3100)], use: "office_space" });
    },
  }), empty);
  const model = apply(empty, edits(out));
  return unitSystem ? { ...model, settings: { ...model.settings, unitSystem } } as ModelState : model;
}
const desk: LayoutItemSpec = { key: "desk", label: "Desk", count: 2, width: mm(1200), depth: mm(600), height: mm(740), place: "wall", clearFront: mm(800) };
const spec = (more: Partial<LayoutProposalSpec> = {}): LayoutProposalSpec => ({ space: "101", name: "a", items: [desk], step: mm(200), ...more });
interface Look { readonly got: LayoutProposalResult; readonly check: RoomLayoutResult; readonly commands: readonly Command[] }
async function propose(model: ModelState, ask: LayoutProposalSpec = spec()): Promise<Look> {
  let got: LayoutProposalResult | undefined, check: RoomLayoutResult | undefined;
  const out = await run(defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      ctx.note({ publicNote: "Place a proposed layout." });
      got = building.proposeLayout(ctx, ask);
      for (const p of got.pieces) if (p.state === "new") building.furniture(ctx, p.place);
      check = building.checkLayout(ctx, { space: "101" });
      ctx.report("status", got.status);
    },
  }), model);
  if (!got || !check) throw new Error("no answer");
  return { got, check, commands: edits(out) };
}

describe("building.proposeLayout", () => {
  it.each(["arrange furniture in a room", "will four desks fit"])("%s finds it", (query) => {
    expect(searchReference(query, 6).map((h) => h.name)).toContain("building.proposeLayout");
  });

  it("gives every piece a place the layout check calls clear, with nothing in its clear floor", async () => {
    const { got, check } = await propose(await room());
    expect(got.status).toBe("found");
    expect(got.pieces.map((p) => [p.place.id, p.state])).toEqual([["a-desk-1", "new"], ["a-desk-2", "new"]]);
    expect(check.pieces.map((p) => p.status)).toEqual(["clear", "clear"]);
    expect(got.items[0]?.against.map((a) => a.what)).toContain("door_path");
  });

  it("gives the same answer each time", async () => {
    const model = await room();
    expect((await propose(model)).got).toEqual((await propose(model)).got);
  });

  it("finds none when the count can't fit, and says how many places it tried", async () => {
    const { got, commands } = await propose(await room(), spec({ items: [{ ...desk, count: 9 }] }));
    expect(got).toMatchObject({ status: "none_found", pieces: [] });
    expect(got.items[0]).toMatchObject({ wanted: 9, kept: 0 });
    expect(got.items[0]?.fits).toBeGreaterThan(0);
    expect(commands.filter((c) => c.type === "create_element")).toEqual([]);
  });

  it("finds none for a piece wider than the room", async () => {
    const { got } = await propose(await room(), spec({ items: [{ ...desk, count: 1, width: mm(4500) }] }));
    expect(got).toMatchObject({ status: "none_found", items: [{ tried: 0, fits: 0 }] });
  });

  it("moves the answer when the door moves", async () => {
    const near = await propose(await room(600)), far = await propose(await room(2700));
    expect(far.got.status).toBe("found");
    expect(far.got.pieces.map((p) => p.place.at)).not.toEqual(near.got.pieces.map((p) => p.place.at));
    expect(far.check.pieces.every((p) => p.status === "clear")).toBe(true);
  });

  it("keeps placed pieces on a second run, even one a person moved, and adds no duplicate", async () => {
    const model = await room();
    const placed = apply(model, (await propose(model)).commands);
    const again = await propose(placed);
    expect(again.got.pieces.map((p) => p.state)).toEqual(["kept", "kept"]);
    expect(again.commands.filter((c) => c.type === "create_element")).toEqual([]);

    const el = placed.elements["a-desk-2"];
    if (el?.kind !== "component") throw new Error("no desk");
    const moved: ModelState = { ...placed, elements: { ...placed.elements, [el.id]: { ...el, position: { ...el.position, x: el.position.x + 50 } } } };
    const more = await propose(moved, spec({ items: [{ ...desk, count: 3 }] }));
    expect(more.got.pieces.map((p) => p.state)).toEqual(["kept", "kept", "new"]);
    expect(more.got.pieces[1]?.place.at.x).toEqual(mm(el.position.x + 50));
  });

  it("names a kept piece the door now swings into, and proposes nothing new", async () => {
    const model = await room(2700);
    const placed = apply(model, (await propose(model)).commands);
    const other = await room(600);
    const both: ModelState = { ...other, elements: { ...other.elements, ...Object.fromEntries(Object.entries(placed.elements).filter(([id]) => id.startsWith("a-desk"))) } };
    const { got } = await propose(both, spec({ items: [{ ...desk, count: 3 }] }));
    expect(got.status).toBe("kept_piece_problem");
    expect(got.problems.map((p) => p.why).join()).toMatch(/runs into D-1/);
    expect(got.pieces.every((p) => p.state === "kept")).toBe(true);
  });

  it("proposes the same places after the pieces are taken out", async () => {
    const model = await room();
    const first = await propose(model);
    const undone = apply(apply(model, first.commands), [{ type: "delete_elements", ids: ["a-desk-1", "a-desk-2"], policy: "cascade" } as unknown as Command]);
    const again = await propose(undone).catch((e: Error) => e.message);
    if (typeof again === "string") throw new Error(again);
    expect(again.got.pieces).toEqual(first.got.pieces);
  });

  it("gives the same places in a metric model", async () => {
    expect((await propose(await room(600, "metric"))).got.pieces).toEqual((await propose(await room())).got.pieces);
  });

  it.each([
    [{ step: mm(5) }, /step between places must be/],
    [{ name: "my layout" }, /name of letters/],
    [{ items: [{ ...desk, count: 0 }] }, /count must be a whole number/],
    [{ items: [desk, desk] }, /same key/],
    [{ items: [{ ...desk, clearFront: mm(-1) }] }, /can't be negative/],
    [{ items: [{ ...desk, width: 1200 as never }] }, /the width of Desk must be a length with a unit/],
    [{ space: "999" }, /no space "999"/],
    [{ code: "IBC" } as never, /code/],
  ])("refuses %j", async (more, words) => {
    await expect(propose(await room(), spec(more))).rejects.toThrow(words);
  });

  it("requires a real layout name before generating furniture ids", async () => {
    await expect(propose(await room(), spec({ name: undefined as never }))).rejects.toThrow("name of letters");
  });

  it("requires a real item key before generating furniture ids", async () => {
    await expect(propose(await room(), spec({ items: [{ ...desk, key: undefined as never }] }))).rejects.toThrow("item key");
  });

  it("checks the item height even when no wall is wide enough to try it", async () => {
    await expect(propose(await room(), spec({ items: [{ ...desk, width: mm(4500), height: mm(0) }] }))).rejects.toThrow("height above 0");
  });

  it("refuses an open layout grid above the place limit", async () => {
    await expect(propose(await room(), spec({ step: mm(25), items: [{ ...desk, place: "open" }] }))).rejects.toThrow("more than 20000 places");
  });

  it("tries thousands of places in a few seconds", async () => {
    const model = await room(), start = performance.now();
    const { got } = await propose(model, spec({ step: mm(50), items: [{ ...desk, place: "open" }] }));
    expect(got.items[0]?.tried).toBeGreaterThan(5000);
    expect(performance.now() - start).toBeLessThan(30_000);
  });

  it("runs its example", async () => {
    const values = ((await run(example, empty)).report ?? []).map((r) => r.value) as { status: string; pieces: string[] }[];
    expect(values.map((v) => v.status)).toEqual(["none_found", "found", "found"]);
    expect(values[1]?.pieces).toHaveLength(4);
    expect(values[2]?.pieces.every((p) => p.endsWith("kept"))).toBe(true);
  });
});
