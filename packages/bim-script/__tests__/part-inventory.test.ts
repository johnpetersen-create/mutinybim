// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, equipment, runScript, sliceModel, units, type ScriptContext } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";

installFirstPartyAddOns();
const cold = "domestic_cold_water", hot = "domestic_hot_water";
const drain = "builtin:plumbing-floor-drain@1", basin = "builtin:plumbing-lavatory@1";

async function run(read: (ctx: ScriptContext) => void, complete = true) {
  const model: ModelState = { modelId: "inventory", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  // Leave a real record out of the levels-only slice. An empty model would still be complete.
  const seeded = executeCommand(model, { type: "create_space", spaces: [{ spaceId: "room", name: "Room", number: "1" }] });
  if (!seeded.ok) throw new Error(seeded.error.message);
  const script = defineScript({
    kind: "layout", reads: complete ? { all: true } : { levels: true }, parameters: {},
    run(ctx) {
      if (complete) {
        const level = building.level(ctx, { name: "Sample", elevation: units.ft(0) });
        const place = (type: string, mark: string, x: number) => equipment.place(ctx, {
          id: "item-" + x, type, level, mark, at: { x: units.ft(x), y: units.ft(3) },
        });
        place("builtin:plumbing-hose-bibb@1", "HB", 1);
        place(drain, "FD", 4);
        place(basin, "L", 7);
        place(drain, "L", 10); // Second scheduled basin is represented by a waste-only part.
        place("builtin:supply-diffuser-10@1", "S", 13);
        const old = place(basin, "L", 16);
        ctx.edit({ type: "set_element_phases", ids: [old.id], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
      }
      read(ctx);
      ctx.label("Check inventory");
    },
  });
  await runScript(script, { slice: sliceModel(seeded.model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:inventory" });
}

it("counts repeated marks but checks required services on each part before routing", async () => {
  await run(ctx => {
    const report = checks.partInventory(ctx, { by: "mark", rows: [
      { key: "HB", quantity: 1, services: [cold] },
      { key: "FD", quantity: 1, services: ["sanitary"] },
      { key: "L", quantity: 2, services: [cold, hot, "sanitary"] },
      { key: "S", quantity: 1, services: ["supply_air"] },
      { key: "HB-2", quantity: 1, services: [cold] },
    ] });
    expect(report).toMatchObject({ phaseId: "phase-new", matches: false, rows: [
      { key: "HB", placed: 1, matches: true },
      { key: "FD", placed: 1, matches: true },
      { key: "L", placed: 2, deficient: 1, missing: [{ partId: "item-10", services: [cold, hot] }], matches: false },
      { key: "S", placed: 1, matches: true },
      { key: "HB-2", placed: 0, matches: false },
    ] });
  });
});

it("checks exact quantities by type without counting demolished parts or double-counting a port", async () => {
  await run(ctx => {
    const row = { key: basin, quantity: 1, services: [hot, cold, "sanitary"] };
    expect(checks.partInventory(ctx, { by: "typeId", rows: [row] }).matches).toBe(true);
    expect(checks.partInventory(ctx, { by: "typeId", rows: [
      { key: drain, quantity: 1, services: ["sanitary"] },
      { ...row, services: [hot, hot] },
    ] }).rows).toMatchObject([
      { placed: 2, deficient: 0, matches: false },
      { placed: 1, missing: [{ partId: "item-7", services: [hot] }], matches: false },
    ]);
  });
});

it("separates a wall cap and a water closet with the same mark by the requested category", async () => {
  await run(ctx => {
    const level = building.level(ctx, { name: "Other", elevation: units.ft(12) });
    for (const [x, type] of ["builtin:plumbing-wc-flush-tank@1", "builtin:wall-cap-6@1"].entries()) {
      equipment.place(ctx, { level, type, mark: "WC-1", at: { x: units.ft(10 * x), y: units.ft(2) } });
    }
    const rows = [{ key: "WC-1", quantity: 1, services: [cold, "sanitary"] }];
    expect(checks.partInventory(ctx, { by: "mark", rows }).rows[0]).toMatchObject({ placed: 2, deficient: 1 });
    expect(checks.partInventory(ctx, { by: "mark", category: "plumbing_fixture", rows }).matches).toBe(true);
  });
});

it("refuses a partial model, ambiguous keys and fractional counts", async () => {
  const row = { key: "L", quantity: 2, services: [cold] };
  await expect(run(ctx => checks.partInventory(ctx, { by: "mark", rows: [row] }), false)).rejects.toThrow(/complete working model/);
  await run(ctx => {
    expect(() => checks.partInventory(ctx, { by: "mark", rows: [row, row] })).toThrow(/one row/);
    expect(() => checks.partInventory(ctx, { by: "mark", rows: [{ ...row, quantity: 0.5 }] })).toThrow(/quantity/);
  });
});
