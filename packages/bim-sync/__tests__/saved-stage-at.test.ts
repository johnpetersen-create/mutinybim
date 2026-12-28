/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, planCommit, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { BranchService, InMemoryBranchRegistry, InMemoryCommitStore, readSavedStageAt, SAVED_STAGE_AT_WORDS, storeHistory, type BranchRequest, type BranchServerMessage } from "../src";

/** #2350: the stage of named elements at saved revisions, through `version_list` and `state_at` only. */

const modelId = "stage-at-sample";
const now = () => "2026-01-01T00:00:00.000Z";
const outline = [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 2400 }, { x: 0, y: 2400 }];

async function fixture() {
  let head: ModelState = { modelId, revision: asRevision(0), elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
  const history: Changeset[] = [];
  const commit = (command: Command) => {
    const decided = withUpgradePolicy(() => true, () =>
      planCommit(head, [], { idempotencyKey: "stage-at-" + head.revision, baseRevision: head.revision, actor: { id: "editor", name: "Editor", kind: "human" }, command }, now),
    );
    if (!decided.ok) throw new Error(decided.error.message);
    head = decided.model;
    history.push(decided.changeset);
  };
  const registry = new InMemoryBranchRegistry(now);
  const save = (name: string) => registry.saveVersion({ modelId, revision: head.revision, name, savedBy: "editor" });
  commit({ type: "create_level", levelId: "L1", name: "L1", elevationMm: 0 });
  commit({ type: "create_element", elementId: "wall-a", kind: "wall", levelId: "L1", placement: { kind: "line", start: outline[0]!, end: outline[1]! } });
  commit({ type: "add_construction_stage", stageId: "shell", name: "Shell", plannedStart: "2027-01-05", plannedFinish: "2027-02-20" });
  commit({ type: "add_construction_stage", stageId: "inside", name: "Inside" });
  commit({ type: "set_construction_stage", elementIds: ["wall-a"], stageId: "shell" });
  const before = await save("Before slab");
  commit({ type: "create_element", elementId: "slab-a", kind: "slab", levelId: "L1", placement: { kind: "area", outline } });
  commit({ type: "set_construction_stage", elementIds: ["slab-a"], stageId: "shell" });
  commit({ type: "edit_construction_stage", stageId: "shell", name: "Shell revised" });
  commit({ type: "set_construction_stage", elementIds: ["wall-a"], stageId: "inside" });
  const moved = await save("Wall moved");
  await registry.saveVersion({ modelId, revision: 2, name: "Twin", savedBy: "editor" });
  await registry.saveVersion({ modelId, revision: 3, name: "Twin", savedBy: "editor" });
  commit({ type: "set_construction_stage", elementIds: ["slab-a"], stageId: null });
  const store = new InMemoryCommitStore(head, history);
  const service = new BranchService({ modelId, registry, history: storeHistory(store) });
  const sent: BranchRequest[] = [];
  const reader = {
    request: async (msg: BranchRequest): Promise<BranchServerMessage> => {
      sent.push(msg);
      return service.handle({ ...msg, requestId: "stage-at-test" }, { actorId: "reviewer", canWrite: false });
    },
    model: () => ({ modelId }),
  };
  return { head, before, moved, reader, sent, store, history };
}

describe("readSavedStageAt (#2350)", () => {
  it("reads each element's stage and the stage's record at each saved revision, by name, id or number", async () => {
    const { head, before, moved, reader, sent, store, history } = await fixture();
    const read = await readSavedStageAt(reader, { ids: ["wall-a", "slab-a", "never"], at: ["Before slab", moved.versionId, head.revision] });
    if ("refused" in read) throw new Error(read.refused);
    expect(read.notAssessed).toEqual([]);
    expect(read.revisions.map((r) => [r.at, r.revision, r.name])).toEqual([["Before slab", before.revision, "Before slab"], [moved.versionId, moved.revision, "Wall moved"], [head.revision, head.revision, undefined]]);
    const [r1, r2, r3] = read.revisions;
    expect(r1?.rows).toEqual([
      { id: "wall-a", state: "assigned", kind: "wall", stageId: "shell", stage: { id: "shell", name: "Shell", order: 0, start: "2027-01-05", finish: "2027-02-20" } },
      { id: "slab-a", state: "absent" },
      { id: "never", state: "absent" },
    ]);
    expect(r2?.rows.slice(0, 2)).toEqual([
      { id: "wall-a", state: "assigned", kind: "wall", stageId: "inside", stage: { id: "inside", name: "Inside", order: 1 } },
      // The stage's record as saved then: renamed before this version.
      { id: "slab-a", state: "assigned", kind: "slab", stageId: "shell", stage: expect.objectContaining({ name: "Shell revised" }) },
    ]);
    expect(r3?.rows[1]).toEqual({ id: "slab-a", state: "unassigned", kind: "slab" });
    // Only version_list and state_at; the stage reads ask only for the stages stored.
    expect(sent.map((m) => m.type)).toEqual(["version_list", "state_at", "state_at", "state_at", "state_at", "state_at", "state_at"]);
    expect(sent[2]).toEqual({ type: "state_at", revision: before.revision, ids: ["shell"] });
    // Nothing changed.
    expect(await store.head()).toBe(head);
    expect(await store.changesSince(0)).toEqual(history);
  });

  it("names elements past 40 as not assessed and reads only the first 40", async () => {
    const { reader, sent } = await fixture();
    const ids = ["wall-a", ...Array.from({ length: 41 }, (_, i) => `x-${i}`)];
    const read = await readSavedStageAt(reader, { ids, at: [1] });
    if ("refused" in read) throw new Error(read.refused);
    expect(read.revisions[0]?.rows).toHaveLength(40);
    expect(read.notAssessed).toEqual(["x-39", "x-40"]);
    expect((sent[1] as { ids: string[] }).ids).toHaveLength(40);
  });

  it("refuses in words: unknown, ambiguous, other model, ahead, empty, too many", async () => {
    const { head, reader } = await fixture();
    const refused = async (spec: Parameters<typeof readSavedStageAt>[1]) => {
      const read = await readSavedStageAt(reader, spec);
      return "refused" in read ? read.refused : null;
    };
    expect(await refused({ ids: ["wall-a"], at: ["Nope"] })).toBe(SAVED_STAGE_AT_WORDS.unnamed("Nope"));
    expect(await refused({ ids: ["wall-a"], at: ["Twin"] })).toBe(SAVED_STAGE_AT_WORDS.ambiguous("Twin", 2));
    // A host that lists another model's version (a copy's parent, say) is refused, not read.
    const listing = { ...reader, request: async (msg: BranchRequest): Promise<BranchServerMessage> => (msg.type === "version_list"
      ? { type: "versions", requestId: "x", head: head.revision, versions: [{ modelId: "other-model", versionId: "v-other", revision: 1, name: "Elsewhere" }] } as unknown as BranchServerMessage
      : reader.request(msg)) };
    expect(await readSavedStageAt(listing, { ids: ["wall-a"], at: ["Elsewhere"] })).toEqual({ refused: SAVED_STAGE_AT_WORDS.otherModel("Elsewhere") });
    expect(await refused({ ids: ["wall-a"], at: [head.revision + 1] })).toBe(SAVED_STAGE_AT_WORDS.ahead(head.revision + 1, head.revision));
    expect(await refused({ ids: ["wall-a"], at: [-1] })).toBe(SAVED_STAGE_AT_WORDS.badRevision(-1));
    expect(await refused({ ids: ["wall-a"], at: [1.5] })).toBe(SAVED_STAGE_AT_WORDS.badRevision(1.5));
    expect(await refused({ ids: [], at: [1] })).toBe(SAVED_STAGE_AT_WORDS.noIds);
    expect(await refused({ ids: [" "], at: [1] })).toBe(SAVED_STAGE_AT_WORDS.noIds);
    expect(await refused({ ids: ["wall-a"], at: [] })).toBe(SAVED_STAGE_AT_WORDS.noRevisions);
    expect(await refused({ ids: ["wall-a"], at: Array.from({ length: 11 }, (_, i) => i) })).toBe(SAVED_STAGE_AT_WORDS.tooManyRevisions(11));
    expect(await refused({ ids: Array.from({ length: 1001 }, (_, i) => `e${i}`), at: [1] })).toBe(SAVED_STAGE_AT_WORDS.tooManyIds(1001));
  });

  it("passes the server's refusal and a reply for another revision on in words", async () => {
    const { reader } = await fixture();
    const refusing = { ...reader, request: async (msg: BranchRequest): Promise<BranchServerMessage> => (msg.type === "state_at" ? { type: "request_refused", requestId: "x", reason: "History is older than this server keeps." } as BranchServerMessage : reader.request(msg)) };
    expect(await readSavedStageAt(refusing, { ids: ["wall-a"], at: [1] })).toEqual({ refused: "History is older than this server keeps." });
    const wrong = { ...reader, request: async (msg: BranchRequest): Promise<BranchServerMessage> => (msg.type === "state_at" ? { type: "state_at_result", requestId: "x", revision: 99, elements: {} } as unknown as BranchServerMessage : reader.request(msg)) };
    expect(await readSavedStageAt(wrong, { ids: ["wall-a"], at: [1] })).toEqual({ refused: SAVED_STAGE_AT_WORDS.badRecords(1) });
    // A record the server leaves out is unread, never "no stage".
    const partial = { ...reader, request: async (msg: BranchRequest): Promise<BranchServerMessage> => (msg.type === "state_at" ? { type: "state_at_result", requestId: "x", revision: 1, elements: {} } as unknown as BranchServerMessage : reader.request(msg)) };
    const read = await readSavedStageAt(partial, { ids: ["wall-a"], at: [1] });
    expect("refused" in read ? null : read.revisions[0]?.rows).toEqual([{ id: "wall-a", state: "unread" }]);
  });
});
