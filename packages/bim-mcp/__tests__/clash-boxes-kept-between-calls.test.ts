/**
 * @jest-environment node
 * @mutinybim-bare-kernel (the add-ons load after the shapes are watched, below)
 *
 * Every call reads its model afresh, and a preview indexes that model more than once for its clash checks. The boxes of
 * the parts it did not change are worked out once and used by the calls that follow. A part that did change is read again.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import { LOCAL_SCHEMAS, createBimToolServer } from "../src";
import { createLocalHost, startInMemoryModelServer, type LocalModelServer } from "../src/local";
import { withSuiteRunner } from "../testing/local-runner";

/** The parts whose shape was worked out, in order. */
const mockRead: string[] = [];
jest.mock("../../bim-lint/src/shapes", () => {
  const real = jest.requireActual<typeof import("../../bim-lint/src/shapes")>("../../bim-lint/src/shapes");
  return { ...real, elementShape: (...args: Parameters<typeof real.elementShape>) => {
    if (args[1].kind === "part") mockRead.push(args[1].id);
    return real.elementShape(...args);
  } };
});

const REPO_ROOT = resolve(__dirname, "../../..");
const runner = withSuiteRunner(REPO_ROOT);
const PARTS = 12;
const cabinet = {
  familyName: "Cabinet", typeName: "Standard", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 300], size: [600, 600, 600] }], symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
  source: { kind: "builtin", libraryVersion: "test" },
};
const placed = (id: string, x: number) => ({ type: "place_part", partId: id, typeId: "cabinet", levelId: "L1", position: { x, y: 0 }, mark: id });

function row(modelId: string): ModelState {
  return [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { ...placed("p-0", 0), partType: cabinet },
    ...Array.from({ length: PARTS - 1 }, (_, i) => placed(`p-${i + 1}`, (i + 1) * 2000)),
  ].reduce<ModelState>((model, command) => {
    const made = executeCommand(model, command as Command);
    if (!made.ok) throw new Error(made.error.message);
    return made.model;
  }, { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
}

let models: LocalModelServer;
let host: ReturnType<typeof createLocalHost>;
let client: Client;
beforeAll(async () => {
  installFirstPartyAddOns();
  models = startInMemoryModelServer();
  await models.seed(row("one"));
  await models.seed(row("two"));
  host = createLocalHost({ server: models, repoRoot: REPO_ROOT, runner, approve: "auto" });
  await expect(runner.availability()).resolves.toEqual({ ok: true });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "clash-boxes", version: "1.0.0" });
  await Promise.all([createBimToolServer({ schemas: LOCAL_SCHEMAS, host }).connect(b), client.connect(a)]);
  // The first run loads the part geometry engine, after which every shape is read anew.
  await preview("two", place("warm", 90_000));
}, 180_000);
afterAll(async () => {
  await client.close();
  host.dispose();
  await models.close();
});

const edit = (command: unknown) => `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { ctx.edit(${JSON.stringify(command)} as never); } });
`;
const place = (id: string, x: number) => edit(placed(id, x));

interface Answer {
  readonly status: string;
  readonly self_clashes?: { readonly total: number; readonly warnings: readonly { readonly elements: readonly string[] }[] };
  readonly apply_with?: { readonly args: Record<string, unknown> };
}
async function call(name: string, args: Record<string, unknown>): Promise<Answer> {
  const answer = await client.callTool({ name, arguments: args });
  return JSON.parse((answer.content as { readonly text?: string }[])[0]?.text ?? "") as Answer;
}
const preview = (modelId: string, source: string) => call("bim_run_script", { model_id: modelId, script: { source } });
/** What one preview answered, and which parts it worked out the shape of. */
async function watched(modelId: string, source: string) {
  mockRead.length = 0;
  const answer = await preview(modelId, source);
  expect(answer.status).toBe("previewed");
  return { answer, read: [...new Set(mockRead)].sort() };
}
const clashing = ({ self_clashes }: Answer) => (self_clashes?.warnings ?? []).map(({ elements }) => [...elements].sort());

it("previews again, and after a save, without working out the shapes of parts nobody changed", async () => {
  const first = await watched("one", place("new", 300));
  expect(first.read).toHaveLength(PARTS + 1);
  expect(clashing(first.answer)).toEqual([["new", "p-0"]]);

  const again = await watched("one", place("new", 300));
  // Only the two that clash are read, for their solids.
  expect(again.read).toEqual(["new", "p-0"]);
  expect(clashing(again.answer)).toEqual(clashing(first.answer));

  // Another model with the same part ids takes nothing from this one.
  await models.seed(row("three"));
  expect((await watched("three", place("new", 300))).read).toHaveLength(PARTS + 1);

  // p-5 moves next to where the new part goes. Its old box, two metres along, would miss the clash.
  const move = await preview("one", edit({ type: "move_elements", ids: ["p-5"], delta: { x: 90_000, y: 0 } }));
  expect((await call("bim_apply_output", move.apply_with?.args ?? {})).status).toBe("saved");
  const beside = await watched("one", place("new", 100_300));
  expect(clashing(beside.answer)).toEqual([["new", "p-5"]]);
  expect(beside.read).toEqual(["new", "p-5"]);
  // Nothing stands where it was.
  expect(clashing((await watched("one", place("new", 10_000))).answer)).toEqual([]);
}, 60_000);
