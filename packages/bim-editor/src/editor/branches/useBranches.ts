'use client'

import { useCallback, useEffect, useState } from 'react'
import type { BranchRef } from '@permitzip/bim-kernel'
import type { BranchRequest, BranchServerMessage } from '@permitzip/bim-sync'

/** The model socket as the branch screens use it (SyncClient implements it). */
export interface BranchChannel {
  request(msg: BranchRequest): Promise<BranchServerMessage>
  branchesAvailable(): boolean
  branch(): BranchRef | null
  /** #1339: the server merges a branch into another branch (absent on an older client: treated as no). */
  mergeIntoAvailable?(): boolean
}

export type BranchListState =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly branches: readonly BranchRef[] }

/** One answer, or an Error carrying the server's words (a refusal) or the client's (offline, timeout). */
export async function ask<T extends BranchServerMessage['type']>(channel: BranchChannel, msg: BranchRequest, expect: T): Promise<Extract<BranchServerMessage, { type: T }>> {
  const answer = await channel.request(msg)
  if (answer.type === 'request_refused') throw new Error(answer.reason)
  if (answer.type !== expect) {
    console.error('[branches] unexpected answer', { asked: msg.type, expect, got: answer.type })
    throw new Error("The model server's answer didn't match the question. Try again.")
  }
  return answer as Extract<BranchServerMessage, { type: T }>
}

export type BranchRebaseReply = Extract<BranchServerMessage, { type: 'branch_rebase_result' }>
export type BranchMergeIntoReply = Extract<BranchServerMessage, { type: 'branch_merge_into_result' }>

/** A branch's parent's name: the branch it was started from, or Main (#1339; older servers send no parent). */
export function parentNameOf(branch: BranchRef, branches: readonly BranchRef[]): string {
  return branchParent(branch, branches).name
}

/** The socket's initial branch may predate parent metadata. The branch list
 * also supplies it, and remains the source of display names. */
export function branchParent(branch: BranchRef | null, branches: readonly BranchRef[]) {
  if (!branch) return { id: null, name: 'Main' }
  const id = branch.parentBranchId ?? branches.find(b => b.branchId === branch.branchId)?.parentBranchId
  const name = id ? branches.find(b => b.branchId === id)?.name ?? 'Parent branch' : 'Main'
  return { id: id ?? null, name }
}

export function isOpenBranch(b: BranchRef): boolean {
  return b.state === 'open' || b.state === 'merge_proposed'
}

/**
 * The branches of the open model, from the model server. `channel` null: not
 * connected yet (loading). A server without branches: `unavailable` (the
 * picker hides). Failures show with Retry; nothing is silently empty.
 */
export function useBranches(channel: BranchChannel | null, connected: boolean) {
  const [nonce, setNonce] = useState(0)
  // The answer remembers which channel and request it answers; anything else reads as loading.
  const [answer, setAnswer] = useState<{ readonly channel: BranchChannel; readonly nonce: number; readonly state: BranchListState } | null>(null)
  const available = channel !== null && connected && channel.branchesAvailable()

  useEffect(() => {
    if (!channel || !available) return
    let live = true
    ask(channel, { type: 'branch_list' }, 'branches').then(
      (got) => live && setAnswer({ channel, nonce, state: { status: 'ready', branches: got.branches } }),
      (err: unknown) => {
        console.error('[branches] listing branches failed', err)
        if (live) setAnswer({ channel, nonce, state: { status: 'error', message: err instanceof Error ? err.message : "Couldn't list branches." } })
      },
    )
    return () => {
      live = false
    }
  }, [channel, available, nonce])

  const state: BranchListState =
    channel !== null && connected && !available ? { status: 'unavailable' } : answer && answer.channel === channel && answer.nonce === nonce ? answer.state : { status: 'loading' }

  const reload = useCallback(() => setNonce((n) => n + 1), [])

  const create = useCallback(
    async (name: string, fromRevision?: number): Promise<BranchRef> => {
      if (!channel) throw new Error('Not connected to the model server yet. Try again in a moment.')
      const answer = await ask(channel, { type: 'branch_create', name, ...(fromRevision !== undefined ? { fromRevision } : {}) }, 'branch_saved')
      reload()
      return answer.branch
    },
    [channel, reload],
  )

  const close = useCallback(
    async (branchId: string): Promise<BranchRef> => {
      if (!channel) throw new Error('Not connected to the model server yet. Try again in a moment.')
      const answer = await ask(channel, { type: 'branch_close', branchId }, 'branch_saved')
      reload()
      return answer.branch
    },
    [channel, reload],
  )

  const rebaseFromMain = useCallback(async (): Promise<BranchRebaseReply> => {
    if (!channel) throw new Error('Not connected to the model server yet. Try again in a moment.')
    const reply = await ask(channel, { type: 'branch_rebase' }, 'branch_rebase_result')
    if (reply.status === 'rebased') reload()
    return reply
  }, [channel, reload])

  /**
   * #1339: merge `source` into `target` (never Main: the server refuses it). `preview` saves nothing; an apply
   * carries the heads the person saw, so a branch that moved since is refused.
   */
  const mergeInto = useCallback(
    async (input: { readonly source: string; readonly target: string; readonly preview: boolean; readonly expect?: { readonly sourceHead: number; readonly targetHead: number } }): Promise<BranchMergeIntoReply> => {
      if (!channel) throw new Error('Not connected to the model server yet. Try again in a moment.')
      const reply = await ask(channel, { type: 'branch_merge_into', source: input.source, target: input.target, ...(input.preview ? { preview: true } : {}), ...(input.expect ? { expect: input.expect } : {}) }, 'branch_merge_into_result')
      if (reply.status === 'merged') reload()
      return reply
    },
    [channel, reload],
  )

  const canMergeInto = channel !== null && connected && (channel.mergeIntoAvailable?.() ?? false)

  return { state, reload, create, close, rebaseFromMain, mergeInto, canMergeInto }
}
