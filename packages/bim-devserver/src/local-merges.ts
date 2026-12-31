import { randomUUID } from "node:crypto";
import { z } from "zod";
import { canonicalJson, type Actor } from "@permitzip/bim-kernel";
import { BranchRefusal, SyncClient, type ReopenReview, type ApprovalSnapshot, type InMemoryBranchHost, type MergeApprovalSource, type ProposalSnapshot } from "@permitzip/bim-sync";
import { proposalView, toApprovalRecord, type MergeApprovalRowForView, type MergeProposalRowForView } from "../../bim-editor/src/contracts/bim/merge/model";
import { decideSchema, landedSchema, proposeSchema, suggestedScopeFields } from "../../bim-editor/src/contracts/bim/responsibilities/requests";

interface RecordForReview {
  proposal: MergeProposalRowForView;
  decisions: MergeApprovalRowForView[];
}

const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }),
  z.object({ action: z.literal("propose"), body: proposeSchema }),
  z.object({ action: z.literal("decide"), proposalId: z.string().uuid(), input: z.preprocess(value => {
    if (typeof value !== "object" || value === null || !("checkingContext" in value)) return value;
    const { checkingContext: _context, ...decision } = value;
    return decision;
  }, decideSchema) }),
  z.object({ action: z.literal("record"), proposalId: z.string().uuid(), input: landedSchema }),
]);
const labelOf = (id: string) => id.replace(/^local-/, "").replaceAll("-", " ") || "Local reviewer";

/**
 * Only for the unauthenticated in-process dev server. Each local author is
 * the lead for their proposal and must explicitly approve its parts. The
 * ordinary sync engine still verifies actor, branch, dependencies and
 * digests against the live model. These records cannot write to the model.
 */
export class LocalMerges implements MergeApprovalSource {
  private readonly records = new Map<string, RecordForReview>();
  private sequence = 0;

  constructor(private readonly baseModelId: string) {}

  private snapshot(userId: string, rows: MergeApprovalRowForView[] = []): ApprovalSnapshot {
    return { leads: [{ ref: userId, label: labelOf(userId) }], responsibilities: [], rules: {},
      approvals: rows.map(row => toApprovalRecord(row, labelOf)) };
  }

  async responsibilitiesFor({ userId }: { userId: string }) {
    return this.snapshot(userId);
  }

  async proposalFor({ proposalId }: { proposalId: string }): Promise<ProposalSnapshot | null> {
    const record = this.records.get(proposalId);
    if (!record) return null;
    const { proposal: p, decisions } = record;
    return { ...this.snapshot(p.proposed_by, decisions), proposal: {
      id: p.id, baseModelId: this.baseModelId, branchId: p.branch_id, status: p.status, proposedBy: p.proposed_by,
    } };
  }

  /** The local review book cannot archive proposals. Do not bring a review back by reopening its branch. */
  readonly reopenReview: ReopenReview = (branchId, restore) => restore(() => {
    for (const { proposal } of this.records.values()) {
      if (proposal.branch_id === branchId) throw new BranchRefusal("This local branch already has a merge proposal. Leave it closed.");
    }
  });

  /** Returns the current open (non-merged) proposal for `branchId`, if any. */
  openProposalForBranch(branchId: string): MergeProposalRowForView | null {
    for (const r of this.records.values()) {
      if (r.proposal.branch_id === branchId && r.proposal.status !== "merged") return r.proposal;
    }
    return null;
  }

  handle(raw: unknown) {
    const { userId, projectId, request } = z.object({
      userId: z.string().min(1).max(200), projectId: z.string(), request: action,
    }).parse(raw);
    if (projectId !== this.baseModelId) throw new Error("Open the local model to review its branches.");
    const open = [...this.records.values()].filter(r => r.proposal.status !== "merged");
    if (request.action === "list") {
      return {
        modelId: projectId, viewerId: userId, powers: { canApprove: true, canPropose: true, canName: true },
        proposals: open.map(({ proposal, decisions }) => proposalView({
          proposal, approvals: decisions, viewerId: userId, labelOf,
          responsibilities: [], leads: this.snapshot(proposal.proposed_by).leads,
        })),
      };
    }
    if (request.action === "propose") {
      const b = request.body;
      const existing = open.find(r => r.proposal.branch_id === b.branchId);
      if (existing && existing.proposal.proposed_by !== userId) throw new Error("Another person has proposed this branch.");
      if (existing && existing.proposal.branch_head > b.branchHead) throw new Error("The branch has moved. Refresh this proposal.");
      if (!b.parts.length || b.parts.some(p => p.responsibilityIds.length)) throw new Error("Refresh the local merge preview.");
      const id = existing?.proposal.id ?? randomUUID();
      const validDigests = new Set(b.parts.map(part => part.deltaDigest));
      const destinationMoved = existing !== undefined && existing.proposal.main_head !== b.mainHead;
      const decisions = (existing?.decisions ?? []).filter(d =>
        validDigests.has(d.delta_digest) && (!destinationMoved || d.decision === "declined"),
      );
      this.records.set(id, { proposal: {
        id, branch_id: b.branchId, branch_name: b.branchName, proposed_by: userId,
        base_revision: b.baseRevision, branch_head: b.branchHead, main_head: b.mainHead,
        parts: b.parts, conflicts: b.conflicts, status: "open", created_at: existing?.proposal.created_at ?? new Date().toISOString(),
      }, decisions });
      return { id, refreshed: !!existing };
    }
    const record = this.records.get(request.proposalId);
    if (!record || record.proposal.status === "merged" || record.proposal.proposed_by !== userId) throw new Error("This proposal isn't open for you.");
    const p = record.proposal;
    if (request.action === "record") {
      const landed = new Set(request.input.landed.map(l => l.deltaDigest));
      const parts = Array.isArray(p.parts) ? p.parts.filter(part => typeof part === "object" && part && "deltaDigest" in part && !landed.has(String(part.deltaDigest))) : [];
      record.proposal = { ...p, status: request.input.allLanded ? "merged" : "partly_merged", parts };
      return { id: p.id, status: record.proposal.status };
    }
    const d = request.input;
    if (d.responsibilityId !== null || d.branchHead !== p.branch_head || !Array.isArray(p.parts) ||
      !p.parts.some(part => typeof part === "object" && part && "deltaDigest" in part && part.deltaDigest === d.deltaDigest)) {
      throw new Error("This part has changed. Refresh the proposal before reviewing it.");
    }
    const signoffSeq = ++this.sequence;
    record.decisions.push({
      proposal_id: p.id, responsibility_id: null, approver_id: userId,
      decision: d.decision, note: d.note ?? null, branch_head: d.branchHead,
      delta_digest: d.deltaDigest, signoff_seq: signoffSeq, decided_at: new Date().toISOString(),
    });
    return { id: p.id, decision: d.decision, signoffSeq };
  }
}

/**
 * Propose an open branch for review exactly as the editor's Propose merge
 * does: the branch's own merge preview (read over an in-process session on
 * that branch), recorded in `merges` by `author`. Showcase uses it so the
 * Branch menu shows a real "Merge proposed, awaiting approval" branch. Main
 * does not change; a person still approves and lands the merge. Returns the
 * proposal id, or null when no open branch has that name.
 */
export async function proposeLocalBranch(host: InMemoryBranchHost, merges: LocalMerges, branchName: string, author: Actor): Promise<string | null> {
  const baseModelId = (await host.main.sequencer.head()).modelId;
  const ref = (await host.registry.list(baseModelId)).find((b) => b.name === branchName && b.state === "open");
  const served = ref ? await host.open(ref.modelId) : null;
  if (!ref || !served) return null;
  let live!: () => void;
  const welcomed = new Promise<void>((resolve) => { live = resolve; });
  const conn = { id: `showcase-propose-${ref.branchId}`, send: (data: string) => client.receive(data) };
  const client: SyncClient = new SyncClient(
    { send: (data) => void served.hub.handle(conn, data), close: () => served.hub.leave(conn) },
    author,
    { onStatus: (status) => { if (status === "live") live(); } },
    60_000,
    { clientSessionId: conn.id, meter: null, modelId: ref.modelId },
  );
  try {
    served.hub.join(conn, { actorId: author.id, canWrite: true });
    client.opened();
    await welcomed;
    const answer = await client.mergeRequest({ type: "merge_preview" });
    if (answer.type !== "merge_preview_result") throw new Error(`Showcase proposal for ${branchName}: ${answer.type === "merge_refused" ? answer.message : answer.type}`);
    const p = answer.preview;
    const { id } = merges.handle({
      userId: author.id,
      projectId: baseModelId,
      request: { action: "propose", body: {
        branchId: p.branchId, branchName: p.branchName, baseRevision: p.baseRevision, branchHead: p.branchHead, mainHead: p.mainHead, conflicts: p.conflicts,
        parts: p.parts.map((part) => ({ discipline: part.discipline, responsibilityIds: [...part.responsibilityIds], elementIds: [...part.elementIds], deltaDigest: part.deltaDigest, lastChangedRevision: part.lastChangedRevision, ...suggestedScopeFields(part) })),
      } },
    }) as { id: string };
    return id;
  } finally {
    client.dispose();
  }
}

async function withLocalBranchHumanClient<T>(
  host: InMemoryBranchHost,
  branchModelId: string,
  author: Actor,
  work: (client: SyncClient) => Promise<T>,
): Promise<T | null> {
  const served = await host.open(branchModelId);
  if (!served) return null;
  let live!: () => void;
  const welcomed = new Promise<void>((resolve) => { live = resolve; });
  const conn = { id: `local-merge-${randomUUID().slice(0, 8)}`, send: (data: string) => client.receive(data) };
  const client: SyncClient = new SyncClient(
    { send: (data) => void served.hub.handle(conn, data), close: () => served.hub.leave(conn) },
    author,
    { onStatus: (status) => { if (status === "live") live(); } },
    60_000,
    { clientSessionId: conn.id, meter: null, modelId: branchModelId },
  );
  try {
    served.hub.join(conn, { actorId: author.id, canWrite: true });
    client.opened();
    await welcomed;
    return await work(client);
  } finally {
    client.dispose();
  }
}

const localBranchMergeRequestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("plan"),
    projectId: z.string().min(1).max(200),
    userId: z.string().min(1).max(200),
    branchId: z.string().min(1).max(200),
    proposalId: z.string().uuid().optional(),
  }).strict(),
  z.object({
    action: z.literal("approve_and_land"),
    projectId: z.string().min(1).max(200),
    userId: z.string().min(1).max(200),
    branchId: z.string().min(1).max(200),
    baseRevision: z.number().int().min(0),
    branchHead: z.number().int().min(0),
    targetHead: z.number().int().min(0),
    digests: z.array(z.string().regex(/^[0-9a-f]{64}$/)).min(1).max(2000),
    proposalId: z.string().uuid().optional(),
    note: z.string().trim().min(1).max(400).optional(),
  }).strict(),
]);

/** Read-only merge plan for `branches.approveMerge` on the local dev server (#850). Mutates nothing. */
export async function planLocalBranchMerge(
  host: InMemoryBranchHost,
  merges: LocalMerges,
  input: { readonly projectId: string; readonly userId: string; readonly branchId: string; readonly proposalId?: string },
) {
  const baseModelId = (await host.main.sequencer.head()).modelId;
  if (input.projectId !== baseModelId) {
    return { status: "refused" as const, message: "Open the local model to review its branches." };
  }
  const all = await host.registry.list(baseModelId);
  const ref = all.find((b) => b.branchId === input.branchId);
  if (!ref) return { status: "refused" as const, message: `No hosted branch "${input.branchId}" exists on this model.` };
  if (ref.state !== "open") return { status: "refused" as const, message: `Branch "${ref.name}" (${ref.branchId}) is ${ref.state} and cannot be merged.` };
  const parent = ref.parentBranchId ? all.find((b) => b.branchId === ref.parentBranchId && b.state === "open") : undefined;
  const targetId = parent?.branchId;
  const targetName = parent ? parent.name : "Main";
  const author: Actor = { id: input.userId, name: labelOf(input.userId), kind: "human" };
  const preview = await withLocalBranchHumanClient(host, ref.modelId, author, (client) => client.mergeRequest({ type: "merge_preview" }));
  if (!preview) return { status: "refused" as const, message: `Branch "${ref.name}" (${ref.branchId}) could not be opened.` };
  if (preview.type !== "merge_preview_result") {
    return { status: "refused" as const, message: preview.type === "merge_refused" ? preview.message : "Could not preview this merge." };
  }
  const p = preview.preview;
  if (p.parts.length === 0) {
    return { status: "refused" as const, message: `“${p.branchName}” has no changes to merge into ${targetName}. Make a change on the branch first.` };
  }
  if (p.conflicts.length > 0) {
    return {
      status: "refused" as const,
      message: `Resolve ${p.conflicts.length} merge conflict${p.conflicts.length === 1 ? "" : "s"} on branch “${p.branchName}” before approving and merging.`,
      conflicts: p.conflicts.map((c) => ({ elementId: c.elementId, words: c.words })),
    };
  }
  const existing = merges.openProposalForBranch(ref.branchId);
  if (existing && existing.proposed_by !== input.userId) {
    return { status: "refused" as const, message: "Another person has proposed this branch." };
  }
  if (input.proposalId && (!existing || existing.id !== input.proposalId)) {
    return { status: "refused" as const, message: "That merge proposal isn't open on this branch." };
  }
  if (input.proposalId && existing && (existing.branch_head !== p.branchHead || existing.main_head !== p.mainHead || existing.base_revision !== p.baseRevision)) {
    return { status: "refused" as const, message: "The branch or its target changed since the proposal was created. Refresh the proposal before approving and merging." };
  }
  return {
    status: "planned" as const,
    plan: {
      branchId: p.branchId,
      branchName: p.branchName,
      ...(targetId ? { targetId } : {}),
      targetName,
      baseRevision: p.baseRevision,
      branchHead: p.branchHead,
      targetHead: p.mainHead,
      parts: p.parts.map((part) => ({ discipline: part.discipline, elementIds: [...part.elementIds], deltaDigest: part.deltaDigest })),
      conflicts: [],
      ...(existing ? { proposalId: existing.id } : {}),
      recordsApproval: true,
    },
  };
}

/**
 * Approval-gated merge execution on the local dev server (#850): re-verifies
 * pinned revisions & digests, records the approving person's decision in
 * `LocalMerges`, and lands through the exact `merge_apply` path on `InMemoryBranchHost`.
 */
export async function approveAndLandLocalBranchMerge(
  host: InMemoryBranchHost,
  merges: LocalMerges,
  input: {
    readonly projectId: string;
    readonly userId: string;
    readonly branchId: string;
    readonly baseRevision: number;
    readonly branchHead: number;
    readonly targetHead: number;
    readonly digests: readonly string[];
    readonly proposalId?: string;
    readonly note?: string;
  },
) {
  const baseModelId = (await host.main.sequencer.head()).modelId;
  if (input.projectId !== baseModelId) {
    return { status: "refused" as const, message: "Open the local model to review its branches." };
  }
  const all = await host.registry.list(baseModelId);
  const ref = all.find((b) => b.branchId === input.branchId);
  if (!ref) return { status: "refused" as const, message: `No hosted branch "${input.branchId}" exists on this model.` };
  if (ref.state !== "open") return { status: "refused" as const, message: `Branch "${ref.name}" (${ref.branchId}) is ${ref.state} and cannot be merged.` };
  const parent = ref.parentBranchId ? all.find((b) => b.branchId === ref.parentBranchId && b.state === "open") : undefined;
  const targetId = parent?.branchId ?? null;
  const targetName = parent ? parent.name : "Main";
  const author: Actor = { id: input.userId, name: labelOf(input.userId), kind: "human" };
  const outcome = await withLocalBranchHumanClient(host, ref.modelId, author, async (client) => {
    const preview = await client.mergeRequest({ type: "merge_preview" });
    if (preview.type !== "merge_preview_result") {
      return { status: "refused" as const, message: preview.type === "merge_refused" ? preview.message : "Could not preview this merge." };
    }
    const p = preview.preview;
    if (p.parts.length === 0) {
      return { status: "refused" as const, message: `“${p.branchName}” has no changes to merge into ${targetName}.` };
    }
    if (p.conflicts.length > 0) {
      return {
        status: "refused" as const,
        message: `Resolve ${p.conflicts.length} merge conflict${p.conflicts.length === 1 ? "" : "s"} on branch “${p.branchName}” before approving and merging.`,
        conflicts: p.conflicts.map((c) => ({ elementId: c.elementId, words: c.words })),
      };
    }
    const liveDigests = p.parts.map((part) => part.deltaDigest);
    if (p.baseRevision !== input.baseRevision || p.branchHead !== input.branchHead || p.mainHead !== input.targetHead ||
        canonicalJson(liveDigests) !== canonicalJson(input.digests)) {
      return { status: "refused" as const, message: "The branch or its target changed since the preview. Preview the merge again." };
    }
    const existing = merges.openProposalForBranch(ref.branchId);
    if (existing && existing.proposed_by !== input.userId) {
      return { status: "refused" as const, message: "Another person has proposed this branch." };
    }
    if (input.proposalId && existing && existing.id !== input.proposalId) {
      return { status: "refused" as const, message: "The merge proposal changed since the preview. Preview the merge again." };
    }
    const proposed = merges.handle({
      userId: input.userId,
      projectId: baseModelId,
      request: {
        action: "propose",
        body: {
          branchId: p.branchId,
          branchName: p.branchName,
          baseRevision: p.baseRevision,
          branchHead: p.branchHead,
          mainHead: p.mainHead,
          conflicts: p.conflicts,
          parts: p.parts.map((part) => ({
            discipline: part.discipline,
            responsibilityIds: [...part.responsibilityIds],
            elementIds: [...part.elementIds],
            deltaDigest: part.deltaDigest,
            lastChangedRevision: part.lastChangedRevision,
            ...suggestedScopeFields(part),
          })),
        },
      },
    }) as { id: string };
    const proposalId = proposed.id;
    for (const part of p.parts) {
      merges.handle({
        userId: input.userId,
        projectId: baseModelId,
        request: {
          action: "decide",
          proposalId,
          input: {
            responsibilityId: null,
            decision: "approved",
            ...(input.note ? { note: input.note } : {}),
            branchHead: p.branchHead,
            deltaDigest: part.deltaDigest,
          },
        },
      });
    }
    const applied = await client.mergeRequest({ type: "merge_apply", proposalId });
    if (applied.type !== "merge_apply_result") {
      return { status: "refused" as const, message: applied.type === "merge_refused" ? applied.message : "The merge did not complete." };
    }
    if (applied.landed.length === 0) {
      const words = applied.waiting.map((w) => w.words).join(" ") || "No parts were eligible to land.";
      return { status: "refused" as const, message: words };
    }
    merges.handle({
      userId: input.userId,
      projectId: baseModelId,
      request: {
        action: "record",
        proposalId,
        input: { landed: [...applied.landed], allLanded: applied.allLanded },
      },
    });
    const targetServed = parent ? await host.open(parent.modelId) : host.main;
    const targetRevision = targetServed ? (await targetServed.sequencer.head()).revision : undefined;
    const updatedBranch = await host.registry.get(ref.modelId);
    const landedCount = applied.landed.reduce((sum, part) => sum + part.elementIds.length, 0);
    return {
      status: "merged" as const,
      proposalId,
      branch: { id: ref.branchId, name: ref.name, state: updatedBranch?.state ?? (applied.allLanded ? "merged" : ref.state) },
      target: { id: targetId, name: targetName, ...(targetRevision !== undefined ? { revision: targetRevision } : {}) },
      allLanded: applied.allLanded,
      landed: applied.landed.map((part) => ({ discipline: part.discipline, elementCount: part.elementIds.length, revision: part.revision })),
      waiting: applied.waiting.map((w) => ({ discipline: w.discipline, words: w.words })),
      message: `Approved and merged branch “${ref.name}” (${ref.branchId}) into ${targetName}${targetRevision !== undefined ? ` at Rev ${targetRevision}` : ""} (${landedCount} element${landedCount === 1 ? "" : "s"} landed).`,
    };
  });
  return outcome ?? { status: "refused" as const, message: `Branch "${ref.name}" (${ref.branchId}) could not be opened.` };
}

export async function handleLocalBranchMergeRequest(host: InMemoryBranchHost, merges: LocalMerges, raw: unknown) {
  const parsed = localBranchMergeRequestSchema.parse(raw);
  if (parsed.action === "plan") return planLocalBranchMerge(host, merges, parsed);
  return approveAndLandLocalBranchMerge(host, merges, parsed);
}
