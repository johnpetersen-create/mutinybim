/**
 * @jest-environment node
 *
 * An older app or script server saves a part type as a whole, after its own
 * command schema has dropped the connector fields it doesn't know. Such a save
 * must not take a connector's role, end type, open-as-designed mark or values,
 * a support mark or a named datum frame off the stored type. Fails before: the save was committed and the value was gone.
 */
import {
  CONNECTOR_END_TYPES_FEATURE,
  CONNECTOR_ROLE_FEATURE,
  PARTS_CONNECTOR_DISPOSITIONS_FEATURE,
  PARTS_CONNECTOR_VALUES_FEATURE,
  PARTS_DATUM_FRAMES_FEATURE,
  PARTS_HUNG_HOSTING_FEATURE,
  PARTS_SUPPORT_SOLIDS_FEATURE,
  connectorSchema,
  exampleFloorDrain,
  partTypeDefinitionSchema,
  type Command,
  type CommandRequest,
  type ElementId,
  type PartConnector,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { lineageDeltaDigest } from "@permitzip/bim-kernel/lineages";
import { z } from "zod";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { InMemoryBranchHost, SyncClient, clientProtocol, sequencerLander, type CommitOutcome, type ServedModel } from "../src";
import { avery, expectAnswer, settle } from "./support/b8-branch-host";
import { admit, BASE, expectLineage, sam, startCopies } from "./support/w11-copies";

const TYPE_ID = "floor-drain";
const plain = exampleFloorDrain();
const RICH = { role: "passthrough", endType: "mechanical.flanged", openAsDesigned: true, values: { "plumb.bowl_length": 533, "param.air_gap": 25 } } as const;
const ALL_FIELDS = ["role", "endType", "openAsDesigned", "values"] as const;
type Field = keyof typeof RICH;
const ALL_FEATURES = [CONNECTOR_ROLE_FEATURE, CONNECTOR_END_TYPES_FEATURE, PARTS_CONNECTOR_DISPOSITIONS_FEATURE, PARTS_CONNECTOR_VALUES_FEATURE];

/** The floor drain with `fields` set on its first connector. */
function drainWith(fields: Partial<Pick<PartConnector, Field>>): PartTypeDefinition {
  return { ...plain, connectors: plain.connectors.map((c, i) => (i === 0 ? { ...c, ...fields } : c)) };
}

/** The part type schema of an app from before `fields`: like any plain object schema, it drops what it doesn't list. */
function olderSchema(fields: readonly Field[]) {
  return partTypeDefinitionSchema.extend({
    connectors: z.array(connectorSchema.omit({
      ...(fields.includes("role") ? { role: true as const } : {}),
      ...(fields.includes("endType") ? { endType: true as const } : {}),
      ...(fields.includes("openAsDesigned") ? { openAsDesigned: true as const } : {}),
      ...(fields.includes("values") ? { values: true as const } : {}),
    })),
  });
}

/** An app connected to one model, which says it doesn't read `missing`. Everything goes through the real hub. */
async function join({ hub }: Pick<ServedModel, "hub">, id: string, missing: readonly string[], modelId?: string) {
  const outcomes: CommitOutcome[] = [];
  const conn = { id, send: (data: string) => client.receive(data) };
  const toServer = (data: string) => {
    const msg = JSON.parse(data);
    if (msg.type !== "hello") return data;
    return JSON.stringify({ ...msg, protocol: { ...msg.protocol, features: msg.protocol.features.filter((f: string) => !missing.includes(f)) } });
  };
  const client: SyncClient = new SyncClient(
    { send: (data) => void hub.handle(conn, toServer(data)), close: () => hub.leave(conn) },
    avery, { onOutcome: (_request, outcome) => outcomes.push(outcome) }, 60_000, { clientSessionId: `${id}-session`, meter: null, ...(modelId ? { modelId } : {}) },
  );
  hub.join(conn, { actorId: avery.id, canWrite: true });
  client.opened();
  await settle();
  const type = () => {
    const el = client.view()?.elements[TYPE_ID];
    if (el?.kind !== "part_type") throw new Error("The app has no part type");
    return el.definition;
  };
  const submit = (command: Command) => {
    const sent = client.submit(command);
    if (!sent.ok) throw new Error(sent.error.message);
    return sent;
  };
  const answer = async (command: Command) => {
    submit(command);
    await settle();
    const outcome = outcomes.at(-1);
    if (!outcome) throw new Error("The edit was not answered");
    return outcome;
  };
  return {
    client, outcomes, type, submit, answer, leave: () => hub.leave(conn),
    /** The whole type as the server sent it, changed, as this app would save it. */
    saveOf: (change: (definition: PartTypeDefinition) => PartTypeDefinition): Command => ({ type: "save_part_types", types: [{ typeId: TYPE_ID, definition: change(type()) }] }),
    save(change: (definition: PartTypeDefinition) => PartTypeDefinition) { return answer(this.saveOf(change)); },
  };
}

/** A connection that sends requests as they are, with no app predicting them first. */
async function plainConnection({ hub }: Pick<ServedModel, "hub">, id: string, missing: readonly string[]) {
  const answers: { type: string; outcome?: CommitOutcome }[] = [];
  const conn = { id, send: (data: string) => { answers.push(JSON.parse(data)); } };
  const protocol = clientProtocol();
  hub.join(conn, { actorId: avery.id, canWrite: true });
  await hub.handle(conn, JSON.stringify({ type: "hello", actor: avery, lastRevision: -1, protocol: { ...protocol, features: protocol.features.filter((f) => !missing.includes(f)) } }));
  return {
    send: (request: CommandRequest) => hub.handle(conn, JSON.stringify({ type: "command", request })),
    outcomes: () => answers.filter((m) => m.type === "outcome").map((m) => m.outcome),
  };
}

/** A host holding the drain. */
async function hold(stored: PartTypeDefinition) {
  const host = await InMemoryBranchHost.start(twoLevels("older-app-connector").head);
  const { store, sequencer } = host.main;
  const seeded = await sequencer.submit({
    actor: avery, idempotencyKey: "seed-the-type", baseRevision: (await store.head()).revision, command: { type: "save_part_types", types: [{ typeId: TYPE_ID, definition: stored }] },
  });
  expect(seeded).toMatchObject({ status: "committed" });
  return host;
}

async function storedType({ store }: Pick<ServedModel, "store">): Promise<PartTypeDefinition> {
  const el = (await store.head()).elements[TYPE_ID];
  if (el?.kind !== "part_type") throw new Error("The part type is missing");
  return el.definition;
}

/** A host holding the drain, and an app joined to it that doesn't read `missing`. */
async function open(stored: PartTypeDefinition, missing: readonly string[]) {
  const host = await hold(stored);
  const app = await join(host.main, "older", missing);
  const undo = async () => app.answer({ type: "undo", revision: (await host.main.store.head()).revision });
  return { host, save: (change: (definition: PartTypeDefinition) => PartTypeDefinition) => app.save(change), undo, type: () => storedType(host.main), leave: app.leave };
}

const renamed = (definition: PartTypeDefinition): PartTypeDefinition => ({ ...definition, description: "Renamed" });
const label = plain.connectors[0]?.label ?? "";

describe("an older app's save of a whole part type", () => {
  it.each([
    { field: "role", feature: CONNECTOR_ROLE_FEATURE, words: "role (passthrough)" },
    { field: "endType", feature: CONNECTOR_END_TYPES_FEATURE, words: "end type (mechanical.flanged)" },
    { field: "openAsDesigned", feature: PARTS_CONNECTOR_DISPOSITIONS_FEATURE, words: "open-as-designed mark" },
    { field: "values", feature: PARTS_CONNECTOR_VALUES_FEATURE, words: "values (plumb.bowl_length, param.air_gap)" },
  ] as const)("can't drop a connector's $field: the save is refused and names it", async ({ field, feature, words }) => {
    const stored = drainWith({ [field]: RICH[field] });
    const app = await open(stored, [feature]);
    const outcome = await app.save((definition) => olderSchema([field]).parse(renamed(definition)));
    expect(await app.type()).toEqual(stored);
    expect(outcome).toMatchObject({ status: "rejected", error: { code: "invalid_value", elementIds: [TYPE_ID] } });
    if (outcome.status !== "rejected") return;
    expect(outcome.error.message).toContain(`${label}: ${words}`);
    expect(outcome.error.message).toMatch(/Nothing was saved\. Update .* then save again/);
    app.leave();
  });


  it("names every setting it would lose, in one message", async () => {
    const app = await open(drainWith(RICH), ALL_FEATURES);
    const outcome = await app.save((definition) => olderSchema(ALL_FIELDS).parse(renamed(definition)));
    expect(outcome.status === "rejected" && outcome.error.message).toContain(`${label}: role (passthrough), end type (mechanical.flanged), open-as-designed mark, values (plumb.bowl_length, param.air_gap)`);
    app.leave();
  });

  it("names the first four of a connector's values and counts the rest", async () => {
    const values = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`param.size_${i + 1}`, i]));
    const app = await open(drainWith({ values }), [PARTS_CONNECTOR_VALUES_FEATURE]);
    const outcome = await app.save((definition) => olderSchema(["values"]).parse(renamed(definition)));
    expect(outcome.status === "rejected" && outcome.error.message).toContain(`${label}: values (param.size_1, param.size_2, param.size_3, param.size_4 and 36 more). Nothing`);
    app.leave();
  });

  it("goes through when the stored values are an empty list", async () => {
    const app = await open(drainWith({ values: {} }), [PARTS_CONNECTOR_VALUES_FEATURE]);
    expect(await app.save((definition) => olderSchema(["values"]).parse(renamed(definition)))).toMatchObject({ status: "committed" });
    app.leave();
  });

  it("goes through when it sends the values back as they were", async () => {
    const app = await open(drainWith(RICH), ALL_FEATURES);
    expect(await app.save(renamed)).toMatchObject({ status: "committed" });
    expect(await app.type()).toEqual(renamed(drainWith(RICH)));
    app.leave();
  });

  it("goes through on a type that has none of these values, and can still be undone", async () => {
    const app = await open(plain, ALL_FEATURES);
    expect(await app.save((definition) => olderSchema(ALL_FIELDS).parse(renamed(definition)))).toMatchObject({ status: "committed" });
    expect((await app.type()).description).toBe("Renamed");
    expect(await app.undo()).toMatchObject({ status: "committed" });
    expect(await app.type()).toEqual(plain);
    app.leave();
  });

  it("goes through when the person removes the connector itself", async () => {
    const app = await open(drainWith(RICH), ALL_FEATURES);
    const without = (definition: PartTypeDefinition) => olderSchema(ALL_FIELDS).parse({ ...definition, connectors: definition.connectors.slice(1) });
    expect(await app.save(without)).toMatchObject({ status: "committed" });
    app.leave();
  });
});

it("an up-to-date app can still clear these values", async () => {
  const app = await open(drainWith(RICH), []);
  expect(await app.save(() => plain)).toMatchObject({ status: "committed" });
  expect(await app.type()).toEqual(plain);
  app.leave();
});

const stripped = (definition: PartTypeDefinition): PartTypeDefinition => olderSchema(ALL_FIELDS).parse(renamed(definition));
const cleared = (field: Field) => (definition: PartTypeDefinition): PartTypeDefinition => ({
  ...definition, connectors: definition.connectors.map((c, i) => (i === 0 ? { ...c, [field]: undefined } : c)),
});
const REFUSED = { status: "rejected", error: { code: "invalid_value", elementIds: [TYPE_ID] } };

/** Keep the model's edits waiting until `release`. */
function holdEdits({ sequencer }: Pick<ServedModel, "sequencer">): () => void {
  let release = () => {};
  void sequencer.serialize(() => new Promise<void>((resolve) => { release = resolve; }));
  return () => release();
}

describe("whose save it is decides, not who else is connected", () => {
  it("refuses an older app's save that was waiting when the app left, and the settings are there when it is back", async () => {
    const host = await hold(drainWith(RICH));
    const [older, current] = [await join(host.main, "older", ALL_FEATURES), await join(host.main, "current", [])];
    const before = (await host.main.store.head()).revision;
    const release = holdEdits(host.main);
    await settle();
    older.submit(older.saveOf(stripped));
    await settle();
    older.leave();
    release();
    await settle();
    expect(await storedType(host.main)).toEqual(drainWith(RICH));
    expect((await host.main.store.head()).revision).toBe(before);
    expect(current.type()).toEqual(drainWith(RICH));
    expect((await join(host.main, "older-again", ALL_FEATURES)).type()).toEqual(drainWith(RICH));
  });

  it("saves an up-to-date app's clear that was waiting when the app left, with only an older one still there", async () => {
    const host = await hold(drainWith(RICH));
    await join(host.main, "older", ALL_FEATURES);
    const current = await join(host.main, "current", []);
    const release = holdEdits(host.main);
    await settle();
    current.submit(current.saveOf(cleared("values")));
    await settle();
    current.leave();
    release();
    await settle();
    expect(await storedType(host.main)).toEqual(cleared("values")(drainWith(RICH)));
  });

  it("judges a save by the app that sent it first when it is sent again under the same key", async () => {
    const host = await hold(drainWith(RICH));
    const older = await join(host.main, "older", ALL_FEATURES);
    const release = holdEdits(host.main);
    await settle();
    const { request } = older.submit(older.saveOf(stripped));
    await settle();
    older.leave();
    // The same request again, from a connection that reads everything: while it waits, then once it was refused.
    const newer = await plainConnection(host.main, "newer", []);
    const again = newer.send(request);
    await settle();
    release();
    await again;
    await newer.send(request);
    expect(newer.outcomes()).toHaveLength(2);
    for (const outcome of newer.outcomes()) expect(outcome).toMatchObject(REFUSED);
    expect(await storedType(host.main)).toEqual(drainWith(RICH));
  });

  it.each(ALL_FIELDS)("an up-to-date app clears a connector's %s while an older one is connected", async (field) => {
    const host = await hold(drainWith(RICH));
    await join(host.main, "older", ALL_FEATURES);
    const current = await join(host.main, "current", []);
    expect(await current.save(cleared(field))).toMatchObject({ status: "committed" });
    const [first] = (await storedType(host.main)).connectors;
    expect(first?.[field]).toBeUndefined();
    for (const kept of ALL_FIELDS) if (kept !== field) expect(first?.[kept]).toEqual(RICH[kept]);
  });

  it("still keeps an up-to-date app from writing a new value while an older one is connected", async () => {
    const host = await hold(plain);
    await join(host.main, "older", ALL_FEATURES);
    const current = await join(host.main, "current", []);
    expect(await current.save(() => drainWith(RICH))).toMatchObject({ status: "rejected", error: { message: expect.stringContaining("can't be saved yet") } });
  });

  it("refuses the older app with only up-to-date ones connected, and on its own", async () => {
    const host = await hold(drainWith(RICH));
    const older = await join(host.main, "older", ALL_FEATURES);
    const current = await join(host.main, "current", []);
    expect(await older.save(stripped)).toMatchObject(REFUSED);
    current.leave();
    expect(await older.save(stripped)).toMatchObject(REFUSED);
    expect(await storedType(host.main)).toEqual(drainWith(RICH));
  });

  it("an older app can undo an up-to-date app's clear", async () => {
    const host = await hold(drainWith(RICH));
    const older = await join(host.main, "older", ALL_FEATURES);
    const current = await join(host.main, "current", []);
    expect(await current.save(cleared("role"))).toMatchObject({ status: "committed" });
    const undo = async () => older.answer({ type: "undo", revision: (await host.main.store.head()).revision });
    expect(await undo()).toMatchObject({ status: "committed" });
    expect(await storedType(host.main)).toEqual(drainWith(RICH));
  });
});

describe("an edit that no app sent", () => {
  it("is held to what an older app reads when the caller doesn't say who wrote it", async () => {
    const host = await hold(drainWith(RICH));
    const { sequencer, store } = host.main;
    const outcome = await sequencer.submit({
      actor: avery, idempotencyKey: "nobody-said", baseRevision: (await store.head()).revision, command: { type: "save_part_types", types: [{ typeId: TYPE_ID, definition: plain }] },
    });
    expect(outcome).toMatchObject(REFUSED);
  });

  it("a merge lands a clear made on a branch while an older app is on Main", async () => {
    const host = await hold(drainWith(RICH));
    await join(host.main, "older", ALL_FEATURES);
    const record = (await host.main.store.head()).elements[TYPE_ID];
    if (record?.kind !== "part_type") throw new Error("The part type is missing");
    const landed = await sequencerLander({ sequencer: host.main.sequencer, actor: avery, branchModelId: "older-app-connector~branch" })
      .land({ writes: [{ elementId: record.id, record: { ...record, definition: plain } }], add: [], remove: [], label: "Clear the settings" });
    expect(landed).toMatchObject({ ok: true });
    expect(await storedType(host.main)).toEqual(plain);
  });

  it("a branch that cleared a role is updated from its parent and merged into it with older apps on both", async () => {
    const host = await hold(drainWith(RICH));
    const main = await join(host.main, "main", []);
    const branch = async (name: string, from?: string) => {
      const { branch: made } = expectAnswer(await main.client.request({ type: "branch_create", name, ...(from ? { from } : {}) }), "branch_saved");
      const served = await host.open(made.modelId);
      if (!served) throw new Error(`${name} did not open`);
      return { id: made.branchId, served, app: await join(served, `${name}-app`, [], made.modelId), older: await join(served, `${name}-older`, ALL_FEATURES, made.modelId) };
    };
    const parent = await branch("Drains");
    const child = await branch("Floor drains", parent.id);
    expect(await child.app.save(cleared("role"))).toMatchObject({ status: "committed" });

    expect(await parent.app.answer({ type: "create_level", levelId: "roof", name: "Roof", elevationMm: 9000 })).toMatchObject({ status: "committed" });
    const updated = expectAnswer(await child.app.client.request({ type: "branch_rebase" }), "branch_rebase_result");
    expect(updated).toMatchObject({ status: "rebased" });
    expect((await storedType(child.served)).connectors[0]?.role).toBeUndefined();

    expect(expectAnswer(await main.client.request({ type: "branch_merge_into", source: child.id, target: parent.id, includeIds: [TYPE_ID] }), "branch_merge_into_result")).toMatchObject({ status: "merged" });
    expect((await storedType(parent.served)).connectors[0]?.role).toBeUndefined();
  });

  it("the design accepts a contractor's cleared role back while an older app is on it", async () => {
    const env = await startCopies();
    const design = await admit(env, avery, BASE);
    const send = async (session: typeof design, definition: PartTypeDefinition) => {
      session.client.submit({ type: "save_part_types", types: [{ typeId: TYPE_ID, definition }] });
      await settle();
      expect(session.outcomes.at(-1)).toMatchObject({ status: "committed" });
    };
    await send(design, drainWith(RICH));
    const { lineage } = expectLineage(await (await admit(env, sam, BASE)).ask({ type: "lineage_create", name: "Shop drawings", role: "shop", owner: { party: "Acme Mechanical" } }), "lineage_saved");
    const shopId = `${BASE}~${lineage.id}`;
    await send(await admit(env, sam, shopId), cleared("role")(drainWith(RICH)));
    env.copies.grant(BASE, lineage.id, avery.id, "review");
    const shop = await env.host.open(shopId);
    if (!shop || !lineage.parent) throw new Error("The copy did not open");
    const { elements } = await shop.store.head();
    const deltaDigest = lineageDeltaDigest([TYPE_ID], lineage.parent.revision, (id: ElementId) => elements[id] ?? null);
    await join(env.host.main, "older", ALL_FEATURES);
    expectLineage(await (await admit(env, avery, BASE)).ask({ type: "lineage_accept_back", from: lineage.id, recordIds: [TYPE_ID], deltaDigest }), "lineage_act_recorded");
    expect(await storedType(env.host.main)).toEqual(cleared("role")(drainWith(RICH)));
  });

  it("an older app discards a branch's own change, since Main's record comes from the server", async () => {
    const host = await hold(plain);
    const main = await join(host.main, "main", []);
    const { branch } = expectAnswer(await main.client.request({ type: "branch_create", name: "Drains" }), "branch_saved");
    const served = await host.open(branch.modelId);
    if (!served) throw new Error("The branch did not open");
    const app = await join(served, "app", [], branch.modelId);
    expect(await app.save(() => drainWith(RICH))).toMatchObject({ status: "committed" });
    const older = await plainConnection(served, "older", ALL_FEATURES);
    await older.send({ idempotencyKey: "discard-the-type", baseRevision: (await served.store.head()).revision, actor: avery, command: { type: "discard_branch_changes", ids: [TYPE_ID] } });
    expect(older.outcomes()).toMatchObject([{ status: "committed" }]);
    expect(await storedType(served)).toEqual(plain);
  });
});

describe("a mounting only newer apps store", () => {
  const hung: PartTypeDefinition = { ...plain, hosting: "suspended" };
  const blank = ({ hosting: _dropped, ...definition }: PartTypeDefinition): PartTypeDefinition => definition;

  it("is kept when the older app that would drop it left before its save was decided", async () => {
    const host = await hold(hung);
    const older = await join(host.main, "older", [PARTS_HUNG_HOSTING_FEATURE]);
    const release = holdEdits(host.main);
    await settle();
    older.submit(older.saveOf((definition) => blank(renamed(definition))));
    await settle();
    older.leave();
    release();
    await settle();
    expect(await storedType(host.main)).toEqual(hung);
  });

  it("is cleared by an up-to-date app while an older one is connected, and only that", async () => {
    const host = await hold(hung);
    const older = await join(host.main, "older", [PARTS_HUNG_HOSTING_FEATURE]);
    const current = await join(host.main, "current", []);
    const refused = await older.save(blank);
    expect(refused).toMatchObject(REFUSED);
    expect(refused.status === "rejected" && refused.error.message).toContain("would drop how it is mounted (suspended). Nothing was saved. Update the app or script server you are saving from");
    expect(await current.save((definition) => ({ ...definition, hosting: "ceiling_space" }))).toMatchObject({ status: "rejected", error: { message: expect.stringContaining("can't be saved yet") } });
    expect(await current.save(blank)).toMatchObject({ status: "committed" });
    expect((await storedType(host.main)).hosting).toBeUndefined();
  });
});

describe("named datum frames only newer apps store", () => {
  const frame = (name: string, x: number) => ({ name, originMm: [x, 0, 0] as [number, number, number], yawDeg: 0 });
  const framed: PartTypeDefinition = { ...plain, datumFrames: [frame("Axis", 0), frame("Outlet", 50)] };
  const blank = ({ datumFrames: _dropped, ...definition }: PartTypeDefinition): PartTypeDefinition => definition;

  it("are kept when the older app that would drop them left before its save was decided", async () => {
    const host = await hold(framed);
    const older = await join(host.main, "older", [PARTS_DATUM_FRAMES_FEATURE]);
    await join(host.main, "current", []);
    const release = holdEdits(host.main);
    await settle();
    older.submit(older.saveOf((definition) => blank(renamed(definition))));
    await settle();
    older.leave();
    release();
    await settle();
    expect(await storedType(host.main)).toEqual(framed);
  });

  it("an older app is told that it is old and what it would drop, and may save them back as they were", async () => {
    const host = await hold(framed);
    const older = await join(host.main, "older", [PARTS_DATUM_FRAMES_FEATURE]);
    const refused = await older.save(blank);
    expect(refused).toMatchObject(REFUSED);
    const message = refused.status === "rejected" ? refused.error.message : "";
    expect(message).toContain("can't be saved from this older version, because it would drop its named datum frames (Axis, Outlet). Nothing was saved. Update the app or script server you are saving from");
    expect(message).not.toContain("model server");
    expect(await older.save(renamed)).toMatchObject({ status: "committed" });
    expect(await storedType(host.main)).toEqual(renamed(framed));
  });

  it("an up-to-date app takes them off while an older one is connected, but adds and moves none", async () => {
    const host = await hold(framed);
    await join(host.main, "older", [PARTS_DATUM_FRAMES_FEATURE]);
    const current = await join(host.main, "current", []);
    const save = (...datumFrames: ReturnType<typeof frame>[]) => current.save((definition) => ({ ...definition, datumFrames }));
    // Even in a save that also takes one off.
    for (const frames of [[frame("Outlet", 60)], [frame("Axis", 0), frame("Inlet", 50)], [frame("Outlet", 50), frame("Axis", 0)]]) {
      expect(await save(...frames)).toMatchObject({ status: "rejected", error: { message: expect.stringContaining("can't be saved yet") } });
    }
    expect(await save(frame("Outlet", 50))).toMatchObject({ status: "committed" });
    expect(await current.save(blank)).toMatchObject({ status: "committed" });
    expect(await storedType(host.main)).toEqual(plain);
  });
});

describe("support marks only newer apps store", () => {
  // An app that doesn't read the marks can't open a model that holds one, so its save can only meet them in the queue.
  it("are kept when an older app's save is decided after them, once that app has left", async () => {
    const { model: _sketched, ...simple } = plain;
    const hung = (mark: { support?: true }): PartTypeDefinition => ({ ...simple, geometry: [{ kind: "box", center: [0, 0, 0], size: [300, 300, 100] }, { kind: "box", center: [0, 0, 500], size: [10, 10, 900], ...mark }] });
    const marked = hung({ support: true });
    const host = await hold(hung({}));
    const older = await join(host.main, "older", [PARTS_SUPPORT_SOLIDS_FEATURE]);
    const current = await join(host.main, "current", []);
    const release = holdEdits(host.main);
    await settle();
    current.submit(current.saveOf(() => marked));
    await settle();
    older.submit(older.saveOf(renamed));
    await settle();
    older.leave();
    release();
    await settle();
    expect(await storedType(host.main)).toEqual(marked);
  });
});
