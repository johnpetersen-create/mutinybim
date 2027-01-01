'use client'

import { useId, useState } from 'react'
import {
  BRANCH_APPROVALS,
  branchApprovalsOf,
  branchReviewRulesOf,
  coordinationPolicyEquals,
  coordinationPolicyOf,
  isBranchApprovals,
  normalizeBranchReviewPatterns,
  sameBranchReviewRules,
  type BranchApprovals,
  type BranchReviewRules,
  type CoordinationPermissionMode,
  type CoordinationPolicy,
  type ModelState,
} from '@permitzip/bim-kernel'
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldHint,
  Input,
  Label,
  NativeSelect,
  Separator,
} from '@permitzip/bim-ui'
import { usePortalContainer } from '../../ui/overlay-boundary'

export interface BranchApprovalControl {
  /** The confirmed Main model only. A preview or a branch snapshot can carry a different rule. */
  readonly main: ModelState
  readonly pending: boolean
  readonly submit: (rule: BranchApprovals) => string | null
  /** Independent manager-controlled rule for automatic review submissions and updates (#4417). */
  readonly submitReviewRules?: (rules: BranchReviewRules) => string | null
  readonly submitCoordinationPolicy?: (policy: CoordinationPolicy) => string | null
}

const approvalLabels: Record<BranchApprovals, { option: string; saved: string; action: string }> = {
  each_step: { option: 'Ask at each step (default)', saved: 'approval at each step', action: 'Require approval at each step' },
  none: { option: 'Unattended branch work only', saved: 'unattended branch work only', action: 'Allow branch work only' },
  none_including_merges: { option: 'Unattended + Main merges', saved: 'unattended branch work and merges into Main', action: 'Allow unattended merges into Main' },
}

function parsePatternsInput(raw: string): string[] {
  return raw
    .split(/[,\n]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

export function BranchApprovalDialog({ main, pending, submit, submitReviewRules, submitCoordinationPolicy, onClose }: BranchApprovalControl & { onClose: () => void }) {
  const portal = usePortalContainer()
  const id = useId()
  const reviewId = useId()
  const coordAssignId = useId()
  const coordDepId = useId()
  const coordPropId = useId()
  const coordInferId = useId()
  const current = branchApprovalsOf(main.settings)
  const currentReviews = branchReviewRulesOf(main.settings)
  const currentPolicy = coordinationPolicyOf(main.settings)
  const savedReviewText = currentReviews.autoSubmitBranches.join(', ')

  const [draft, setDraft] = useState<{ revision: number; rule: BranchApprovals } | null>(null)
  const [reviewDraft, setReviewDraft] = useState<{ revision: number; text: string } | null>(null)
  const [policyDraft, setPolicyDraft] = useState<{ revision: number; policy: CoordinationPolicy } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reviewError, setReviewError] = useState<string | null>(null)

  const stale = (draft && draft.revision !== main.revision) || (policyDraft && policyDraft.revision !== main.revision)
  const reviewStale = reviewDraft && reviewDraft.revision !== main.revision
  const choice = draft && !stale ? draft.rule : current
  const reviewText = reviewDraft && !reviewStale ? reviewDraft.text : savedReviewText
  const policyChoice = policyDraft && !stale ? policyDraft.policy : currentPolicy
  const allowMerges = choice === 'none_including_merges'
  const ruleChanged = current !== choice
  const policyChanged = Boolean(submitCoordinationPolicy) && !coordinationPolicyEquals(currentPolicy, policyChoice)
  const updatePolicy = (patch: Partial<CoordinationPolicy>) => {
    setError(null)
    setPolicyDraft({ revision: main.revision, policy: { ...policyChoice, ...patch } })
  }
  const readMode = (value: string): CoordinationPermissionMode => (value === 'require_approval' ? 'require_approval' : 'auto')

  const parsedReview = normalizeBranchReviewPatterns(parsePatternsInput(reviewText))
  const reviewChanged = parsedReview.ok
    ? !sameBranchReviewRules(currentReviews, { autoSubmitBranches: parsedReview.patterns })
    : reviewText.trim() !== savedReviewText.trim()

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent container={portal} data-mutiny-approval="branch-approvals" className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Branch approvals</DialogTitle>
          <DialogDescription>Applies to current and future development branches. Direct edits to Main, policy changes, closing a branch, exports and sign-offs still require approval.</DialogDescription>
        </DialogHeader>
        <p className="text-sm font-medium">Saved rule on Main · Rev {main.revision} · {approvalLabels[current].saved}</p>
        <Field>
          <Label htmlFor={id}>Agent work on development branches</Label>
          <NativeSelect id={id} value={choice} disabled={pending} onChange={(event) => {
            setError(null)
            const value = event.currentTarget.value
            setDraft({ rule: isBranchApprovals(value) ? value : 'each_step', revision: main.revision })
          }}>
            {BRANCH_APPROVALS.map(rule => <option key={rule} value={rule}>{approvalLabels[rule].option}</option>)}
          </NativeSelect>
        </Field>
        {choice !== 'each_step' && <Alert variant="destructive"><AlertDescription>
          <p>Authorized agents can edit and delete elements, merge between development branches and rebase without asking. Private, shop and submittal copies still require approval.</p>
          {allowMerges
            ? <p>Agents can also submit, update and merge proposals from open development branches into Main without another confirmation. Permissions, required human reviews and merge checks still apply.</p>
            : <p>Merging into Main still requires confirmation.</p>}
        </AlertDescription></Alert>}
        {submitCoordinationPolicy && (
          <>
            <Separator />
            <div className="flex flex-col gap-2" data-testid="coordination-policy-controls">
              <p className="text-sm font-medium">Cross-branch agent coordination</p>
              <p className="text-xs text-muted-foreground">Routine coordination creates no model revisions. Confirming a proposed question resolution into a project decision always asks a person.</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Field>
                  <Label htmlFor={coordAssignId}>Work assignments</Label>
                  <NativeSelect id={coordAssignId} value={policyChoice.assignments} disabled={pending} onChange={(e) => updatePolicy({ assignments: readMode(e.currentTarget.value) })}>
                    <option value="auto">Automatic (default)</option>
                    <option value="require_approval">Require approval</option>
                  </NativeSelect>
                </Field>
                <Field>
                  <Label htmlFor={coordDepId}>Dependencies</Label>
                  <NativeSelect id={coordDepId} value={policyChoice.dependencies} disabled={pending} onChange={(e) => updatePolicy({ dependencies: readMode(e.currentTarget.value) })}>
                    <option value="auto">Automatic (default)</option>
                    <option value="require_approval">Require approval</option>
                  </NativeSelect>
                </Field>
                <Field>
                  <Label htmlFor={coordPropId}>Question proposals</Label>
                  <NativeSelect id={coordPropId} value={policyChoice.questionProposals} disabled={pending} onChange={(e) => updatePolicy({ questionProposals: readMode(e.currentTarget.value) })}>
                    <option value="auto">Automatic (default)</option>
                    <option value="require_approval">Require approval</option>
                  </NativeSelect>
                </Field>
                <Field>
                  <Label htmlFor={coordInferId}>Inferred impact notices</Label>
                  <NativeSelect id={coordInferId} value={policyChoice.allowInferredNotices ? 'on' : 'off'} disabled={pending} onChange={(e) => updatePolicy({ allowInferredNotices: e.currentTarget.value === 'on' })}>
                    <option value="on">Enabled (default)</option>
                    <option value="off">Declared only</option>
                  </NativeSelect>
                </Field>
              </div>
            </div>
          </>
        )}
        {pending ? <p role="status">Waiting for Main to confirm your edits…</p> : stale ? <p role="alert">Main changed. Review the saved rule and choose again.</p> : error && <p role="alert">{error}</p>}
        {submitReviewRules && (
          <>
            <Separator />
            <div className="flex flex-col gap-3" data-testid="branch-review-rules-section">
              <p className="text-sm font-medium">
                Saved review rule on Main · Rev {main.revision} ·{' '}
                {currentReviews.autoSubmitBranches.length > 0
                  ? `auto-submit: ${currentReviews.autoSubmitBranches.join(', ')}`
                  : 'no automatic review patterns'}
              </p>
              <Field>
                <Label htmlFor={reviewId}>Automatic review submissions and updates</Label>
                <Input
                  id={reviewId}
                  value={reviewText}
                  disabled={pending}
                  placeholder="agent/*, option-*, Design Option A"
                  onChange={(event) => {
                    setReviewError(null)
                    setReviewDraft({ text: event.currentTarget.value, revision: main.revision })
                  }}
                />
                <FieldHint>
                  Separate branch names or patterns (* and ?) with commas. Matching open development branches can submit and update reviews without confirmation.
                  Unattended merges into Main also allow those submissions and updates, even with this list empty.
                </FieldHint>
              </Field>
              {reviewStale ? (
                <p role="alert">Main changed. Review the saved review rule and try again.</p>
              ) : !parsedReview.ok ? (
                <p role="alert">{parsedReview.message}</p>
              ) : reviewError ? (
                <p role="alert">{reviewError}</p>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button
                  variant="default"
                  disabled={pending || !parsedReview.ok || !reviewChanged}
                  onClick={() => {
                    if (pending || !parsedReview.ok || !reviewChanged) return
                    const refusal = submitReviewRules({ autoSubmitBranches: parsedReview.patterns })
                    setReviewError(refusal)
                    setReviewDraft(null)
                  }}
                >
                  {parsedReview.ok && parsedReview.patterns.length === 0
                    ? 'Clear automatic review patterns'
                    : 'Save automatic review rule'}
                </Button>
              </div>
            </div>
          </>
        )}


        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button disabled={pending || (!ruleChanged && !policyChanged)} onClick={() => {
            if (pending || (!ruleChanged && !policyChanged)) return
            let refusal: string | null = null
            if (ruleChanged) refusal = submit(choice)
            if (!refusal && policyChanged && submitCoordinationPolicy) refusal = submitCoordinationPolicy(policyChoice)
            setError(refusal)
            setDraft(null)
            setPolicyDraft(null)
          }}>{ruleChanged ? approvalLabels[choice].action : 'Save coordination permissions'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
