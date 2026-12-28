/**
 * @jest-environment node
 *
 * `mutiny run --native --apply` asks in the terminal. These run a script
 * through the real tool server, apply ledger and prompt: a slow yes lands, a
 * yes after the time ran out never does, and the prompt closes by itself.
 */
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { APPROVAL_ANSWER_MS, elicitationTimedOut, ELICITATION_UNANSWERED, LOCAL_PROJECT_ID } from "@permitzip/bim-mcp";
import { runConnectedScript } from "@permitzip/bim-mcp/examples";
import * as local from "@permitzip/bim-mcp/local";
import { nativeModel } from "../src/native";

jest.mock("@permitzip/bim-mcp/local", () => ({ __esModule: true, ...jest.requireActual<object>("@permitzip/bim-mcp/local") }));

const SOURCE = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
  ctx.edit({ type: "create_level", levelId: "level-asked", name: "Asked", elevationMm: 9000 });
} });`;
const edit = { type: "create_level" as const, levelId: "level-asked", name: "Asked", elevationMm: 9000 };
const OUTPUT = { kind: "edits" as const, label: "Add a level", steps: 1, batches: [{ type: "batch_edits" as const, label: "Add a level", commands: [edit] }] };

const stdio = { stdin: Object.getOwnPropertyDescriptor(process, "stdin")!, stderr: Object.getOwnPropertyDescriptor(process, "stderr")! };
let keyboard: PassThrough;
let screen: string;
let models: local.LocalModelServer;
let client: Client;
let dispose: (() => void) | undefined;

beforeAll(() => installFirstPartyAddOns());
beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
  keyboard = Object.assign(new PassThrough(), { isTTY: true });
  const terminal = Object.assign(new PassThrough(), { isTTY: true });
  screen = "";
  terminal.on("data", (text: Buffer) => { screen += text.toString(); });
  Object.defineProperty(process, "stdin", { configurable: true, value: keyboard });
  Object.defineProperty(process, "stderr", { configurable: true, value: terminal });
  models = local.startInMemoryModelServer();
  await models.seed(local.starterModel("demo"));
  // Everything below the network is real: the model server is in memory and the script's output is ready.
  const createLocalHost = local.createLocalHost;
  jest.spyOn(local, "createLocalHost").mockImplementation((options) => createLocalHost({
    ...options,
    server: models,
    runner: { id: "prompt-fixture", limits: { memoryMb: 128, outputBytes: 65536, wallMs: 2000 }, run: async () => ({ ok: true, output: OUTPUT, bytes: 128, ms: 1 }) },
  }));
  client = new Client({ name: "mutiny-cli", version: "1" }, { capabilities: { elicitation: {} } });
});
afterEach(async () => {
  dispose?.();
  await client.close();
  await models.close();
  jest.useRealTimers();
  jest.restoreAllMocks();
  Object.defineProperty(process, "stdin", stdio.stdin);
  Object.defineProperty(process, "stderr", stdio.stderr);
});

/** Lets the work that isn't on a timer finish, a little fake time at a time, until `done`. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 2_000 && !done(); i++) {
    await jest.advanceTimersByTimeAsync(5);
    await new Promise((next) => setImmediate(next));
  }
  expect(done()).toBe(true);
}

/** Starts the run and waits for the question. */
async function ask() {
  dispose = await nativeModel("http://127.0.0.1:1", "token", "Sam Example", "demo").connect(client, resolve(__dirname, "../../.."), true);
  let ended = false;
  const run = runConnectedScript(client, { model_id: "demo", project_id: LOCAL_PROJECT_ID }, SOURCE, { apply: true }).finally(() => { ended = true; });
  await until(() => screen.includes("[y/N]"));
  return { run, ended: () => ended };
}

const levels = async () => Object.keys((await models.head("demo"))!.elements).filter((id) => id === "level-asked");

it("lands a yes given long after a minute", async () => {
  const { run, ended } = await ask();
  await jest.advanceTimersByTimeAsync(APPROVAL_ANSWER_MS - 5_000);
  expect(ended()).toBe(false);
  keyboard.write("y\n");
  await until(ended);
  expect(await run).toMatchObject({ ok: true, applied: { status: "saved" } });
  expect(await levels()).toEqual(["level-asked"]);
});

it("closes the question when time runs out, says so, and a later yes lands nothing", async () => {
  const { run, ended } = await ask();
  const before = (await models.head("demo"))!.revision;
  expect(keyboard.listenerCount("data") + keyboard.listenerCount("keypress")).toBeGreaterThan(0);
  await jest.advanceTimersByTimeAsync(APPROVAL_ANSWER_MS);
  // The server closed the question: the connection is still open, so nothing else did.
  await until(() => screen.includes("This question closed without an answer."));
  expect(keyboard.isPaused()).toBe(true);
  keyboard.write("y\n");
  await until(ended);
  expect(await run).toMatchObject({ ok: false, applied: { status: "not_approved", nothing_changed: true, message: elicitationTimedOut(APPROVAL_ANSWER_MS) } });
  await jest.advanceTimersByTimeAsync(APPROVAL_ANSWER_MS);
  expect((await models.head("demo"))!.revision).toBe(before);
  expect(await levels()).toEqual([]);
});

it("ends at once when the person closes the terminal's input instead of answering", async () => {
  const { run, ended } = await ask();
  keyboard.end();
  await until(ended);
  expect(await run).toMatchObject({ ok: false, applied: { status: "not_approved", message: ELICITATION_UNANSWERED } });
  expect(await levels()).toEqual([]);
});
