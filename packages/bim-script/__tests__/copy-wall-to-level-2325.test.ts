/**
 * @jest-environment node
 *
 * `building.copyToLevels` with a wall and the doors and windows chosen in it
 * (#2325): what the script reports (ids, stations, sills, left behind) is what
 * the applied edit writes.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Opening, type Revision, type Wall } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, runScript, sliceModel, units, type CopyToLevelsResult, type ScriptContext } from "../src";

const ft = units.ft;
const READS = { levels: true, kinds: ["wall", "opening", "part", "element_type", "drawing_item"] };

function apply(m: ModelState, cmds: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let cur = m;
    for (const c of cmds) {
      const r = executeCommand(cur, c);
      if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
      cur = { ...r.model, revision: (cur.revision + 1) as Revision };
    }
    return cur;
  });
}

async function run(m: ModelState, body: (ctx: ScriptContext) => void, reads: typeof READS & { ids?: string[] } = READS): Promise<ModelState> {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: body });
  const r = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "copy-wall-test" });
  if (r.kind === "edits") return apply(m, r.batches);
  throw new Error(`unexpected script result ${r.kind}: ${JSON.stringify(r).slice(0, 400)}`);
}

const empty: ModelState = { modelId: "copy-wall", revision: 0 as Revision, settings: DEFAULT_SETTINGS, elements: {}, connections: [] };

describe("building.copyToLevels with walls (#2325)", () => {
  it("reports the ids, stations, sills and left-behind openings the edit writes", async () => {
    const setup = await run(empty, (ctx) => {
      const l1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(12) });
      const wall = building.wall(ctx, { id: "w-1c", level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(24), y: ft(0) }, thickness: units.in(8), height: ft(10) });
      building.door(ctx, { id: "d-1c-1", wall, along: ft(4), width: units.in(36), height: units.in(84), mark: "1C-D1" });
      building.window(ctx, { id: "win-1c-1", wall, along: ft(12), width: units.in(48), height: units.in(48), sill: ft(3), mark: "1C-W1" });
      building.window(ctx, { id: "win-1c-2", wall, along: ft(20), width: units.in(36), height: units.in(48), sill: ft(3), mark: "1C-W2" });
    });
    const wallId = Object.values(setup.elements).find((el) => el.kind === "wall")?.id as string;
    // A partial wall read used to say nothing stayed behind, even with an unselected window.
    await expect(run(setup, (ctx) => {
      building.copyToLevels(ctx, { ids: [wallId], levels: ["Level 2"], fromToken: "1c" });
    }, { levels: true, kinds: ["wall"] })).rejects.toThrow(/opening.*part.*drawing_item/);
    let result: CopyToLevelsResult | undefined;
    const next = await run(setup, (ctx) => {
      result = building.copyToLevels(ctx, { ids: [wallId, "d-1c-1", "win-1c-1"], levels: ["Level 2"], fromToken: "1c" });
    });
    const up = result?.copies[0];
    expect(up?.levelName).toBe("Level 2");
    const copyWall = up?.ids[wallId] as string;
    expect(copyWall).toBe(wallId.replace("1c", "2c"));
    expect((next.elements[copyWall] as Wall).placement).toMatchObject({ levelId: "L2" });
    for (const o of up?.openings ?? []) {
      const written = next.elements[o.copyId] as Opening;
      expect([written.hostId, written.offset]).toEqual([copyWall, o.stationMm]);
      expect(o.copyId).toBe(up?.ids[o.sourceId]);
    }
    expect(up?.openings.map((o) => [o.copyId, Math.round(o.sillMm)])).toEqual([["d-2c-1", 0], ["win-2c-1", 914]]);
    expect(result?.leftBehind).toEqual([expect.objectContaining({ id: "win-1c-2", kind: "unselected_opening" })]);
    expect(next.elements["win-2c-2"]).toBeUndefined();

    // The copied wall now occupies this line on Level 2. Reading only the source by id hides that collision.
    const again = (ctx: ScriptContext) => void building.copyToLevels(ctx, { ids: [wallId], levels: [{ level: "Level 2", idMap: { [wallId]: "another-wall" } }] });
    await expect(run(next, again, { levels: true, kinds: ["opening", "part", "drawing_item"], ids: [wallId] })).rejects.toThrow(/wall.*reads.kinds/);
    await expect(run(next, again)).rejects.toThrow(/already on.*line/);
  });

  it("picks walls and openings by prefix", async () => {
    const setup = await run(empty, (ctx) => {
      const l1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(12) });
      const wall = building.wall(ctx, { id: "a-1c-w", level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(12), y: ft(0) }, thickness: units.in(8), height: ft(10) });
      building.door(ctx, { id: "a-1c-d", wall, along: ft(4), width: units.in(36), height: units.in(84) });
    });
    let result: CopyToLevelsResult | undefined;
    await run(setup, (ctx) => {
      result = building.copyToLevels(ctx, { prefixes: ["a-1c-"], levels: ["Level 2"], fromToken: "1c" });
    });
    expect(Object.values(result?.copies[0]?.ids ?? {}).sort()).toEqual(["a-2c-d", "a-2c-w-1"]);
    expect(result?.leftBehind).toEqual([]);
  });
});
