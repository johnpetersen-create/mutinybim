// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import type { PdfTabMemory } from '../questions/CutsheetPage'
import { FILE_DRAG_TYPE } from './FilesTree'
import type { OpenItem } from './types'

type Position = PdfTabMemory & { pin?: string; ids?: readonly string[] }

export function pdfDrop(open: (item: OpenItem) => void) {
  return {
    onDragOver(event: DragEvent) {
      if (!event.dataTransfer.types.includes(FILE_DRAG_TYPE)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    },
    onDrop(event: DragEvent) {
      const id = event.dataTransfer.getData(FILE_DRAG_TYPE)
      if (event.defaultPrevented || !/^[\w-][\w.-]{0,199}$/.test(id)) return
      event.preventDefault()
      open({ kind: 'pdf', id })
    },
  }
}

/** Only the opaque file id goes to the normal tab store. Names, page positions
 * and selection links are forgotten on branch, account or connection change. */
export function usePdfTabs(scope: string | null, active: OpenItem, link: string | null,
  open: (item: OpenItem) => void, consumeLink: () => void) {
  const { positions } = useMemo(() => ({ scope, positions: new Map<string, Position>() }), [scope])
  const [labels, setLabels] = useState({ positions, names: new Map<string, string>() })
  const [request, setRequest] = useState(0)
  const id = active.kind === 'pdf' ? active.id : null
  const { position, key } = useMemo(() => {
    const position: Position = id ? positions.get(id) ?? {} : {}
    return { position, key: request }
  }, [id, positions, request])
  useEffect(() => {
    if (id) positions.set(id, position)
    // Reopening a file must re-authorize before showing its previous title.
    setLabels(previous => {
      if (previous.positions !== positions) return { positions, names: new Map() }
      if (!id || !previous.names.has(id)) return previous
      const names = new Map(previous.names)
      names.delete(id)
      return { positions, names }
    })
  }, [positions, id, position])
  const opened = useRef<string | null>(null)
  useEffect(() => {
    if (!link) { opened.current = null; return }
    if (!scope || !/^[\w-][\w.-]{0,199}$/.test(link) || opened.current === link) return
    opened.current = link
    if (positions.get(link)?.ids) {
      positions.delete(link)
      setRequest(value => value + 1)
    }
    open({ kind: 'pdf', id: link })
    consumeLink()
  }, [scope, link, open, consumeLink, positions])

  const rememberName = useCallback((name: string) => {
    if (!id || !scope) return
    setLabels(previous => {
      const names = new Map(previous.positions === positions ? previous.names : [])
      if (names.get(id) === name) return previous
      names.set(id, name)
      return { positions, names }
    })
  }, [id, scope, positions])
  const forget = useCallback((item: OpenItem) => {
    if (item.kind !== 'pdf') return
    positions.delete(item.id)
    setLabels(previous => {
      const names = new Map(previous.names)
      names.delete(item.id)
      return { ...previous, names }
    })
  }, [positions])
  return {
    position, request: key, rememberName, forget,
    name: (item: OpenItem) => item.kind === 'pdf' && scope && labels.positions === positions ? labels.names.get(item.id) : undefined,
    openFromTree(item: OpenItem) {
      if (item.kind === 'pdf' && positions.get(item.id)?.ids) {
        positions.delete(item.id)
        setRequest(value => value + 1)
      }
      open(item)
    },
    openForSelection(file: string, page: number, ids: readonly string[], pin?: string) {
      const previous = positions.get(file)
      const sameSubject = previous?.pin === pin && previous?.ids?.length === ids.length &&
        ids.every((value, index) => previous.ids?.[index] === value)
      positions.set(file, { ...(sameSubject ? previous : {}), page, ids, pin })
      setRequest(value => value + 1)
      open({ kind: 'pdf', id: file })
    },
  }
}
