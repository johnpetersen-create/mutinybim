/**
 * @jest-environment node
 *
 * A form that needs the whole model must not answer from the areas one
 * session loaded: what it would refuse can sit on a level nobody sent.
 */
import { asElementId, builtinFormTemplate, createPortableNativePackage, evaluateFormSchedule, independentFork, sliceModel, type Actor, type Interest, type ModelState } from "@permitzip/bim-kernel";
import { applyCommand, fixture } from "../../bim-first-party/__tests__/fp-fixture";
import { InMemoryCommitStore, Sequencer, SyncClient, SyncHub } from "../src";
import { sanitizeModelSnapshot } from "../src/branches/compare-to-base";

const DECK: Interest = { areas: [{ level: "Deck" }] };
const BOTH: Interest = { areas: [{ level: "Deck" }, { level: "Upper" }] };
const KINDS = ["fp_balanced_study", "fp_loss_detail"];

/** The fixture's wet system on Deck, with an empty level above it. */
function wetModel(): ModelState {
  return applyCommand(fixture(0), { type: "create_level", levelId: "upper", name: "Upper", elevationMm: 4000 });
}

/** The same system with one more pipe on Upper that nothing connects to it. */
function withHiddenPipe(): ModelState {
  return applyCommand(wetModel(), {
    type: "route_run", idPrefix: "stray", levelId: "upper", domain: "pipe", elevationMm: 2500,
    system: { id: "s", kind: "fire_protection_wet", name: "FP wet" },
    size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
    points: [{ x: 0, y: 9000 }, { x: 3000, y: 9000 }],
  });
}

function problem(model: ModelState, kind: string): string | null {
  return evaluateFormSchedule(model, { kind, elementId: asElementId("s"), template: builtinFormTemplate(kind) }).problem;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
}

async function serve(model: ModelState) {
  const hub = new SyncHub(await Sequencer.start(new InMemoryCommitStore(model)));
  const clients: SyncClient[] = [];
  return {
    async join(id: string, interest?: Interest): Promise<SyncClient> {
      const actor: Actor = { id, name: id, kind: "human" };
      const conn = { id, send: (data: string) => client.receive(data) };
      const client: SyncClient = new SyncClient(
        { send: (data) => void hub.handle(conn, data), close: () => hub.leave(conn) }, actor, {}, 60_000, interest ? { interest } : {});
      clients.push(client);
      hub.join(conn);
      client.opened();
      await settle();
      return client;
    },
    close: () => clients.forEach((client) => client.closed()),
  };
}

function held(client: SyncClient): ModelState {
  const model = client.confirmedModel();
  if (!model) throw new Error("client has no model");
  return model;
}

test("the kernel's own slice says it is partial, and no interest is still the whole model", () => {
  const model = withHiddenPipe();
  const slice = sliceModel(model, DECK);
  expect(Object.keys(slice.elements)).not.toContain("stray-s1");
  expect(slice.partialRead).toBe(true);
  expect(sliceModel(slice, undefined).partialRead).toBe(true);
  expect(sliceModel(model, undefined)).toBe(model);
  for (const kind of KINDS) {
    expect(problem(model, kind)).toContain("DISCONNECTED_RECORD");
    expect(problem(slice, kind)).toContain("INCOMPLETE_SCOPE");
  }
});

test("a session that loaded one level refuses, where the whole model names the disconnected pipe", async () => {
  const server = await serve(withHiddenPipe());
  const area = await server.join("area", DECK);
  const whole = await server.join("whole");
  expect(held(area).elements["stray-s1"]).toBeUndefined();
  expect(held(whole).partialRead).toBeUndefined();
  for (const kind of KINDS) {
    expect(problem(held(area), kind)).toContain("INCOMPLETE_SCOPE");
    expect(problem(held(whole), kind)).toContain("DISCONNECTED_RECORD");
  }
  server.close();
});

test("narrowing, widening, edits and predictions all keep the mark; a whole-model session answers", async () => {
  const server = await serve(wetModel());
  const area = await server.join("area", DECK);
  const whole = await server.join("whole");
  const refuses = (model: ModelState | null) => {
    if (!model) throw new Error("no model");
    expect(model.partialRead).toBe(true);
    for (const kind of KINDS) expect(problem(model, kind)).toContain("INCOMPLETE_SCOPE");
  };
  const answers = () => { for (const kind of KINDS) expect(problem(held(whole), kind)).toBeNull(); };
  refuses(held(area));
  answers();

  // Every level is loaded, but the client was still sent only the areas it named.
  area.setInterest(BOTH);
  refuses(held(area));
  await settle();
  refuses(held(area));

  expect(area.submit({ type: "create_level", levelId: "roof", name: "Roof", elevationMm: 8000 }).ok).toBe(true);
  refuses(area.view());
  await settle();
  expect(held(area).revision).toBe(held(whole).revision);
  refuses(held(area));
  answers();

  // Back to a whole read: the same person opens the model without an area.
  const reopened = await server.join("reopened");
  for (const kind of KINDS) {
    const def = { kind, elementId: asElementId("s"), template: builtinFormTemplate(kind) };
    expect(evaluateFormSchedule(held(reopened), def)).toEqual(evaluateFormSchedule(held(whole), def));
  }
  // A whole copy narrowed to one level stops answering.
  whole.setInterest(DECK);
  refuses(held(whole));
  server.close();
});

test("a copy rebuilt from an area is still partial, and can't be saved as a package", () => {
  const whole = withHiddenPipe();
  const area = sliceModel(whole, DECK);
  for (const copy of [sanitizeModelSnapshot(area, 1), independentFork(area, "fork")])
    for (const kind of KINDS) expect(problem(copy, kind)).toMatch(/INCOMPLETE_SCOPE/);
  const source = { scope: "main" as const, revision: 1 };
  expect(() => createPortableNativePackage({ model: area, source })).toThrow(/needs the whole model/);
  expect(createPortableNativePackage({ model: whole, source }).model.partialRead).toBeUndefined();
  expect(sanitizeModelSnapshot(whole, 1).partialRead).toBeUndefined();
});
