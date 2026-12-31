/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinFormTemplate, DEFAULT_SETTINGS, evaluateFormSchedule, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, units, type RoomConstraintsResult, type ScriptContext, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import deskLayout from "../examples/assistant-desk-layout";
import washroomLayout from "../examples/assistant-washroom-layout";
import plantRoomLayout from "../examples/assistant-plant-room-layout";
import layoutCompare from "../examples/assistant-layout-compare";

installFirstPartyAddOns();
const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const n = (m: Parameters<typeof units.in_>[0]) => units.in_(m, "mm");
const empty: ModelState = { modelId: "room-constraints-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(script: ScriptDefinition, model = empty): Promise<ScriptOutput> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:room-constraints-kit" }));
}

/** A 6 m by 4 m room, walls on their centrelines 200 mm thick, its outline on their inside faces. */
function room(ctx: ScriptContext, door: Readonly<Record<string, unknown>> = {}) {
  const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
  const walls = building.walls(ctx, { level, points: [at(0, 0), at(6000, 0), at(6000, 4000), at(0, 4000)], closed: true, thickness: mm(200), height: mm(2700) });
  building.door(ctx, { wall: walls.element(1), along: mm(1500), width: mm(900), height: mm(2100), mark: "D-1", swing: "inward", ...door } as never);
  building.window(ctx, { wall: walls.element(3), along: mm(3000), width: mm(1200), height: mm(1200), sill: mm(900), mark: "W-1" });
  building.column(ctx, { level, at: at(4000, 2000), width: mm(400), depth: mm(400), height: mm(2700), mark: "C-1" });
  building.space(ctx, { level, number: "101", name: "Room", outline: [at(100, 100), at(5900, 100), at(5900, 3900), at(100, 3900)] });
  return { level, walls };
}
const read = (extra?: (ctx: ScriptContext, level: string) => void, door = {}, spec: object = { space: "101" }): ScriptDefinition => defineScript({
  kind: "layout", reads: { all: true }, parameters: {},
  run(ctx) {
    const { level } = room(ctx, door);
    extra?.(ctx, level);
    ctx.report("r", building.roomConstraints(ctx, spec as never));
  },
});
async function result(script: ScriptDefinition): Promise<RoomConstraintsResult> {
  const out = await run(script);
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return out.report?.[0]?.value as RoomConstraintsResult;
}
const inside = (p: { x: unknown; y: unknown }) => { const x = n(p.x as never), y = n(p.y as never); return x >= 100 - 1e-6 && x <= 5900 + 1e-6 && y >= 100 - 1e-6 && y <= 3900 + 1e-6; };

describe("building.roomConstraints", () => {
  it("reads a room with an inswing door, a window and a column", async () => {
    const r = await result(read());
    expect(r).toMatchObject({ number: "101", name: "Room", complete: true, unread: [] });
    expect(units.in_(r.area, "m2")).toBeCloseTo(5.8 * 3.8, 6);
    expect(r.outline).toHaveLength(4);

    expect(r.doors).toHaveLength(1);
    const [door] = r.doors;
    expect(door).toMatchObject({ mark: "D-1", swing: "in", into: { x: 0, y: 1 } });
    expect(door!.leaves).toHaveLength(1);
    expect(door!.leaves[0]!.intoRoom).toBe(true);
    // The swing and the clear path lie in the room, on its side of the wall face.
    for (const p of door!.leaves[0]!.outline) expect(inside(p)).toBe(true);
    const path = door!.clearPath.map((p) => ({ x: n(p.x as never), y: n(p.y as never) }));
    expect(Math.min(...path.map((p) => p.y))).toBeCloseTo(100, 6);
    expect(Math.max(...path.map((p) => p.y))).toBeCloseTo(100 + 48 * 25.4, 6);
    expect(Math.max(...path.map((p) => p.x)) - Math.min(...path.map((p) => p.x))).toBeCloseTo(900, 6);

    expect(r.windows).toHaveLength(1);
    expect(r.windows[0]).toMatchObject({ mark: "W-1", into: { x: 0, y: -1 } });
    expect(units.in_(r.windows[0]!.sill, "mm")).toBeCloseTo(900, 6);
    expect(units.in_(r.windows[0]!.head, "mm")).toBeCloseTo(2100, 6);

    const column = r.obstructions.find((o) => o.kind === "column");
    expect(column).toMatchObject({ label: "C-1", grade: "exact" });
    expect(units.in_(column!.insideArea, "m2")).toBeCloseTo(0.16, 6);
    expect(r.keepOut.map((k) => [k.source, k.label, k.standing])).toEqual([["door_swing", "D-1 swing", []], ["door_path", "D-1 clear path", []]]);
  });

  it("gives an outswing door its clear path but no swing to keep clear, and a sliding door none", async () => {
    const out = await result(read(undefined, { swing: "outward" }));
    expect(out.doors[0]).toMatchObject({ swing: "out" });
    expect(out.doors[0]!.leaves.every((l) => !l.intoRoom)).toBe(true);
    expect(out.keepOut.map((k) => k.source)).toEqual(["door_path"]);
    const slide = await result(read(undefined, { swing: undefined, operation: "SLIDING_TO_LEFT" }));
    expect(slide.doors[0]).toMatchObject({ swing: "none", leaves: [] });
  });

  it("names what stands in a keep-clear zone, and only there", async () => {
    const r = await result(read((ctx, level) => {
      building.furniture(ctx, { level, at: at(1500, 500), width: mm(400), depth: mm(400), height: mm(900), category: "casework", label: "In the swing" });
      building.furniture(ctx, { level, at: at(3000, 3000), width: mm(600), height: mm(740), label: "Clear of it" });
    }));
    const swing = r.keepOut.find((k) => k.source === "door_swing")!;
    const names = (ids: readonly string[]) => ids.map((id) => r.obstructions.find((o) => o.id === id)?.label);
    expect(names(swing.standing)).toEqual(["In the swing"]);
    expect(r.obstructions.map((o) => o.label)).toEqual(expect.arrayContaining(["In the swing", "Clear of it", "C-1"]));
  });

  it("leaves out a door that isn't on the room's edge", async () => {
    const r = await result(read((ctx, level) => {
      // A second room east of the first, with a door in its own far wall.
      const east = building.walls(ctx, { level, points: [at(6000, 0), at(9000, 0), at(9000, 4000), at(6000, 4000)], thickness: mm(200), height: mm(2700) });
      building.door(ctx, { wall: east.element(2), along: mm(2000), width: mm(900), height: mm(2100), mark: "D-9" });
    }));
    expect(r.doors.map((d) => d.mark)).toEqual(["D-1"]);
  });

  it("reads a narrower band and a shallower clear path when asked", async () => {
    // The 740 mm table drops out of a band from 800 mm up.
    const r = await result(read((ctx, level) => { building.furniture(ctx, { level, at: at(3000, 3000), width: mm(600), height: mm(740), label: "Table" }); }, {},
      { space: "101", floorClearance: mm(800), height: mm(2000), approach: units.in(36) }));
    expect(r.obstructions.map((o) => o.label)).not.toContain("Table");
    expect(units.in_(r.band.bottom, "mm")).toBe(800);
    expect(units.in_(r.approach, "in")).toBeCloseTo(36, 6);
  });

  it.each([
    ["an unknown room", { space: "999" }, /no space "999"/],
    ["an empty room reference", { space: "" }, /needs a space/],
    ["an unknown option", { space: "101", width: mm(1) }, /width/],
    ["a band upside down", { space: "101", floorClearance: mm(2000), height: mm(1000) }, /height must be above floorClearance/],
    ["a zero approach", { space: "101", approach: mm(0) }, /approach must be above zero/],
    ["a number for a length", { space: "101", height: 2000 }, /height is a length/],
  ])("refuses %s", async (_, spec, message) => {
    await expect(run(read(undefined, {}, spec))).rejects.toThrow(message);
  });

  it("withholds layout constraints in the script and form when a traced room opens", async () => {
    const made = await run(defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      const level = building.level(ctx, { name: "Ground", elevation: mm(0) });
      const walls = building.walls(ctx, { level, points: [at(0, 0), at(6000, 0), at(6000, 4000), at(0, 4000)], closed: true, thickness: mm(200), height: mm(2700) });
      building.door(ctx, { wall: walls.element(1), along: mm(1500), width: mm(900), height: mm(2100), mark: "D-1", swing: "inward" });
      building.spaceInWalls(ctx, { id: "office", level, number: "101", inside: at(2500, 2000) });
    } }));
    if (made.kind !== "edits") throw new Error(JSON.stringify(made));
    const closed = withUpgradePolicy(() => true, () => made.batches.reduce<ModelState>((m, cmd) => {
      const result = executeCommand(m, cmd);
      if (!result.ok) throw new Error(result.error.message);
      return result.model;
    }, empty));
    const inspect = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      ctx.report("Room", building.roomConstraints(ctx, { space: "office" }));
    } });
    const kind = "architecture.room_constraints";
    const form = (model: ModelState) => evaluateFormSchedule(model, { kind, elementId: "office", template: builtinFormTemplate(kind) });
    expect(await run(inspect, closed)).toMatchObject({ report: [{ value: { number: "101", complete: true } }] });
    expect(form(closed).grid.rows.some(row => row[0] === "KEEP CLEAR" && row[3] === "clear")).toBe(true);
    const east = Object.values(closed.elements).find(el => el.kind === "wall" && el.start.x === 6000 && el.end.x === 6000);
    if (!east) throw new Error("Missing east wall");
    const moved = withUpgradePolicy(() => true, () => executeCommand(closed, { type: "move_wall", wallId: east.id, delta: { x: 1000, y: 0 }, disjoin: true }));
    if (!moved.ok) throw new Error(moved.error.message);
    expect(moved.model.elements["office"]).toMatchObject({ bounds: { kind: "bounded", open: expect.anything(), outline: expect.any(Array) } });
    await expect(run(inspect, moved.model)).rejects.toThrow(/no longer closed/);
    expect(form(moved.model)).toMatchObject({ problem: expect.stringMatching(/no longer closed/), grid: { rows: [] } });
  });

  it("refuses a room with no outline, and two rooms with one number", async () => {
    const noOutline = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
      building.space(ctx, { level, number: "102", name: "Undrawn" });
      building.roomConstraints(ctx, { space: "102" });
    } });
    await expect(run(noOutline)).rejects.toThrow(/has no outline/);
    await expect(run(read((ctx) => {
      const upper = building.level(ctx, { name: "Level 2", elevation: mm(3000) });
      building.space(ctx, { level: upper, number: "101", name: "Twin", outline: [at(0, 0), at(1000, 0), at(1000, 1000)] });
    }))).rejects.toThrow(/2 spaces are numbered "101"/);
  });

  it("refuses to answer from part of a model", async () => {
    const made = await run(read());
    if (made.kind !== "edits") throw new Error(JSON.stringify(made));
    const built = withUpgradePolicy(() => true, () => made.batches.reduce<ModelState>((m, cmd) => {
      const r = executeCommand(m, cmd);
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    }, empty));
    const part = defineScript({ kind: "layout", reads: { kinds: ["space"] }, parameters: {}, run(ctx) { building.roomConstraints(ctx, { space: "101" }); } });
    await expect(run(part, built)).rejects.toThrow("reads: { all: true }");
  });

  it("runs its example: 15 desks, each with a 36 in. route, none in a keep-clear zone", async () => {
    const out = await run(deskLayout);
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    const [constraints, routes, zones, doors] = out.report ?? [];
    expect(constraints?.value).toMatchObject({ doors: ["D-1: in", "D-2: out"], windows: ["W-1"], obstructions: ["C-1 (column)"], keepOut: ["D-1 swing", "D-1 clear path", "D-2 clear path"], complete: true });
    expect(routes?.label).toBe("Every desk has a 36 in. route to an exit: yes");
    expect(routes?.value).toMatchObject({ desks: 15, reached: 15, noRoute: [] });
    expect(zones?.value).toEqual([]);
    expect(doors?.value).toEqual([]);
  });

  it("binds the washroom example to its own space even if another floor already uses WR-1", async () => {
    const setup = await run(defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const upper = building.level(ctx, { name: "Upper floor", elevation: mm(4000) });
        building.space(ctx, { level: upper, number: "WR-1", name: "Existing", outline: [at(0, 0), at(900, 0), at(0, 900)] });
      },
    }));
    if (setup.kind !== "edits") throw new Error(JSON.stringify(setup));
    const model = withUpgradePolicy(() => true, () => setup.batches.reduce<ModelState>((m, cmd) => {
      const r = executeCommand(m, cmd);
      if (!r.ok) throw new Error(r.error.message);
      return { ...r.model, revision: (m.revision + 1) as Revision };
    }, empty));
    const out = await run(washroomLayout, model);
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    expect(out.report?.[0]?.value).toMatchObject({ room: "WR-1 Washroom", complete: true });
    expect(out.report?.[3]?.value).toMatchObject({ fixtures: 5, reached: 5 });
  });

  it("runs its washroom example: five fixtures past the door's swing, each with its clear floor and a 36 in. route", async () => {
    const out = await run(washroomLayout);
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    const [constraints, placed, floors, routes, doors] = out.report ?? [];
    expect(constraints?.value).toMatchObject({ doors: ["D-1: in"], windows: ["W-1"], obstructions: ["PR-1 (column)"], keepOut: ["D-1 swing", "D-1 clear path"], complete: true });
    expect(placed?.value).toEqual({ placed: ["WC-1", "WC-2", "WC-3", "L-1", "L-2"], skipped: [] });
    expect(floors?.label).toBe("Every fixture keeps its clear floor: yes");
    expect(floors?.value).toMatchObject({ blocked: [], inDoorZones: [] });
    expect((floors?.value as { zones: string[] }).zones).toHaveLength(5);
    expect(routes?.label).toBe("Every fixture has a 36 in. route to the door: yes");
    expect(routes?.value).toMatchObject({ fixtures: 5, reached: 5, noRoute: [] });
    expect(doors?.value).toEqual([]);
    // The door's swing and clear path push the first water closet east: no fixture stands west of the clear path's edge.
    const parts = out.batches.flatMap((b) => b.commands).filter((c) => c.type === "place_part");
    expect(parts).toHaveLength(5);
    const pathEdge = 660_000 + 1294;
    for (const p of parts) expect((p as { position: { x: number } }).position.x - 15 * 25.4).toBeGreaterThanOrEqual(pathEdge);
  });

  it("runs its plant room example: places AHU-1 and P-1 clear of door/column, passes technicalRoomFit and post-layout checks", async () => {
    const out = await run(plantRoomLayout);
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    const [constraints, placed, fit, clearances, routes, clashes] = out.report ?? [];
    expect(constraints?.value).toMatchObject({
      room: "PR-1 Plant room",
      doors: ["D-1: in"],
      obstructions: ["C-1 (column)"],
      keepOut: ["D-1 swing", "D-1 clear path"],
      complete: true,
    });
    expect(placed?.value).toHaveLength(2);
    expect(fit?.label).toBe("Technical room fit passes for PR-1: yes");
    expect(fit?.value).toMatchObject({
      variants: [
        {
          option: "Laid-out plant room (PR-1)",
          footprint: "inside_plan",
          inlets: [{ id: "in", status: "inside_plan" }],
          clearances: [
            { id: "service", status: "inside_plan" },
            { id: "headroom", status: "inside_plan" },
          ],
          removal: { status: "clear", doorWideEnough: true, blockedBy: [], reasons: [] },
        },
        {
          option: "Tight comparison alcove (PR-1-TIGHT)",
          removal: { status: "blocked" },
        },
      ],
    });
    expect(clearances?.label).toBe("Every equipment clearance stays empty: yes");
    expect(clearances?.value).toMatchObject({ blockedService: [], inDoorZones: [] });
    expect(routes?.label).toBe("Every equipment service front has a 36 in. route to D-1: yes");
    expect(routes?.value).toMatchObject({ equipment: 2, reached: 2, noRoute: [] });
    expect(clashes?.label).toBe("Level clash check clean: yes");
    expect(clashes?.value).toMatchObject({ errors: [], doorClearanceFindings: [] });
  });

  it("runs its layout comparison example: compares standard vs generous spacing and design options with no blended score", async () => {
    const out = await run(layoutCompare);
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    const [paramSets, verified, options] = out.report ?? [];
    expect(paramSets?.label).toBe("Layout parameter sets compared (no blended score)");
    const sets = (paramSets?.value as { sets: { option: string; stations: number; aisleMm: number; placedInPreview: boolean }[] }).sets;
    expect(sets).toHaveLength(2);
    const std = sets.find((s) => s.option === "standard")!;
    const gen = sets.find((s) => s.option === "generous")!;
    expect(std.stations).toBeGreaterThan(gen.stations);
    expect(gen.aisleMm).toBeGreaterThan(std.aisleMm);
    expect(std.placedInPreview).toBe(true);
    expect(gen.placedInPreview).toBe(false);
    expect(verified?.label).toBe("Placed layout (standard) verified: yes");
    expect(verified?.value).toMatchObject({ inKeepOut: [], doorClearanceFindings: [], clashErrors: [] });
    expect(options?.label).toBe("Design options compared via checks.compareOptions (no blended score)");
    expect(options?.value).toMatchObject({
      rows: [
        { option: "Baseline" },
        { option: "Triple glazing package" },
        { option: "Unpriced specialty glazing", firstCost: "not compared" },
      ],
      areaBrief: {
        title: "Studio layout area brief",
        program: [{ label: "Studio floor", status: "met" }],
      },
    });
  });
});
