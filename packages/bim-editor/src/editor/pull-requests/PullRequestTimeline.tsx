import { useEffect, useRef, useState } from 'react'
import { CheckCheck, CircleDot, CornerDownRight, MessageSquare, X } from 'lucide-react'
import type { PullAnchor, PullThread } from '@permitzip/bim-sync'
import { Field, Label, Textarea } from '@permitzip/bim-ui'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Card } from '../../ui/card'
import { Author, DateLabel, type Pull, type Save } from './presentation'

function eventLabel(kind: string) {
  switch (kind) {
    case 'ready': return 'marked ready for review'
    case 'request_review': return 'requested review'
    case 'finding': return 'reported a finding'
    case 'draft': return 'marked as draft'
    case 'close': return 'closed this pull request'
    case 'reopen': return 'reopened this pull request'
    case 'refreshed': return 'updated revisions and checks'
    case 'resolved': return 'resolved a thread'
    case 'reopened_thread': return 'reopened a thread'
    case 'changes_requested': return 'requested changes'
    default: return kind.replaceAll('_', ' ')
  }
}

function CommentBox({ pull, save, busy, thread, anchor, cancel }: {
  pull: Pull
  save: Save
  busy: boolean
  thread?: PullThread
  anchor?: PullAnchor
  cancel?: () => void
}) {
  const [body, setBody] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (thread || anchor) ref.current?.focus()
  }, [thread, anchor])
  const id = thread ? 'reply-' + thread.id : 'pr-comment-body'
  return <form className="flex flex-col gap-2" onSubmit={async e => {
    e.preventDefault()
    if (busy || !body.trim()) return
    const saved = await save({ action: 'pullComment', id: pull.id, version: pull.version, body: body.trim(),
      ...(thread ? { threadId: thread.id } : { anchor }) })
    if (saved) {
      setBody('')
      cancel?.()
    }
  }}>
    {anchor && <div className="flex items-center gap-2 text-xs">
      <Badge variant="secondary">{anchor.kind} · Rev {anchor.revision}</Badge>{anchor.label}
      <Button type="button" variant="ghost" size="icon-xs" aria-label="Remove comment anchor" onClick={cancel}><X /></Button>
    </div>}
    <Field>
      <Label htmlFor={id}>{thread ? 'Reply to thread' : 'Add a comment'}</Label>
      <Textarea ref={ref} id={id} data-testid={thread ? 'pr-reply-body' : 'pr-comment-body'} maxLength={4000} value={body}
        placeholder={thread ? 'Write a reply' : 'Ask a question or share feedback'} onChange={e => setBody(e.target.value)} />
    </Field>
    <div className="flex justify-end gap-2">
      {thread && <Button type="button" variant="ghost" size="sm" onClick={cancel}>Cancel</Button>}
      <Button type="submit" size="sm" disabled={busy || !body.trim()} data-testid={thread ? 'pr-reply-submit' : 'pr-comment-submit'}>
        {thread ? 'Send reply' : 'Comment'}
      </Button>
    </div>
  </form>
}

function Thread({ pull, thread, save, busy, canResolve }: {
  pull: Pull; thread: PullThread; save: Save; busy: boolean; canResolve: boolean
}) {
  const [reply, setReply] = useState(false)
  const anchor = thread.anchor
  const purpose = thread.comments[0]?.purpose
  const recipients = thread.comments[0]?.recipients
  return <Card className="gap-0 py-0" data-testid="pr-thread">
    <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-2 text-xs">
      {thread.resolved ? <CheckCheck className="size-4" aria-hidden /> : <MessageSquare className="size-4" aria-hidden />}
      <span className="font-medium">{thread.resolved ? 'Resolved' : 'Unresolved'}</span>
      {purpose && <Badge variant="outline">{purpose === 'request_review' ? 'Review requested' : 'Finding'}</Badge>}
      {purpose === 'request_review' && !!recipients?.length &&
        <span>For <bdi>{recipients.map(r => r.name).join(', ')}</bdi></span>}
      {anchor && <span className="text-muted-foreground">{anchor.label || anchor.kind} · Rev {anchor.revision}
        {anchor.revision !== pull.branchHead && ' · Earlier revision'}</span>}
      {canResolve && <Button className="ml-auto" size="xs" variant="outline" data-testid="pr-resolve" disabled={busy}
        onClick={() => void save({ action: 'pullResolve', id: pull.id, version: pull.version, threadId: thread.id, resolved: !thread.resolved })}>
        {thread.resolved ? 'Reopen thread' : 'Resolve thread'}</Button>}
    </div>
    {thread.comments.map((c, index) => <div key={c.id} className="flex gap-2 border-b px-3 py-3 last:border-b-0">
      {!!index && <CornerDownRight aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 text-xs"><Author {...c} /><DateLabel at={c.createdAt} /></div>
        <p className="mt-1 whitespace-pre-wrap">{c.body}</p>
      </div>
    </div>)}
    {pull.canComment && !thread.resolved && <div className="p-2">
      {reply ? <CommentBox pull={pull} save={save} thread={thread} busy={busy} cancel={() => setReply(false)} /> :
        <Button size="sm" variant="ghost" data-testid="pr-reply" onClick={() => setReply(true)}>Reply</Button>}
    </div>}
  </Card>
}

export function PullRequestTimeline({ pull, save, busy, canResolve, activity, anchor, clearAnchor }: {
  pull: Pull
  save: Save
  busy: boolean
  canResolve: boolean
  activity?: boolean
  anchor?: PullAnchor
  clearAnchor: () => void
}) {
  const events = pull.events
    .filter((event, index) => activity || (
      !['commented', 'replied', 'request_review', 'finding'].includes(event.kind) &&
      !(index === 0 && ['opened', 'draft'].includes(event.kind))
    ))
    .map(event => ({ kind: 'event' as const, event, at: event.createdAt }))
  const threads = activity ? [] : pull.threads.map(thread => ({ kind: 'thread' as const, thread, at: thread.comments[0]?.createdAt ?? pull.createdAt }))
  const timeline = [...events, ...threads].sort((a, b) => a.at.localeCompare(b.at))
  return <div className="flex min-w-0 flex-col gap-4">
    {!activity && <Card className="gap-2 px-4">
      <h2 className="text-xs font-semibold text-muted-foreground">Description</h2>
      <p className="whitespace-pre-wrap">{pull.body || 'No description provided.'}</p>
    </Card>}
    <ol className="ml-2 space-y-3 border-l pl-4">
      {timeline.map(row => row.kind === 'thread' ? (
        <li key={'thread-' + row.thread.id}><Thread pull={pull} thread={row.thread} save={save} busy={busy} canResolve={canResolve} /></li>
      ) : (
        <li key={'event-' + row.event.id} className="relative py-1 text-sm">
          <CircleDot aria-hidden className="absolute top-1.5 -left-6 size-4 bg-background text-muted-foreground" />
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Author {...row.event} /><span>{eventLabel(row.event.kind)}</span><DateLabel at={row.at} />
          </div>
          {row.event.body && !['resolved', 'reopened_thread'].includes(row.event.kind)
            && (activity || !['draft', 'ready', 'close', 'reopen'].includes(row.event.kind))
            && <p className="mt-1 whitespace-pre-wrap">{row.event.body}</p>}
          <p className="mt-1 text-xs text-muted-foreground">{pull.branchName} · Rev {row.event.branchHead} → {pull.targetName} · Rev {row.event.mainHead}</p>
        </li>
      ))}
      {!timeline.length && activity && <li className="text-sm text-muted-foreground">No activity recorded.</li>}
    </ol>
    {!activity && pull.canComment && <CommentBox pull={pull} save={save} busy={busy} anchor={anchor} cancel={clearAnchor} />}
  </div>
}
