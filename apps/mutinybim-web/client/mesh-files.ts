// SPDX-License-Identifier: Apache-2.0
import type { EditorReferencesPort } from '@permitzip/bim-editor-host'

/**
 * The exact shapes of this model's imported objects, from the copy of the model that is open. The server decides who
 * may read each one, every time; `no-cache` keeps the file here and asks again before it is used.
 */
export function modelMeshFiles(modelId: string): NonNullable<EditorReferencesPort['meshFile']> {
  return async ({ digest }, options) => {
    const branch = new URLSearchParams(location.search).get('branch')
    const query = branch === null ? '' : `?${new URLSearchParams({ branch })}`
    const ask = () => fetch(`/api/models/${encodeURIComponent(modelId)}/mesh-files/${encodeURIComponent(digest)}${query}`, { signal: options?.signal, cache: 'no-cache' })
    let answer = await ask()
    // Many tabs opening together can ask for too much at once. The server says so, and a moment later there is room.
    for (let again = 0; answer.status === 429 && again < 5; again++) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      answer = await ask()
    }
    return answer
  }
}

/** The people this app offers to whoever walks. A file is kept here, and the server asked again before it is used. */
export const walkPeople: NonNullable<EditorReferencesPort['walkPeople']> = {
  read: ({ id }, { signal }) => fetch(`/api/walk-people${id === undefined ? '' : `?${new URLSearchParams({ id })}`}`, { signal, cache: 'no-cache' }),
  file: ({ id }, { signal }) => fetch(`/api/walk-people?${new URLSearchParams({ id, file: '1' })}`, { signal, cache: 'no-cache' }),
}

/** A host with no linked models still draws imported objects. */
export const noLinkedModels: EditorReferencesPort = {
  bytes: async () => new Response(null, { status: 404 }),
  read: async () => Response.json({ available: false }),
}
