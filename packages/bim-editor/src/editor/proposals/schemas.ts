import { z } from 'zod'
import { isLiveElement, type BimElement, type ElementRecordDiff } from '@permitzip/bim-kernel'
import type { QueuedAgentProposal } from './use-agent-proposal-queue'

/** What the review queue's answer must hold before a proposal is counted, listed or drawn. */

const id = z.string().regex(/\S/)
const ids = z.array(z.string())
const revision = z.number().int().nonnegative()
const count = z.number().int().nonnegative()

/** The element as it was or will be, or null where it doesn't exist. Its trade's own fields aren't looked into. */
const snapshot = z.looseObject({ id, kind: id, deleted: z.boolean().optional() })
const snapshots = z.record(z.string(), z.custom<BimElement | null>((v) => v === null || snapshot.safeParse(v).success, 'not an element'))

function rows(status: ElementRecordDiff['status']) {
  return z.array(z.looseObject({
    id,
    kind: z.string(),
    label: z.string(),
    status: z.literal(status),
    fields: z.array(z.looseObject({ path: z.string(), before: z.string(), after: z.string() })),
  }))
}

const proposalSchema: z.ZodType<QueuedAgentProposal> = z.looseObject({
  id,
  reviewVersion: id.optional(),
  title: z.string(),
  summary: z.string(),
  agent: z.string(),
  modelId: id,
  baseRevision: revision,
  currentRevision: revision,
  stale: z.boolean(),
  rebaseStatus: z.enum(['clean', 'rebased', 'conflict']).optional(),
  diffBasis: z.enum(['head', 'base']).optional(),
  conflicts: z.array(z.looseObject({
    stepIndex: count,
    commandType: z.string(),
    code: z.string(),
    message: z.string(),
    elementIds: ids,
    blockingDeterminationIds: ids,
    canResolveWithOverride: z.boolean(),
    fieldConflicts: z.array(z.looseObject({ path: z.string(), base: z.unknown(), ours: z.unknown(), theirs: z.unknown() })),
  })).optional(),
  canAutoRebaseWithOverrides: z.boolean().optional(),
  blockingDeterminationIds: ids.optional(),
  createdAt: z.string(),
  status: z.enum(['pending', 'approved', 'returned', 'declined']),
  landedRevision: revision.optional(),
  feedback: z.looseObject({ note: z.string(), elementId: id.optional(), at: z.string() }).optional(),
  keptIds: ids.optional(),
  droppedIds: ids.optional(),
  stepCount: count,
  diff: z.looseObject({
    added: rows('added'),
    modified: rows('modified'),
    removed: rows('removed'),
    counts: z.looseObject({ added: count, modified: count, removed: count, total: count }),
    changedIds: ids,
    settingsChanged: z.boolean().optional(),
    connectionsChanged: z.boolean().optional(),
    connectionEndpointIds: ids.optional(),
  }),
  beforeElements: snapshots,
  afterElements: snapshots,
}).refine(drawsEveryChange, { path: ['diff'], message: 'the listed changes and their before and after records do not match' })

/** A change with no row or no record would be approved without anyone seeing it. */
function drawsEveryChange({ diff, beforeElements, afterElements }: Pick<QueuedAgentProposal, 'diff' | 'beforeElements' | 'afterElements'>): boolean {
  const { added, modified, removed, counts, changedIds } = diff
  if (counts.added !== added.length || counts.modified !== modified.length || counts.removed !== removed.length || counts.total !== changedIds.length) return false
  const remaining = new Set(changedIds)
  if (remaining.size !== changedIds.length) return false
  for (const row of [...added, ...modified, ...removed]) {
    if (!remaining.delete(row.id) || !Object.hasOwn(beforeElements, row.id) || !Object.hasOwn(afterElements, row.id)) return false
    const before = beforeElements[row.id], after = afterElements[row.id]
    if ((before && before.id !== row.id) || (after && after.id !== row.id)) return false
    if (isLiveElement(before ?? undefined) !== (row.status !== 'added') ||
        isLiveElement(after ?? undefined) !== (row.status !== 'removed')) return false
    if ((row.status === 'removed' ? before : after)?.kind !== row.kind) return false
  }
  return remaining.size === 0
}

export const proposalQueueSchema = z.looseObject({ proposals: z.array(proposalSchema) }).refine(
  ({ proposals }) => new Set(proposals.map(p => p.id)).size === proposals.length,
  { path: ['proposals'], message: 'duplicate proposal id' },
)

const dependency = z.looseObject({ kept: id, needs: id })
const refusal = z.looseObject({ ok: z.literal(false), message: z.string(), missingDependencies: z.array(dependency).optional() })
export type ProposalAction = 'approve' | 'keep' | 'return' | 'decline' | 'rebase'
export function actionReply(proposal: QueuedAgentProposal, action: ProposalAction) {
  const status = { approve: 'approved', keep: 'approved', return: 'returned', decline: 'declined', rebase: 'pending' }[action]
  const success = z.looseObject({ ok: z.literal(true), proposal: proposalSchema, revision: revision.optional() }).refine(
    reply => reply.proposal.id === proposal.id && reply.proposal.modelId === proposal.modelId &&
      (action === 'rebase' ? !!reply.proposal.reviewVersion && reply.proposal.reviewVersion !== proposal.reviewVersion :
        reply.proposal.reviewVersion === proposal.reviewVersion) &&
      reply.proposal.status === status && ((action !== 'approve' && action !== 'keep') ||
        (reply.revision !== undefined && reply.proposal.landedRevision === reply.revision)),
    { message: 'the proposal decision was not confirmed' },
  )
  return { schema: z.union([success, refusal]), refusal }
}

/** The server's check of keeping only some changes (#2267). Nothing lands. */
export const keepPlanSchema = z.looseObject({
  ok: z.boolean(),
  same: z.boolean(),
  kept: ids,
  dropped: ids,
  unknown: ids,
  missingDependencies: z.array(dependency),
  problem: z.string().optional(),
})
export type KeepPlan = z.infer<typeof keepPlanSchema>

export function keepPlanReply(keep: readonly string[]) {
  const wanted = new Set(keep)
  const success = z.looseObject({ ok: z.literal(true), plan: keepPlanSchema }).refine(
    reply => reply.plan.kept.length === wanted.size && reply.plan.kept.every(k => wanted.has(k)),
    { message: 'the check was for other changes than the ones kept' },
  )
  return { schema: z.union([success, refusal]), refusal }
}
