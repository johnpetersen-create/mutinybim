/**
 * @jest-environment node
 *
 * Only a model manager may change the firm's and the project's check rule
 * settings (#1128, maintainer's decision). The hub decides from the role the
 * host verified: a manager's edit lands; an editor's, a viewer's and an agent
 * acting for an editor are refused in words that name the role, whatever
 * command they send (a save, a delete, an undo). Everyone who may read the
 * model still reads the settings, and editors' other edits still land.
 */
import { DEFAULT_SETTINGS, LINT_SETTINGS_PROJECT_ID, previewCreationPhase, type Actor, type Command, type ModelState } from "@permitzip/bim-kernel";
import {
  InMemoryCommitStore,
  InMemoryModelMemberStore,
  NativeModelAuthorizer,
  Sequencer,
  SyncClient,
  SyncHub,
  agentActor,
  authorizeConnection,
  type CommitOutcome,
  type ConnectionPrincipal,
} from "../src";

const MODEL = "sample-warehouse";
const MANAGER = "11111111-1111-4111-8111-111111111111";
const EDITOR = "22222222-2222-4222-8222-222222222222";
const VIEWER = "33333333-3333-4333-8333-333333333333";
const human = (id: string, name: string): Actor => ({ id, name, kind: "human" });

const SAVE: Command = { type: "save_catalog_entry", entry: { type: "lint_settings", name: "Project", rules: { "clash-soft": { severity: "error" } } } } as Command;

async function setup() {
  const start: ModelState = { modelId: MODEL, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const sequencer = await Sequencer.start(new InMemoryCommitStore(start));
  const hub = new SyncHub(sequencer);
  const members = new InMemoryModelMemberStore();
  members.set(MODEL, MANAGER, "manager");
  members.set(MODEL, EDITOR, "editor");
  members.set(MODEL, VIEWER, "viewer");
  const authorizer = new NativeModelAuthorizer(members);
  return { hub, sequencer, authorizer };
}

async function page(env: Awaited<ReturnType<typeof setup>>, actor: Actor, userId: string, name: string) {
  const decided = await authorizeConnection(env.authorizer, { actor, verifiedUserId: userId, modelId: MODEL, token: "t" });
  if (!decided.ok) throw new Error(decided.reason);
  const outcomes: CommitOutcome[] = [];
  const access: Array<[boolean | undefined, boolean | undefined]> = [];
  const raw: Array<{ type: string; idempotencyKey?: string; outcome?: CommitOutcome }> = [];
  const conn = { id: name, send: (data: string) => { raw.push(JSON.parse(data) as (typeof raw)[number]); client.receive(data); } };
  const client: SyncClient = new SyncClient(
    { send: (data) => void env.hub.handle(conn, data), close: () => env.hub.leave(conn) },
    actor,
    { onOutcome: (_r, o) => outcomes.push(o), onWriteAccess: (write, manage) => access.push([write, manage]) },
    60_000,
    { clientSessionId: `${name}-session`, meter: null, modelId: MODEL },
  );
  env.hub.join(conn, decided.principal);
  client.opened();
  /** Send a command straight to the hub, as a host or an agent can, without the page's own prediction. */
  const sendRaw = async (command: Command, baseRevision: number): Promise<CommitOutcome | undefined> => {
    const idempotencyKey = `${name}-raw-${raw.length}-key`;
    await env.hub.handle(conn, JSON.stringify({ type: "command", request: { idempotencyKey, baseRevision, actor, command } }));
    await settle();
    return raw.find((m) => m.type === "outcome" && m.idempotencyKey === idempotencyKey)?.outcome;
  };
  return { client, outcomes, access, principal: decided.principal, sendRaw };
}

const settle = () => new Promise((r) => setTimeout(r, 30));

function refusal(o: CommitOutcome | undefined): string {
  if (o?.status !== "rejected") throw new Error(`expected a refusal, got ${o?.status ?? "nothing"}`);
  return o.error.message;
}

describe("check rule settings are a model manager's to change (#1128)", () => {
  it("the host's roles reach the connection: only a manager holds canManage", async () => {
    const env = await setup();
    const roles: Array<[string, Actor, string]> = [["manager", human(MANAGER, "Manager"), MANAGER], ["editor", human(EDITOR, "Editor"), EDITOR], ["viewer", human(VIEWER, "Viewer"), VIEWER]];
    const principals: Record<string, ConnectionPrincipal> = {};
    for (const [role, actor, id] of roles) principals[role] = (await page(env, actor, id, role)).principal;
    expect(principals.manager).toMatchObject({ canWrite: true, canManage: true });
    expect(principals.editor).toMatchObject({ canWrite: true, canManage: false });
    expect(principals.viewer).toMatchObject({ canWrite: false, canManage: false });
  });

  it("a manager's change lands", async () => {
    const env = await setup();
    const manager = await page(env, human(MANAGER, "Manager"), MANAGER, "manager");
    await settle();
    manager.client.submit(SAVE);
    await settle();
    expect(manager.outcomes[0]?.status).toBe("committed");
    expect((await env.sequencer.head()).elements[LINT_SETTINGS_PROJECT_ID]).toBeDefined();
  });

  it("keeps the manager's settings out of a mixed phase review and enforces the caller's role at apply", async () => {
    const env = await setup();
    const manager = await page(env, human(MANAGER, "Manager"), MANAGER, "manager");
    const editor = await page(env, human(EDITOR, "Editor"), EDITOR, "editor");
    const viewer = await page(env, human(VIEWER, "Viewer"), VIEWER, "viewer");
    await settle();
    for (const command of [
      SAVE,
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } } },
    ] as Command[]) {
      expect((await manager.sendRaw(command, (await env.sequencer.head()).revision))?.status).toBe("committed");
    }
    const prior = await env.sequencer.head();
    const review = previewCreationPhase(prior, [LINT_SETTINGS_PROJECT_ID, "wall"], "phase-existing");
    if (!review.ok || !review.command) throw new Error("Expected a phase command for the wall");
    expect(review).toMatchObject({ unavailable: 1, eligible: 1, command: { ids: ["wall"] } });
    expect((await viewer.sendRaw(review.command, prior.revision))?.status).toBe("rejected");
    expect((await env.sequencer.head()).revision).toBe(prior.revision);
    expect((await editor.sendRaw(review.command, prior.revision))?.status).toBe("committed");
    const after = await env.sequencer.head();
    expect(after.elements.wall?.phaseCreated).toBe("phase-existing");
    expect(after.elements[LINT_SETTINGS_PROJECT_ID]).toEqual(prior.elements[LINT_SETTINGS_PROJECT_ID]);
  });

  it("an editor is refused in words that name the role, and an editor's other edits still land", async () => {
    const env = await setup();
    const editor = await page(env, human(EDITOR, "Editor"), EDITOR, "editor");
    await settle();
    editor.client.submit(SAVE);
    await settle();
    expect(refusal(editor.outcomes[0])).toMatch(/^Only a model manager can change the check rule settings \(etype:lint:PROJECT\)\. .*ask a manager/);
    expect((await env.sequencer.head()).elements[LINT_SETTINGS_PROJECT_ID]).toBeUndefined();
    // Control: an ordinary edit from the same editor lands.
    editor.client.submit({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 4000 });
    await settle();
    expect(editor.outcomes[1]?.status).toBe("committed");
  });

  it("a viewer is refused", async () => {
    const env = await setup();
    const viewer = await page(env, human(VIEWER, "Viewer"), VIEWER, "viewer");
    await settle();
    viewer.client.submit(SAVE);
    await settle();
    expect(viewer.outcomes[0]?.status).toBe("rejected");
    expect((await env.sequencer.head()).elements[LINT_SETTINGS_PROJECT_ID]).toBeUndefined();
  });

  it("an agent acting for an editor is refused the same way, even after the person approved its preview", async () => {
    const env = await setup();
    const agent = await page(env, agentActor(EDITOR, "run-1", "Agent"), EDITOR, "agent");
    await settle();
    // An approved apply is an ordinary command from the agent's connection: the role decides at commit.
    agent.client.submit(SAVE);
    await settle();
    expect(refusal(agent.outcomes[0])).toMatch(/^Only a model manager can change the check rule settings/);
    expect((await env.sequencer.head()).elements[LINT_SETTINGS_PROJECT_ID]).toBeUndefined();
  });

  it("an editor can't remove or undo a manager's settings either, and everyone reads them", async () => {
    const env = await setup();
    const manager = await page(env, human(MANAGER, "Manager"), MANAGER, "manager");
    const editor = await page(env, human(EDITOR, "Editor"), EDITOR, "editor");
    const viewer = await page(env, human(VIEWER, "Viewer"), VIEWER, "viewer");
    await settle();
    manager.client.submit(SAVE);
    await settle();
    const saved = manager.outcomes[0];
    if (saved?.status !== "committed") throw new Error("manager save did not land");
    for (const p of [editor, viewer]) expect(p.client.confirmedModel()?.elements[LINT_SETTINGS_PROJECT_ID]).toBeDefined();

    editor.client.submit({ type: "delete_catalog_entry", entryType: "lint_settings", name: "Project" });
    await settle();
    expect(refusal(editor.outcomes[0])).toMatch(/^Only a model manager/);
    // The kernel already refuses undoing someone else's change; the role gate is what stops this one.
    expect((await editor.sendRaw({ type: "undo", revision: saved.revision }, saved.revision))?.status).toBe("rejected");
    expect((await env.sequencer.head()).elements[LINT_SETTINGS_PROJECT_ID]).toBeDefined();
  });

  it("a manager who is now an editor can't undo their own earlier settings change; once a manager again, they can", async () => {
    const env = await setup();
    const members = new InMemoryModelMemberStore();
    members.set(MODEL, MANAGER, "manager");
    const authorizer = new NativeModelAuthorizer(members);
    const local = { ...env, authorizer };
    const lead = await page(local, human(MANAGER, "Lead"), MANAGER, "lead");
    await settle();
    expect(lead.access).toEqual([[true, true]]);
    lead.client.submit(SAVE);
    await settle();
    const saved = lead.outcomes[0];
    if (saved?.status !== "committed") throw new Error("manager save did not land");

    members.set(MODEL, MANAGER, "editor");
    const lowered = await authorizeConnection(authorizer, { actor: human(MANAGER, "Lead"), verifiedUserId: MANAGER, modelId: MODEL, token: "t" });
    if (!lowered.ok) throw new Error(lowered.reason);
    env.hub.setPrincipal("lead", lowered.principal);
    expect(lead.access.at(-1)).toEqual([true, false]);
    expect(refusal(await lead.sendRaw({ type: "undo", revision: saved.revision }, saved.revision))).toMatch(/^Only a model manager/);
    expect((await env.sequencer.head()).elements[LINT_SETTINGS_PROJECT_ID]).toBeDefined();

    members.set(MODEL, MANAGER, "manager");
    const restored = await authorizeConnection(authorizer, { actor: human(MANAGER, "Lead"), verifiedUserId: MANAGER, modelId: MODEL, token: "t" });
    if (!restored.ok) throw new Error(restored.reason);
    env.hub.setPrincipal("lead", restored.principal);
    expect(lead.access).toEqual([[true, true], [true, false], [true, true]]);
    expect((await lead.sendRaw({ type: "undo", revision: saved.revision }, saved.revision))?.status).toBe("committed");
    expect((await env.sequencer.head()).elements[LINT_SETTINGS_PROJECT_ID]).toBeUndefined();
  });
});
