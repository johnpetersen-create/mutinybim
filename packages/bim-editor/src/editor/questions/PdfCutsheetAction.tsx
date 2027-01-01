// SPDX-License-Identifier: Apache-2.0
'use client'

import { useState } from 'react'
import { clientOnly } from '@permitzip/bim-editor/client-only'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { Button } from '../../ui/button'
import type { ModelStore } from '../model-store'
import type { SubmitCommand } from '../views-sheets/types'

export interface CutsheetProps {
  onOpenFile?: (id: string, page: number, pin?: string) => void
  files: NonNullable<EditorDataHost['drawingFiles']>
  projectId: string
  store: ModelStore
  ids: readonly string[]
  canEdit: boolean
  submit: SubmitCommand
}

const PdfCutsheets = clientOnly(() => import('./PdfCutsheets').then(m => m.PdfCutsheets), {
  loading: () => <span role="status">Opening PDF cutsheets…</span>,
})

export const PdfFileReview = clientOnly(() => import('./PdfCutsheets').then(m => m.PdfFileReview), {
  loading: () => <span role="status">Opening PDF…</span>,
})

export function PdfCutsheetAction(props: CutsheetProps) {
  const [open, setOpen] = useState(false)
  return <>
    <Button size="sm" variant="outline" onClick={() => setOpen(true)}>PDF cutsheets</Button>
    {open && <PdfCutsheets {...props} close={() => setOpen(false)} />}
  </>
}
