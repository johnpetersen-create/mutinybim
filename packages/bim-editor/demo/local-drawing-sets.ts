import type { EditorDrawingSetsPort } from '@permitzip/bim-editor-host'

/** Use the demo server's files and the saved local model, never a browser copy of it. */
export function createDemoDrawingSets(name: string, fetcher: typeof fetch = fetch): EditorDrawingSetsPort {
  const post = (action: 'history' | 'status' | 'print' | 'issue', input: { readonly projectId: string; readonly modelId: string }) =>
    fetcher(`/api/local/drawing-sets/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, byName: name.slice(0, 60).trim() || 'You' }),
    })
  return {
    history: (input) => post('history', input),
    status: (input) => post('status', input),
    print: (input) => post('print', input),
    issue: (input) => post('issue', input),
  }
}
