import { fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_LINT_CONFIG } from '@permitzip/bim-lint'
import { CoordinationCoverage } from '../src/editor/coordination/CoordinationCoverage'
import { coordinationCoverage, coordinationEvidence } from '../src/editor/coordination/review-evidence'
import type { CoordinationState } from '../src/editor/coordination/use-coordination'

const ready: Extract<CoordinationState, { readonly status: 'ready' }> = {
  status: 'ready',
  modelId: 'sample',
  revision: 12,
  open: [{ id: 'check-1', rule: 'test.rule', severity: 'warning', elementIds: ['sample-wall'], at: { level: 'Level 1', x_ft: 0, y_ft: 0, z_ft: 0 }, message: 'A warning to review' }],
  accepted: [],
  unmatched: [],
  settings: DEFAULT_LINT_CONFIG,
  linkedCount: 0,
  linkedNote: null,
  notAvailable: [{ rule: 'test.rule-without-data', reason: 'No surface for this check.' }],
  availableRuleCount: 2,
  partlyChecked: [{ rule: 'test.rule-partly', count: 3, message: 'not checked: 3 lights.' }],
}

test('distinguishes excluded, absent, unread and available linked data', () => {
  expect(coordinationCoverage({ ...ready, settings: { ...ready.settings, include_linked: false } }).links.status).toBe('not_checked')
  expect(coordinationCoverage(ready).links.status).toBe('not_found')
  expect(coordinationCoverage({ ...ready, linkedCount: 1, linkedNote: 'One source failed.' }).links).toEqual({ status: 'not_read', readCount: 1, reason: 'One source failed.' })
  expect(coordinationCoverage({ ...ready, linkedCount: 1 }).links.status).toBe('read')
})

test('receipt contains the revision, unavailable rules and per-finding evidence, never a pass assertion', () => {
  expect(coordinationEvidence(ready, ready)).toMatchObject({
    schema: 'mutinybim.coordination-evidence/1',
    revision: 12,
    coverage: { rulesAvailable: 2, rulesNotAssessable: [{ status: 'unsupported', rule: 'test.rule-without-data' }] },
    findings: { open: [{ id: 'check-1', elementIds: ['sample-wall'] }] },
  })
  expect(coordinationEvidence(ready, ready)).not.toHaveProperty('passed')
  expect(coordinationEvidence(ready, { modelId: 'sample', revision: 13 })).toBeNull()
  expect(coordinationEvidence(ready, { modelId: 'other', revision: 12 })).toBeNull()
})

test('says what a rule could not judge, on screen and in the receipt', () => {
  render(<CoordinationCoverage state={ready} current={ready} />)
  expect(screen.getByTestId('coordination-partly-checked')).toHaveTextContent('not checked: 3 lights.')
  expect(coordinationEvidence(ready, ready)?.coverage.rulesPartlyChecked).toEqual([{ rule: 'test.rule-partly', count: 3, message: 'not checked: 3 lights.' }])
})

test('unavailable rules are visible even when there are findings and stale exports are disabled', () => {
  const { rerender } = render(<CoordinationCoverage state={ready} current={{ modelId: 'sample', revision: 13 }} />)
  expect(screen.getByText('1 rule could not run')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Download check evidence' })).toBeDisabled()
  fireEvent.click(screen.getByText('1 rule could not run'))
  expect(screen.getByText(/No surface for this check/)).toBeInTheDocument()
  rerender(<CoordinationCoverage state={ready} current={ready} />)
  expect(screen.getByRole('button', { name: 'Download check evidence' })).toBeEnabled()
})
