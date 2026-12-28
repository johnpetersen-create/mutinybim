'use client'

import { useEffect, useRef, useState } from 'react'
import { ListChecks } from 'lucide-react'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Button } from '../../ui/button'
import { Field, FieldDescription } from '../../ui/field'
import { ScrollArea } from '../../ui/scroll-area'
import { Spinner } from '../../ui/spinner'
import { PROPOSE_WORDS, type ImportReportView } from '../../contracts/building-model/ifc-import/contract'
import { fetchProposalProgressFrom, startPreviewFrom, stopProposalFrom } from './propose-api'

const POLL_MS = 1500

type Preview =
  | { readonly kind: 'idle' }
  | { readonly kind: 'running' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly report: ImportReportView }

/**
 * What a linked model would convert, before a branch is made: asked for by the
 * person, read and checked by the host (`ifcImport.preview`), and stopped when
 * they leave the dialog, since only this page shows it.
 */
export function ImportPreview({ port, projectId, referenceId, agreementVersion, disabled, onRunning }: {
  readonly port: NonNullable<EditorDataHost['ifcImport']>
  readonly projectId: string
  readonly referenceId: string
  readonly agreementVersion: string
  readonly disabled: boolean
  readonly onRunning: (running: boolean) => void
}) {
  const [preview, setPreview] = useState<Preview>({ kind: 'idle' })
  const [pollError, setPollError] = useState<string | null>(null)
  /** Ends the preview this page is waiting for, here and on the host. */
  const leave = useRef<(() => void) | null>(null)
  useEffect(() => () => leave.current?.(), [])

  async function run() {
    let left = false
    let runId: string | null = null
    let wake: (() => void) | null = null
    const stopOnHost = (id: string) => stopProposalFrom(port, projectId, referenceId, id)
      .catch((err: unknown) => console.error('[ImportPreview] stopping failed', err))
    leave.current = () => {
      left = true
      wake?.()
      if (runId) void stopOnHost(runId)
    }
    const settle = (next: Preview) => {
      leave.current = null
      setPreview(next)
      setPollError(null)
      onRunning(false)
    }
    setPreview({ kind: 'running' })
    onRunning(true)
    try {
      const started = await startPreviewFrom(port, projectId, referenceId, agreementVersion)
      // They left while the host was answering: it can stop now.
      if (left) return void stopOnHost(started.runId)
      runId = started.runId
      for (;;) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, POLL_MS)
          wake = () => { clearTimeout(timer); resolve() }
        })
        if (left) return
        const progress = await fetchProposalProgressFrom(port, projectId, referenceId, started.runId, started.jobId).catch((err: unknown) => {
          console.error('[ImportPreview] checking progress failed', err)
          if (!left) setPollError(err instanceof Error ? err.message : "Couldn't check on the preview.")
          return null
        })
        if (left) return
        if (!progress) continue
        setPollError(null)
        if (progress.status === 'done' && progress.report) return settle({ kind: 'ready', report: progress.report })
        if (progress.status !== 'converting' && progress.status !== 'landing') return settle({ kind: 'failed', message: progress.error ?? 'The preview ended without a report. Try again.' })
      }
    } catch (err) {
      console.error('[ImportPreview] starting failed', err)
      if (!left) settle({ kind: 'failed', message: err instanceof Error ? err.message : "The preview couldn't be started." })
    }
  }

  function stop() {
    leave.current?.()
    leave.current = null
    setPreview({ kind: 'idle' })
    setPollError(null)
    onRunning(false)
  }

  return (
    <Field data-testid="propose-preview">
      {preview.kind === 'running' ? (
        <>
          <div className="flex items-center gap-2 text-sm" role="status" aria-live="polite">
            <Spinner />
            <span className="flex-1">{PROPOSE_WORDS.previewing}</span>
            <Button variant="outline" size="sm" onClick={stop}>{PROPOSE_WORDS.stop}</Button>
          </div>
          {pollError && <FieldDescription>{pollError} It tries again by itself.</FieldDescription>}
        </>
      ) : (
        <>
          <Button variant="outline" disabled={disabled} onClick={() => void run()} data-testid="propose-preview-start">
            <ListChecks data-icon="inline-start" />
            {preview.kind === 'ready' ? PROPOSE_WORDS.previewAgain : PROPOSE_WORDS.preview}
          </Button>
          {preview.kind === 'idle' && <FieldDescription>{PROPOSE_WORDS.previewHint}</FieldDescription>}
        </>
      )}
      {preview.kind === 'failed' && (
        <Alert variant="destructive">
          <AlertTitle>No preview</AlertTitle>
          <AlertDescription>{preview.message}</AlertDescription>
        </Alert>
      )}
      {preview.kind === 'ready' && <PreviewReport report={preview.report} />}
    </Field>
  )
}

/** Expected counts by kind of item, with why the rest would stay linked. */
function PreviewReport({ report }: { readonly report: ImportReportView }) {
  const total = report.converted + report.stayLinked
  const choices = (report.pipeSizeReview?.groups.some((g) => !g.reviewed) ?? false) || (report.pipeMaterialReview?.materials.length ?? 0) > 0
  return (
    <section aria-label="Preview of what converts" className="flex flex-col gap-2 text-sm">
      <p className="font-medium">
        {report.converted === 0 ? PROPOSE_WORDS.previewNothing : `${report.converted.toLocaleString()} of ${total.toLocaleString()} items would become editable.`}
      </p>
      {report.classes.length > 0 && (
        <ScrollArea className="flex max-h-48 flex-col rounded-md border p-2">
          <ul className="flex flex-col gap-1">
            {report.classes.map((c) => (
              <li key={c.classId ?? c.label} className="wrap-anywhere">
                <span className="font-medium">{c.label}</span>: {[
                  ...(c.converted > 0 ? [`${c.converted.toLocaleString()} would convert`] : []),
                  ...c.linked.map((r) => `${r.count.toLocaleString()} would stay linked because ${r.reason}`),
                ].join('; ')}.
              </li>
            ))}
          </ul>
        </ScrollArea>
      )}
      {report.levelsAdded.length > 0 && <p className="text-muted-foreground">New levels: {report.levelsAdded.join(', ')}.</p>}
      {choices && <p className="text-muted-foreground">Some pipes need a size or material choice. Select “{PROPOSE_WORDS.start}” to choose in the report, even if no branch is created.</p>}
      {report.notes.length > 0 && (
        <details className="text-xs" open={report.notes.length <= 5}>
          <summary className="cursor-pointer font-medium">{report.notes.length} import {report.notes.length === 1 ? 'note' : 'notes'}</summary>
          <ScrollArea className="flex max-h-40 flex-col rounded-md border p-2">
            <ul className="text-muted-foreground flex flex-col gap-1">
              {report.notes.map((note, i) => <li key={i} className="wrap-anywhere">{note}</li>)}
            </ul>
          </ScrollArea>
        </details>
      )}
      <p className="text-muted-foreground text-xs">{PROPOSE_WORDS.previewNote}</p>
    </section>
  )
}
