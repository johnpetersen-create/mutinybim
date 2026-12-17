import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ApprovalSnapshot, MergeApprovalSource, ProposalSnapshot } from "@permitzip/bim-sync";
import { proposalView, toApprovalRecord, type MergeApprovalRowForView, type MergeProposalRowForView } from "../../bim-editor/src/contracts/bim/merge/model";
import { decideSchema, landedSchema, proposeSchema } from "../../bim-editor/src/contracts/bim/responsibilities/requests";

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
      this.records.set(id, { proposal: {
        id, branch_id: b.branchId, branch_name: b.branchName, proposed_by: userId,
        base_revision: b.baseRevision, branch_head: b.branchHead, main_head: b.mainHead,
        parts: b.parts, conflicts: b.conflicts, status: "open", created_at: existing?.proposal.created_at ?? new Date().toISOString(),
      }, decisions: existing?.decisions ?? [] });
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
