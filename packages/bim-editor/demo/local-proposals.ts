import type { EditorIfcImportPort } from '@permitzip/bim-editor-host'

/**
 * Propose changes from a linked model, in the local demo: the demo server
 * reads the linked IFC file it keeps and lands what converts on a new branch
 * (`packages/bim-devserver/src/local-proposals.ts`). The page sends the
 * linked model's id and the branch's name, never a file.
 */

const ROUTE = '/api/local/propose-changes/'

const fields = (body: unknown) => typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}

export function createDemoProposals(person: { readonly userId: string; readonly displayName: string }, fetcher: typeof fetch = fetch): EditorIfcImportPort {
  const personName = person.displayName.slice(0, 80).trim() || 'You'
  const userId = person.userId.slice(0, 120)
  const post = (action: 'preview' | 'start' | 'stop', body: unknown) =>
    fetcher(`${ROUTE}${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return {
    state: ({ projectId, referenceId }, { signal }) =>
      fetcher(`${ROUTE}state?${new URLSearchParams({ projectId, referenceId, userId })}`, { signal, cache: 'no-store' }),
    preview: ({ projectId, referenceId, body }) => post('preview', { projectId, referenceId, agreementVersion: fields(body).agreementVersion, userId }),
    start: ({ projectId, referenceId, body }) => {
      const b = fields(body)
      return post('start', {
        projectId, referenceId, agreementVersion: b.agreementVersion, name: b.name, personName, userId,
        reviewPipeSizesFromRun: b.reviewPipeSizesFromRun,
        choosePipeMaterialsFromRun: b.choosePipeMaterialsFromRun,
        floorPlans: b.floorPlans,
      })
    },
    progress: ({ projectId, runId }) => fetcher(`${ROUTE}run/${encodeURIComponent(runId)}?${new URLSearchParams({ projectId })}`, { cache: 'no-store' }),
    stop: ({ projectId, runId }) => post('stop', { projectId, runId }),
  }
}
