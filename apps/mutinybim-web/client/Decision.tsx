import { Button } from '@permitzip/bim-ui'

type ReviewDetail = import('../src/hosted-approvals').HostedApprovalDetail
export type BranchReview = { readonly version: string } & Required<Pick<ReviewDetail, 'id' | 'model' | 'actions' | 'review'>>

export function ReviewProgress({ connecting, state }: {
  readonly connecting: boolean
  readonly state: ReturnType<typeof import('./useCurrentReview').useCurrentReview>
}) {
  if (state === 'current') return null
  const lost = state === 'lost'
  const message = lost ? 'This review needs to be checked again.'
    : state === 'retrying' ? 'Decisions paused. Checking the drawing revision and your access again…'
      : connecting ? 'Connecting to the working copy…' : 'Checking your access and both revisions…'
  return <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border bg-muted px-4 py-2 text-sm text-foreground">
    <p role={lost ? 'alert' : 'status'}>{message}</p>
    <a className="underline underline-offset-4" href="/approvals">{lost ? 'Reopen from Approvals' : 'Back to Approvals'}</a>
  </div>
}

export function Decision({ detail }: { detail: BranchReview }) {
  return <div data-testid="review-decision" className="grid gap-3 border-t border-border py-4 text-sm leading-5">
    <div className="grid gap-1">
      {detail.review.request && <div className="mb-2 text-[13px]">
        <p className="text-xs text-muted-foreground">Original request · {detail.review.request.revision}</p>
        <p className="[overflow-wrap:anywhere]">{detail.review.request.note}</p>
      </div>}
      <h3 className="font-semibold">{detail.review.status}</h3>
      {detail.review.groups.map(group => <p key={group.label} className="text-xs text-muted-foreground">
        {[group.label, group.state].filter(Boolean).join(' · ')}
      </p>)}
      <p className="text-[13px]">{detail.review.effect}</p>
    </div>
    {detail.actions.map(action => <form key={action.key} method="post" action={'/approvals/' + detail.id} className="grid gap-2">
      <input type="hidden" name="action" value={action.key} />
      <input type="hidden" name="operationId" value={action.operationId} />
      <input type="hidden" name="confirmation" value={action.confirmation} />
      {action.choices && <fieldset className="grid gap-1">
        <legend className="sr-only">{action.label}</legend>
        {action.choices.map(choice => <label key={choice.key} className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-[13px] hover:bg-muted has-checked:border-foreground has-checked:bg-muted">
          <input type="radio" name="selection" value={choice.key} required />{choice.label}
        </label>)}
      </fieldset>}
      <Button type="submit" size="sm">{action.label}</Button>
    </form>)}
    <a className="justify-self-start text-xs text-muted-foreground underline underline-offset-4" href="/approvals">All approvals</a>
  </div>
}
