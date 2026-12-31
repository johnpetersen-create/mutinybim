// SPDX-License-Identifier: Apache-2.0
'use client'

import { useCallback, useEffect, useRef } from 'react'
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Separator,
} from '@permitzip/bim-ui'
import { usePortalContainer } from '../../ui/overlay-boundary'

export type ScreenConsentDialogMode = 'read_only' | 'interact' | 'desktop'

export interface ScreenConsentDialogLimits {
  readonly maxSteps: number
  readonly maxDurationMs: number
  readonly maxActions: number
}

/**
 * Structural subset of `ScreenConsentRequest` rendered in the editor's trusted
 * consent dialog. Cryptographic verification and expiry checks remain owned by
 * the single grant engine; this dialog only displays what was requested and
 * returns a trusted `"editor_dialog"` decision quoting the exact `requestDigest`.
 */
export interface ScreenConsentPromptRequest {
  readonly schemaVersion: 1
  readonly mode: ScreenConsentDialogMode
  readonly policyManifestDigest: string
  readonly allowedTargets: readonly string[]
  readonly limits: ScreenConsentDialogLimits
  readonly summary: string
  readonly issuedAt: number
  readonly requestExpiresAt: number
  readonly idleTimeoutMs: number
  readonly absoluteTimeoutMs: number
  readonly requestDigest: string
}

export interface ScreenConsentDialogDecision {
  readonly channel: 'editor_dialog'
  readonly approved: boolean
  readonly requestDigest: string
  readonly answeredAt: number
}

export interface ScreenConsentDialogProps {
  readonly request: ScreenConsentPromptRequest | null
  readonly onDecision: (decision: ScreenConsentDialogDecision) => void
  readonly now?: () => number
}

function formatDuration(ms: number): string {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`
  const mins = Math.floor(ms / 60_000)
  const secs = Math.round((ms % 60_000) / 1000)
  return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`
}

function modeBadgeLabel(mode: ScreenConsentDialogMode): string {
  if (mode === 'desktop') return 'Desktop'
  if (mode === 'interact') return 'Browser interact'
  return 'Read-only'
}

function modeExplanation(mode: ScreenConsentDialogMode): string {
  if (mode === 'desktop') {
    return 'Desktop mode requires its own explicit grant and covers only the apps listed below.'
  }
  if (mode === 'interact') {
    return 'Allows reading and interacting with only the browser hosts listed below. Does not cover desktop apps.'
  }
  return 'Read-only screen inspection still asks for your explicit confirmation once for this session.'
}

/**
 * Trusted editor dialog for screen-use opt-in (`permitzip/mutinybim#3501`).
 * Uses `@permitzip/bim-ui` primitives and `--mutiny-*` theme tokens so light
 * and dark themes stay legible, defaults focus and dismissal to Deny, and
 * quotes the exact `requestDigest` on every answer.
 */
export function ScreenConsentDialog({ request, onDecision, now = Date.now }: ScreenConsentDialogProps) {
  const portal = usePortalContainer()
  const denyButtonRef = useRef<HTMLButtonElement | null>(null)
  const decidedRef = useRef(false)

  useEffect(() => {
    decidedRef.current = false
  }, [request?.requestDigest])

  const emitDecision = useCallback(
    (approved: boolean) => {
      if (!request || decidedRef.current) return
      const answeredAt = Math.trunc(now())
      if (approved && answeredAt >= request.requestExpiresAt) return
      decidedRef.current = true
      onDecision({
        channel: 'editor_dialog',
        approved,
        requestDigest: request.requestDigest,
        answeredAt,
      })
    },
    [now, onDecision, request],
  )

  const currentNow = request ? Math.trunc(now()) : 0
  const isExpired = request !== null && currentNow >= request.requestExpiresAt
  const targetHeading = request?.mode === 'desktop' ? 'Allowed apps' : 'Allowed hosts'

  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && emitDecision(false)}>
      <DialogContent
        container={portal}
        data-testid="screen-consent-dialog"
        className="max-w-xl"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          denyButtonRef.current?.focus()
        }}
      >
        {request && (
          <>
            <DialogHeader>
              <div className="flex flex-wrap items-center gap-2">
                <DialogTitle>Allow screen access for this session?</DialogTitle>
                <Badge
                  data-testid="screen-consent-mode-badge"
                  variant={request.mode === 'desktop' ? 'destructive' : request.mode === 'interact' ? 'default' : 'secondary'}
                >
                  {modeBadgeLabel(request.mode)}
                </Badge>
              </div>
              <DialogDescription>{modeExplanation(request.mode)}</DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-3 text-sm text-(--mutiny-text)">
              <div className="rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-subtle) p-3">
                <div className="text-xs font-medium text-(--mutiny-muted)">Requested work</div>
                <p className="mt-1 text-sm text-(--mutiny-text)" data-testid="screen-consent-summary">
                  {request.summary}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-panel) p-2.5">
                  <div className="text-xs font-medium text-(--mutiny-muted)">{targetHeading}</div>
                  <ul className="mt-1 flex flex-col gap-0.5 font-(family-name:--mutiny-font-mono) text-xs text-(--mutiny-text)" data-testid="screen-consent-targets">
                    {request.allowedTargets.map((target) => (
                      <li key={target}>{target}</li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-panel) p-2.5">
                  <div className="text-xs font-medium text-(--mutiny-muted)">Limits &amp; timeouts</div>
                  <dl className="mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5 text-xs">
                    <dt className="text-(--mutiny-muted)">Max steps</dt>
                    <dd className="text-right font-medium text-(--mutiny-text)">{request.limits.maxSteps}</dd>
                    <dt className="text-(--mutiny-muted)">Max actions</dt>
                    <dd className="text-right font-medium text-(--mutiny-text)">{request.limits.maxActions}</dd>
                    <dt className="text-(--mutiny-muted)">Max duration</dt>
                    <dd className="text-right font-medium text-(--mutiny-text)">{formatDuration(request.limits.maxDurationMs)}</dd>
                    <dt className="text-(--mutiny-muted)">Idle timeout</dt>
                    <dd className="text-right font-medium text-(--mutiny-text)">{formatDuration(request.idleTimeoutMs)}</dd>
                    <dt className="text-(--mutiny-muted)">Absolute cap</dt>
                    <dd className="text-right font-medium text-(--mutiny-text)">{formatDuration(request.absoluteTimeoutMs)}</dd>
                  </dl>
                </div>
              </div>

              <Separator />

              <div className="flex flex-col gap-1.5 text-xs">
                <div>
                  <span className="font-medium text-(--mutiny-muted)">Policy manifest digest: </span>
                  <code className="break-all font-(family-name:--mutiny-font-mono) text-(--mutiny-text)" data-testid="screen-consent-policy-digest">
                    {request.policyManifestDigest}
                  </code>
                </div>
                <div>
                  <span className="font-medium text-(--mutiny-muted)">Request sha384 digest: </span>
                  <code className="break-all font-(family-name:--mutiny-font-mono) text-(--mutiny-text)" data-testid="screen-consent-request-digest">
                    {request.requestDigest}
                  </code>
                </div>
              </div>

              <Alert variant={isExpired ? 'destructive' : 'default'}>
                <AlertTitle>{isExpired ? 'This consent request has expired' : 'Screen work only'}</AlertTitle>
                <AlertDescription>
                  {isExpired
                    ? 'Dismiss this dialog and start a fresh consent request if you still want to allow screen access.'
                    : 'This grant covers screen work only. It never approves BIM model edits, and you can revoke it at any time with the stop key.'}
                </AlertDescription>
              </Alert>
            </div>

            <DialogFooter>
              <Button
                ref={denyButtonRef}
                type="button"
                variant="outline"
                data-testid="screen-consent-deny"
                onClick={() => emitDecision(false)}
              >
                Deny
              </Button>
              <Button
                type="button"
                variant={request.mode === 'desktop' ? 'destructive' : 'default'}
                disabled={isExpired}
                data-testid="screen-consent-allow"
                onClick={() => emitDecision(true)}
              >
                Allow {modeBadgeLabel(request.mode).toLowerCase()}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
