'use client'

import { useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, FileSearch, FileText, X } from 'lucide-react'
import { documentLocatorWords, type DocumentEvidenceAnchor } from '@permitzip/bim-kernel'
import { openExactSourceEvidence, type OpenExactSourceResult } from '@permitzip/bim-sheets/exact-source'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'

export interface ExactSourceEvidenceRowProps {
  readonly anchor: DocumentEvidenceAnchor
  /** Label shown above the citation (e.g. `drawing.clearance · 950 mm`). */
  readonly heading?: string
  /** Compact mode for inline evidence chips in the Hub Storybook board. */
  readonly compact?: boolean
  /** Optional SubtleCrypto override (primarily for tests). */
  readonly subtle?: Pick<SubtleCrypto, 'digest'> | null
}

function acceptForLocator(locator: DocumentEvidenceAnchor['locator']): string {
  if (locator.kind === 'pdf_page') return '.pdf,application/pdf'
  if (locator.kind === 'worksheet_cells') {
    return '.xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv'
  }
  return 'image/png,image/jpeg,image/webp,image/gif'
}

/**
 * Local-only exact-source opener for a cited evidence anchor.
 * Reads caller-chosen local file bytes in-browser (never uploaded), verifies the
 * cited digest fail-closed, shows ONLY the cited page/region or worksheet cells
 * (or "Unreadable" on digest mismatch), and never mutates model state or claim status.
 */
export function ExactSourceEvidenceRow({ anchor, heading, compact = false, subtle }: ExactSourceEvidenceRowProps) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [chosenName, setChosenName] = useState<string | null>(null)
  const [result, setResult] = useState<OpenExactSourceResult | null>(null)
  const sequence = useRef(0)

  const whereText = documentLocatorWords(anchor)

  async function onChooseFile(file?: File) {
    const id = ++sequence.current
    setResult(null)
    if (!file) {
      setChosenName(null)
      return
    }
    setChosenName(file.name)
    setBusy(true)
    try {
      const buffer = await file.arrayBuffer()
      const bytes = new Uint8Array(buffer)
      const verified = await openExactSourceEvidence(anchor, bytes, { fileName: file.name, ...(subtle !== undefined ? { subtle } : {}) })
      if (sequence.current !== id) return
      setResult(verified)
    } catch (err) {
      if (sequence.current !== id) return
      setResult({
        status: 'unreadable',
        label: 'Unreadable',
        code: 'parse_error',
        assetRef: anchor.assetRef,
        expectedDigest: anchor.digest,
        reason: `Unreadable: ${err instanceof Error ? err.message : 'could not read the local file.'}`,
      })
    } finally {
      if (sequence.current === id) setBusy(false)
    }
  }

  function closePanel() {
    sequence.current++
    setOpen(false)
    setBusy(false)
    setChosenName(null)
    setResult(null)
  }

  const panel = open ? (
    <div
      className="mt-2 space-y-2 rounded-md border border-border bg-muted/30 p-2 text-[11px]"
      data-testid="exact-source-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-foreground">Verify local exact source</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-5 px-1.5 text-[10px]"
          onClick={closePanel}
          aria-label="Close exact source"
          data-testid="exact-source-close"
        >
          <X className="mr-0.5 size-3" aria-hidden />
          Close
        </Button>
      </div>
      <p className="text-[10px] text-muted-foreground">
        File stays on this device and is never uploaded. Only the cited location is shown; claim status is unchanged.
      </p>
      <Input
        type="file"
        accept={acceptForLocator(anchor.locator)}
        aria-label={`Choose local file for ${anchor.assetRef} (${whereText})`}
        onChange={(e) => void onChooseFile(e.target.files?.[0])}
        className="h-8 text-[11px]"
        data-testid="exact-source-file-input"
      />
      {busy ? (
        <p role="status" className="text-[11px] text-muted-foreground" data-testid="exact-source-loading">
          Verifying digest…
        </p>
      ) : null}

      {result && result.status === 'unreadable' ? (
        <div
          role="alert"
          className="space-y-1 rounded border border-destructive/40 bg-destructive/5 p-2 text-destructive"
          data-testid="exact-source-unreadable"
        >
          <div className="flex items-center gap-1.5">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
            <Badge variant="destructive" className="h-4 px-1.5 text-[10px]">
              {result.label}
            </Badge>
            {chosenName ? <span className="truncate font-mono text-[10px]">{chosenName}</span> : null}
          </div>
          <p className="text-[11px]">{result.reason}</p>
        </div>
      ) : null}

      {result && result.status === 'verified' ? (
        <div
          className="space-y-1.5 rounded border border-border bg-background p-2"
          data-testid="exact-source-verified"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <CheckCircle2 className="size-3.5 shrink-0 text-primary" aria-hidden />
            <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
              Verified exact source
            </Badge>
            {chosenName ? <span className="truncate font-mono text-[10px] text-muted-foreground">{chosenName}</span> : null}
            <span className="font-mono text-[10px] text-muted-foreground">({result.byteLength.toLocaleString()} bytes)</span>
          </div>

          {result.excerpt.kind === 'pdf_page' ? (
            <div className="space-y-1" data-testid="exact-source-pdf-excerpt">
              <p className="font-mono text-[11px] text-foreground">
                Page {result.excerpt.page} of {result.excerpt.pageCount} · {result.excerpt.widthMm} × {result.excerpt.heightMm} mm
                {result.excerpt.rotationDeg ? ` · rotated ${result.excerpt.rotationDeg}°` : ''}
              </p>
              {result.excerpt.region ? (
                <div className="space-y-1">
                  <p className="font-mono text-[10px] text-muted-foreground">
                    Cited region: {(result.excerpt.region.left * 100).toFixed(1)}%, {(result.excerpt.region.top * 100).toFixed(1)}%–
                    {(result.excerpt.region.right * 100).toFixed(1)}%, {(result.excerpt.region.bottom * 100).toFixed(1)}%
                  </p>
                  <div
                    className="relative h-16 w-24 rounded border border-border bg-muted/40"
                    aria-label="Cited PDF region box"
                  >
                    <div
                      className="absolute border border-primary bg-primary/20"
                      style={{
                        left: `${result.excerpt.region.left * 100}%`,
                        top: `${result.excerpt.region.top * 100}%`,
                        width: `${(result.excerpt.region.right - result.excerpt.region.left) * 100}%`,
                        height: `${(result.excerpt.region.bottom - result.excerpt.region.top) * 100}%`,
                      }}
                    />
                  </div>
                </div>
              ) : null}
              {result.excerpt.pageText ? (
                <p
                  className="rounded border border-border/70 bg-muted/30 p-1.5 font-mono text-[11px] text-foreground [overflow-wrap:anywhere]"
                  data-testid="exact-source-pdf-text"
                >
                  {result.excerpt.pageText}
                </p>
              ) : null}
            </div>
          ) : null}

          {result.excerpt.kind === 'worksheet_cells' ? (
            <div className="space-y-1" data-testid="exact-source-worksheet-excerpt">
              <p className="font-mono text-[10px] text-muted-foreground">
                {result.excerpt.format.toUpperCase()} · {result.excerpt.sheet}!{result.excerpt.range}
              </p>
              <table className="w-full border-collapse font-mono text-[11px]" data-testid="exact-source-cells-table">
                <thead>
                  <tr className="border-b border-border text-left text-[10px] text-muted-foreground">
                    <th className="py-0.5 pr-2 font-medium">Cell</th>
                    <th className="py-0.5 font-medium">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {result.excerpt.cells.map((c) => (
                    <tr key={c.cell} className="border-b border-border/50 last:border-0">
                      <td className="py-0.5 pr-2 font-medium text-foreground">{c.cell}</td>
                      <td className="py-0.5 text-foreground [overflow-wrap:anywhere]">
                        {c.display === '' ? '(blank)' : c.display}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {result.excerpt.kind === 'image_region' ? (
            <p className="font-mono text-[11px] text-foreground" data-testid="exact-source-image-excerpt">
              {result.excerpt.mimeType}
              {result.excerpt.widthPx && result.excerpt.heightPx ? ` · ${result.excerpt.widthPx}×${result.excerpt.heightPx} px` : ''} ·
              region {(result.excerpt.region.left * 100).toFixed(1)}%, {(result.excerpt.region.top * 100).toFixed(1)}%–
              {(result.excerpt.region.right * 100).toFixed(1)}%, {(result.excerpt.region.bottom * 100).toFixed(1)}%
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  ) : null

  if (compact) {
    return (
      <div className="inline-flex max-w-full flex-col gap-1" data-testid="hub-source-evidence">
        <div className="inline-flex flex-wrap items-center gap-1">
          <Badge variant="outline" className="gap-1 font-mono text-[10px]">
            <FileText className="size-2.5" aria-hidden />
            {anchor.assetRef} · {whereText}
          </Badge>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-5 px-1.5 text-[10px]"
            onClick={() => (open ? closePanel() : setOpen(true))}
            data-testid="storybook-open-exact-source"
          >
            <FileSearch className="mr-1 size-3" aria-hidden />
            {open ? 'Hide exact source' : 'Open exact source'}
          </Button>
        </div>
        {panel}
      </div>
    )
  }

  return (
    <li className="rounded border p-2" data-testid="storybook-source-evidence">
      <div className="flex flex-wrap items-start justify-between gap-1.5">
        <div className="min-w-0 flex-1">
          {heading ? <p className="font-medium">{heading}</p> : null}
          <p className="break-all font-mono">
            {anchor.assetRef} · {whereText}
          </p>
          <p className="break-all font-mono text-muted-foreground">{anchor.digest}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-6 shrink-0 px-2 text-[10px]"
          onClick={() => (open ? closePanel() : setOpen(true))}
          data-testid="storybook-open-exact-source"
        >
          <FileSearch className="mr-1 size-3" aria-hidden />
          {open ? 'Hide exact source' : 'Open exact source'}
        </Button>
      </div>
      {anchor.reading === 'ocr_pending' ? <Badge variant="outline" className="mt-1">OCR to review</Badge> : null}
      {panel}
    </li>
  )
}
