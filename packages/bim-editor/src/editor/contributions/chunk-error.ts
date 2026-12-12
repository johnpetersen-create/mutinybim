/**
 * Detects stale-deploy dynamic-import chunk failures (Webpack / Next.js / Vite /
 * native browser ESM) where the page's old chunk manifest no longer exists on
 * the CDN. Retrying the dynamic import in place can never recover; reloading
 * the page loads the new manifest.
 */

const STALE_CHUNK_PATTERNS: readonly RegExp[] = [
  /\bChunkLoadError\b/i,
  /\bLoading\s+(?:CSS\s+)?chunk\b[\s\S]*\bfailed\b/i,
  /\bmodule factory is not available\b/i,
  /\bFailed to fetch dynamically imported module\b/i,
  /\berror loading dynamically imported module\b/i,
  /\bImporting a module script failed\b/i,
  /\bUnable to preload CSS\b/i,
  /\bCannot find module\s+['"][^'"]*chunks\//i,
]

const STALE_CHUNK_NAMES = new Set(['ChunkLoadError', 'CSS_CHUNK_LOAD_FAILED'])

function matchesStaleMessage(text: string): boolean {
  return STALE_CHUNK_PATTERNS.some((re) => re.test(text))
}

/**
 * True when `errOrMessage` represents a stale-deploy dynamic-import chunk error
 * rather than a transient network/runtime failure.
 */
export function isStaleChunkError(errOrMessage: unknown, depth = 0): boolean {
  if (depth > 3 || errOrMessage === null || errOrMessage === undefined) return false
  if (typeof errOrMessage === 'string') return matchesStaleMessage(errOrMessage)
  if (typeof errOrMessage === 'object') {
    const rec = errOrMessage as {
      readonly name?: unknown
      readonly code?: unknown
      readonly message?: unknown
      readonly cause?: unknown
    }
    if (typeof rec.name === 'string' && STALE_CHUNK_NAMES.has(rec.name)) return true
    if (typeof rec.code === 'string' && STALE_CHUNK_NAMES.has(rec.code)) return true
    if (typeof rec.message === 'string' && matchesStaleMessage(rec.message)) return true
    if (rec.cause !== undefined && rec.cause !== errOrMessage && isStaleChunkError(rec.cause, depth + 1)) return true
  }
  return false
}

export const STALE_CHUNK_RELOAD_TITLE = 'App updated'
export const STALE_CHUNK_RELOAD_ACTION = 'Reload page'
export const STALE_CHUNK_RELOAD_DESCRIPTION =
  'A newer version of the app is available. Reload the page to load the latest tools.'

let reloadHandler: (() => void) | null = null

/** Reloads the current page so the browser fetches the latest asset manifest. */
export function reloadPage(): void {
  if (reloadHandler) {
    reloadHandler()
    return
  }
  if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
    window.location.reload()
  }
}

/** Test seam: override or clear the page-reload handler. */
export function setReloadPageHandlerForTest(handler: (() => void) | null): void {
  reloadHandler = handler
}
