/**
 * @jest-environment node
 *
 * `electrical.insertDisconnect` and `ratingA` (#1318): the rating sizes the switch and never
 * changes the breaker of a circuit the unit already has, and `notes` says what to check.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, asRevision, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import {
  building, defineScript, electrical, equipment, runScript, sliceModel, units,
  type InsertDisconnectResult, type InsertDisconnectSpec, type ScriptContext,
} from "@permitzip/bim-script";

installFirstPartyAddOns();

const features = new Set<string>(SERVER_FEATURES);
const EMPTY: ModelState = { modelId: "disconnect-ratings", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

interface Outcome {
  readonly before: string[];
  readonly after: string[];
  readonly results: InsertDisconnectResult[];
  /** Breaker or link rating by link id. */
  readonly ratings: Record<string, number | undefined>;
}

const check = (ctx: ScriptContext) =>
  ctx.read<{ items: { severity: string; says: string }[] }>("electrical.check", { nec_edition: "2023" }).items.map((i) => `${i.severity}: ${i.says}`);

/** 5-ton units (20 A maximum overcurrent protection) on one 480 V panel, one 20 A circuit per group; the first of each group gets a switch. */
async function insert(groups: readonly (readonly string[])[], spec: InsertDisconnectSpec, breakerA = 20): Promise<Outcome> {
  let outcome: Outcome | undefined;
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["service_link"] },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
      const panel = equipment.place(ctx, { level, type: "builtin:panelboard-225-480@3", at: { x: units.ft(0), y: units.ft(0) }, mark: "HP-1" });
      const firsts = groups.map((marks, g) => {
        const placed = marks.map((mark, n) => equipment.place(ctx, { level, type: "builtin:rtu-5-ton@1", at: { x: units.ft(20 * g), y: units.ft(20 + 20 * n) }, mark }));
        ctx.edit({
          type: "create_service_link", linkId: `ckt-${g}`, sourceId: panel.id, positions: [1, 3, 5].map((p) => p + 6 * g),
          members: placed.map((p) => ({ elementId: p.id })), electrical: { ratingA: breakerA },
        });
        return placed[0]!;
      });
      const before = check(ctx);
      const results = firsts.map((unit) => electrical.insertDisconnect(ctx, unit, spec));
      const ratings = Object.fromEntries(ctx.model.ofKind("service_link").map((l) => [l.id, l.electrical?.ratingA]));
      outcome = { before, after: check(ctx), results, ratings };
    },
  });
  await withUpgradePolicy((f) => features.has(f), () =>
    runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:disconnect-ratings" }));
  if (!outcome) throw new Error("The script did not finish");
  return outcome;
}

describe("electrical.insertDisconnect ratingA (#1318)", () => {
  it("keeps a 20 A breaker whether the unit was alone or shared its circuit", async () => {
    const { results: [alone, shared], ratings, after } = await insert([["RTU-1"], ["RTU-2", "RTU-3"]], { ratingA: 30 });
    expect(alone).toMatchObject({ typeId: "builtin:disconnect-nf-30-480@1", upstreamLinkId: "ckt-0", notes: [] });
    expect(ratings["ckt-0"]).toBe(20);

    expect(shared!.typeId).toBe("builtin:disconnect-nf-30-480@1");
    expect(shared!.upstreamLinkId).not.toBe("ckt-1");
    expect(ratings[shared!.upstreamLinkId!]).toBe(20);
    expect(ratings["ckt-1"]).toBe(20);
    expect(shared!.notes).toEqual(["RTU-2 shared circuit HP-1-7,9,11. It is now on its own 20 A circuit through SD-RTU-2."]);
    expect(after).toEqual([]);
  });

  it("sizes the switch for the breaker it keeps when a unit leaves a shared circuit", async () => {
    const { results: [moved], ratings } = await insert([["RTU-1", "RTU-2"]], { ratingA: 30 }, 40);
    expect(ratings[moved!.upstreamLinkId!]).toBe(40);
    expect(moved!.typeId).toBe("builtin:disconnect-nf-60-480@1");
  });

  it.each([
    { ratingA: 30, notes: ["SD-RTU-1 has 40 A fuses, above the 30 A for RTU-1. Check them against its nameplate, or pass typeId with the fuses it needs."] },
    { ratingA: 60, notes: ["SD-RTU-1 has 40 A fuses, below the 60 A for RTU-1. Check them against its nameplate, or pass typeId with the fuses it needs."] },
    { ratingA: 40, notes: [] },
  ])("says when the fuses differ from $ratingA A", async ({ ratingA, notes }) => {
    const { results: [fused], ratings } = await insert([["RTU-1"]], { ratingA, fused: true });
    expect(fused).toMatchObject({ typeId: "builtin:disconnect-fused-60-480@1", notes });
    expect(ratings["ckt-0"]).toBe(20);
  });

  it("the circuit and rating in the reference example pass electrical.check before and after", async () => {
    const { before, after } = await insert([["RTU-1"]], { ratingA: 30 });
    expect({ before, after }).toEqual({ before: [], after: [] });
  });
});
