/** A model on an in-memory host with branches, merges between them and approved merges into Main. Rooms are the records. */
import type { BimElement, Command, MergeApprovalRecord, Responsibility } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { InMemoryBranchHost, type ApprovalSnapshot, type MergeApprovalSource, type ProposalSnapshot } from "../../src";
import { attach, avery, expectAnswer, settle, type Attached } from "./b8-branch-host";

const lead = { ref: "user-lead", label: "Model owner" };

export async function project(responsibilities: readonly Responsibility[] = []) {
  const approvals: MergeApprovalRecord[] = [];
  const proposals = new Map<string, string>();
  const snapshot = (): ApprovalSnapshot => ({ responsibilities, approvals: [...approvals], leads: [lead], rules: {} });
  const source: MergeApprovalSource = {
    responsibilitiesFor: async () => snapshot(),
    proposalFor: async ({ proposalId }): Promise<ProposalSnapshot | null> => {
      const branchId = proposals.get(proposalId);
      return branchId ? { ...snapshot(), proposal: { id: proposalId, baseModelId: "site-1", branchId, status: "open", proposedBy: avery.id } } : null;
    },
  };
  const host = await InMemoryBranchHost.start(createDemoModel("site-1"), {}, source);
  const main = attach(host.main.hub, avery, "main", { modelId: "site-1" });
  await settle();
  const send = async (to: Attached, ...commands: readonly Command[]) => {
    for (const command of commands) {
      const n = to.outcomes.length;
      to.client.submit(command);
      for (let i = 0; i < 20 && to.outcomes.length === n; i++) await settle();
      if (to.outcomes[n]?.status !== "committed") throw new Error(`edit not saved: ${JSON.stringify(to.outcomes[n])}`);
    }
  };
  /** From Main, or from another branch as it stands. */
  const fork = async (name: string, parent: Attached = main) => {
    const { branch } = expectAnswer(await parent.client.request({ type: "branch_create", name }), "branch_saved");
    const served = await host.open(branch.modelId);
    if (!served) throw new Error("branch not served");
    const at = attach(served.hub, avery, name, { modelId: branch.modelId });
    await settle();
    return { id: branch.branchId, at, head: async () => (await served.store.head()).revision, record: async (id: string): Promise<BimElement | undefined> => (await served.store.head()).elements[id] };
  };
  type Branch = Awaited<ReturnType<typeof fork>>;
  const ask = async (from: Branch, to: Branch, extra: object = {}) => expectAnswer(await main.client.request({ type: "branch_merge_into", source: from.id, target: to.id, ...extra }), "branch_merge_into_result");
  const merge = async (from: Branch, to: Branch) => {
    const preview = await ask(from, to, { preview: true });
    return ask(from, to, { expect: { sourceHead: preview.sourceHead, targetHead: preview.targetHead, sourceStart: preview.sourceStart, targetStart: preview.targetStart } });
  };
  /** What a merge of this branch into Main would do. */
  const shown = async (from: Branch) => {
    const reply = await from.at.client.mergeRequest({ type: "merge_preview" });
    if (reply.type !== "merge_preview_result") throw new Error(JSON.stringify(reply));
    return reply.preview;
  };
  const approve = (deltaDigest: string, seenBranchHead: number, by: Responsibility | null = null) =>
    approvals.push({ responsibilityId: by?.id ?? null, approverRef: by?.party.ref ?? lead.ref, approverLabel: by?.party.label ?? lead.label, decision: "approved", seenBranchHead, decidedAt: "2026-11-01T06:05:00Z", deltaDigest });
  const apply = async (from: Branch) => {
    const proposal = "11111111-1111-4111-8111-111111111111";
    proposals.set(proposal, from.id);
    const applied = await from.at.client.mergeRequest({ type: "merge_apply", proposalId: proposal });
    if (applied.type !== "merge_apply_result") throw new Error(JSON.stringify(applied));
    return applied;
  };
  const toMain = async (from: Branch) => {
    const seen = await shown(from);
    for (const part of seen.parts) approve(part.deltaDigest, seen.branchHead);
    const applied = await apply(from);
    if (!applied.allLanded) throw new Error(JSON.stringify(applied));
    return applied;
  };
  const onMain = async (id: string): Promise<BimElement | undefined> => (await host.main.store.head()).elements[id];
  return { host, main, send, fork, ask, merge, shown, approve, apply, toMain, onMain };
}

export const room = (id: string): Command => ({ type: "create_space", spaces: [{ spaceId: id, number: id, name: "Office" }] }) as Command;
export const rename = (id: string, name: string): Command => ({ type: "edit_space", spaceId: id, name }) as Command;
export const remove = (...ids: string[]): Command => ({ type: "delete_spaces", spaceIds: ids }) as Command;

export type Project = Awaited<ReturnType<typeof project>>;
