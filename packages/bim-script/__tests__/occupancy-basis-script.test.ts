// SPDX-License-Identifier: Apache-2.0
/** The kit's writers and reader for an entered occupant count and its reason, and the refusals of a value stored without one. */
import { SPACES_BUILTIN_USE_FEATURE, SPACES_OCCUPANTS_BASIS_FEATURE } from "@permitzip/bim-kernel";
import { bindModelPacks, PackSet } from "@permitzip/bim-pack";
import { MECHANICAL_PACK } from "@permitzip/bim-pack-mechanical";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { building, defineScript, mechanical, runScript, sliceModel, units, type ScriptContext } from "../src";

async function run<T>(body: (ctx: ScriptContext, room: string) => T, features: readonly string[] = [SPACES_BUILTIN_USE_FEATURE, SPACES_OCCUPANTS_BASIS_FEATURE]): Promise<T> {
  const model = createDemoModel();
  bindModelPacks(model.modelId, PackSet.create([MECHANICAL_PACK]));
  let out: { readonly value: T } | undefined;
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["space"] },
    parameters: {},
    run(ctx) {
      const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
      const room = building.space(ctx, { level: building.level(ctx, { name: "Upper", elevation: units.ft(40) }), number: "9", name: "Gym", use: "gym_play_area", outline: [at(0, 0), at(100, 0), at(100, 50), at(0, 50)] });
      out = { value: body(ctx, room) };
    },
  });
  await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "occupancy-basis-test" });
  if (!out) throw new Error("the script didn't run");
  return out.value;
}

const BASIS = { source: "statistical_data", justification: "Three years of class counts", reference: "Study 2" } as const;

describe("building.occupancy and occupantsBasis", () => {
  it("reads the table count, then the entered one with its reason, then the table count again once cleared", async () => {
    const [table, entered, cleared] = await run((ctx, room) => {
      const read = () => building.occupancy(ctx, [room])[0];
      const first = read();
      building.editSpace(ctx, room, { occupants: 20, occupantsBasis: BASIS });
      const second = read();
      building.editSpace(ctx, room, { occupants: null });
      return [first, second, read()];
    });
    expect(table).toMatchObject({ relation: "table", tablePeople: 35, designPeople: 35, needsApproval: false });
    expect(entered).toMatchObject({ relation: "below", tablePeople: 35, designPeople: 20, basis: BASIS, approval: "required", needsApproval: true });
    expect(cleared).toEqual(table);
  });

  it("on a server that can't store the reason, the count alone still goes and the reason is refused in words", async () => {
    const count = await run((ctx, room) => { building.editSpace(ctx, room, { occupants: 20 }); return building.occupancy(ctx, [room])[0]; }, []);
    expect(count).toMatchObject({ designPeople: 20, basis: null, statement: expect.stringContaining("No justification recorded.") });
    await expect(run((ctx, room) => building.editSpace(ctx, room, { occupants: 20, occupantsBasis: BASIS }), [])).rejects.toThrow("can't store yet why a number of people was typed");
  });

  it("lists every space it read when no ids are given, and names an id that isn't one", async () => {
    expect(await run((ctx) => building.occupancy(ctx).some((o) => o.label === "9 Gym"))).toBe(true);
    await expect(run((ctx) => building.occupancy(ctx, ["nope"]))).rejects.toThrow('"nope" isn\'t a space this script read');
  });

  it("refuses a reason with no count, and Ez or D out of range or without a reason", async () => {
    await expect(run((ctx, room) => building.editSpace(ctx, room, { occupantsBasis: BASIS }))).rejects.toThrow(/count/);
    await expect(run((ctx, room) => mechanical.setAirDistribution(ctx, room, { heating: { value: 0.8, reason: " " } }))).rejects.toThrow("give the reason");
    await expect(run((ctx, room) => mechanical.setAirDistribution(ctx, room, { cooling: { value: 1.5, reason: "x" } }))).rejects.toThrow("isn't from 0.5 to 1.2");
    await expect(run((ctx, room) => mechanical.setAirDistribution(ctx, room, {}))).rejects.toThrow("give cooling, heating or both");
    await expect(run((ctx) => mechanical.setOccupantDiversity(ctx, "any", { value: 0, reason: "x" }))).rejects.toThrow("isn't above 0 and at most 1");
  });
});
