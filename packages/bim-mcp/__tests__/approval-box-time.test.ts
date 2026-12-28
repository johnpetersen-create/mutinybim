/**
 * @jest-environment node
 *
 * How long the local approval box stays open. An apply answers "pending" and
 * goes on, so the person has half an hour, not the tool client's default
 * minute. A yes after that lands nothing.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { APPROVAL_ANSWER_MS, elicitationTimedOut, LOCAL_PROJECT_ID, LOCAL_SCHEMAS, createBimToolServer } from "../src";
import { runConnectedScript } from "../src/examples";
import { createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "../src/local";

const SOURCE = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
  ctx.edit({ type: "create_level", levelId: "level-909", name: "Level 909", elevationMm: 9090 });
} });`;
const OUTPUT = {
  kind: "edits" as const, label: "Add Level 909", steps: 1,
  batches: [{ type: "batch_edits" as const, label: "Add Level 909", commands: [{ type: "create_level" as const, levelId: "level-909", name: "Level 909", elevationMm: 9090 }] }],
};

// Kept from before the clock is faked.
const realTimeout = setTimeout;
const realNow = Date.now;

let models: LocalModelServer;
let client: Client;
let answer: (result: ElicitResult) => void;
let asked: Promise<void>;

beforeAll(() => installFirstPartyAddOns());
beforeEach(async () => {
  models = startInMemoryModelServer();
  await models.seed(starterModel("demo"));
  const host = createLocalHost({ server: models, repoRoot: resolve(__dirname, "../../.."), runner: {
    id: "approval-box-fixture", limits: { memoryMb: 128, outputBytes: 65536, wallMs: 2000 },
    run: async () => ({ ok: true, output: OUTPUT, bytes: 128, ms: 1 }),
  } });
  client = new Client({ name: "approval-box-test", version: "1" }, { capabilities: { elicitation: {} } });
  asked = new Promise((opened) => {
    client.setRequestHandler(ElicitRequestSchema, () => new Promise<ElicitResult>((done) => { answer = done; opened(); }));
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createBimToolServer({ host, schemas: LOCAL_SCHEMAS }).connect(b), client.connect(a)]);
  // setImmediate stays real, so the model server's own work goes on between timer steps.
  jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick", "queueMicrotask"] });
});
afterEach(async () => {
  jest.useRealTimers();
  await client.close();
  await models.close();
});

const YES: ElicitResult = { action: "accept", content: { approve: true } };

/** Moves the clock in steps, letting real work finish between them. */
async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 1_000) {
    await jest.advanceTimersByTimeAsync(Math.min(1_000, left));
    await new Promise((done) => setImmediate(done));
  }
}

function start() {
  const run = runConnectedScript(client, { model_id: "demo", project_id: LOCAL_PROJECT_ID }, SOURCE, { apply: true });
  let ended = false;
  void run.finally(() => { ended = true; });
  /** Waits for `done`. Real time and the fake clock move together, so slow real work can't use up a time limit. */
  const until = async (done: () => boolean) => {
    const giveUp = realNow() + 20_000;
    while (!done() && realNow() < giveUp) {
      await jest.advanceTimersByTimeAsync(10);
      await new Promise((next) => { realTimeout(next, 5); });
    }
    expect(done()).toBe(true);
  };
  let open = false;
  void asked.then(() => { open = true; });
  return { run, opened: () => until(() => open), finished: () => until(() => ended), over: () => ended };
}

it("a yes after ten minutes still lands", async () => {
  const { run, opened, finished, over } = start();
  await opened();
  await pass(10 * 60_000);
  expect(over()).toBe(false);
  answer(YES);
  await finished();
  expect(await run).toMatchObject({ ok: true, applied: { status: "saved" } });
  expect((await models.head("demo"))?.elements["level-909"]).toBeDefined();
}, 60_000);

it("after half an hour the box closes, says nobody answered, and a later yes lands nothing", async () => {
  const { run, opened, finished } = start();
  await opened();
  await pass(APPROVAL_ANSWER_MS);
  await finished();
  expect(await run).toMatchObject({ ok: false, applied: { status: "not_approved", message: elicitationTimedOut(APPROVAL_ANSWER_MS), nothing_changed: true } });
  answer(YES);
  await pass(5_000);
  expect((await models.head("demo"))?.elements["level-909"]).toBeUndefined();
}, 60_000);
