/** @jest-environment node */
import { executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { defineScript, electrical, equipment, runScript, sliceModel, units, type ScriptContext } from "../src";

// Idea #242, first step: a rail with a circuit, and two heads mounted on it take the rail's circuit. Synthetic fixture:
// the reference building's panel L1 (208Y/120 V).

function apply(m: ModelState, cmds: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => cmds.reduce((cur, c) => {
    const r = executeCommand(cur, c);
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    return { ...r.model, revision: (cur.revision + 1) as Revision };
  }, m));
}

async function preview(model: ModelState, run: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["part", "part_type", "service_link", "service_catalog"] }, parameters: {}, run });
  return runScript(script, { slice: { ...sliceModel(model, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "sha256:supply-from-host" });
}

type Loads = { links: readonly { linkId: string; inventory: { va: number }; members: readonly { elementId: string; va: number; throughHost?: string }[] }[] };
type Check = { items: readonly { says: string; elementIds: readonly string[] }[] };

describe("electrical.supplyFromHost (idea #242)", () => {
  beforeAll(() => installFirstPartyAddOns());

  function base(): ModelState {
    const b = referenceDistribution();
    // A light places the fixture's light type once; the rail and heads reuse it.
    b.place("seed-light", "light", { voltage: 120, load_va: 0 }, "SEED", { x: 90_000, y: 90_000 });
    return b.head;
  }

  function layout(ctx: ScriptContext, supplied: boolean) {
    const rail = equipment.place(ctx, { level: "lvl-1", type: "type-light", at: { x: units.ft(60), y: units.ft(20) }, mark: "TR-1", id: "rail", values: { voltage: 120, load_va: 0 } });
    ctx.edit({ type: "create_service_link", linkId: "c-track", sourceId: "l1", positions: [21], members: [{ elementId: rail.id }], description: "Gallery track" });
    const heads = [-2, 2].map((dx, i) => equipment.place(ctx, {
      level: "lvl-1", type: "type-light", onPart: rail.id, at: { x: units.ft(60 + dx), y: units.ft(20) }, height: units.mm(-50),
      mark: `TH-${i + 1}`, id: `th-${i + 1}`, values: { voltage: 120, load_va: 50 },
    }));
    if (supplied) ctx.report("supplied", electrical.supplyFromHost(ctx, heads));
    ctx.report("loads", ctx.read("electrical.loads", { panel: "L1" }));
    ctx.report("check", ctx.read("electrical.check", {}));
  }

  it("two heads on a circuited rail take the rail's circuit: their load counts there and they are not on no circuit", async () => {
    const out = await preview(base(), (ctx) => layout(ctx, true));
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    expect(out.report?.find((r) => r.label === "supplied")?.value).toEqual(["th-1", "th-2"]);
    const loads = out.report?.find((r) => r.label === "loads")?.value as Loads;
    const track = loads.links.find((l) => l.linkId === "c-track");
    expect(track?.members.map((m) => [m.elementId, m.va, m.throughHost ?? null])).toEqual([["rail", 0, null], ["th-1", 50, "rail"], ["th-2", 50, "rail"]]);
    expect(track?.inventory.va).toBeCloseTo(100, 6);
    const check = out.report?.find((r) => r.label === "check")?.value as Check;
    expect(check.items.flatMap((i) => i.elementIds)).not.toContain("th-1");

    const saved = apply(base(), out.batches);
    expect(saved.elements["th-1"]).toMatchObject({ host: { kind: "part", elementId: "rail" }, values: { "electrical.supply_from_host": true } });
  });

  it("keeps the mount independent of the supply switch and lets a missing-host fixture be disconnected", async () => {
    const placed = await preview(base(), (ctx) => layout(ctx, true));
    if (placed.kind !== "edits") throw new Error("Missing track layout");
    const model = apply(base(), placed.batches);
    const changed = await preview(model, (ctx) => {
      electrical.supplyFromHost(ctx, "th-1", false);
      ctx.edit({ type: "move_elements", ids: ["rail"], delta: { x: 150, y: 0 } });
      ctx.report("loads", ctx.read("electrical.loads", { panel: "L1" }));
    });
    if (changed.kind !== "edits") throw new Error("Missing supply switch");
    const loads = changed.report?.[0]?.value as Loads;
    expect(loads.links.find((l) => l.linkId === "c-track")?.inventory.va).toBeCloseTo(50, 6);
    const after = apply(model, changed.batches);
    const original = model.elements["th-1"];
    if (original?.kind !== "part") throw new Error("Missing head");
    expect(after.elements["th-1"]).toMatchObject({
      position: { x: original.position.x + 150 }, host: original.host, values: { "electrical.supply_from_host": false },
    });
    const removed = apply(after, [{ type: "delete_elements", ids: ["rail"], policy: "disconnect" }]);
    await expect(preview(removed, (ctx) => { electrical.supplyFromHost(ctx, "th-2"); })).rejects.toThrow("Restore or replace rail");
    const clear = await preview(removed, (ctx) => { electrical.supplyFromHost(ctx, "th-2", false); });
    if (clear.kind !== "edits") throw new Error("Missing clear");
    expect(apply(removed, clear.batches).elements["th-2"]).toMatchObject({
      host: { kind: "part", elementId: "rail" }, values: { "electrical.supply_from_host": false },
    });
  });

  it("refuses a supply through an assigned rail that the head has not reached", async () => {
    const out = await preview(base(), (ctx) => layout(ctx, false));
    if (out.kind !== "edits") throw new Error("Missing layout");
    const model = apply(base(), [...out.batches, { type: "set_part_host", ids: ["th-1"], seat: false,
      host: { kind: "part", elementId: "rail", at: { x: 0, y: 0 }, heightMm: -50 } }]);
    await expect(preview(model, (ctx) => { electrical.supplyFromHost(ctx, "th-1"); })).rejects.toThrow("Seat TH-1");
  });

  it("without it the heads are loads on no circuit, and a part on no host is refused with what to do", async () => {
    const out = await preview(base(), (ctx) => layout(ctx, false));
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    const check = out.report?.find((r) => r.label === "check")?.value as Check;
    const open = check.items.find((i) => /on no circuit/.test(i.says));
    expect(open?.elementIds).toEqual(expect.arrayContaining(["th-1", "th-2"]));
    expect((out.report?.find((r) => r.label === "loads")?.value as Loads).links.find((l) => l.linkId === "c-track")?.inventory.va).toBeCloseTo(0, 6);

    await expect(preview(base(), (ctx) => { electrical.supplyFromHost(ctx, "seed-light"); }))
      .rejects.toThrow("SEED isn't mounted on another part, so it has no part to take its supply from. Place it with equipment.place({ onPart }) first.");
  });
});
