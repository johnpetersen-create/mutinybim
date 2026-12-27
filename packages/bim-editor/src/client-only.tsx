'use client'

import { Suspense, createElement, lazy, useEffect, useRef, useSyncExternalStore, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { isStaleChunkError } from './editor/contributions/chunk-error'

/**
 * A part of the editor that loads on demand and only in the browser (it needs
 * the window, WebGL or a big library): off the page's first download. On the
 * server and while the page hydrates it shows `loading` (or nothing); after
 * that it loads the module and renders it. Any bundler that splits on
 * `import()` gives it its own chunk.
 */
export interface ClientOnlyOptions<P extends object = object> {
  /** Always false: these parts never render on the server. */
  readonly ssr?: false
  /** Shown until the part has loaded. */
  readonly loading?: () => ReactNode
  /** For a mounted tool with its own request state, return how to dismiss the active request, or null while idle. */
  readonly activeRequest?: (props: P) => (() => void) | null
}

type Loaded<P> = ComponentType<P> | { readonly default: ComponentType<P> }

function componentOf<P>(loaded: Loaded<P>): ComponentType<P> {
  return typeof loaded === 'object' && loaded !== null && 'default' in loaded ? loaded.default : loaded
}

// Suspense handles pending imports only. Keep the surrounding editor mounted
// when a deployment removes a chunk and let the user decide when to reload.
function MissingTool() {
  useEffect(() => {
    toast.warning('Some editor tools could not load', {
      id: 'editor-tool-load-failed',
      description: 'Wait until all changes are saved, then reload this page.',
      duration: Infinity,
      closeButton: true,
    })
  }, [])
  return null
}

/** Parts whose code failed to load for another reason, each with how to load it afresh. */
const failedParts = new Set<() => void>()
/** Closes each tool that is open but did not load, as its own Close would. */
const failedCloses = new Set<() => void>()
/** Names each round's message, so a repeat failure shows a new one while the old one closes. */
let retryRound = 0
const messageId = () => `editor-tool-retry-${retryRound}`

function retryFailedParts(): void {
  retryRound += 1
  const retries = [...failedParts]
  failedParts.clear()
  for (const retry of retries) retry()
}

// Closing the message closes the tools it was about. A host can keep a dialog mounted
// from one request to the next, and asking again would then change nothing.
function closeFailedTools(id: string): void {
  if (id !== messageId()) return
  retryRound += 1
  for (const close of [...failedCloses]) close()
}

type Closable = { readonly onOpenChange?: (open: boolean) => void; readonly onClose?: () => void; readonly onCancel?: () => void }

// A host may keep a controlled dialog mounted when it closes. A fresh
// request to open it should retry just that tool, without losing host state.
function requested(props: Closable & { readonly open?: boolean; readonly pending?: unknown }): boolean {
  return (props.onOpenChange !== undefined && props.open === true) || (props.onClose !== undefined && Boolean(props.pending))
}

// Any other loading failure may pass, so offer one Retry for all of them. A part
// can be a dialog or an overlay with no place of its own, hence a message. Each
// failure gets its own component: React would keep a shared one mounted across a
// failed retry, and the message would not come back.
function failedTool<P extends object>(retry: () => void, activeRequest: ClientOnlyOptions<P>['activeRequest']) {
  const isOpen = (props: P) => activeRequest ? activeRequest(props) !== null : requested(props as Closable)
  return function FailedTool(props: P) {
    const latest = useRef(props)
    useEffect(() => {
      const opening = !isOpen(latest.current) && isOpen(props)
      latest.current = props
      if (!opening || !failedParts.delete(retry)) return
      if (failedParts.size === 0) toast.dismiss(messageId())
      retry()
    })
    useEffect(() => {
      const close = () => {
        if (activeRequest) {
          activeRequest(latest.current)?.()
          return
        }
        const { onOpenChange, onClose, onCancel } = latest.current as Closable
        if (onOpenChange) onOpenChange(false)
        else (onClose ?? onCancel)?.()
      }
      failedCloses.add(close)
      const id = messageId()
      toast.warning('Some editor tools did not load', {
        id,
        description: 'The rest of the editor still works. Press Retry. If they still do not load, wait until all changes are saved, then reload this page.',
        duration: Infinity,
        closeButton: true,
        action: { label: 'Retry', onClick: retryFailedParts },
        onDismiss: () => closeFailedTools(id),
      })
      return () => { failedCloses.delete(close) }
    }, [])
    return null
  }
}

export function clientOnly<P extends object>(load: () => Promise<Loaded<P>>, options: ClientOnlyOptions<NoInfer<P>> = {}): ComponentType<P> {
  // React.lazy keeps its first answer for good, so a retry needs a new one.
  const freshPart = (): LazyExoticComponent<ComponentType<P>> => lazy(async () => {
    try {
      return { default: componentOf(await load()) }
    } catch (error) {
      if (isStaleChunkError(error)) return { default: MissingTool }
      console.error('[building-model] an editor tool did not load', error)
      failedParts.add(retry)
      return { default: failedTool<P>(retry, options.activeRequest) }
    }
  })
  let part = freshPart()
  const listeners = new Set<() => void>()
  const retry = () => {
    part = freshPart()
    for (const listener of listeners) listener()
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      // Closed after it failed: opening it again loads it again.
      if (listeners.size > 0 || !failedParts.delete(retry)) return
      part = freshPart()
      if (failedParts.size === 0) toast.dismiss(messageId())
    }
  }
  const loading = options.loading ?? (() => null)
  function ClientOnly(props: P) {
    // Null on the server and while the page hydrates.
    const Part = useSyncExternalStore(subscribe, () => part, () => null)
    if (!Part) return loading()
    return createElement(Suspense, { fallback: loading() }, createElement(Part as ComponentType<P>, props))
  }
  return ClientOnly
}
