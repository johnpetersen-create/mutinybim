/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { exportIfc } from "@permitzip/bim-ifc";
import { executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { createBimToolServer, LOCAL_SCHEMAS } from "@permitzip/bim-mcp";
import { createLocalHost, startInMemoryModelServer, starterModel } from "@permitzip/bim-mcp/local";
import { parseScriptOutput, sliceModel } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { serverProtocol } from "@permitzip/bim-sync";
import { toolById } from "../../../packages/bim-editor/src/editor/architecture/tools/catalog";
import { clickDraft, keyDraft, startDraft, type DraftContext } from "../../../packages/bim-editor/src/editor/architecture/tools/draft";

const ROOT = resolve(__dirname, "../../..");
const LEVEL = "level-1";
const WALL_PREFIX = "parity-wall";
const WALL = "parity-wall-1";
const DOOR = "parity-door";
const READS = { kinds: ["level", "wall", "opening"] };

const source = (lines: readonly string[]) => [
  'import { defineScript, building, units } from "@permitzip/bim-script";',
  'export default defineScript({ kind: "layout", reads: { kinds: ["level", "wall", "opening"] }, parameters: {}, run(ctx) {',
  ...lines, '} });',
].join("\n");

const EDIT = source([
  'const wall = building.wall(ctx, { id: "parity-wall", level: "level-1", from: { x: units.ft(0), y: units.ft(0) },',
  '  to: { x: units.ft(16), y: units.ft(0) }, thickness: units.in(8), height: units.ft(9) });',
  'building.door(ctx, { id: "parity-door", wall, mark: "D1", along: units.ft(6), width: units.in(36), height: units.in(84), side: 1 });',
]);

const TOO_WIDE = source([
  'building.door(ctx, { id: "parity-door", wall: "parity-wall-1", mark: "D1", along: units.ft(8), width: units.ft(18), height: units.in(84), side: 1 });',
]);

function mustApply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function draftWall(start: ModelState): Command {
  const ctx: DraftContext = { elements: start.elements, levelId: LEVEL, newId: () => WALL_PREFIX, thicknessMm: 203.2, wallHeightMm: 2743.2 };
  const draft = startDraft(toolById("wall")!);
  const a = clickDraft(draft, ctx, { x: 0, y: 0 }, []);
  const b = clickDraft(a.draft, ctx, { x: 4876.8, y: 0 }, []);
  const step = keyDraft(b.draft, ctx, "Enter", null);
  if (a.command || b.command || !step.command) throw new Error("The editor did not finish one drawn wall.");
  return step.command;
}

function draftDoor(model: ModelState, widthMm: number, x: number) {
  const ctx: DraftContext = { elements: model.elements, levelId: LEVEL, newId: () => DOOR,
    openingSize: { widthMm, heightMm: 2133.6 } };
  return clickDraft(startDraft(toolById("door")!), ctx, { x, y: 0 }, [WALL]);
}

function runner() {
  return new LocalScriptRunner({ repoRoot: ROOT, limits: { memoryMb: 512, wallMs: 20_000, outputBytes: 2 * 1024 * 1024 } });
}

async function runDirect(r: LocalScriptRunner, model: ModelState, script: string) {
  return r.run({ source: script, scriptHash: "sha256:" + createHash("sha256").update(script).digest("hex"),
    values: {}, slice: sliceModel(model, READS, [], serverProtocol().features) });
}

async function answer(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(JSON.stringify(result.content));
  const content = result.content as readonly { readonly type: string; readonly text?: string }[];
  return JSON.parse(content.find((part) => part.type === "text")?.text ?? "{}");
}

async function withSurface<T>(seed: ModelState, machine: LocalScriptRunner,
  go: (client: Client, model: ReturnType<typeof startInMemoryModelServer>) => Promise<T>): Promise<T> {
  const model = startInMemoryModelServer({ seededModelsOnly: true });
  const client = new Client({ name: "mutiny-native-architecture-parity", version: "1.0.0" });
  const server = createBimToolServer({ host: createLocalHost({ server: model, repoRoot: ROOT, runner: machine, approve: "auto" }), schemas: LOCAL_SCHEMAS });
  try {
    await model.seed(seed);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    return await go(client, model);
  } finally {
    await client.close();
    await server.close();
    await model.close();
  }
}

function exactIfc(model: ModelState) {
  return exportIfc({ model, project: { id: "synthetic-parity", name: "Synthetic architecture parity", number: "T-1" },
    timeStamp: "2026-01-01T00:00:00Z" }).text;
}

beforeAll(() => installFirstPartyAddOns());

test("imperial script dimensions and the editor's wall and door inputs produce the same saved intent and IFC", async () => {
  const start = starterModel("architecture-surface-parity");
  const drawn = mustApply(start, draftWall(start));
  const door = draftDoor(drawn, 914.4, 1828.8);
  if (!door.command) throw new Error("The editor did not place the door.");
  const editor = mustApply(drawn, door.command);
  const machine = runner();
  try {
    const direct = await runDirect(machine, start, EDIT);
    if (!direct.ok) throw new Error(direct.message);
    const output = parseScriptOutput(direct.output);
    if (output.kind !== "edits") throw new Error("Expected editable building output.");
    const kit = output.batches.reduce(mustApply, start);

    await withSurface(start, machine, async (client, model) => {
      const request = { script: { source: EDIT }, model_id: start.modelId };
      expect(await answer(client, "bim_check_output", request)).toMatchObject({ status: "ok", findings: [] });
      const preview = await answer(client, "bim_run_script", request);
      expect(preview).toMatchObject({ status: "previewed", changes: { creates: 2, edits: 0, deletes: 0 } });
      expect(await model.head(start.modelId)).toEqual(start);
      expect(await answer(client, preview.apply_with.tool, preview.apply_with.args)).toMatchObject({ status: "saved" });
      const applied = await model.head(start.modelId);
      if (!applied) throw new Error("Expected a saved model.");
      for (const result of [editor, kit, applied]) {
        expect(Object.keys(result.elements).filter((id) => !start.elements[id]).sort()).toEqual([DOOR, WALL]);
        expect(result.elements[LEVEL]).toEqual(start.elements[LEVEL]);
        expect(result.elements[WALL]).toMatchObject({ kind: "wall", start: { x: 0, y: 0 }, end: { x: 4876.8, y: 0 },
          thickness: 203.2, height: 2743.2 });
        expect(result.elements[DOOR]).toMatchObject({ kind: "opening", openingType: "door", hostId: WALL, mark: "D1",
          width: 914.4, height: 2133.6, offset: 1828.8 });
      }
      const ifc = exactIfc(editor);
      expect(ifc).toContain("IFCRELVOIDSELEMENT");
      expect(ifc).toContain("IFCRELFILLSELEMENT");
      expect(exactIfc(kit)).toBe(ifc);
      expect(exactIfc(applied)).toBe(ifc);
      expect(Number(applied.revision)).toBe(Number(start.revision) + 1);
    });
  } finally {
    machine.dispose();
  }
}, 120_000);

test("an overwide door is refused without a saved change on the editor, runner or MCP surface", async () => {
  const empty = starterModel("architecture-refusal-parity");
  const start = mustApply(empty, draftWall(empty));
  const step = draftDoor(start, 5486.4, 2438.4);
  expect(step.command).toBeNull();
  expect(step.draft.aim).toMatchObject({ ok: false, reason: expect.stringContaining("doesn't fit") });
  const machine = runner();
  try {
    const direct = await runDirect(machine, start, TOO_WIDE);
    expect(direct).toMatchObject({ ok: false, code: "step_refused", kernel_code: "invalid_value", element_ids: [WALL] });

    await withSurface(start, machine, async (client, model) => {
      const request = { script: { source: TOO_WIDE }, model_id: start.modelId };
      const preview = await answer(client, "bim_run_script", request);
      expect(preview).toMatchObject({ status: "stopped", code: "step_refused", kernel_code: "invalid_value", element_ids: [WALL], nothing_changed: true });
      expect(preview).not.toHaveProperty("apply_with");
      expect(await model.head(start.modelId)).toEqual(start);
      expect(start.elements[DOOR]).toBeUndefined();
    });
  } finally {
    machine.dispose();
  }
}, 120_000);

test.each([{ x: 0, offset: 457.2 }, { x: 4876.8, offset: 4419.6 }])("editor placement clamps fractional door widths inside either wall end", ({ x, offset }) => {
  const empty = starterModel("architecture-end-parity");
  const wall = mustApply(empty, draftWall(empty));
  const result = draftDoor(wall, 914.4, x);
  expect(result.draft.aim).toMatchObject({ ok: true, hostId: WALL, s: expect.closeTo(offset, 7) });
  if (!result.command) throw new Error("The editor did not place the door.");
  const placed = mustApply(wall, result.command);
  expect(placed.elements[DOOR]).toMatchObject({ hostId: WALL, offset: expect.closeTo(offset, 7) });
});
