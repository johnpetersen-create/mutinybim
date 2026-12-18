// SPDX-License-Identifier: Apache-2.0
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { branchModelId, canonicalJson } from "@permitzip/bim-kernel";
import { returnPolicyAllows } from "@permitzip/bim-kernel/lineages";
import {
  computeMerge, mergeSessionHandler, sequencerLander, MERGE_WORDS,
  type ApprovalSnapshot, type InMemoryMergeSession, type LandedPart, type MainLander, type MergeApprovalSource,
} from "@permitzip/bim-sync";
import { canAct, rightsOn } from "@permitzip/bim-sync/lineages";
import { proposalView, toApprovalRecord, type MergeApprovalRowForView } from "../../../packages/bim-editor/src/contracts/bim/merge/model";
import { decideSchema, landedSchema, proposeSchema } from "../../../packages/bim-editor/src/contracts/bim/responsibilities/requests";
import type { Db } from "./db";
import type { ModelStore } from "./models";

// Only a native cookie session can bind this context. Tool sessions and
// agent keys may use other hub services, even when acting for this account.
export interface MergeLogin { readonly userId: string; readonly tokenHash: string }
export const mergeLogin = new AsyncLocalStorage<MergeLogin>();

const digests = z.array(z.string().regex(/^[0-9a-f]{64}$/)).min(1).max(2000);
const pin = z.object({
  branchId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), branchName: z.string().min(1).max(200),
  baseRevision: z.number().int().nonnegative(), branchHead: z.number().int().nonnegative(),
  mainHead: z.number().int().nonnegative(), digests,
}).strict();
const proposalId = z.string().uuid();
export const mergeRequest = z.object({
  projectId: z.string().regex(/^[a-z0-9-]{8,64}$/),
  request: z.discriminatedUnion("action", [
    z.object({ action: z.literal("list") }).strict(),
    z.object({ action: z.literal("responsibilities") }).strict(),
    z.object({ action: z.literal("propose"), body: z.union([pin, proposeSchema]) }).strict(),
    z.object({ action: z.literal("decide"), proposalId, input: z.preprocess(value => {
      if (typeof value !== "object" || value === null) return value;
      const { checkingContext: _context, expectedDecisionSeq: _sequence, ...decision } = value as Record<string, unknown>;
      return decision;
    }, decideSchema).and(z.object({ expectedDecisionSeq: z.number().int().nonnegative().optional() })) }).strict(),
    z.object({ action: z.literal("record"), proposalId, input: z.union([z.object({ allLanded: z.boolean(), digests }).strict(), landedSchema]) }).strict(),
  ]),
}).strict();
type Action = z.infer<typeof mergeRequest>["request"];
type Session = Parameters<InMemoryMergeSession>[0];
type Scopes = Awaited<ReturnType<ModelStore["mergeScopes"]>>;
type Preview = z.infer<typeof proposeSchema>;

interface Receipt {
  readonly proposalId: string;
  readonly proposedBy: string;
  readonly branchHead: number;
  readonly decisions: readonly MergeApprovalRowForView[];
  readonly allLanded: boolean;
  readonly landed: readonly LandedPart[];
}
interface Review {
  readonly id: string;
  readonly proposedBy: string;
  readonly created: string;
  readonly preview: Preview;
  readonly decisions: readonly MergeApprovalRowForView[];
  readonly receipts: readonly Receipt[];
}
export interface MergeRecords {
  readonly sequence: number;
  readonly reviews: readonly Review[];
}
export class MergeRefusal extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const stale = () => new MergeRefusal(409, "The branch or its parent changed. Refresh the proposal before reviewing it.");
const unavailable = () => new MergeRefusal(404, "This merge isn't available to you.");
const statusOf = (r: Review) => r.receipts.at(-1)?.allLanded ? "merged" : r.receipts.length ? "partly_merged" : "open";
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

function previewPin({ branchId, branchName, baseRevision, branchHead, mainHead, parts }: Preview) {
  return { branchId, branchName, baseRevision, branchHead, mainHead, digests: parts.map(p => p.deltaDigest) };
}

/** One per served model. HTTP reviews and sync applies share the same
 * serialized decisions. File writes use the model's existing save queue. */
export class HostedMerges {
  private readonly sessions = new Map<string, Session>();
  private queue = Promise.resolve();

  constructor(
    private readonly db: Db,
    private readonly models: ModelStore,
    private readonly modelId: string,
    private readonly read: () => MergeRecords,
    private readonly save: (next: MergeRecords) => Promise<void>,
    private readonly stage: (next: MergeRecords) => void,
  ) {}

  private serialize<T>(run: () => Promise<T>) {
    const result = this.queue.then(run);
    this.queue = result.then(() => {}, () => {});
    return result;
  }

  private async access(login: MergeLogin) {
    const person = await this.db.userBySession(login.tokenHash);
    if (!person || person.id !== login.userId) throw new MergeRefusal(401, "Sign in again to review this merge.");
    const access = await this.db.accessTo(person.id, this.modelId);
    if (!access || access.access === "view") throw unavailable();
    const owner = access.model.owner_id;
    const ownerLabel = (owner === person.id ? person : await this.db.userById(owner))?.display_name ?? "Model owner";
    const leads = [{ ref: owner, label: ownerLabel }];
    const labelOf = (id: string) => id === owner ? ownerLabel : id === person.id ? person.display_name : "Model editor";
    return { person, owner, leads, labelOf };
  }

  /** The parent comes from the stored lineage, including for nested copies.
   * Check both scopes again for the reviewer and the proposer at landing. */
  private async scope(branchId: string, userId: string, allowClosed = false, scopes?: Scopes) {
    const info = (scopes ?? await this.models.mergeScopes(this.modelId))(branchId, userId);
    if (!info?.source || !info.parent) return null;
    const { source, parent, rights } = info;
    if (!returnPolicyAllows(source.returnPolicy, "merge") || (!allowClosed && source.state !== "open") ||
        !canAct(rights, { kind: "merge", from: source.id, to: parent.id }).ok) return null;
    return {
      editable: rightsOn(rights, source.id).has("edit"),
      targetId: parent.parent ? parent.id : null, targetName: parent.parent ? parent.name : "Main",
    };
  }

  private async stillEditable(branchId: string, userId: string, scopes?: Scopes) {
    const member = await this.db.accessTo(userId, this.modelId);
    return !!member && member.access !== "view" && (await this.scope(branchId, userId, false, scopes))?.editable;
  }

  private async preview(branchId: string, snapshot: ApprovalSnapshot): Promise<Preview> {
    const id = branchModelId(this.modelId, branchId);
    await (await this.models.host(this.modelId)).open(id);
    const session = this.sessions.get(id);
    if (!session) throw unavailable();
    const { branchName, baseRevision, branchHead, mainHead, parts, conflicts } =
      (await computeMerge(await session.sides(), snapshot)).preview;
    return proposeSchema.parse({ branchId, branchName, baseRevision, branchHead, mainHead, parts, conflicts });
  }

  private updated(next: Review, sequence = this.read().sequence) {
    const reviews = this.read().reviews.filter(r => r.preview.branchId !== next.preview.branchId);
    return { sequence, reviews: [...reviews, next] };
  }

  handle(login: MergeLogin, request: Action) {
    return this.serialize(async () => {
      const { person, owner, leads, labelOf } = await this.access(login);
      const viewerId = person.id;
      const canApprove = viewerId === owner;
      const common = { modelId: this.modelId, viewerId, powers: { canApprove, canPropose: true, canName: false } };
      const snapshot = { leads, responsibilities: [], approvals: [], rules: {} };
      const { reviews, sequence } = this.read();
      if (request.action === "responsibilities") {
        return { ...common, leads, responsibilities: [], deciders: [], canDecideRequests: false, candidates: [], firms: [] };
      }
      if (request.action === "list") {
        const proposals = [];
        const scopes = await this.models.mergeScopes(this.modelId);
        const labels = new Map([[viewerId, person.display_name]]);
        for (const r of reviews) {
          if (statusOf(r) === "merged") continue;
          const p = r.preview;
          const scope = await this.scope(p.branchId, viewerId, false, scopes);
          if (!scope || !(r.proposedBy === viewerId ? scope.editable : await this.stillEditable(p.branchId, r.proposedBy, scopes))) continue;
          if (!labels.has(r.proposedBy)) labels.set(r.proposedBy, (await this.db.userById(r.proposedBy))?.display_name ?? "Model editor");
          const view = proposalView({
            proposal: {
              id: r.id, branch_id: p.branchId, branch_name: p.branchName, proposed_by: r.proposedBy,
              base_revision: p.baseRevision, branch_head: p.branchHead, main_head: p.mainHead,
              status: statusOf(r), created_at: r.created, parts: p.parts, conflicts: p.conflicts,
            },
            approvals: r.decisions.filter(d => d.approver_id === owner),
            leads, responsibilities: [], viewerId, labelOf: id => labels.get(id) ?? labelOf(id),
            targetName: scope.targetName, targetId: scope.targetId, decisionLog: "proposal",
          });
          const seen = new Map(r.decisions.filter(d => d.approver_id === owner).map(d => [d.delta_digest, d.signoff_seq]));
          proposals.push({ ...view, parts: view.parts.map(p => ({ ...p, lastDecisionSeq: seen.get(p.deltaDigest) ?? 0 })) });
        }
        return { ...common, proposals };
      }
      if (request.action === "propose") {
        const b = request.body;
        if (!(await this.scope(b.branchId, viewerId))?.editable) throw unavailable();
        let previous = reviews.find(r => r.preview.branchId === b.branchId);
        const receipts = previous?.receipts ?? [];
        if (previous && previous.proposedBy !== viewerId) {
          if (await this.stillEditable(b.branchId, previous.proposedBy)) throw new MergeRefusal(409, "Another editor proposed this branch.");
          previous = undefined;
        }
        const preview = await this.preview(b.branchId, snapshot);
        if (!preview.parts.length || !same("digests" in b ? previewPin(preview) : preview, b)) throw stale();
        const id = previous && same(previous.preview, preview) ? previous.id : randomUUID();
        const decisions = (previous?.decisions ?? []).filter(d => d.approver_id === owner &&
          preview.parts.some(p => p.deltaDigest === d.delta_digest)).map(d => ({ ...d, proposal_id: id }));
        await this.save(this.updated({ id, proposedBy: viewerId, created: new Date().toISOString(), preview, decisions, receipts }));
        return { id, refreshed: !!previous };
      }
      const r = reviews.find(item => item.id === request.proposalId);
      if (!r || !await this.scope(r.preview.branchId, viewerId, request.action === "record")) throw unavailable();
      if (request.action === "record") {
        // Acknowledgement only. Only a successful sequencer reply changes the receipt.
        const receipt = r.receipts.at(-1);
        if (!receipt || receipt.proposalId !== r.id || receipt.proposedBy !== viewerId ||
            !same(request.input, "digests" in request.input
              ? { allLanded: receipt.allLanded, digests: receipt.landed.map(p => p.deltaDigest) }
              : { allLanded: receipt.allLanded, landed: receipt.landed })) throw stale();
        return { id: r.id, status: statusOf(r) };
      }
      if (!canApprove) throw new MergeRefusal(403, "Only the model owner can review these parts.");
      if (!await this.stillEditable(r.preview.branchId, r.proposedBy)) throw unavailable();
      const d = request.input;
      if (d.responsibilityId !== null || d.branchHead !== r.preview.branchHead ||
          !r.preview.parts.some(p => p.deltaDigest === d.deltaDigest) ||
          !same(await this.preview(r.preview.branchId, snapshot), r.preview)) throw stale();
      const prior = r.decisions.find(row => row.approver_id === owner && row.delta_digest === d.deltaDigest);
      if (prior && prior.decision === d.decision && prior.note === (d.note ?? null)) {
        return { id: r.id, decision: d.decision, signoffSeq: prior.signoff_seq };
      }
      if ((prior?.signoff_seq ?? 0) !== (d.expectedDecisionSeq ?? 0)) throw stale();
      const signoffSeq = sequence + 1;
      const decisions = r.decisions.filter(row => row.delta_digest !== d.deltaDigest);
      decisions.push({
        proposal_id: r.id, responsibility_id: null, approver_id: viewerId,
        decision: d.decision, note: d.note ?? null, branch_head: d.branchHead, delta_digest: d.deltaDigest,
        signoff_seq: signoffSeq, decided_at: new Date().toISOString(),
      });
      await this.save(this.updated({ ...r, decisions }, signoffSeq));
      return { id: r.id, decision: d.decision, signoffSeq };
    });
  }

  readonly bind: InMemoryMergeSession = session => {
    this.sessions.set(session.branchModelId, session);
    return async (msg, from) => {
      const login = mergeLogin.getStore();
      const refuse = (message: string) => ({ type: "merge_refused" as const, requestId: msg.requestId, message });
      if (!login || login.userId !== from.principal.actorId) return refuse("Use your signed-in editor to review a merge.");
      try {
        return await this.serialize(() => session.branch.serialize(async () => {
          const { person, leads, owner, labelOf } = await this.access(login);
          const { branch, branchHead } = await session.sides();
          const scope = await this.scope(branch.branchId, person.id);
          if (!scope) throw unavailable();
          const r = msg.type === "merge_apply" ? this.read().reviews.find(row => row.id === msg.proposalId) : undefined;
          const snapshot: ApprovalSnapshot = {
            leads, responsibilities: [], rules: {},
            approvals: (r?.decisions ?? []).filter(d => d.approver_id === owner).map(d => toApprovalRecord(d, labelOf)),
          };
          let expectedHead: number = (await session.parent.head()).revision;
          const source: MergeApprovalSource = {
            responsibilitiesFor: async () => snapshot,
            proposalFor: async () => {
              if (!r || r.preview.branchId !== branch.branchId) return null;
              if (r.preview.branchHead !== branchHead.revision || r.preview.mainHead !== expectedHead ||
                  r.preview.baseRevision !== branch.baseRevision) return { error: stale().message };
              return { ...snapshot, proposal: { id: r.id, baseModelId: this.modelId, branchId: branch.branchId,
                proposedBy: r.proposedBy, status: statusOf(r) } };
            },
          };
          const host = await this.models.host(this.modelId);
          const landed: LandedPart[] = [];
          let group: Parameters<MainLander["land"]>[0]["parts"];
          const lander = sequencerLander({
            actor: { kind: "human", id: person.id, name: person.display_name }, branchModelId: session.branchModelId,
            sequencer: {
              head: () => session.parent.head(),
              submit: async (request, context) => {
                // The saved in-memory store calls onCommit synchronously before
                // its snapshot write. Include this exact group's receipt in that
                // write even if the client disconnects or the process restarts.
                const stop = session.parent.onCommit(change => {
                  if (!r || !group || change.idempotencyKey !== request.idempotencyKey) return;
                  expectedHead = change.revision;
                  for (const part of group) landed.push({ ...part, revision: change.revision });
                  const done = new Set(landed.map(part => part.deltaDigest));
                  const preview = { ...r.preview, mainHead: expectedHead, parts: r.preview.parts.filter(p => !done.has(p.deltaDigest)) };
                  const receipt: Receipt = {
                    proposalId: r.id, proposedBy: r.proposedBy, branchHead: r.preview.branchHead,
                    decisions: r.decisions.filter(d => done.has(d.delta_digest) && d.approver_id === owner),
                    landed: [...landed], allLanded: preview.parts.length === 0,
                  };
                  this.stage(this.updated({ ...r, preview, receipts: [...r.receipts, receipt] }));
                  if (receipt.allLanded) host.registry.markMerged(session.branchModelId);
                });
                try {
                  return await session.parent.submit(request, {
                    ...context, ...(person.id === owner ? {} : { managerRequired: true }),
                    recheck: async () => {
                      try {
                        const current = await this.access(login);
                        const scopes = await this.models.mergeScopes(this.modelId);
                        if (current.owner !== owner || !(await this.scope(branch.branchId, person.id, false, scopes))?.editable ||
                            !await this.scope(branch.branchId, owner, false, scopes)) return MERGE_WORDS.noEdit;
                        return (await session.parent.head()).revision === expectedHead ? null : MERGE_WORDS.mainMoved;
                      } catch (err) {
                        // Fail this group closed while retaining any earlier durable landings.
                        if (err instanceof MergeRefusal) return MERGE_WORDS.noEdit;
                        console.error("[mutinybim-web] merge authority unavailable", err);
                        return MERGE_WORDS.hostUnavailable;
                      }
                    },
                  });
                } finally { stop(); }
              },
            },
          });
          return mergeSessionHandler({
            sides: session.sides, source,
            who: () => ({ userId: person.id, token: "", canEdit: scope.editable }),
            lander: () => ({ land: input => {
              group = input.parts;
              if (!r || !group?.length || group.some(part => !r.preview.parts.some(p => p.deltaDigest === part.deltaDigest))) {
                return Promise.resolve({ ok: false, message: stale().message });
              }
              return lander.land(input);
            } }),
          })(msg, from);
        }));
      } catch (err) {
        if (err instanceof MergeRefusal) return refuse(err.message);
        console.error("[mutinybim-web] merge unavailable", err);
        return refuse(MERGE_WORDS.hostUnavailable);
      }
    };
  };
}
