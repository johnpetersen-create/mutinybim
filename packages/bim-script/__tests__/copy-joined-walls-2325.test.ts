/**
 * @jest-environment node
 *
 * `building.copyToLevels` with several joined walls (#2325): the copied
 * walls' ends the script is told about (`wallEnds`) are the joins the
 * applied model derives, and a joined wall left out is in `leftBehind`.
 */
import { DEFAULT_SETTINGS, executeCommand, lineJoinsOf, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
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

async function run(m: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", reads: READS, parameters: {}, run: body });
  const r = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "copy-joined-walls-test" });
  if (r.kind === "edits") return apply(m, r.batches);
  throw new Error(`unexpected script result ${r.kind}: ${JSON.stringify(r).slice(0, 400)}`);
}

const empty: ModelState = { modelId: "copy-joined-walls", revision: 0 as Revision, settings: DEFAULT_SETTINGS, elements: {}, connections: [] };

describe("building.copyToLevels with joined walls (#2325)", () => {
  it("reports each copied wall end as the applied model joins it", async () => {
    const ids: Record<string, string> = {};
    const setup = await run(empty, (ctx) => {
      const l1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      const l2 = building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(12) });
      const wall = (key: string, level: string, x0: number, y0: number, x1: number, y1: number) => {
        ids[key] = building.wall(ctx, { id: key, level, from: { x: ft(x0), y: ft(y0) }, to: { x: ft(x1), y: ft(y1) }, thickness: units.in(8), height: ft(10) });
      };
      wall("w-1j-n", l1, 0, 0, 20, 0);
      wall("w-1j-e", l1, 20, 0, 20, 14);
      wall("w-1j-s", l1, 20, 14, 0, 14);
      wall("w-1j-t", l1, 10, 14, 10, 6);
      wall("w-2j-core", l2, 0, 0, 0, 8);
    });
    let result: CopyToLevelsResult | undefined;
    const next = await run(setup, (ctx) => {
      result = building.copyToLevels(ctx, { ids: [ids["w-1j-n"], ids["w-1j-e"], ids["w-1j-s"]] as string[], levels: ["Level 2"], fromToken: "1j" });
    });
    const up = result?.copies[0];
    const copyOf = (key: string) => up?.ids[ids[key] as string] as string;
    expect(up?.wallEnds.filter((e) => e.rewired.length > 0).map((e) => [e.copyId, e.end, e.rewired])).toEqual([
      [copyOf("w-1j-n"), "end", [copyOf("w-1j-e")]],
      [copyOf("w-1j-e"), "start", [copyOf("w-1j-n")]],
      [copyOf("w-1j-e"), "end", [copyOf("w-1j-s")]],
      [copyOf("w-1j-s"), "start", [copyOf("w-1j-e")]],
    ]);
    expect(up?.wallEnds.find((e) => e.met.length > 0)).toMatchObject({ copyId: copyOf("w-1j-n"), end: "start", met: [ids["w-2j-core"]] });
    for (const e of up?.wallEnds ?? []) {
      const solved = lineJoinsOf(next.elements, e.copyId)?.cleanups.find((c) => c.end === e.end);
      expect([solved?.style, [...(solved?.with ?? [])].sort()]).toEqual([e.style, [...e.rewired, ...e.met].sort()]);
    }
    expect(result?.leftBehind).toEqual([expect.objectContaining({ id: ids["w-1j-t"], kind: "joined_wall", sourceId: ids["w-1j-s"] })]);
  });
});
