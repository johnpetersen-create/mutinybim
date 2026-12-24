import { Alert, AlertDescription, AlertTitle, Button } from '@permitzip/bim-ui'
import { coordinationCoverage, coordinationEvidence } from './review-evidence'
import { ruleTitle, type CoordinationState } from './use-coordination'

type Ready = Extract<CoordinationState, { readonly status: 'ready' }>

function linkedWords(links: ReturnType<typeof coordinationCoverage>['links']): string {
  switch (links.status) {
    case 'not_checked': return 'Linked models were excluded by the current settings.'
    case 'not_read': return `Linked model input was incomplete. Read ${links.readCount}. ${links.reason}`
    case 'not_found': return 'No linked models were found for this check.'
    case 'read': return `Read ${links.readCount} linked model${links.readCount === 1 ? '' : 's'}.`
  }
}

export function CoordinationCoverage({ state, current }: {
  readonly state: Ready
  readonly current: { readonly modelId: string; readonly revision: number } | null
}) {
  const coverage = coordinationCoverage(state)
  const stale = current === null || current.modelId !== state.modelId || current.revision !== state.revision
  function download() {
    const receipt = current && coordinationEvidence(state, current)
    if (!receipt) return
    const blob = new Blob([JSON.stringify(receipt, null, 2) + '\n'], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `coordination-rev-${receipt.revision}.json`
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <Alert data-testid="coordination-coverage" className="min-w-0 max-w-full overflow-hidden">
      <AlertTitle className="min-w-0">Check coverage at revision {state.revision}</AlertTitle>
      <AlertDescription className="flex min-w-0 flex-col items-start gap-2">
        <p>{coverage.rulesAvailable} configured {coverage.rulesAvailable === 1 ? 'rule' : 'rules'} available to run. This does not mean every element could be checked.</p>
        <p>{linkedWords(coverage.links)}</p>
        {coverage.rulesNotAssessable.length > 0 && (
          <details className="min-w-0 max-w-full">
            <summary>{coverage.rulesNotAssessable.length} {coverage.rulesNotAssessable.length === 1 ? 'rule' : 'rules'} could not run</summary>
            <ul className="list-disc pl-5">
              {coverage.rulesNotAssessable.map(({ rule, reason }) => <li key={rule}>{ruleTitle(rule)}{reason ? ` — ${reason}` : ''}</li>)}
            </ul>
          </details>
        )}
        {coverage.rulesPartlyChecked.length > 0 && (
          <ul className="list-disc pl-5" data-testid="coordination-partly-checked">
            {coverage.rulesPartlyChecked.map(({ rule, message }) => <li key={rule} className="first-letter:uppercase">{message}</li>)}
          </ul>
        )}
        {stale && <p role="status">Wait for checks on the latest revision before downloading.</p>}
        <Button type="button" size="sm" variant="outline" className="max-w-full whitespace-normal text-left" disabled={stale} onClick={download}>Download check evidence</Button>
      </AlertDescription>
    </Alert>
  )
}
