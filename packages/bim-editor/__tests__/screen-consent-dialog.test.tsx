// SPDX-License-Identifier: Apache-2.0
// @mutinybim-bare-kernel
import { fireEvent, render, screen } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import {
  ScreenConsentDialog,
  type ScreenConsentDialogDecision,
  type ScreenConsentPromptRequest,
} from '../src/editor/qc/ScreenConsentDialog'

const BASE_TIME = Date.UTC(2026, 11, 30, 12, 0, 0)

function makePromptRequest(overrides?: Partial<ScreenConsentPromptRequest>): ScreenConsentPromptRequest {
  return {
    schemaVersion: 1,
    mode: 'read_only',
    policyManifestDigest: `sha384:${'a'.repeat(96)}`,
    allowedTargets: ['127.0.0.1:3357'],
    limits: {
      maxSteps: 10,
      maxDurationMs: 120_000,
      maxActions: 20,
    },
    summary: 'Read-only visual check of Showcase in Light and Dark themes',
    issuedAt: BASE_TIME,
    requestExpiresAt: BASE_TIME + 120_000,
    idleTimeoutMs: 30_000,
    absoluteTimeoutMs: 600_000,
    requestDigest: `sha384:${'b'.repeat(96)}`,
    ...overrides,
  }
}

describe('ScreenConsentDialog', () => {
  it('renders request details, focuses Deny by default, and quotes exact requestDigest on Deny', () => {
    const decisions: ScreenConsentDialogDecision[] = []
    const request = makePromptRequest()

    render(
      <MutinyThemeProvider colorScheme="light">
        <ScreenConsentDialog
          request={request}
          now={() => BASE_TIME + 1_000}
          onDecision={(decision) => decisions.push(decision)}
        />
      </MutinyThemeProvider>,
    )

    expect(screen.getByTestId('screen-consent-summary')).toHaveTextContent(request.summary)
    expect(screen.getByTestId('screen-consent-targets')).toHaveTextContent('127.0.0.1:3357')
    expect(screen.getByTestId('screen-consent-policy-digest')).toHaveTextContent(request.policyManifestDigest)
    expect(screen.getByTestId('screen-consent-request-digest')).toHaveTextContent(request.requestDigest)

    const denyButton = screen.getByTestId('screen-consent-deny')
    expect(document.activeElement).toBe(denyButton)

    fireEvent.click(denyButton)
    expect(decisions).toEqual([
      {
        channel: 'editor_dialog',
        approved: false,
        requestDigest: request.requestDigest,
        answeredAt: BASE_TIME + 1_000,
      },
    ])
  })

  it('emits an editor_dialog approval quoting the exact requestDigest in dark theme', () => {
    const decisions: ScreenConsentDialogDecision[] = []
    const request = makePromptRequest({
      mode: 'desktop',
      allowedTargets: ['com.permitzip.mutinybim'],
      summary: 'Desktop visual check for MutinyBIM window',
    })

    render(
      <MutinyThemeProvider colorScheme="dark">
        <ScreenConsentDialog
          request={request}
          now={() => BASE_TIME + 2_500}
          onDecision={(decision) => decisions.push(decision)}
        />
      </MutinyThemeProvider>,
    )

    expect(screen.getByTestId('screen-consent-mode-badge')).toHaveTextContent('Desktop')
    expect(screen.getByText(/Allowed apps/i)).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('screen-consent-allow'))
    expect(decisions).toEqual([
      {
        channel: 'editor_dialog',
        approved: true,
        requestDigest: request.requestDigest,
        answeredAt: BASE_TIME + 2_500,
      },
    ])
  })

  it('disables Allow when the consent request has already expired', () => {
    const decisions: ScreenConsentDialogDecision[] = []
    const request = makePromptRequest({ requestExpiresAt: BASE_TIME + 60_000 })

    render(
      <MutinyThemeProvider colorScheme="light">
        <ScreenConsentDialog
          request={request}
          now={() => BASE_TIME + 60_000}
          onDecision={(decision) => decisions.push(decision)}
        />
      </MutinyThemeProvider>,
    )

    const allowButton = screen.getByTestId('screen-consent-allow')
    expect(allowButton).toBeDisabled()
    expect(screen.getByText(/This consent request has expired/i)).toBeInTheDocument()

    fireEvent.click(allowButton)
    expect(decisions).toEqual([])

    fireEvent.click(screen.getByTestId('screen-consent-deny'))
    expect(decisions).toHaveLength(1)
    expect(decisions[0]?.approved).toBe(false)
  })
})
