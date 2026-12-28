/** @jest-environment node */
import { VERSION_DELTA_MAX_KINDS, DEFAULT_SETTINGS, MEASURE_RULE_POINT, asElementId, asRevision, deltaDigest, quantityDeltasBetween, type BimElement, type Command, type MeasureRuleDef, type ModelState, type SavedVersion } from "@permitzip/bim-kernel";
import { PackSet, bindModelPacks, contribute, definePack, unbindModelPacks } from "@permitzip/bim-kernel/packs";
import { CLASS_POINT } from "@permitzip/bim-kernel/registry";
import {
  InMemoryBranchHost, QUANTITY_DELTA_MAX_CHANGED, SAVED_VERSION_DELTA_MAX_LINES, SAVED_VERSION_DELTA_WORDS, readSavedVersionDelta,
  type BranchRequest, type BranchServerMessage, type SavedVersionDeltaReader, type SyncClient,
} from "../src";
import { FT, modelOf, typeRecord, wallRecord } from "../../bim-kernel/__tests__/q7-fixtures";
import { attach, avery, expectAnswer, jordan, settle } from "./support/b8-branch-host";

/**
 * #2274: the quantity change between two saved versions, resolved through
 * `version_list` and read with `changed_between` / `state_at` only. It equals
 * the kernel's delta over the two full models, reads nothing it doesn't need
 * and saves nothing.
 */
const MODEL = "saved-version-delta";
const START: ModelState = { modelId: MODEL, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function wall(id: string, y: number, length = 4000): Command {
  return { type: "create_element", elementId: id, kind: "wall", levelId: "level", placement: { kind: "line", start: { x: 0, y }, end: { x: length, y } }, size: { thicknessMm: 200 } };
}

let host: InMemoryBranchHost;
let writer: SyncClient;
let client: SyncClient;
let first: SavedVersion;
let second: SavedVersion;
let atFirst: ModelState;
let atSecond: ModelState;

const readerOf = (c: SyncClient): SavedVersionDeltaReader => ({
  request: (m) => c.request(m),
  model: () => c.confirmedModel() ?? START,
});

beforeAll(async () => {
  host = await InMemoryBranchHost.start(START);
  const write = attach(host.main.hub, avery, "delta-author", { modelId: MODEL });
  writer = write.client;
  await settle();
  const post = async (command: Command) => {
    const sent = writer.submit(command);
    if (!sent.ok) throw new Error(JSON.stringify(sent.error));
    await settle();
    if (write.outcomes.at(-1)?.status !== "committed") throw new Error(JSON.stringify(write.outcomes.at(-1)));
  };
  const save = async (name: string) => expectAnswer(await writer.request({ type: "version_save", name }), "version_saved").version;
  await post({ type: "create_level", levelId: "level", name: "Ground", elevationMm: 0 });
  await post(wall("w-kept", 0));
  await post(wall("w-gone", 3000));
  first = await save("Issue 1");
  atFirst = await host.main.sequencer.head();
  await post(wall("w-new", 6000, 6000));
  await post({ type: "delete_elements", ids: ["w-gone"], policy: "refuse" });
  second = await save("Issue 2");
  atSecond = await host.main.sequencer.head();
  // Edited after the second version: the read still measures Issue 2 as saved.
  await post({ type: "move_line_end", elementId: "w-new", end: "end", to: { x: 9000, y: 6000 } });
  client = attach(host.main.hub, jordan, "delta-reader", { canWrite: false, modelId: MODEL }).client;
  await settle();
});

afterAll(() => { client?.dispose(); writer?.dispose(); });

it("measures the change between two saved versions by id or exact name, as the full models would", async () => {
  const request = jest.spyOn(client, "request");
  const headBefore = await host.main.store.head();
  const versionsBefore = await host.registry.versions(MODEL);
  try {
    const read = await readSavedVersionDelta(readerOf(client), { from: first.versionId, to: "Issue 2" });
    if ("refused" in read) throw new Error(read.refused);
    const changed = ["w-gone", "w-new"];
    const expected = quantityDeltasBetween(atFirst.elements, atSecond.elements, changed, { explain: true });
    expect(read).toEqual({
      modelId: MODEL,
      from: { versionId: first.versionId, name: "Issue 1", revision: first.revision },
      to: { versionId: second.versionId, name: "Issue 2", revision: second.revision },
      changedCount: 2,
      // The model diff of the same records: Issue 2 added w-new and removed w-gone.
      elements: { added: 1, modified: 0, removed: 1, byKind: [{ kind: "wall", added: 1, modified: 0, removed: 1 }] },
      lines: expected,
      digest: deltaDigest(expected),
    });
    expect(read.lines.length).toBeGreaterThan(0);
    expect(read.lines.flatMap((l) => l.contributors?.map((c) => c.elementId) ?? []).sort()).toEqual(changed);
    const kinds = request.mock.calls.map(([m]) => m.type);
    expect(new Set(kinds)).toEqual(new Set(["version_list", "changed_between", "state_at"]));
    expect(await host.main.store.head()).toEqual(headBefore);
    expect(await host.registry.versions(MODEL)).toEqual(versionsBefore);
  } finally { request.mockRestore(); }
});

it("returns no lines for the same version and refuses a backwards or unknown pair", async () => {
  expect(await readSavedVersionDelta(readerOf(client), { from: "Issue 1", to: first.versionId })).toMatchObject({ changedCount: 0, elements: { added: 0, modified: 0, removed: 0, byKind: [] }, lines: [], digest: deltaDigest([]) });
  expect(await readSavedVersionDelta(readerOf(client), { from: "Issue 2", to: "Issue 1" })).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.backwards("Issue 2", "Issue 1") });
  expect(await readSavedVersionDelta(readerOf(client), { from: "Issue 1", to: "v44" })).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.unnamed("v44") });
});

/** A server that answers from a fixed version list, for the refusals a real one can't reach. */
function stub(versions: readonly SavedVersion[], changed: readonly string[] = []): SavedVersionDeltaReader {
  return {
    model: () => START,
    request: async (m: BranchRequest): Promise<BranchServerMessage> => {
      if (m.type === "version_list") return { type: "versions", requestId: "r", head: 10, versions };
      if (m.type === "changed_between") return { type: "changed_between_result", requestId: "r", ids: changed, truncated: false };
      throw new Error(`unexpected ${m.type}`);
    },
  };
}
const version = (versionId: string, name: string, revision: number, modelId = MODEL): SavedVersion => ({ versionId, modelId, revision, name, savedBy: "Avery", savedAt: "2026-12-25T00:00:00.000Z" });

it("refuses another model's version, a shared name and a range past the server's limit", async () => {
  const other = version("v-other", "Theirs", 2, "someone-elses-model");
  expect(await readSavedVersionDelta(stub([version("v1", "A", 1), other]), { from: "v1", to: "v-other" })).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.otherModel("v-other") });
  expect(await readSavedVersionDelta(stub([version("v1", "Same", 1), version("v2", "Same", 2)]), { from: "Same", to: "v2" })).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.ambiguous("Same", 2) });
  expect(await readSavedVersionDelta(stub([version("v1", "A", 1), version("v9", "B", 11)]), { from: "v1", to: "v9" })).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.unsaved("v9", 10) });
  const many = Array.from({ length: QUANTITY_DELTA_MAX_CHANGED + 1 }, (_, i) => `e${i}`);
  const tooMany = await readSavedVersionDelta(stub([version("v1", "A", 1), version("v2", "B", 2)], many), { from: "v1", to: "v2" });
  expect(tooMany).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.tooMany(many.length) });
  expect("refused" in tooMany && tooMany.refused).toContain("20,000");
});

/**
 * Review cases: a stub server whose `state_at` answers come from fixed
 * records, so a malformed reply, an add-on's measure rule, a scoped session
 * and a line count past the runner's slice can each be reached.
 */
describe("review cases", () => {
  const widget = (id: string): BimElement => ({
    id, kind: "component", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "Z1", discipline: "architecture" },
    category: "zz_widget", typeName: "Widget", position: { x: 0, y: 0 }, size: { x: 1000, y: 500 }, rotationDeg: 0,
  } as unknown as BimElement);
  const WIDGET_RULE: MeasureRuleDef = {
    id: "zz.widget", label: "Widgets", classes: ["zz.widget"],
    measures: [
      { key: "qto.count", kind: "count", unit: "ea", from: "one per widget", primary: true },
      { key: "qto.area", kind: "area", unit: "m2", from: "its footprint × 2 sides", label: "Panel area" },
    ],
    measure: (el): Readonly<Record<string, number>> => (el.kind === "component" ? { "qto.count": 1, "qto.area": (2 * el.size.x * el.size.y) / 1e6 } : {}),
  };
  const ADDON = definePack({ id: "zz", name: "Test widgets", version: "1.0.0", kernel: "^1.0.0" }, [
    contribute(CLASS_POINT, [{ id: "zz.widget", label: "Widgets", discipline: "general", parent: "arch.component", recognize: { elementKinds: ["component"], where: [{ path: "category", op: "equals", value: "zz_widget" }] } }]),
    contribute(MEASURE_RULE_POINT, [WIDGET_RULE]),
  ]);

  /** v1 at revision 1, v2 at 2; `at` gives each revision's `state_at` answer for the ids asked. */
  function stateStub(at: (revision: number, ids: readonly string[]) => unknown, changed: readonly string[], opts: { modelId?: string; wholeModel?: boolean } = {}): SavedVersionDeltaReader {
    const modelId = opts.modelId ?? MODEL;
    return {
      model: () => ({ modelId, elements: {}, connections: [], settings: DEFAULT_SETTINGS }),
      ...(opts.wholeModel !== undefined ? { wholeModel: () => opts.wholeModel ?? true } : {}),
      request: async (m: BranchRequest): Promise<BranchServerMessage> => {
        if (m.type === "version_list") return { type: "versions", requestId: "r", head: 2, versions: [version("v1", "A", 1, modelId), version("v2", "B", 2, modelId)] };
        if (m.type === "changed_between") return { type: "changed_between_result", requestId: "r", ids: changed, truncated: false };
        if (m.type === "state_at") {
          const revision = m.revision === "head" ? 2 : m.revision;
          return { type: "state_at_result", requestId: "r", revision, ...(at(revision, m.ids) as object) } as BranchServerMessage;
        }
        throw new Error(`unexpected ${m.type}`);
      },
    };
  }
  const added = (revision: number, ids: readonly string[]) => ({ elements: Object.fromEntries(ids.map((id) => [id, revision === 2 ? widget(id) : null])) });

  it.each(["version_list", "range", "later"] as const)("refuses an incomplete %s answer before measuring", async (bad) => {
    const source = stateStub(added, ["g1"]);
    const reader: SavedVersionDeltaReader = {
      model: source.model,
      request: async (msg) => {
        const answer = await source.request(msg);
        if (answer.type === "versions") return { ...answer, head: bad === "version_list" ? undefined : 3 } as BranchServerMessage;
        if (msg.type === "changed_between" && answer.type === "changed_between_result" && bad === (msg.to === "head" ? "later" : "range")) {
          return { ...answer, ids: [], truncated: true } as unknown as BranchServerMessage;
        }
        return answer;
      },
    };
    const read = await readSavedVersionDelta(reader, { from: "v1", to: "v2" });
    expect(read).toEqual({ refused: expect.stringContaining(bad === "version_list" ? "valid list of saved versions" : "complete list of changed elements") });
  });

  it("refuses a state_at reply without its records instead of reading every element as removed", async () => {
    const missing = await readSavedVersionDelta(stateStub(() => ({}), ["g1"]), { from: "v1", to: "v2" });
    expect(missing).toEqual({ refused: expect.stringContaining("version 1") });
    const short = await readSavedVersionDelta(stateStub((revision) => ({ elements: revision === 2 ? {} : { g1: null } }), ["g1"]), { from: "v1", to: "v2" });
    expect(short).toEqual({ refused: expect.stringContaining("version 2") });
    const wrongRecord = await readSavedVersionDelta(stateStub((revision) => ({ elements: { g1: revision === 2 ? widget("g9") : null } }), ["g1"]), { from: "v1", to: "v2" });
    expect(wrongRecord).toEqual({ refused: expect.stringContaining("version 2") });
    const notRecords = await readSavedVersionDelta(stateStub(() => ({ elements: "g1" }), ["g1"]), { from: "v1", to: "v2" });
    expect("refused" in notRecords).toBe(true);
  });

  it("measures with the add-ons the model has, not only the built-in rules", async () => {
    const modelId = "saved-version-delta-addon";
    bindModelPacks(modelId, PackSet.create([ADDON]));
    try {
      const read = await readSavedVersionDelta(stateStub(added, ["g1"], { modelId }), { from: "v1", to: "v2", all: true });
      if ("refused" in read) throw new Error(read.refused);
      const area = read.lines.find((l) => l.measure === "qto.area");
      expect(area).toMatchObject({ delta: 1 });
      // Grouped under the add-on's class, not as a generic component.
      expect(area?.label).toContain("widgets");
    } finally { unbindModelPacks(modelId); }
  });

  it("refuses a session that holds only part of the model, whose hosts it can't see whole", async () => {
    const read = await readSavedVersionDelta(stateStub(added, ["g1"], { wholeModel: false }), { from: "v1", to: "v2" });
    expect(read).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.partModel });
  });

  it("refuses oversize open kind names and counts before passing them to the runner", async () => {
    const read = (kinds: string[]) => readSavedVersionDelta(stateStub((revision, ids) => ({
      elements: Object.fromEntries(ids.map(id => [id, revision === 2 ? { ...widget(id), kind: kinds[Number(id)] } : null])),
    }), kinds.map((_, i) => String(i))), { from: "v1", to: "v2" });
    expect(await read(["x".repeat(201)])).toEqual({ refused: SAVED_VERSION_DELTA_WORDS.badRecords(2) });
    const kinds = Array.from({ length: VERSION_DELTA_MAX_KINDS + 1 }, (_, i) => "extension_" + i);
    expect(await read(kinds)).toEqual({ refused: expect.stringContaining("element kinds") });
  });

  it("refuses more quantity lines than a script can be handed", async () => {
    const ids = ["g1", "g2", "g3"];
    const read = await readSavedVersionDelta(stateStub(added, ids), { from: "v1", to: "v2", all: true }, { maxLines: 1 });
    expect(read).toEqual({ refused: expect.stringContaining("more than a script can be handed (1)") });
    expect(SAVED_VERSION_DELTA_MAX_LINES).toBe(5000);
  });
});

it("includes unchanged walls under both codes after a type edit, even when a wall changes later", async () => {
  const system = "firm:cost_codes";
  const partition = (code: string) => typeRecord("t", "Partition", { classification: [{ system, code }] });
  const instance = (id: string, y: number) => wallRecord(id, { x: 0, y }, { x: 10 * FT, y }, { typeId: asElementId("t") });
  const before = modelOf([partition("W1"), instance("w1", 0), instance("w2", 4000)]).elements;
  const after = { ...before, t: partition("W2") };
  const head = Object.fromEntries(Object.entries(after).filter(([id]) => id !== "w2"));
  const versions = [version("v1", "First", 1), version("v2", "Second", 2)];
  const read = await readSavedVersionDelta({
    model: () => ({ ...START, elements: head }),
    request: async (m) => {
      if (m.type === "version_list") return { type: "versions", requestId: "r", head: 3, versions };
      if (m.type === "changed_between") return { type: "changed_between_result", requestId: "r", ids: m.from === 1 ? ["t"] : ["w2"], truncated: false };
      if (m.type === "state_at") {
        if (m.revision === "head") throw new Error("Expected a saved revision");
        const snapshot: ModelState["elements"] = m.revision === 1 ? before : after;
        return { type: "state_at_result", requestId: "r", revision: m.revision, elements: Object.fromEntries(m.ids.map(id => [id, snapshot[id] ?? null])) };
      }
      throw new Error(`unexpected ${m.type}`);
    },
  }, { from: "v1", to: "v2" });
  if ("refused" in read) throw new Error(read.refused);
  const expected = quantityDeltasBetween(before, after, ["t"], { explain: true });
  expect(read.lines.map((line) => line.delta)).toEqual([-6.096, 6.096]);
  expect(read.lines).toEqual(expected);
  // One type record changed: its instances are measured again but counted as changed elements only if they changed.
  expect(read.elements).toEqual({ added: 0, modified: 1, removed: 0, byKind: [{ kind: before.t!.kind, added: 0, modified: 1, removed: 0 }] });
  expect(read.digest).toBe(deltaDigest(expected));
});
