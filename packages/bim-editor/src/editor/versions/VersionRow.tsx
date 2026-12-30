'use client'

import type { ReactNode } from 'react'
import { GitBranchIcon, Share2Icon } from 'lucide-react'
import { Button as SharedButton } from '@permitzip/bim-ui'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '../../ui/item'
import type { VersionEntry } from '../../contracts/building-model/branch-versions'
import { useOptionalEditorHost } from '../../host'

export interface VersionRowProps {
  readonly entry: VersionEntry
  /** Absent: the person can't start branches (the reason is shown instead). */
  readonly onNewBranch?: (entry: VersionEntry) => void
  readonly cantStartReason?: string | null
  /** Slot under the row (lane O: "What kind of change was this?"). */
  readonly renderExtra?: (entry: VersionEntry) => ReactNode
  readonly anchorId?: string
}

const KIND_LABEL: Record<Exclude<VersionEntry['kind'], 'now'>, string> = { saved: 'Saved', issued: 'Issued set' }

export function VersionRow({ entry, onNewBranch, cantStartReason, renderExtra, anchorId }: VersionRowProps) {
  // #2390: only a host with a page for it gives an address (the hosted app, for the model's owner).
  const host = useOptionalEditorHost()
  const shareHref = entry.kind === 'saved' ? host?.links.hrefFor({
    kind: 'saved_version_share', modelRef: entry.version.modelId, versionId: entry.version.versionId, revision: entry.version.revision,
  }) ?? null : null
  return (
    <Item variant="outline" size="sm" className="flex-wrap" {...(anchorId ? { id: anchorId, tabIndex: -1 } : {})}>
      <ItemContent>
        <ItemTitle>
          {entry.label}
          {entry.kind !== 'now' ? <Badge variant="secondary">{KIND_LABEL[entry.kind]}</Badge> : null}
        </ItemTitle>
        <ItemDescription>{entry.detail}</ItemDescription>
      </ItemContent>
      <ItemActions>
        {shareHref ? (
          <SharedButton asChild size="sm" variant="outline">
            <a href={shareHref} target="_blank" rel="noopener noreferrer">
              <Share2Icon aria-hidden />
              Share this saved version
            </a>
          </SharedButton>
        ) : null}
        <Button size="sm" variant="outline" disabled={!onNewBranch} title={onNewBranch ? undefined : (cantStartReason ?? undefined)} onClick={() => onNewBranch?.(entry)}>
          <GitBranchIcon aria-hidden />
          New branch from this version
        </Button>
      </ItemActions>
      {renderExtra ? <div className="basis-full">{renderExtra(entry)}</div> : null}
    </Item>
  )
}
