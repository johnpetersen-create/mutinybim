/**
 * @jest-environment node
 *
 * A script names the values it stored on its elements in documents.schedule,
 * finds them in documents.scheduleFields, and is told about a misspelt one and
 * about elements it never read.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, commandSchema, executeCommand, type ModelState, type Revision } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, defineScript, documents, runScript, sliceModel, units, type ScriptContext } from "../src";

const FEATURES = [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE];
const EMPTY: ModelState = { modelId: "schedule-stored-values", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

/** The model with one level, which a script reading only walls doesn't bring. */
function oneLevel(): ModelState {
  const r = executeCommand(EMPTY, commandSchema.parse({ type: "create_level", levelId: "L0", name: "Ground", elevationMm: -4000 }));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

function run(body: (ctx: ScriptContext) => void, reads: ScriptReads = { all: true }) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { ctx.label("Stored values"); body(ctx); } });
  return runScript(script, { slice: sliceModel(oneLevel(), script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:stored-values" });
}
const message = (body: (ctx: ScriptContext) => void, reads?: ScriptReads) => run(body, reads).then(() => "", (e: Error) => e.message);

function beam(ctx: ScriptContext): void {
  const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
  building.beam(ctx, { level, from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(20), y: units.ft(0) }, width: units.in(6), depth: units.in(12), values: { mark: "B-1", "demo.source": "A" } });
}
const schedule = (ctx: ScriptContext, column: string) => documents.schedule(ctx, { name: "Beams", classes: ["struct.beam"], columns: ["mark", column] });

describe("documents.schedule on values a script stored", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("shows and lists them", async () => {
    let cells: unknown;
    let listed: unknown;
    await run((ctx) => {
      beam(ctx);
      cells = documents.scheduleRows(ctx, schedule(ctx, "demo.source")).rows.map((r) => r.cells);
      listed = documents.scheduleFields(ctx, "struct.beam")[0]?.fields.filter((f) => f.path.startsWith("demo."));
    });
    expect(cells).toEqual([{ mark: "B-1", demo_source: "A" }]);
    expect(listed).toEqual([{ path: "demo.source", label: "SOURCE", valueType: "text" }]);
  });

  it("refuses a misspelt name and offers the stored one", async () => {
    expect(await message((ctx) => { beam(ctx); schedule(ctx, "demo.sorce"); })).toMatch(/"demo\.sorce" isn't a field of .*Did you mean "demo\.source"\?/);
  });

  it("says to read the elements when the script read only part of the model", async () => {
    expect(await message((ctx) => { schedule(ctx, "demo.source"); }, { kinds: ["wall"] })).toContain("add their kind to reads");
    expect(await message((ctx) => { schedule(ctx, "demo.source"); })).not.toContain("add their kind to reads");
  });
});
