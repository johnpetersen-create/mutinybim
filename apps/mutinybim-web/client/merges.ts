import { z } from 'zod'
import type { EditorResponsibilitiesPort } from '@permitzip/bim-editor-host'
import { jsonAnswer } from '@permitzip/bim-editor/host/local'

// The host reads the actual changes from the live model. Pin the reviewed
// parts without uploading every element, conflict or landing a second time.
const digests = z.array(z.object({ deltaDigest: z.string() })).transform(parts => parts.map(part => part.deltaDigest))
const proposal = z.object({
  branchId: z.string(), branchName: z.string(), baseRevision: z.number(),
  branchHead: z.number(), mainHead: z.number(), parts: digests,
})
const receipt = z.object({ allLanded: z.boolean(), landed: digests })

/** Preview and apply use the editor's existing model socket. The web session
 * owns the review record. The header only detects a change of signed-in user. */
export function hostedResponsibilities(modelId: string, userId: string, send: typeof fetch = fetch): EditorResponsibilitiesPort {
  const post = async (projectId: string, request: unknown, signal?: AbortSignal) => {
    if (projectId !== modelId) return jsonAnswer({ error: 'The open model changed. Reopen the merge.' }, 409)
    return send('/api/hosted/merges', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', 'X-Merge-User': userId },
      body: JSON.stringify({ projectId, request }),
    })
  }
  // Do not inherit local simulated assignments alongside real approvals.
  const unavailable = async () => jsonAnswer({ error: 'The model owner reviews these merges. Responsibility assignments are unavailable here.' }, 403)
  return {
    list: ({ projectId }, { signal }) => post(projectId, { action: 'responsibilities' }, signal),
    merges: ({ projectId }, { signal }) => post(projectId, { action: 'list' }, signal),
    proposeMerge: async ({ projectId, body }) => {
      const { parts, ...heads } = proposal.parse(body)
      return post(projectId, { action: 'propose', body: { ...heads, digests: parts } })
    },
    decideMergePart: ({ projectId, proposalId, input }) => post(projectId, { action: 'decide', proposalId, input }),
    recordLanded: async ({ projectId, proposalId, input }) => {
      const { allLanded, landed } = receipt.parse(input)
      return post(projectId, { action: 'record', proposalId, input: { allLanded, digests: landed } })
    },
    name: unavailable, take: unavailable, decideRequest: unavailable, remove: unavailable, accept: unavailable,
  }
}
