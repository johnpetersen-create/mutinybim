'use client'

import { useId, useState } from 'react'
import { branchApprovalsOf, coordinationPolicyEquals, coordinationPolicyOf, type BranchApprovals, type CoordinationPermissionMode, type CoordinationPolicy, type ModelState } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Label, NativeSelect, Separator } from '@permitzip/bim-ui'
import { usePortalContainer } from '../../ui/overlay-boundary'

export interface BranchApprovalControl {
  /** The confirmed Main model only. A preview or a branch snapshot can carry a different rule. */
  readonly main: ModelState
  readonly pending: boolean
  readonly submit: (rule: BranchApprovals) => string | null
  readonly submitCoordinationPolicy?: (policy: CoordinationPolicy) => string | null
}

export function BranchApprovalDialog({ main, pending, submit, submitCoordinationPolicy, onClose }: BranchApprovalControl & { onClose: () => void }) {
  const portal = usePortalContainer()
  const id = useId()
  const coordAssignId = useId()
  const coordDepId = useId()
  const coordPropId = useId()
  const coordInferId = useId()
  const current = branchApprovalsOf(main.settings)
  const currentPolicy = coordinationPolicyOf(main.settings)
  const [draft, setDraft] = useState<{ revision: number; rule: BranchApprovals } | null>(null)
  const [policyDraft, setPolicyDraft] = useState<{ revision: number; policy: CoordinationPolicy } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const stale = (draft && draft.revision !== main.revision) || (policyDraft && policyDraft.revision !== main.revision)
  const choice = draft && !stale ? draft.rule : current
  const policyChoice = policyDraft && !stale ? policyDraft.policy : currentPolicy
  const unattended = choice === 'none'
  const ruleChanged = current !== choice
  const policyChanged = Boolean(submitCoordinationPolicy) && !coordinationPolicyEquals(currentPolicy, policyChoice)
  const updatePolicy = (patch: Partial<CoordinationPolicy>) => {
    setError(null)
    setPolicyDraft({ revision: main.revision, policy: { ...policyChoice, ...patch } })
  }
  const readMode = (value: string): CoordinationPermissionMode => (value === 'require_approval' ? 'require_approval' : 'auto')
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent container={portal}>
        <DialogHeader>
          <DialogTitle>Branch approvals</DialogTitle>
          <DialogDescription>Applies to all eligible development branches in this model. Main, proposals to Main, closing a branch, exports and sign-offs still require approval.</DialogDescription>
        </DialogHeader>
        <p className="text-sm font-medium">Saved rule on Main · Rev {main.revision} · {current === 'none' ? 'unattended work allowed' : 'approval at each step'}</p>
        <Field>
          <Label htmlFor={id}>Agent work on development branches</Label>
          <NativeSelect id={id} value={choice} disabled={pending} onChange={(event) => {
            setError(null)
            setDraft({ rule: event.currentTarget.value === 'none' ? 'none' : 'each_step', revision: main.revision })
          }}>
            <option value="each_step">Ask at each step (default)</option>
            <option value="none">Allow unattended work</option>
          </NativeSelect>
        </Field>
        {unattended && <Alert variant="destructive"><AlertDescription>
          Authorized editors’ agents can edit and delete model elements, merge between branches and rebase without asking each time. This includes future eligible branches. Private, shop and submittal copies still require approval.
        </AlertDescription></Alert>}
        {submitCoordinationPolicy && (
          <>
            <Separator />
            <div className="flex flex-col gap-2" data-testid="coordination-policy-controls">
              <p className="text-sm font-medium">Cross-branch agent coordination</p>
              <p className="text-xs text-muted-foreground">Routine coordination creates no model revisions. Confirming a proposed question resolution into a project decision always asks a person.</p>
              <div className="grid grid-cols-2 gap-2">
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
          }}>{ruleChanged ? (unattended ? 'Allow unattended work' : 'Require approval at each step') : 'Save coordination permissions'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
