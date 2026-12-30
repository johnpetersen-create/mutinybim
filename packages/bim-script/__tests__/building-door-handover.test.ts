/**
 * @jest-environment node
 *
 * `building.doorHandover` (#2324, later step 2): the door handover review on
 * `building.ratings`. Each door's schedule RATING cell, its ratings, its
 * wall's and the wall type's, and the recorded building code, side by side,
 * with notes in words. No model revision or record id is pinned: it reads
 * the model the script has.
 *
 * Fails before the change: `building.doorHandover` didn't exist.
 */
import { DEFAULT_SETTINGS, ELEMENT_TYPES_FEATURE, GRAPH_DETERMINATIONS_FEATURE, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

beforeAll(() => installFirstPartyAddOns());

const empty: ModelState = { modelId: "door-handover-script", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const FEATURES = [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE, ELEMENT_TYPES_FEATURE, GRAPH_DETERMINATIONS_FEATURE];

function draw(ctx: ScriptContext): { readonly wall: string; readonly d1: string; readonly d2: string } {
  building.level(ctx, { name: "Level 1", elevation: units.ft(0), id: "L1" });
  ctx.edit({ type: "create_element_type", typeId: "wt-1h", name: "Partition 1 h STC 50", forKinds: ["wall"], values: { "arch.fire_resistance": 1, "architecture.acoustic_rating": "STC 50" } });
  ctx.edit({ type: "create_element_type", typeId: "dt-45", name: "HM door 45 min STC 50", forKinds: ["opening"], values: { "arch.fire_rating": "45 min", "architecture.acoustic_rating": "STC 50" } });
  const wall = building.wall(ctx, { id: "w1", level: "L1", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(20), y: units.ft(0) }, typeId: "wt-1h" });
  const d1 = building.door(ctx, { id: "d1", wall, along: units.ft(4), width: units.in(36), height: units.in(84), mark: "D1", typeId: "dt-45" });
  const d2 = building.door(ctx, { id: "d2", wall, along: units.ft(12), width: units.in(36), height: units.in(84), mark: "D2", fireRating: "90" });
  return { wall, d1, d2 };
}

async function run(body: (ctx: ScriptContext) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }, base: ModelState = empty) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: body });
  return runScript(script, { slice: sliceModel(base, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:building-door-handover" });
}

describe("building.doorHandover", () => {
  it("reads two doors in a 1-hour STC 50 wall and notes what to look at for each", async () => {
    const out = await run((ctx) => {
      const { d1, d2 } = draw(ctx);
      ctx.edit({ type: "record_determination", determinationId: "det-ibc", subject: { kind: "model" }, key: "code_of_record.building", value: "IBC 2021", edition: "2021", reasoning: "Test record.", decidedBy: "Test", confidence: "high" });
      ctx.report("review", building.doorHandover(ctx, [d1, d2]));
      ctx.report("one", building.doorHandover(ctx, d1).length);
    });
    if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}: ${JSON.stringify(out)}`);
    const reports = Object.fromEntries((out.report ?? []).map((r) => [r.label, r.value])) as Record<string, unknown>;
    const [d1, d2] = reports.review as { mark: string; scheduleRating: string | null; code: unknown; wall: { typeName: string }; notes: string[] }[];
    expect(d1).toMatchObject({ mark: "D1", scheduleRating: "45-minute", code: { code: "IBC 2021", edition: "2021" }, wall: { typeName: "Partition 1 h STC 50" } });
    expect(d1!.notes).toEqual(['Door D1 is 45-minute in a 1-hour wall "Partition 1 h STC 50": check the door rating IBC 2021 gives for that wall.']);
    expect(d2!.scheduleRating).toBe("90 (not read)");
    expect(d2!.notes).toEqual([
      'The door schedule prints "90" for D2, which does not read as a fire rating.',
      'Door D2 has no fire rating in a 1-hour wall "Partition 1 h STC 50".',
      "Sound transmission class: door D2 not rated, wall STC 50.",
    ]);
    expect(reports.one).toBe(1);
  });

  it("refuses a wall id, an empty list and a partial read", async () => {
    await expect(run((ctx) => { building.doorHandover(ctx, draw(ctx).wall); })).rejects.toThrow(/building\.doorHandover: "[^"]+" is a wall, not a door\./);
    await expect(run((ctx) => { draw(ctx); building.doorHandover(ctx, []); })).rejects.toThrow("building.doorHandover: pass a door id or a list of door ids.");
    await expect(run((ctx) => { draw(ctx); building.doorHandover(ctx, new Array<string>(2)); })).rejects.toThrow("building.doorHandover: pass a door id or a list of door ids.");
    // A partial read can leave out what the review compares, so it is refused rather than read as "none".
    const saved = twoLevels();
    saved.ok({ type: "create_view", viewId: "v-plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1" } });
    await expect(run((ctx) => { building.doorHandover(ctx, draw(ctx).d1); }, { levels: true, kinds: ["wall", "opening", "element_type"] }, saved.head))
      .rejects.toThrow("building.doorHandover needs a complete working model.");
  });
});
