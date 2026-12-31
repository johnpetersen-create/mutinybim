/** @jest-environment node */
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { asElementId, DEFAULT_SETTINGS, floorRoomCoverage, HOST_VOID_POINT, type BimElement, type Level, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, runScript, sliceModel, units, type FloorRoomCoverage, type ScriptDefinition } from "../src";

/**
 * building.floorRoomCoverage with an area budget (#2322): the slab's net plan
 * area against a target for each room and a reserve. An 80 m² floor with a
 * 48 m² office, a 20 m² store, and a booth astride the wall between them in the
 * south, plus a loft room on another level.
 */
const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

const rect = (x0: number, x1: number, y0: number, y1: number) =>
  ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const).map(([x, y]) => ({ x: units.mm(x), y: units.mm(y) }));
const m2 = (v: number) => units.of("area", v, "m2");

async function seed(): Promise<ModelState> {
  const empty: ModelState = { modelId: "budget", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const ground = building.level(ctx, { id: "ground", name: "Ground", elevation: units.mm(0) });
      const upper = building.level(ctx, { id: "upper", name: "Upper", elevation: units.mm(3000) });
      // 10 x 8 m less a 2 x 2 m stair opening in the store: 76 m² net.
      building.floor(ctx, { id: "floor", level: ground, points: rect(0, 10000, 0, 8000), holes: [rect(7000, 9000, 3000, 5000)], thickness: units.mm(200) });
      building.room(ctx, { id: "office", level: ground, name: "Office", number: "101", outline: rect(0, 6000, 0, 8000) });
      building.room(ctx, { id: "store", level: ground, name: "Store", number: "102", outline: rect(6000, 10000, 0, 5000) });
      // Half the booth lies inside the office, half in the store: 4 m² claimed twice.
      building.room(ctx, { id: "booth", level: ground, name: "Booth", number: "103", outline: rect(5000, 7000, 0, 2000) });
      building.room(ctx, { id: "loft", level: upper, name: "Loft", number: "201", outline: rect(0, 4000, 0, 4000) });
    },
  });
  let built: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, script), { features: SERVER_FEATURES, pictures: false, onAfterEdits(model) { built = model; } });
  if (!checked.ok || !built) throw new Error("The budget fixture didn't build.");
  return built;
}

type Options = Parameters<typeof building.floorRoomCoverage>[3];
async function run(model: ModelState, roomIds: readonly string[], options?: Options): Promise<FloorRoomCoverage> {
  const script = defineScript({
    kind: "layout",
    reads: { ids: ["floor", ...roomIds], levels: true },
    parameters: {},
    run(ctx) { ctx.report("Budget", building.floorRoomCoverage(ctx, "floor", roomIds, options)); },
  });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error("Expected a report.");
  expect(output.batches).toEqual([]);
  return output.report?.[0]?.value as FloorRoomCoverage;
}

let model: ModelState;
beforeAll(async () => { model = await seed(); });

const budgetOf = (read: FloorRoomCoverage) => {
  if (read.status !== "checked") throw new Error(read.reason);
  if (!read.budget) throw new Error("Expected a budget.");
  return read.budget;
};
const values = (b: ReturnType<typeof budgetOf>) => b.rooms.map((r) => [r.roomId, r.target?.value, r.modelled?.value, r.difference?.value]);

it("is within when the targets and reserve fit, and gives each room's target, modeled area on the slab and difference", async () => {
  const read = await run(model, ["office", "store"], { budget: { targets: [{ roomId: "office", area: m2(45) }, { roomId: "store", area: m2(22) }], reserve: m2(8) } });
  const b = budgetOf(read);
  expect(b).toMatchObject({
    status: "within", floorArea: { kind: "area", value: 76 }, targetArea: { value: 67 }, reserve: { value: 8 },
    roomsWithoutTarget: [], targetsWithoutRoom: [], reasons: [],
  });
  expect(b.unprogrammedArea.value).toBeCloseTo(1, 9);
  // The store is 20 m² in plan, but 4 m² of it is over the stair opening.
  expect(values(b)).toEqual([["office", 45, 48, 3], ["store", 22, 16, -6]]);
  // The coverage read is unchanged by the budget.
  const { budget: _, ...plain } = read as Extract<FloorRoomCoverage, { status: "checked" }>;
  expect(plain).toEqual(await run(model, ["office", "store"]));
  expect(await run(model, ["office", "store"])).not.toHaveProperty("budget");
});

it("counts the shared part for each of two overlapping rooms", async () => {
  const b = budgetOf(await run(model, ["office", "store", "booth"], { budget: { targets: [
    { roomId: "office", area: m2(40) }, { roomId: "store", area: m2(16) }, { roomId: "booth", area: m2(4) },
  ] } }));
  expect(b.status).toBe("within");
  expect(values(b)).toEqual([["booth", 4, 4, 0], ["office", 40, 48, 8], ["store", 16, 16, 0]]);
});

it("is over allocated when the targets and reserve need more than the slab has, even with a room missing its target", async () => {
  const over = budgetOf(await run(model, ["office", "store"], { budget: { targets: [{ roomId: "office", area: m2(55) }, { roomId: "store", area: m2(22) }], reserve: m2(8) } }));
  expect(over).toMatchObject({ status: "over_allocated", unprogrammedArea: { value: -9 } });
  expect(over.reasons).toEqual([expect.stringContaining("need more area than the slab has")]);
  const both = budgetOf(await run(model, ["office", "store"], { budget: { targets: [{ roomId: "office", area: m2(80) }] } }));
  expect(both).toMatchObject({ status: "over_allocated", roomsWithoutTarget: ["store"] });
  expect(both.reasons).toHaveLength(2);
  // Exactly the floor is not over.
  expect(budgetOf(await run(model, ["office", "store"], { budget: { targets: [{ roomId: "office", area: m2(50) }, { roomId: "store", area: m2(16) }], reserve: m2(10) } })).status).toBe("within");
});

it("is underdetermined when a checked room has no target, or a target names a room not checked on this slab", async () => {
  const missing = budgetOf(await run(model, ["office", "store"], { budget: { targets: [{ roomId: "office", area: m2(45) }] } }));
  expect(missing).toMatchObject({ status: "underdetermined", roomsWithoutTarget: ["store"], targetsWithoutRoom: [] });
  expect(values(missing)).toEqual([["office", 45, 48, 3], ["store", undefined, 16, undefined]]);
  // The loft is on another level, and "lobby" is not among the rooms checked.
  const elsewhere = budgetOf(await run(model, ["office", "loft"], { budget: { targets: [
    { roomId: "office", area: m2(45) }, { roomId: "loft", area: m2(16) }, { roomId: "lobby", area: m2(5) },
  ] } }));
  expect(elsewhere).toMatchObject({ status: "underdetermined", roomsWithoutTarget: [], targetsWithoutRoom: ["lobby", "loft"] });
  expect(elsewhere.reasons).toEqual([expect.stringContaining("lobby, loft")]);
});

it("works with contact mode in the same options", async () => {
  const read = await run(model, ["office", "loft"], { mode: "horizontal_contact", budget: { targets: [{ roomId: "office", area: m2(48) }] } });
  expect(read).toMatchObject({ status: "checked", mode: "horizontal_contact", excluded: [{ roomId: "loft", code: "vertical_separation" }] });
  expect(budgetOf(read)).toMatchObject({ status: "within", rooms: [{ roomId: "office", difference: { value: 0 } }] });
});

it.each([
  [{}, "list of { roomId, area }"],
  [{ targets: "office" }, "list of { roomId, area }"],
  [{ targets: [{ area: m2(4) }] }, "needs the roomId"],
  [{ targets: [{ roomId: "office", area: m2(4) }, { roomId: "office", area: m2(5) }] }, "office has two targets"],
  [{ targets: [{ roomId: "office", area: units.mm(4) }] }, "must be an area"],
  [{ targets: [{ roomId: "office", area: m2(-1) }] }, "must be an area of zero or more"],
  [{ targets: [{ roomId: "office", area: { kind: "area", value: NaN } }] }, "must be an area"],
  [{ targets: [], reserve: 4 }, "reserve must be an area"],
  // Arithmetic would turn null into 0 and "40" into 40, so these must be refused before conversion.
  [{ targets: [], reserve: { kind: "area", value: null } }, "reserve must be an area"],
  [{ targets: [{ roomId: "office", area: { kind: "area", value: "40" } }] }, "must be an area"],
  [{ targets: [{ roomId: "office", area: { kind: "area", value: true } }] }, "must be an area"],
  [{ targets: [{ roomId: "office", area: { kind: "area", value: Infinity } }] }, "must be an area"],
  [{ targets: [{ roomId: "office", area: { ...m2(40), unit: "ft2" } }] }, "must be an area"],
  [{ targets: [], reserve: { ...m2(4), units: "ft2" } }, "reserve must be an area"],
  [{ targets: [{ roomId: "office", area: m2(1e302) }], reserve: m2(1e302) }, "total area"],
  [null, "Give the budget"],
])("stops the script on a malformed budget %p", async (budget, message) => {
  await expect(run(model, ["office"], { budget: budget as never })).rejects.toThrow(message);
});

it("the kernel read takes the budget directly and refuses a malformed one rather than reading without it", () => {
  const levels = Object.values(model.elements).filter((el): el is Level => el.kind === "level");
  expect(floorRoomCoverage(model.elements, "floor", ["office"], levels, "plan", undefined, { targets: [{ roomId: "office", area: m2(48) }] }))
    .toMatchObject({ status: "checked", budget: { status: "within" } });
  expect(floorRoomCoverage(model.elements, "floor", ["office"], levels, "plan", undefined, { targets: [{ roomId: "office", area: units.mm(1) }] } as never))
    .toMatchObject({ status: "not_checked", reason: expect.stringContaining("must be an area") });
  // A null reserve once read as zero and reported "within".
  expect(floorRoomCoverage(model.elements, "floor", ["office"], levels, "plan", undefined, { targets: [{ roomId: "office", area: m2(48) }], reserve: { kind: "area", value: null } } as never))
    .toMatchObject({ status: "not_checked", reason: expect.stringContaining("reserve must be an area") });
});

it("refuses a non-finite total from individually finite targets or a reserve", () => {
  const levels = Object.values(model.elements).filter((el): el is Level => el.kind === "level");
  const office = { roomId: "office", area: m2(1e302) };
  const store = { roomId: "store", area: m2(1e302) };
  for (const budget of [{ targets: [office, store] }, { targets: [office], reserve: store.area }]) {
    expect(floorRoomCoverage(model.elements, "floor", ["office", "store"], levels, "plan", undefined, budget))
      .toMatchObject({ status: "not_checked", reason: expect.stringContaining("total area") });
  }
  expect(floorRoomCoverage(model.elements, "floor", ["office"], levels, "plan", undefined, { targets: [office] }))
    .toMatchObject({ status: "checked", budget: { status: "over_allocated" } });
});

it("budgets against net-less-hosted-cut area and works with sloped horizontal_contact mode", () => {
  const levels = Object.values(model.elements).filter((el): el is Level => el.kind === "level");
  // "floor" is 76 m² net (80 minus 4 m² native hole in store). Adding a 6 m² hosted cut inside the office leaves 70 m² net,
  // reducing the office's modeled area from 48 m² to 42 m².
  const cutProfile = [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 2000 }, { x: 0, y: 2000 }];
  const shaft = { id: asElementId("shaft-1"), kind: "zz.shaft", version: 1, authoredRev: {}, hostId: "floor" } as unknown as BimElement;
  const pack = definePack({ id: "zz", name: "Budget shaft", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
    contribute(HOST_VOID_POINT, [{
      kind: "zz.shaft", label: "Shaft", hostKinds: ["slab"],
      voidOf: (el, host) => ({ elementId: el.id, hostId: host.id, role: "open", profile: cutProfile }),
    }]),
  ]);
  withPackSet(PackSet.create([pack]), () => {
    const read = floorRoomCoverage({ ...model.elements, "shaft-1": shaft }, "floor", ["office", "store"], levels, "plan", undefined, {
      targets: [{ roomId: "office", area: m2(42) }, { roomId: "store", area: m2(16) }],
      reserve: m2(12),
    });
    const b = budgetOf(read);
    expect(b.status).toBe("within");
    expect(b.floorArea.value).toBeCloseTo(70, 9);
    expect(b.unprogrammedArea.value).toBeCloseTo(0, 9);
    expect(values(b)).toEqual([["office", 42, 42, 0], ["store", 16, 16, 0]]);
  });

  // Sloped slab in horizontal_contact mode with a budget: matching sloped office counts, flat store is excluded.
  const floor = model.elements.floor;
  const office = model.elements.office;
  if (floor?.kind !== "slab" || floor.placement?.kind !== "area" || office?.kind !== "room") {
    throw new Error("expected floor and office elements");
  }
  const slope = { directionDeg: 0, rise: 0.05 };
  const slopedElements: ModelState["elements"] = {
    ...model.elements,
    floor: { ...floor, placement: { ...floor.placement, slope } },
    office: { ...office, placement: { kind: "area", levelId: floor.placement.levelId, outline: office.outline, offsetMm: 0, vertical: "bottom", slope } },
  };
  const slopedRead = floorRoomCoverage(slopedElements, "floor", ["office", "store"], levels, "horizontal_contact", undefined, {
    targets: [{ roomId: "office", area: m2(48) }],
    reserve: m2(28),
  });
  expect(slopedRead).toMatchObject({
    status: "checked",
    mode: "horizontal_contact",
    checkedRoomIds: ["office"],
    excluded: [expect.objectContaining({ roomId: "store", code: "vertical_separation" })],
  });
  const sb = budgetOf(slopedRead);
  expect(sb.status).toBe("within");
  expect(sb.floorArea.value).toBeCloseTo(76, 9);
  expect(sb.unprogrammedArea.value).toBeCloseTo(0, 9);
  expect(values(sb)).toEqual([["office", 48, 48, 0]]);
});
