'use client'

import { useCallback, useEffect, useState } from 'react'
import { Eye, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { titleBlockOrientationOf, type TitleBlockDefinition } from '@permitzip/bim-kernel'
import {
  Badge,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@permitzip/bim-ui'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../ui/table'
import { SettingsCard, SettingsLoadError, SettingsLoading } from '../../ui/settings-page'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { loadTitleBlocksFrom, makeDefaultTitleBlockFrom, type TitleBlockList } from './title-blocks-client'
import { TitleBlockGraphicDialog, TitleBlockSvgPreview, createStarterGraphicTitleBlock } from './TitleBlockGraphicDialog'

type LoadState = { readonly kind: 'loading' } | { readonly kind: 'ready'; readonly list: TitleBlockList } | { readonly kind: 'error'; readonly message: string }

interface InspectorTarget {
  readonly name: string
  readonly definition: TitleBlockDefinition
}

const inches = (mm: number) => Math.round(mm / 25.4)

/**
 * Library › Title blocks (round 15, SH15; #1063 graphic title blocks): every
 * title block in the firm library with a live kernel SVG vector preview, its
 * paper and strip orientation, an interactive graphic inspector/author dialog,
 * and the firm default new sheets start with. A sheet keeps the title block it
 * was given, so changing the default never redraws an issued sheet;
 * Sheets › Title block switches one sheet.
 */
export function TitleBlocksSection({
  load: loadOverride,
  makeDefault: makeDefaultOverride,
  publish: publishOverride,
}: {
  readonly load?: () => Promise<TitleBlockList>
  readonly makeDefault?: (id: string) => Promise<void>
  readonly publish?: (input: { readonly name: string; readonly definition: TitleBlockDefinition }) => Promise<void>
}) {
  const titleBlocks = useEditorHost().data.titleBlocks
  const load = useCallback(() => (loadOverride ? loadOverride() : loadTitleBlocksFrom(titleBlocks)), [loadOverride, titleBlocks])
  const makeDefault = (id: string) => (makeDefaultOverride ? makeDefaultOverride(id) : makeDefaultTitleBlockFrom(titleBlocks, id))
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  const [saving, setSaving] = useState<string | null>(null)
  const [inspector, setInspector] = useState<InspectorTarget | null>(null)

  const fetchList = useCallback(() => {
    load()
      .then((list) => setState({ kind: 'ready', list }))
      .catch((err: unknown) => {
        console.error('[TitleBlocksSection] the title blocks failed to load', err)
        setState({ kind: 'error', message: `Title blocks couldn't be read (${err instanceof Error ? err.message : 'unknown error'}).` })
      })
  }, [load])

  useEffect(() => {
    fetchList()
  }, [fetchList])

  if (state.kind === 'loading') return <SettingsLoading rows={3} label="Loading title blocks" />
  if (state.kind === 'error')
    return (
      <SettingsLoadError
        title="Title blocks didn't load"
        message={state.message}
        onRetry={() => {
          setState({ kind: 'loading' })
          fetchList()
        }}
      />
    )

  const { choices, canWrite } = state.list
  const blocked = canWrite ? null : 'Making a title block the default needs MutinyBIM library publishing.'

  const choose = async (id: string, name: string) => {
    setSaving(id)
    try {
      await makeDefault(id)
      toast.success(`${name} is now the title block new sheets start with`)
      fetchList()
    } catch (err) {
      console.error('[TitleBlocksSection] make default failed', err)
      toast.error(`${name} couldn't be made the default: ${err instanceof Error ? err.message : 'unknown error'}`)
    } finally {
      setSaving(null)
    }
  }

  const handlePublish = publishOverride
    ? async (input: { readonly name: string; readonly definition: TitleBlockDefinition }) => {
        await publishOverride(input)
        fetchList()
      }
    : undefined

  const openNewGraphic = () => {
    setInspector({
      name: 'Custom Graphic Title Block',
      definition: createStarterGraphicTitleBlock('bottom'),
    })
  }

  return (
    <>
      <SettingsCard
        id="title-blocks"
        title="Title blocks"
        description="The title blocks sheets can use, with live vector previews, paper size, and strip orientation. New sheets start with the default; a sheet keeps its own title block until you change it in Sheets › Title block."
        actions={
          <Button type="button" size="sm" variant="outline" onClick={openNewGraphic}>
            <Plus className="h-3.5 w-3.5" />
            New graphic title block
          </Button>
        }
      >
        {choices.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No title blocks in the library</EmptyTitle>
              <EmptyDescription>Sheets use the built-in MutinyBIM title block until the firm adds one.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button type="button" size="sm" variant="outline" onClick={openNewGraphic}>
                <Plus className="h-3.5 w-3.5" />
                Author graphic title block
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <Table aria-label="Title blocks">
            <TableHeader>
              <TableRow>
                <TableHead>Preview</TableHead>
                <TableHead>Title block</TableHead>
                <TableHead>Paper &amp; layout</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {choices.map((c) => {
                const def = c.row.definition
                const paper = def.paperMm
                const orientation = titleBlockOrientationOf(def)
                const graphicCount = def.slots.filter((s) => s.kind === 'graphic').length
                const defaultButton = (
                  <Button size="sm" variant="outline" disabled={Boolean(blocked) || saving !== null} onClick={() => void choose(c.id, c.name)}>
                    {saving === c.id ? 'Saving…' : 'Make default'}
                  </Button>
                )
                return (
                  <TableRow key={c.id}>
                    <TableCell className="w-32">
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => setInspector({ name: c.name, definition: def })}
                        className="block h-auto rounded-(--mutiny-radius) p-0 hover:bg-transparent focus-visible:ring-2 focus-visible:ring-(--mutiny-focus-ring)"
                        aria-label={`Inspect ${c.name} title block preview`}
                      >
                        <TitleBlockSvgPreview definition={def} compact showDrawingArea={false} />
                      </Button>
                    </TableCell>
                    <TableCell className="font-medium text-(--mutiny-text)">
                      <div className="flex flex-col gap-1">
                        <span>{c.name}</span>
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge variant="outline">{orientation === 'bottom' ? 'Bottom strip' : 'Right strip'}</Badge>
                          <Badge variant="secondary">{def.slots.length} slots</Badge>
                          {graphicCount > 0 && <Badge variant="default">{graphicCount} graphic</Badge>}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="text-(--mutiny-muted)">
                      {c.paperName} · {inches(paper.y)} × {inches(paper.x)} in, landscape
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setInspector({ name: c.name, definition: def })}
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Inspect
                        </Button>
                        {c.isDefault ? (
                          <Badge variant="secondary">Default</Badge>
                        ) : blocked ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span>{defaultButton}</span>
                            </TooltipTrigger>
                            <TooltipContent>{blocked}</TooltipContent>
                          </Tooltip>
                        ) : (
                          defaultButton
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </SettingsCard>

      {inspector && (
        <TitleBlockGraphicDialog
          open={true}
          initialName={inspector.name}
          initialDefinition={inspector.definition}
          canPublish={canWrite}
          onPublish={handlePublish}
          onClose={() => setInspector(null)}
        />
      )}
    </>
  )
}
