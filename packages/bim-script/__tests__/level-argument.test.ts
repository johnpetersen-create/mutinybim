/**
 * @jest-environment node
 *
 * A level left out of a kit call stopped the script with "Cannot read
 * properties of undefined (reading 'trim')", and building.grid dropped an
 * option it doesn't read, so `name: "A"` made a grid line with no label.
 */
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";
import { ScriptRunError } from "../src/context";

const features = new Set<string>(SERVER_FEATURES);
type ScriptReads = Parameters<typeof sliceModel>[1];

function oneLevel(): ModelState {
  const empty: ModelState = { modelId: "level-argument", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const made = executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}

async function run(body: (ctx: ScriptContext) => void, reads: ScriptReads = { levels: true }) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  const out = await withUpgradePolicy((f) => features.has(f), () =>
    runScript(script, { slice: sliceModel(oneLevel(), script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:level-argument" }));
  return out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : [];
}

const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
const line = { from: at(0, 0), to: at(20, 0) };
type Grid = Parameters<typeof building.grid>[1];

const RULE = "A level argument is the level's id, or the name of exactly one level.";
const MISSING = `The level is missing. ${RULE} The levels: L1 ("Level 1").`;

describe("a kit call without its level says so", () => {
  const calls: Record<string, (ctx: ScriptContext) => void> = {
    "building.grid": (ctx) => building.grid(ctx, { ...line, label: "A" } as Grid),
    "building.wall": (ctx) => building.wall(ctx, { ...line } as Parameters<typeof building.wall>[1]),
    "building.column": (ctx) => building.column(ctx, { at: at(0, 0), height: units.ft(10) } as Parameters<typeof building.column>[1]),
  };

  it.each(Object.keys(calls))("%s names the missing level and lists the levels there are", async (name) => {
    const stopped = run(calls[name]!);
    await expect(stopped).rejects.toBeInstanceOf(ScriptRunError);
    await expect(stopped).rejects.toThrow(MISSING);
  });

  it("still says so when the script didn't read the levels", async () => {
    await expect(run(calls["building.grid"]!, {})).rejects.toThrow(new ScriptRunError(`The level is missing. ${RULE}`));
  });

  it.each([[2, "a number"], [{ id: "L1" }, "an object"]])("refuses %p, which isn't text", async (level, kind) => {
    await expect(run((ctx) => building.grid(ctx, { ...line, level } as unknown as Grid))).rejects.toThrow(`The level is ${kind}, not text. ${RULE}`);
  });
});

describe("building.grid refuses an option it doesn't read", () => {
  it("names `name` and lists `level` and `label`, with or without a level", async () => {
    const said = 'Unknown grid option "name". Use level, from, to, label, id, arc.';
    await expect(run((ctx) => building.grid(ctx, { ...line, id: "grid-A", name: "A" } as unknown as Grid))).rejects.toThrow(said);
    await expect(run((ctx) => building.grid(ctx, { ...line, level: "L1", name: "A" } as Grid))).rejects.toThrow(said);
  });

  it("suggests the option a typo most likely meant", async () => {
    await expect(run((ctx) => building.grid(ctx, { ...line, level: "L1", lable: "A" } as Grid))).rejects.toThrow('"lable" (did you mean "label"?)');
  });

  it.each(["L1", "Level 1"])("makes the grid line on level %p with its label", async (level) => {
    expect(await run((ctx) => { building.grid(ctx, { ...line, id: "grid-A", level, label: "A" }); })).toEqual([
      expect.objectContaining({ type: "create_element", elementId: "grid-A", kind: "grid", levelId: "L1", label: "A" }),
    ]);
  });
});
