/**
 * @jest-environment node
 *
 * A call that names a branch asks the server which branch that is. That
 * question opened all of Main first: written, sent and parsed again before
 * every read, script and save, about half of the memory each call took.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createBimToolServer, LOCAL_SCHEMAS } from "@permitzip/bim-mcp";
import { createLocalHost, LOCAL_RUNS_WHERE, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { GLOBAL_LEVEL, partitionOf, type BranchRef } from "@permitzip/bim-kernel";
import { AgentSession, type AgentSocketFactory, type WelcomeMessage } from "@permitzip/bim-sync";
import { summaryBranches } from "../src/reads/tools";

const MODEL_ID = "branch-name-lookup";
const PROJECT_ID = "local";
const avery = { id: "avery", name: "Avery", kind: "human" as const };

type Body = Record<string, unknown>;
/** Every model a session was sent, in order: "main" or the branch id, and "whole" unless it asked for one area. */
const sent: string[] = [];
/** The records of Main those models held that belong to one level, not to the whole model. */
const onLevels: string[] = [];
let models: LocalModelServer;
let client: Client;

/** Count both forms of welcome. A partial model still arrives over the wire. */
function recordWelcome(url: string, message: WelcomeMessage) {
  const line = new URL(url).searchParams.get("model")?.split("~")[1] ?? "main";
  sent.push(`${line}${"interest" in message ? "" : " whole"}`);
  if (line === "main") onLevels.push(...Object.values(message.model.elements).filter((el) => partitionOf(el).level !== GLOBAL_LEVEL).map((el) => el.id));
}

function counted(factory: AgentSocketFactory): AgentSocketFactory {
  return (url, handlers) => factory(url, {
    ...handlers,
    onMessage(data) {
      if (data.startsWith('{"type":"welcome"')) recordWelcome(url, JSON.parse(data) as WelcomeMessage);
      handlers.onMessage(data);
    },
    ...(handlers.onWelcome && {
      onWelcome(message: WelcomeMessage) {
        recordWelcome(url, message);
        handlers.onWelcome?.(message);
      },
    }),
  });
}

async function call(name: string, args: Body): Promise<Body> {
  const result = await client.callTool({ name, arguments: { project_id: PROJECT_ID, model_id: MODEL_ID, ...args } });
  const text = (result.content as { text?: string }[])[0]?.text ?? "";
  return text.startsWith("{") ? JSON.parse(text) as Body : { message: text };
}

const open = (modelId = MODEL_ID) => AgentSession.open({ url: models.url, token: "local", modelId, actor: avery, socketFactory: models.socketFactory });
async function onLine<T>(modelId: string, work: (session: AgentSession) => Promise<T>): Promise<T> {
  const session = await open(modelId);
  try {
    return await work(session);
  } finally {
    session.close();
  }
}
const create = (name: string, on = MODEL_ID) => onLine(on, async (session): Promise<BranchRef> => {
  const answer = await session.request({ type: "branch_create", name });
  if (answer.type !== "branch_saved") throw new Error(JSON.stringify(answer));
  return answer.branch;
});
const close = (branch: BranchRef) => onLine(MODEL_ID, (session) => session.request({ type: "branch_close", branchId: branch.branchId }));
const wholeModels = () => sent.filter((one) => one.endsWith(" whole"));

const NOTE = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
  ctx.edit({ type: "create_level", levelId: "roof-deck", name: "Roof deck", elevationMm: 9000 });
} });`;

beforeAll(async () => {
  installFirstPartyAddOns();
  const server = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
  await server.seed(starterModel(MODEL_ID));
  models = { ...server, socketFactory: counted(server.socketFactory) };
  const host = createLocalHost({ server: models, repoRoot: resolve(__dirname, "../../.."), approve: "auto" });
  const tools = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
  client = new Client({ name: "branch-name-lookup", version: "1.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([tools.connect(serverSide), client.connect(clientSide)]);
}, 120_000);
afterAll(async () => {
  await client.close();
  await models.close();
});

it("opens the branch it names, and never all of Main to find out which one that is", async () => {
  const { branchId } = await create("Levels");
  sent.length = 0;
  const summary = await call("bim_model_summary", { branch: "Levels" });
  expect(summary).toMatchObject({ current_branch: { id: branchId } });
  expect(wholeModels()).toEqual([`${branchId} whole`]);

  sent.length = 0;
  const preview = await call("bim_run_script", { branch: "Levels", script: { source: NOTE } });
  expect(preview).toMatchObject({ status: "previewed" });
  expect(wholeModels()).toEqual([`${branchId} whole`]);

  sent.length = 0;
  const saved = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
  expect(saved).toMatchObject({ status: "saved" });
  // To run the script again, to save, and to read the save back.
  expect(wholeModels()).toEqual([`${branchId} whole`, `${branchId} whole`, `${branchId} whole`]);
}, 60_000);

it("is sent none of Main's floors, whatever they are called", async () => {
  const { branchId } = await create("Offices");
  // Asking for a floor with a name no floor should have loaded all of this one.
  const floor = `import { defineScript } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
      ctx.edit({ type: "create_level", levelId: "odd-floor", name: "(no level)", elevationMm: 12000 });
      ctx.edit({ type: "create_element", kind: "wall", elementId: "odd-wall", levelId: "odd-floor", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } }, size: { thicknessMm: 150 } });
    } });`;
  const drawn = await call("bim_run_script", { branch: "main", script: { source: floor } });
  expect(await call("bim_apply_output", (drawn.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });
  onLevels.length = 0;
  await onLine(MODEL_ID, async () => {});
  expect(onLevels).toEqual(["odd-wall"]);

  onLevels.length = 0;
  expect(await call("bim_model_summary", { branch: "Offices" })).toMatchObject({ current_branch: { id: branchId } });
  const preview = await call("bim_run_script", { branch: "Offices", script: { source: NOTE } });
  expect(await call("bim_apply_output", (preview.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });
  expect(onLevels).toEqual([]);
}, 60_000);

it("finds a branch by id, by name in any case, and one started on another branch", async () => {
  const parent = await create("Terraces");
  const child = await create("Upper floor", parent.modelId);
  expect(child.parentBranchId).toBe(parent.branchId);
  for (const [branch, id] of [[parent.branchId, parent.branchId], ["terraces", parent.branchId], ["Upper floor", child.branchId], [child.branchId, child.branchId]] as const) {
    const summary = await call("bim_model_summary", { branch });
    expect(summary.current_branch).toMatchObject({ id, parent_id: id === child.branchId ? parent.branchId : null });
    expect(summary.branches).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: parent.branchId, parent_id: null }),
      expect.objectContaining({ id: child.branchId, parent_id: parent.branchId, base_revision: child.baseRevision }),
    ]));
  }
  expect(await call("bim_model_summary", { branch: "Main" })).toMatchObject({ current_branch: null });
});

it("does not identify a hidden parent or treat an unavailable list as proof of Main", async () => {
  const parent = await create("Private option");
  const child = await create("Shared rooms", parent.modelId);
  const limited = summaryBranches(child, [child]);
  expect(limited.current_branch).not.toHaveProperty("parent_id");
  expect(limited.branches?.[0]).not.toHaveProperty("parent_id");
  expect(summaryBranches(child).current_branch).not.toHaveProperty("parent_id");
  const changed = { ...child, baseRevision: child.baseRevision + 1 };
  expect(summaryBranches(child, [parent, changed]).current_branch).not.toHaveProperty("parent_id");
  expect(summaryBranches(child, [parent, child]).current_branch).toHaveProperty("parent_id", parent.branchId);
});

it("says the same about a name no branch has, a closed branch and two branches with one name", async () => {
  expect(await call("bim_model_summary", { branch: "No such branch" })).toMatchObject({ message: expect.stringMatching(/^No hosted branch "No such branch" found\. Open branches: .*"Terraces"/) });

  const first = await create("Same name");
  await close(first);
  const closed = await call("bim_model_summary", { branch: "Same name" });
  expect(closed).toEqual(await call("bim_model_summary", { branch: first.branchId }));

  // The open one of the two is meant.
  const second = await create("Same name");
  expect(await call("bim_model_summary", { branch: "Same name" })).toMatchObject({ current_branch: { id: second.branchId } });
  await close(second);
  expect(await call("bim_model_summary", { branch: "Same name" })).toMatchObject({ message: expect.stringContaining('Multiple branches match "Same name"') });
});
