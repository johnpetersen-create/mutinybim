/**
 * @jest-environment node
 *
 * A model server refuses a hello that lists more than MAX_PROTOCOL_FEATURES,
 * so that person can't open the model. The lists grow most weeks, and servers
 * and pages are released apart, so this fails while there is still time to
 * release servers with a higher limit first.
 */
import type { Actor } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { authorityProtocol } from "../../../services/bim-authority/src/authority-protocol";
import {
  BRANCHES_COORDINATION_FEATURE, BRANCHES_MERGE_INTO_FEATURE, BRANCHES_MERGE_REVERSAL_FEATURE, BRANCHES_SESSIONS_FEATURE, BranchService, HISTORY_COVERAGE_READ_FEATURE, InMemoryBranchRegistry, InMemoryCommitStore, InMemoryCoordinationStore, InMemoryLineageActs,
  MAX_PROTOCOL_FEATURES, MERGE_FEATURE, PROTOCOL_FEATURES, QUANTITY_DELTA_FEATURE, Sequencer, SyncHub, clientProtocol, kernelScheduleEvaluator, serverProtocol, storeHistory,
  type BranchServiceOptions, type HubOptions,
} from "../src";
import { LINEAGES_ACCEPT_BACK_FEATURE, LINEAGES_REVIEW_FEATURE, LineageService, type LineageServiceOptions } from "../src/lineages";

const avery: Actor = { id: "avery", name: "Avery", kind: "human" };

/** Only which options are present decides what a hub advertises; none of these is called. */
const unused = (): never => {
  throw new Error("This test only reads what the hub advertises.");
};

/**
 * A hub that serves everything. The `Required` types are the point: a new
 * option doesn't compile until it is switched on here, so it gets counted.
 */
async function fullyServingHub(): Promise<SyncHub> {
  const model = createDemoModel();
  const store = new InMemoryCommitStore(model);
  const sequencer = await Sequencer.start(store);
  const registry = new InMemoryBranchRegistry();
  const branches: Required<BranchServiceOptions> = {
    modelId: model.modelId, registry, coordination: new InMemoryCoordinationStore(), coordinationElements: unused, history: storeHistory(store), main: storeHistory(store), branch: null, rebaseReparents: true,
    head: () => sequencer.head(), mainHead: () => sequencer.head(), historyOfBranch: unused, rebase: unused, mergeInto: { line: unused, decided: unused, land: unused }, reverseMerge: { mainLine: unused, createReversalBranch: unused }, reopenReview: unused,
  };
  const lineages: Required<LineageServiceOptions> = {
    baseModelId: model.modelId, lineageId: "main", store: registry, acts: new InMemoryLineageActs(), line: unused, lander: unused, upgradePolicy: unused, now: unused,
  };
  const options: Required<HubOptions> = {
    protocol: authorityProtocol({ changesetPatch: true }),
    branches: new BranchService(branches),
    lineages: new LineageService(lineages),
    schedules: kernelScheduleEvaluator(),
    meetingVoice: true,
    readSaveReceipt: unused, authorize: unused, onLeaseLost: unused, onReport: unused, merge: unused, quantityDelta: unused,
  };
  return new SyncHub(sequencer, options);
}

function expectRoom(who: string, features: readonly string[]): void {
  const warnAt = MAX_PROTOCOL_FEATURES * 0.8;
  if (features.length > warnAt) {
    throw new Error(`${who} lists ${features.length} features, and a model server refuses more than ${MAX_PROTOCOL_FEATURES}. Raise MAX_PROTOCOL_FEATURES now (this warns at ${warnAt}), and update every model server before the list reaches the old limit.`);
  }
}

/** What a server answers to a hello listing this many features. */
async function answerTo(count: number) {
  const hub = new SyncHub(await Sequencer.start(new InMemoryCommitStore(createDemoModel())));
  const sent: { readonly type?: string; readonly code?: string }[] = [];
  const conn = { id: "page", send: (data: string) => void sent.push(JSON.parse(data)) };
  const known = clientProtocol();
  const features = [...known.features, ...Array.from({ length: count - known.features.length }, (_, i) => `future:${i}`)];
  hub.join(conn);
  await hub.handle(conn, JSON.stringify({ type: "hello", actor: avery, lastRevision: -1, protocol: { ...known, features } }));
  return { sent, heard: hub.peerProtocolOf(conn.id).features.length };
}

describe("room in the protocol's feature list", () => {
  it("a page's list stays under 80% of what a server accepts", () => {
    expectRoom("clientProtocol()", clientProtocol().features);
  });

  it("the list of a server that serves everything stays under 80% too", async () => {
    const hub = await fullyServingHub();
    // The welcome can include connection-specific features beyond the hub's own list.
    const sent: { type: string; protocol?: { features: string[] } }[] = [];
    const conn = { id: "receipts", confirmSavedSnapshot: async () => true, send: (data: string) => void sent.push(JSON.parse(data)) };
    hub.join(conn, { actorId: avery.id, canWrite: false });
    await hub.handle(conn, JSON.stringify({ type: "hello", actor: avery, lastRevision: -1, protocol: clientProtocol() }));
    expect(sent[0]?.type).toBe("welcome");
    const features = sent[0]!.protocol!.features;
    expect(features).toContain(PROTOCOL_FEATURES.savedSnapshotReceipts);
    // Everything is really switched on: one feature from each optional service, and the model server's own.
    expect(features).toEqual(expect.arrayContaining([
      ...serverProtocol().features, PROTOCOL_FEATURES.pagedBoot, PROTOCOL_FEATURES.branchesImport, PROTOCOL_FEATURES.changesetPatch, PROTOCOL_FEATURES.saveReceipts,
      BRANCHES_SESSIONS_FEATURE, HISTORY_COVERAGE_READ_FEATURE, BRANCHES_MERGE_INTO_FEATURE, BRANCHES_MERGE_REVERSAL_FEATURE, PROTOCOL_FEATURES.branchesReopen, BRANCHES_COORDINATION_FEATURE, MERGE_FEATURE, QUANTITY_DELTA_FEATURE, LINEAGES_REVIEW_FEATURE, LINEAGES_ACCEPT_BACK_FEATURE,
    ]));
    expectRoom("A model server that serves everything", features);
  });

  it("a page that lists as many features as allowed opens the model", async () => {
    const { sent, heard } = await answerTo(MAX_PROTOCOL_FEATURES);
    expect(sent[0]?.type).toBe("welcome");
    expect(heard).toBe(MAX_PROTOCOL_FEATURES);
  });

  it("one more is still refused, with a coded answer", async () => {
    const { sent, heard } = await answerTo(MAX_PROTOCOL_FEATURES + 1);
    expect(sent).toEqual([expect.objectContaining({ type: "error", code: "invalid_message", messageType: "hello" })]);
    expect(heard).toBe(0);
  });
});
