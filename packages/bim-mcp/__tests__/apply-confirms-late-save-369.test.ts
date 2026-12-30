/**
 * @jest-environment node
 *
 * A save the model server didn't confirm in time (issue 369). The apply reads
 * the model's own history before it answers: saved with its revision when the
 * edit landed late, and unconfirmed with the way to settle it when it didn't.
 * The same call again never saves twice.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LOCAL_SCHEMAS, createBimToolServer, type BimToolHost, type ToolResult } from "../src";
import { createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "../src/local";
import { confirmSave } from "../src/scripts/saved-earlier";

type Body = Record<string, unknown>;
const text = (value: Body): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const bodyOf = (result: ToolResult): Body => JSON.parse((result.content[0] as { text: string }).text) as Body;

const SOURCE = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
  ctx.edit({ type: "create_level", levelId: "level-late", name: "Late", elevationMm: 9000 });
} });`;
const LATE = text({ status: "not_saved_yet", message: "Not saved yet: The model server has not confirmed this edit yet.", model_id: "late" });

describe("an apply whose save wasn't confirmed in time", () => {
  let models: LocalModelServer;
  let host: ReturnType<typeof createLocalHost>;
  let client: Client | undefined;

  beforeAll(() => installFirstPartyAddOns());
  beforeEach(async () => {
    models = startInMemoryModelServer();
    await models.seed(starterModel("late"));
    host = createLocalHost({ server: models, repoRoot: resolve(__dirname, "../../.."), approve: "auto" });
  });
  afterEach(async () => {
    await client?.close();
    host.dispose();
    await models.close();
  });

  async function connect(edit: (save: () => Promise<ToolResult>, turn: number) => Promise<ToolResult>, source = SOURCE) {
    const turns = { value: 0 };
    const keyed: boolean[] = [];
    const slow: BimToolHost = { ...host, edit: (...asked) => {
      keyed.push(asked[2].save_key !== undefined);
      return edit(() => host.edit(...asked), ++turns.value);
    } };
    const connected = new Client({ name: "late-save", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    connected.setRequestHandler(ElicitRequestSchema, async () => ({ action: "accept", content: { approve: true } }));
    client = connected;
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([createBimToolServer({ schemas: LOCAL_SCHEMAS, host: slow }).connect(b), connected.connect(a)]);
    const call = async (name: string, args: Body) => bodyOf(await connected.callTool({ name, arguments: args }) as ToolResult);
    const preview = await call("bim_run_script", { model_id: "late", script: { source } });
    expect(preview).toMatchObject({ status: "previewed" });
    const { args } = preview.apply_with as { args: Body };
    return { turns, keyed, args, apply: () => call("bim_apply_output", args) };
  }
  const revision = async () => Number((await models.head("late"))?.revision);

  it("answers saved with the revision when the edit lands after the wait ran out", async () => {
    const before = await revision();
    let landed: Promise<ToolResult> | undefined;
    const { apply, turns } = await connect(async (save) => {
      landed = new Promise((done, fail) => { setTimeout(() => { save().then(done, fail); }, 300); });
      return LATE;
    });
    const answer = await apply();
    await landed;
    expect(answer).toMatchObject({ status: "saved", already_saved: true, revision: before + 1, changedIds: ["level-late"] });
    // Sent twice more, at once: the one save, read back.
    for (const again of await Promise.all([apply(), apply()])) expect(again).toMatchObject({ status: "saved", revision: before + 1 });
    expect(turns.value).toBe(1);
    expect(await revision()).toBe(before + 1);
  });

  it("asks for inspection before retrying an unconfirmed edit with an export and no history key", async () => {
    const source = SOURCE.replace("9000 });", '9000 }); ctx.export({ target: "glb", scope: { kind: "model" }, label: "After edit", fileName: "after-edit.glb" });');
    const before = await revision();
    const { apply, keyed } = await connect(async () => LATE, source);
    const answer = await apply();
    expect(keyed).toEqual([false]);
    expect(answer).toMatchObject({ status: "not_saved_yet", save_confirmed: false });
    expect(answer.next).toMatch(/check the model.*files.*analyses/i);
    expect(answer.next).not.toMatch(/same apply_with.args|never saves it twice/i);
    expect(answer).not.toHaveProperty("revision");
    expect(await revision()).toBe(before);
  }, 40_000);

  it("recovers a delayed edit after a tool server restart without a second write", async () => {
    const before = await revision();
    const { apply, keyed, args } = await connect(async (save) => {
      expect(bodyOf(await save()).status).toBe("saved");
      return LATE;
    });
    expect(await apply()).toMatchObject({ status: "saved", already_saved: true, revision: before + 1 });
    expect(keyed).toEqual([true]);
    await client?.close();
    const restarted = new Client({ name: "late-save", version: "1.0.0" });
    client = restarted;
    const [a, b] = InMemoryTransport.createLinkedPair();
    const edit = jest.fn(host.edit);
    await Promise.all([createBimToolServer({ schemas: LOCAL_SCHEMAS, host: { ...host, edit } }).connect(b), restarted.connect(a)]);
    const again = bodyOf(await restarted.callTool({ name: "bim_apply_output", arguments: args }) as ToolResult);
    expect(again).toMatchObject({ status: "saved", already_saved: true, revision: before + 1, changedIds: ["level-late"] });
    expect(edit).not.toHaveBeenCalled();
    expect(await revision()).toBe(before + 1);
  });

  it("never says saved for an edit that didn't land, and the same call then saves it once", async () => {
    const before = await revision();
    const { apply, turns } = await connect(async (save, turn) => turn === 1 ? LATE : save());
    const unknown = await apply();
    expect(unknown).toMatchObject({ status: "not_saved_yet", save_confirmed: false, next: expect.stringContaining("same apply_with.args") });
    expect(unknown).not.toHaveProperty("revision");
    expect(await revision()).toBe(before);

    expect(await apply()).toMatchObject({ status: "saved", revision: before + 1 });
    expect(await apply()).toMatchObject({ status: "saved", revision: before + 1 });
    expect(turns.value).toBe(2);
    expect(await revision()).toBe(before + 1);
  }, 40_000);
});

describe("the last look for a save", () => {
  const saved = text({ status: "saved", revision: 7 });

  it("looks again only for an unconfirmed save, and stops at the first find", async () => {
    const look = jest.fn<Promise<ToolResult | null>, []>().mockResolvedValueOnce(null).mockResolvedValueOnce(saved);
    expect(await confirmSave(LATE, look, [0, 1, 1, 1])).toBe(saved);
    expect(look).toHaveBeenCalledTimes(2);
  });

  it("includes time reading history in the confirmation deadline", async () => {
    jest.useFakeTimers();
    try {
      const look = jest.fn(() => new Promise<ToolResult>((resolve) => { setTimeout(() => resolve(saved), 16_000); }));
      const pending = confirmSave(LATE, look);
      await jest.advanceTimersByTimeAsync(16_000);
      expect(bodyOf(await pending)).toMatchObject({ status: "not_saved_yet", save_confirmed: false });
      expect(look).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("gives a refusal back as it is after one look", async () => {
    const refused = text({ status: "refused", message: "Not saved: no such level. Nothing changed." });
    const look = jest.fn(async () => null);
    expect(await confirmSave(refused, look, [0, 1, 1])).toBe(refused);
    expect(look).toHaveBeenCalledTimes(1);
  });

  it("doesn't send a reviewed branch action round again: its record is not in the model's history", async () => {
    const action = text({ status: "not_saved_yet", message: "Not confirmed.", action_receipt: { id: "a", status: "unconfirmed" } });
    expect(await confirmSave(action, async () => null, [0, 1])).toBe(action);
  });
});
