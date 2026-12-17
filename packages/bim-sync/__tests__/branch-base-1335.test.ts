/**
 * @jest-environment node
 *
 * #1335: `branch_base` answers Main's records and connections at a branch's
 * start for given ids, from the branch's own history reader (revisions at or
 * below the base are Main's: the same lookup `state_at` uses). On Main it is refused.
 */
import { DISCARD_ON_MAIN, asConnectionId, asElementId, type BranchRef, type Connection } from "@permitzip/bim-kernel";
import { BranchService, PROTOCOL_FEATURES, type HistoryReader } from "../src";
import { InMemoryBranchRegistry } from "../src/branches/registry";

const onBranch: BranchRef = { branchId: "opt", modelId: "m-1~opt", baseModelId: "m-1", baseRevision: 4, name: "Option", createdBy: "pat", createdAt: "2026-12-01T00:00:00Z", state: "open" };
const wall = { id: asElementId("w1"), kind: "wall", version: 1, authoredRev: {} } as never;
const joint: Connection = { id: asConnectionId("c1"), a: { elementId: asElementId("w1"), end: "start" as never }, b: { elementId: asElementId("w2"), end: "end" as never } };
const asked: string[] = [];
const history: HistoryReader = {
  headRevision: async () => 9,
  elementsAt: async (revision, ids) => {
    asked.push(`elements@${revision}:${ids.join(",")}`);
    return Object.fromEntries(ids.map((id) => [id, id === "w1" ? wall : null]));
  },
  changesBetween: async () => [],
  connectionsAt: async (revision, ids) => {
    asked.push(`connections@${revision}:${ids.join(",")}`);
    return [joint];
  },
};
const who = { actorId: "pat", canWrite: true };

describe("branch_base (#1335)", () => {
  it("is advertised as branches:discard_changes", () => {
    expect(PROTOCOL_FEATURES.branchesDiscardChanges).toBe("branches:discard_changes");
  });

  it("reads Main at the branch's base revision for exactly the ids asked", async () => {
    const service = new BranchService({ modelId: onBranch.modelId, registry: new InMemoryBranchRegistry(), history, branch: onBranch });
    const answer = await service.handle({ type: "branch_base", requestId: "b1", ids: ["w1", "w9", "w1"] }, who);
    expect(answer).toEqual({ type: "branch_base_result", requestId: "b1", base: { revision: 4, elements: { w1: wall, w9: null }, connections: [joint] } });
    expect(asked).toEqual(["elements@4:w1,w9", "connections@4:w1,w9"]);
  });

  it("is refused on Main, with the words the kernel uses", async () => {
    const service = new BranchService({ modelId: "m-1", registry: new InMemoryBranchRegistry(), history });
    expect(await service.branchBase(["w1"])).toBeNull();
    expect(await service.handle({ type: "branch_base", requestId: "b2", ids: ["w1"] }, who)).toEqual({ type: "request_refused", requestId: "b2", reason: DISCARD_ON_MAIN });
  });

  it("says so when the history can't read connections", async () => {
    const { connectionsAt: _none, ...older } = history;
    const service = new BranchService({ modelId: onBranch.modelId, registry: new InMemoryBranchRegistry(), history: older, branch: onBranch });
    expect(await service.handle({ type: "branch_base", requestId: "b3", ids: ["w1"] }, who)).toEqual({ type: "request_refused", requestId: "b3", reason: expect.stringMatching(/can't read Main's connections/) });
  });
});
