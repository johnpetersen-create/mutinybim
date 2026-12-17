'use client'

import type { ReactNode } from 'react'
import type { BranchRef } from '@permitzip/bim-kernel'
import { CheckIcon, ChevronDownIcon, GitBranchIcon, PlusIcon, RotateCwIcon } from 'lucide-react'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu'
import { Spinner } from '../../ui/spinner'
import { isOpenBranch, parentNameOf, type BranchListState } from './useBranches'

export type BranchWithOptionalHead = BranchRef & { readonly headRevision?: number }

/** Clarifies that `baseRevision` is the parent's snapshot the branch started from (Main, or a parent branch, #1339), not the branch's own latest commit. */
export function branchRevisionLabel(branch: BranchWithOptionalHead, parentName = 'Main'): string {
  const head = branch.headRevision
  const from = parentName === 'Main' ? 'Main' : `“${parentName}”`
  const base =
    typeof head === 'number' && Number.isFinite(head)
      ? `Rev ${head} · branched from ${from} v${branch.baseRevision}`
      : `Branched from ${from} v${branch.baseRevision}`
  return `${base}${branch.state === 'merge_proposed' ? ', merge proposed' : ''}`
}

export interface BranchPickerProps {
  /** The branch this page has open (null: Main). */
  readonly current: BranchRef | null
  /** Actions for the current standalone branch, above the list of destinations. */
  readonly currentActions?: ReactNode
  readonly state: BranchListState
  /** Open a branch, or Main (null). */
  readonly onOpen: (branch: BranchRef | null) => void
  readonly onNewBranch: () => void
  readonly onRetry: () => void
  /** Null when the person can start branches; otherwise why they can't (shown on the disabled item). */
  readonly cantStartReason: string | null
}

/**
 * Building Model › header › Branch: Main ▾. Main first, then open branches;
 * loading, error with Retry and "No branches yet" are shown in the menu. A
 * server without branches shows nothing (`unavailable`).
 */
export function BranchPicker({ current, currentActions, state, onOpen, onNewBranch, onRetry, cantStartReason }: BranchPickerProps) {
  if (state.status === 'unavailable') return null
  const open = state.status === 'ready' ? state.branches.filter(b => isOpenBranch(b) && (!currentActions || b.modelId !== current?.modelId)) : []
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="min-w-0 shrink gap-1.5 px-1.5 text-xs data-[branch]:bg-(--mutiny-subtle) data-[branch]:text-(--mutiny-accent)" data-branch={current ? 'active' : undefined} title={current?.name ?? 'Main'} aria-label={`Branch: ${current ? current.name : 'Main'}. Change branch`}>
          <GitBranchIcon aria-hidden />
          <span className="min-w-0 max-w-44 truncate max-sm:hidden">{current ? current.name : 'Main'}</span>
          <ChevronDownIcon aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[min(80dvh,var(--radix-dropdown-menu-content-available-height))] w-[min(21rem,92vw)] overflow-y-auto">
        {current && currentActions ? (
          <>
            <DropdownMenuLabel className="break-words">
              {current.name}
              <span className="block text-xs font-normal text-muted-foreground">{branchRevisionLabel(current)}</span>
              <span className="block text-xs font-normal text-muted-foreground">Changes here leave Main untouched.</span>
            </DropdownMenuLabel>
            <DropdownMenuGroup>{currentActions}</DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => onOpen(null)}>
            {current === null ? <CheckIcon aria-hidden /> : <span aria-hidden className="size-4" />}
            {currentActions ? 'Back to Main' : 'Main'}
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{currentActions ? 'Other branches' : 'Branches'}</DropdownMenuLabel>
        {state.status === 'loading' ? (
          <div role="status" className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground">
            <Spinner aria-hidden /> Loading branches…
          </div>
        ) : null}
        {state.status === 'error' ? (
          <div role="alert" className="flex flex-col gap-2 px-2 py-1.5 text-sm">
            <span>Couldn&apos;t load branches: {state.message}</span>
            <Button variant="outline" size="sm" onClick={onRetry}>
              <RotateCwIcon aria-hidden /> Retry
            </Button>
          </div>
        ) : null}
        {state.status === 'ready' && open.length === 0 ? <div className="px-2 py-1.5 text-sm text-muted-foreground">{currentActions ? 'No other open branches' : 'No branches yet'}</div> : null}
        {open.map((b) => (
          <DropdownMenuItem key={b.modelId} onSelect={() => onOpen(b)}>
            {current?.modelId === b.modelId ? <CheckIcon aria-hidden /> : <span aria-hidden className="size-4" />}
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{b.name}</span>
              <span className="text-xs text-muted-foreground" data-testid="branch-parent-label">{branchRevisionLabel(b, parentNameOf(b, open))}</span>
            </span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={cantStartReason !== null} onSelect={onNewBranch} title={cantStartReason ?? undefined}>
          <PlusIcon aria-hidden />
          <span className="flex flex-col">
            <span>New branch…</span>
            {cantStartReason ? <span className="text-xs text-muted-foreground">{cantStartReason}</span> : null}
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
