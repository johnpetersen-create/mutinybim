/**
 * Ask AI in the editor's bar: the button and its panel. The question goes from
 * this browser straight to the person's own AI vendor with the key saved in
 * Settings → Your AI; the MutinyBIM server never sees it.
 *
 * The panel portals into the Mutiny root, not document.body: the root carries
 * the theme's font and text colour, so outside it the panel fell back to the
 * browser's default serif font.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, Card, CardDescription, CardTitle, Spinner, Textarea, useMutinyPortalContainer } from '@permitzip/bim-ui'
import { Sparkles } from 'lucide-react'
import { AiError, providerName, readAiSettings } from './ai'
import { askAboutModel } from './ask-model'

type AskState =
  | { kind: 'idle' }
  | { kind: 'asking'; text: string }
  | { kind: 'answer'; text: string; stopped: boolean }
  | { kind: 'error'; text: string; partial: string }

export interface AskAiModel {
  readonly modelId: string
  readonly modelName: string
}

export function AskAiPanel({ model, onClose }: { readonly model: AskAiModel; readonly onClose: () => void }) {
  const [settings] = useState(() => readAiSettings())
  const [question, setQuestion] = useState('')
  const [state, setState] = useState<AskState>({ kind: 'idle' })
  const abort = useRef<AbortController | null>(null)
  const input = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    input.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      abort.current?.abort()
    }
  }, [onClose])

  const submit = useCallback(async () => {
    if (!settings || !question.trim()) return
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    let soFar = ''
    setState({ kind: 'asking', text: '' })
    try {
      const text = await askAboutModel(settings, {
        modelId: model.modelId,
        modelName: model.modelName,
        question: question.trim(),
        signal: controller.signal,
        onText: (_delta, all) => {
          soFar = all
          if (abort.current === controller) setState({ kind: 'asking', text: all })
        },
      })
      if (abort.current === controller) setState({ kind: 'answer', text, stopped: false })
    } catch (err) {
      if (abort.current !== controller && controller.signal.aborted) return
      if (err instanceof DOMException && err.name === 'AbortError') {
        setState(soFar ? { kind: 'answer', text: soFar, stopped: true } : { kind: 'idle' })
        return
      }
      if (!(err instanceof AiError)) console.error('[mutinybim-web] Ask AI failed', err)
      setState({ kind: 'error', text: err instanceof AiError ? err.message : 'Asking failed for a reason this page can\'t name. Try again.', partial: soFar })
    }
  }, [model.modelId, model.modelName, question, settings])

  const shown = state.kind === 'asking' || state.kind === 'answer' ? state.text : state.kind === 'error' ? state.partial : ''

  return (
    <Card role="dialog" aria-label="Ask AI" data-testid="ask-ai-panel" className="fixed top-13 right-3 z-[2147483000] max-h-[calc(100dvh-70px)] w-[min(420px,calc(100vw-24px))] gap-3 overflow-auto shadow-xl">
      <div className="flex items-center">
        <CardTitle className="text-base">Ask AI</CardTitle>
        <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={onClose} aria-label="Close Ask AI">
          Close
        </Button>
      </div>
      {!settings ? (
        <CardDescription>
          No AI key in this browser yet. This app pays for no AI: add your own Claude, ChatGPT, Grok or OpenRouter key in <a className="underline" href="/settings#ai">Settings → Your AI</a> (it stays in this browser), or <a className="underline" href="/connect">connect your assistant app</a>.
        </CardDescription>
      ) : (
        <>
          <CardDescription>This browser sends your key, question and a summary of Main directly to {providerName(settings)}, even when a copy is open.</CardDescription>
          <Textarea
            ref={input}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit()
            }}
            rows={4}
            placeholder="What should I check before sizing these ducts?"
            aria-label="Your question"
          />
          <div className="flex items-center gap-2">
            <Button type="button" disabled={state.kind === 'asking' || !question.trim()} onClick={() => void submit()}>
              {state.kind === 'asking' ? <Spinner /> : null}
              {state.kind === 'asking' ? 'Answering…' : 'Ask'}
            </Button>
            {state.kind === 'asking' ? (
              <Button type="button" variant="outline" onClick={() => abort.current?.abort()}>
                Stop
              </Button>
            ) : null}
            {!question.trim() && state.kind !== 'asking' ? <span className="text-sm text-(--mutiny-muted)">Type a question first.</span> : null}
          </div>
          <div role="status" aria-live="polite" aria-busy={state.kind === 'asking'} className="text-sm">
            {state.kind === 'asking' && !state.text ? <p className="text-(--mutiny-muted)">Waiting for {providerName(settings)}…</p> : null}
            {shown ? <div data-testid="ask-ai-answer" className="rounded-(--mutiny-radius) bg-(--mutiny-subtle) p-2.5 whitespace-pre-wrap">{shown}</div> : null}
            {state.kind === 'answer' && state.stopped ? <p className="mt-1 text-(--mutiny-muted)">Stopped. The answer above is cut short.</p> : null}
            {state.kind === 'error' ? <p className="mt-1 text-(--mutiny-danger)">{state.text}</p> : null}
          </div>
        </>
      )}
    </Card>
  )
}

/** The bar's Ask AI button. Its panel mounts inside the Mutiny root so it wears the theme's font and colours. */
export function AskAiButton({ model, open, onOpenChange }: { readonly model: AskAiModel; readonly open: boolean; readonly onOpenChange: (open: boolean) => void }) {
  const root = useMutinyPortalContainer()
  const close = useCallback(() => onOpenChange(false), [onOpenChange])
  return (
    <>
      <Button type="button" variant={open ? 'outline' : 'default'} size="sm" onClick={() => onOpenChange(!open)} aria-expanded={open}>
        <Sparkles aria-hidden /> Ask AI
      </Button>
      {open && root ? createPortal(<AskAiPanel model={model} onClose={close} />, root) : null}
    </>
  )
}
