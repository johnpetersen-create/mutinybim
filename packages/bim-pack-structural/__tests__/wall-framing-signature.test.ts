/**
 * @jest-environment node
 *
 * The saved-as-parts record of a framing set: a sha384 digest (the kernel's canonical JSON, RFC 8785) of what the
 * framing was worked out from, and the part count. It must read as current only when it matches, read as out of date
 * when the wall changes, never read an older 32-bit signature as current, read any damaged record as saved and out of
 * date (so the derived framing is never drawn over saved parts), and be replaced by saving again.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type ScriptOutput } from "@permitzip/bim-script";
import { FRAMING_KEYS, FRAMING_SAVED_MAX_LENGTH, readFramingSettings, savedFramingPartIds, wallFramingOf } from "../src";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE];
const { ft, in: inch, mm } = units;

const empty = (): ModelState => ({ modelId: "wall-framing-signature", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:wall-framing-signature" }));
  return { output, model: output.kind === "edits" ? apply(model, output.batches) : model };
}

/** A 16 ft 2x6 wall with a door, framed as F1. */
async function framed() {
  const { output, model } = await run(empty(), (ctx) => {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const wall = building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(16), y: ft(0) }, thickness: inch(5.5), height: ft(9) });
    building.wallOpening(ctx, { id: "D1", wall, along: ft(5), sill: mm(0), width: ft(3), height: inch(82), mark: "D1" });
    structural.frameWall(ctx, { wall, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1, id: "F1" });
    ctx.report("wall", wall);
  });
  return { model, wall: output.report?.find((r) => r.label === "wall")?.value as string };
}

const read = (m: ModelState) => {
  const r = wallFramingOf(m.elements, m.elements.F1!);
  if (!r) throw new Error("F1 unread");
  return r;
};
const save = async (m: ModelState) => (await run(m, (ctx) => { structural.saveWallFraming(ctx, "F1"); })).model;
/** Write the saved record as stored text, as an older version, a damaged file or a hand edit would leave it. */
const writeRecord = (m: ModelState, text: string) => apply(m, [{ type: "set_element_values", elementIds: ["F1"], values: { [FRAMING_KEYS.saved]: text } } as Command]);
/** Move the door as a person does through the script API: delete it and draw it again further along, same id. */
const moveDoor = async (m: ModelState, wall: string) => (await run(m, (ctx) => {
  ctx.edit({ type: "delete_elements", ids: ["D1"], policy: "disconnect" } as Command);
  building.wallOpening(ctx, { id: "D1", wall, along: ft(9), sill: mm(0), width: ft(3), height: inch(82), mark: "D1" });
})).model;
const recordOf = (m: ModelState) => (m.elements.F1 as { values: Record<string, unknown> }).values[FRAMING_KEYS.saved] as string;

describe("the saved framing signature", () => {
  it("is a sha384 of the canonical inputs: the same for the same model, different when the wall changes", async () => {
    const a = await framed();
    const b = await framed();
    const sig = read(a.model).signature;
    expect(sig).toMatch(/^sha384:[0-9a-f]{96}$/);
    expect(read(b.model).signature).toBe(sig);
    // Reading twice, or after an edit elsewhere, gives the same digest.
    expect(read(a.model).signature).toBe(sig);
    expect(read(await moveDoor(a.model, a.wall)).signature).not.toBe(sig);
  });

  it("records the digest and count, under the short-text limit, and reads as current until the wall changes", async () => {
    const { model, wall } = await framed();
    const saved = await save(model);
    const record = recordOf(saved);
    expect(record.length).toBeLessThanOrEqual(FRAMING_SAVED_MAX_LENGTH);
    expect(JSON.parse(record)).toEqual({ signature: read(model).signature, count: read(model).members.length });
    expect(read(saved).stale).toBe(false);
    const moved = await moveDoor(saved, wall);
    expect(read(moved).stale).toBe(true);
    expect(read(moved).findings.map((f) => f.code)).toContain("saved-stale");
  });

  it("never reads an older 32-bit signature as current, says why, and saving again replaces it and its parts", async () => {
    const { model } = await framed();
    const saved = await save(model);
    const parts = savedFramingPartIds(saved.elements, "F1");
    expect(parts.length).toBeGreaterThan(0);
    // As a save before the sha384 record would have left it: eight hex digits.
    const legacy = writeRecord(saved, JSON.stringify({ signature: "9e3779b9", count: parts.length }));
    expect(readFramingSettings(legacy.elements.F1!).saved).toEqual({ signature: "9e3779b9", count: parts.length, legacy: true });
    const r = read(legacy);
    expect(r.saved).toBe(true);
    expect(r.stale).toBe(true);
    expect(r.findings.map((f) => f.code)).toContain("saved-legacy");
    expect(r.findings.map((f) => f.code)).not.toContain("saved-stale");
    const again = (await run(legacy, (ctx) => { ctx.report("s", structural.saveWallFraming(ctx, "F1")); }));
    const s = again.output.report?.find((x) => x.label === "s")?.value as { replaced: number; parts: string[] };
    expect(s.replaced).toBe(parts.length);
    expect(savedFramingPartIds(again.model.elements, "F1").sort()).toEqual([...s.parts].sort());
    expect(Object.values(again.model.elements).filter((e) => e.kind === "part")).toHaveLength(s.parts.length);
    expect(read(again.model).stale).toBe(false);
    expect(read(again.model).findings.map((f) => f.code)).not.toContain("saved-legacy");
    expect(recordOf(again.model)).toMatch(/"signature":"sha384:[0-9a-f]{96}"/);
  });

  it.each([
    ["text that is not JSON", "not a record"],
    ["a signature that is not text", JSON.stringify({ signature: 5, count: 3 })],
    ["a negative count", JSON.stringify({ signature: `sha384:${"a".repeat(96)}`, count: -1 })],
    ["a signature in neither form", JSON.stringify({ signature: "sha384:zz", count: 3 })],
    ["a sha384 cut short", JSON.stringify({ signature: `sha384:${"a".repeat(95)}`, count: 3 })],
  ])("reads %s as saved and damaged, never current or empty", async (_what, text) => {
    const { model } = await framed();
    const saved = await save(model);
    const damaged = writeRecord(saved, text);
    const r = read(damaged);
    expect(r.saved).toBe(true);
    expect(r.stale).toBe(true);
    expect(r.findings.map((f) => f.code)).toContain("saved-damaged");
    // The record itself is left as it was: reading it never rewrites it.
    expect(recordOf(damaged)).toBe(text);
    // Saving again writes a good record.
    const fixed = await save(damaged);
    expect(read(fixed).stale).toBe(false);
    expect(read(fixed).findings.map((f) => f.code)).not.toContain("saved-damaged");
  });

  it("a current signature someone else's framing wrote does not make this one current", async () => {
    const { model } = await framed();
    const saved = await save(model);
    const other = writeRecord(saved, JSON.stringify({ signature: `sha384:${"0".repeat(96)}`, count: 1 }));
    expect(read(other).stale).toBe(true);
    expect(read(other).findings.map((f) => f.code)).toContain("saved-stale");
  });
});
