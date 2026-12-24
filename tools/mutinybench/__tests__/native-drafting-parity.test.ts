/** @jest-environment node */
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import { createBimToolServer, LOCAL_SCHEMAS } from "@permitzip/bim-mcp";
import { createLocalHost, startInMemoryModelServer, starterModel } from "@permitzip/bim-mcp/local";
import { parseScriptOutput, sliceModel } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { DEFAULT_DRAFT_SETTINGS, shapeCommand } from "../../../packages/bim-editor/src/editor/views-sheets/draft/draft-input";

const REPO_ROOT = resolve(__dirname, "../../..");
const ID = "parity-detail-line";
const OWNER = "parity-detail-view";
const MODEL = "native-drafting-parity";
const POINTS = [{ x: 4, y: 8 }, { x: 54, y: 24 }];
const READS = { kinds: ["view"] };
const SOURCE = [
  'import { defineScript, drafting, units } from "@permitzip/bim-script";',
  'export default defineScript({ kind: "layout", reads: { kinds: ["view"] }, parameters: {}, run(ctx) {',
  `  drafting.line(ctx, { id: "${ID}", view: "${OWNER}", from: { x: units.mm(4), y: units.mm(8) }, to: { x: units.mm(54), y: units.mm(24) } });`,
  '} });',
].join("\n");

function decide(model: ModelState, command: Command): ModelState {
  const result = executeCommand(model, command);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function observed(model: ModelState) {
  const element = model.elements[ID];
  if (element?.kind !== "drawing_item") return null;
  return { id: element.id, ownerId: element.ownerId, kind: element.kind, shape: element.shape, points: element.points };
}

async function body(client: Client, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(JSON.stringify(result.content));
  const content = result.content as readonly { readonly type: string; readonly text?: string }[];
  return JSON.parse(content.find((part) => part.type === "text")?.text ?? "{}");
}

it("keeps one native drafting intent equivalent through editor, kit runner and MCP", async () => {
  installFirstPartyAddOns();
  const start = decide(starterModel(MODEL), { type: "create_view", viewId: OWNER, viewType: "detail", name: "Synthetic parity detail", props: {} });
  const editorCommand = shapeCommand({
    tool: "line", paper: POINTS, settings: DEFAULT_DRAFT_SETTINGS, toStored: (point) => point,
    storedPerPaperMm: 1, ownerId: OWNER, itemId: ID,
  });
  if (!editorCommand || typeof editorCommand === "string") throw new Error("Editor did not produce the line intent.");
  const editor = decide(start, editorCommand);
  const runner = new LocalScriptRunner({ repoRoot: REPO_ROOT, limits: { memoryMb: 512, wallMs: 15_000, outputBytes: 2 * 1024 * 1024 } });
  const models = startInMemoryModelServer();
  const client = new Client({ name: "mutinybench-native-parity", version: "1.0.0" });
  try {
    const run = await runner.run({
      source: SOURCE, scriptHash: `sha256:${createHash("sha256").update(SOURCE).digest("hex")}`, values: {}, slice: sliceModel(start, READS),
    });
    if (!run.ok) throw new Error(run.message);
    const script = parseScriptOutput(run.output);
    if (script.kind !== "edits") throw new Error("The script did not produce edits.");
    const kit = script.batches.reduce(decide, start);
    await models.seed(start);
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, runner, approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const request = { script: { source: SOURCE }, model_id: MODEL };
    expect(await body(client, "bim_check_output", request)).toMatchObject({ status: "ok", findings: [] });
    const preview = await body(client, "bim_run_script", request);
    expect(preview).toMatchObject({ status: "previewed", changes: { creates: 1, edits: 0, deletes: 0 } });
    expect(await models.head(MODEL)).toEqual(start);
    const apply = preview.apply_with as { readonly tool: string; readonly args: Record<string, unknown> };
    expect(await body(client, apply.tool, apply.args)).toMatchObject({ status: "saved" });
    const saved = await models.head(MODEL);
    if (!saved) throw new Error("The model server did not return a head.");

    // Independent expected outcome so three identical no-ops cannot pass.
    const expected = { id: ID, ownerId: OWNER, kind: "drawing_item", shape: "line", points: POINTS };
    expect(observed(start)).toBeNull();
    for (const result of [editor, kit, saved]) {
      expect(observed(result)).toEqual(expected);
      expect(Object.keys(result.elements).filter((id) => !start.elements[id])).toEqual([ID]);
      for (const id of Object.keys(start.elements)) expect(result.elements[id]).toEqual(start.elements[id]);
    }
    expect(Number(saved.revision)).toBe(Number(start.revision) + 1);
  } finally {
    runner.dispose();
    await client.close();
    await models.close();
  }
}, 120_000);
