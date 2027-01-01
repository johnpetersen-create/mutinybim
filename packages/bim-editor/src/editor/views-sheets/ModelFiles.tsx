// SPDX-License-Identifier: Apache-2.0
'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { EditorFileCatalog, EditorFileTree } from '@permitzip/bim-editor-host'
import { Button } from '../../ui/button'
import { FilesTree } from './FilesTree'

export function ModelFiles({ tree, query, writable, activeId, open }: {
  tree: EditorFileTree; query: string; writable: boolean; activeId?: string; open: (id: string) => void
}) {
  const [catalog, setCatalog] = useState<EditorFileCatalog>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef<{ controller: AbortController; background: boolean } | null>(null)
  const seen = useRef(false)
  const refresh = useCallback(async (write?: (signal: AbortSignal) => Promise<void>, background = false) => {
    // File pickers can restore window focus before dispatching change. Keep the
    // input mounted and let an explicit action supersede the background read.
    if (pending.current) {
      if (!pending.current.background || background) return
      pending.current.controller.abort()
    }
    seen.current = true
    const controller = new AbortController()
    pending.current = { controller, background }
    const { signal } = controller
    if (!background) setBusy(true)
    setError('')
    if (write) {
      try {
        await write(signal)
      } catch (err) {
        if (!signal.aborted) setError(err instanceof Error ? err.message : 'Check Files before retrying.')
      }
    }
    if (signal.aborted) return
    try {
      const result = await tree.list(signal)
      if (!signal.aborted) setCatalog(result)
    } catch {
      if (signal.aborted) return
      setCatalog(undefined)
      setError('Unable to refresh Files. Check access and retry.')
    } finally {
      if (!signal.aborted) {
        pending.current = null
        setBusy(false)
      }
    }
  }, [tree])
  useEffect(() => {
    function reload() { if (seen.current) void refresh(undefined, true) }
    window.addEventListener('focus', reload)
    if (seen.current) void refresh()
    return () => {
      pending.current?.controller.abort()
      pending.current = null
      window.removeEventListener('focus', reload)
    }
  }, [refresh])

  const files = catalog?.files ?? []
  const folders = catalog?.folders ?? []
  function move(action: 'file' | 'move', id: string, parentId: string | null) {
    const row = (action === 'file' ? files : folders).find(item => item.id === id)
    if (row) void refresh(() => tree.change({ action, id, parentId, expectedParentId: row.parentId }))
  }

  return <>
    <FilesTree files={files} folders={folders} query={query} busy={busy}
      writable={writable && !!catalog?.canEdit} activeId={activeId}
      onExpand={() => void refresh()}
      onOpen={id => files.find(file => file.id === id)?.canOpenPdf ? open(id) : tree.download(id)}
      onMove={(id, parent) => move('file', id, parent)}
      onMoveFolder={(id, parent) => move('move', id, parent)}
      onCreateFolder={(name, parentId, audience) => void refresh(() => tree.change({ action: 'create', name, parentId, audience }))}
      onUpload={(batch, parentId) => void refresh(async signal => {
        const audience = parentId === null ? 'all' : folders.find(f => f.id === parentId)?.audience
        if (!audience) throw new Error('Folder unavailable. Check the destination and try again.')
        for (const file of batch) {
          signal.throwIfAborted()
          const id = await tree.upload(file, signal, audience)
          signal.throwIfAborted()
          if (parentId) {
            try {
              await tree.change({ action: 'file', id, parentId, expectedParentId: null })
            } catch {
              throw new Error('Upload saved. Check Files for its location before moving it again.')
            }
          }
        }
      })} />
    {busy && <p role="status" className="text-xs text-muted-foreground">Updating files…</p>}
    {error && <p role="alert" className="text-xs">{error} <Button variant="link" size="sm" onClick={() => void refresh()}>Refresh</Button></p>}
  </>
}
