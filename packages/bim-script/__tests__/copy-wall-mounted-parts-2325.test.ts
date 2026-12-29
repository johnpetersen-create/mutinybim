/**
 * @jest-environment node
 *
 * `building.copyToLevels` with parts mounted on the copied wall (#2325): what
 * the script is told (`mountedParts`) is what the applied model holds, and a
 * mounted part left out is in `leftBehind`.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type PartInstance, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, equipment, runScript, sliceModel, units, type CopyToLevelsResult, type ScriptContext } from "../src";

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
  const r = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "copy-wall-mounted-test" });
  if (r.kind === "edits") return apply(m, r.batches);
  throw new Error(`unexpected script result ${r.kind}: ${JSON.stringify(r).slice(0, 400)}`);
}

const empty: ModelState = { modelId: "copy-wall-mounted", revision: 0 as Revision, settings: DEFAULT_SETTINGS, elements: {}, connections: [] };

describe("building.copyToLevels with wall-mounted parts (#2325)", () => {
  it.each([0, 250, -100])("reports mounted parts at the applied height (change of %d mm)", async (dzMm) => {
    let wallId = "";
    const setup = await run(empty, (ctx) => {
      const l1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(12) });
      const wall = wallId = building.wall(ctx, { id: "w-1k-n", level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(24), y: ft(0) }, thickness: units.in(6), height: ft(10) });
      for (const [n, along] of [[1, 9], [2, 15], [3, 21]] as const) {
        equipment.place(ctx, { id: `rec-1k-${n}`, level: l1, type: "builtin:duplex-receptacle@1", mark: `1K-R${n}`, height: units.in(18), onWall: { wall, along: ft(along), side: 1 } });
      }
    });
    let result: CopyToLevelsResult | undefined;
    const next = await run(setup, (ctx) => {
      result = building.copyToLevels(ctx, { ids: [wallId, "rec-1k-1", "rec-1k-2"], levels: [dzMm === 0 ? "Level 2" : { level: "Level 2", dzMm: units.mm(dzMm) }], fromToken: "1k", marks: "renumber" });
    });
    const up = result?.copies[0];
    const wallCopy = up?.ids[wallId];
    expect(wallCopy).toBe(wallId.replace("1k", "2k"));
    expect(up?.mountedParts.map((p) => [p.sourceId, p.copyId, p.hostId, p.mount, p.side])).toEqual([
      ["rec-1k-1", "rec-2k-1", wallCopy, "wall_face", 1],
      ["rec-1k-2", "rec-2k-2", wallCopy, "wall_face", 1],
    ]);
    for (const p of up?.mountedParts ?? []) {
      const copy = next.elements[p.copyId] as PartInstance;
      const src = setup.elements[p.sourceId] as PartInstance;
      expect(p.offsetMm).toBeCloseTo(src.offsetMm + dzMm);
      expect(copy.host).toEqual({ ...src.host, elementId: p.hostId });
      expect(copy.host?.kind === "wall_face" && copy.host.stationMm).toBe(p.stationMm);
      expect([copy.levelId, copy.offsetMm, copy.position, copy.rotationDeg]).toEqual(["L2", p.offsetMm, src.position, src.rotationDeg]);
    }
    expect((next.elements["rec-2k-1"] as PartInstance).mark).toBe("2K-R1");
    expect(up?.detached).toEqual([]);
    expect(result?.leftBehind).toEqual([expect.objectContaining({ id: "rec-1k-3", kind: "wall_mounted_part", sourceId: wallId })]);
    expect(next.elements["rec-2k-3"]).toBeUndefined();
  });
});
