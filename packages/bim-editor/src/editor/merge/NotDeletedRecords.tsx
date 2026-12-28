import { carryingCutShortWords, notDeletedWords, type RecordNotDeleted } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'

/** Every record a merge leaves in place because nothing shows the other side got it from this branch. The words beside it say why. */
export function NotDeletedRecords({ records, testId }: { readonly records: readonly RecordNotDeleted[]; readonly testId: string }) {
  return (
    <ul className="max-h-32 list-disc overflow-y-auto pl-4 text-xs" data-testid={testId} aria-label="Deleted on this branch, not removed by the merge" tabIndex={0}>
      {records.map((r) => (
        <li key={r.elementId}>
          {r.name} <span className="font-mono">{r.elementId}</span>
        </li>
      ))}
    </ul>
  )
}

interface NoteProps {
  readonly records: readonly RecordNotDeleted[] | undefined
  /** All of them, when `records` was cut. */
  readonly total?: number | undefined
  readonly cutShort?: boolean | undefined
  readonly branchName: string
  readonly targetName: string
}

/** On a pull request: what merging leaves on the target although this branch deleted it. Nothing to show: nothing. */
export function NotDeletedNote({ records = [], total = records.length, cutShort = false, branchName, targetName }: NoteProps) {
  if (records.length === 0 && !cutShort) return null
  return (
    <Alert data-testid="pr-not-deleted">
      <AlertTitle>{records.length > 0 ? `Not removed from ${targetName}` : `Not fully checked against ${targetName}`}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2 text-xs">
        {records.length > 0 && <span>{notDeletedWords(records, `“${branchName}”`, targetName, 'merge', total)}</span>}
        {records.length > 0 && <NotDeletedRecords records={records} testId="pr-not-deleted-list" />}
        {total > records.length && <span>Showing the first {records.length} of {total}.</span>}
        {cutShort && <span>{carryingCutShortWords(targetName)}</span>}
      </AlertDescription>
    </Alert>
  )
}
