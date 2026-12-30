// SPDX-License-Identifier: Apache-2.0
import type { EditorDestination } from '@permitzip/bim-editor-host'

type HrefFor = (destination: EditorDestination) => string | null

const VERSION_ID = /^[A-Za-z0-9_-]{1,100}$/

/**
 * #2390: the hosted app's own pages for the editor's links. Only the model's
 * owner gets the "Share this saved version" page, and only for this model;
 * every other destination is the editor's own answer.
 */
export function hostedHrefFor(fallback: HrefFor, modelId: string, access: 'owner' | 'edit' | 'view'): HrefFor {
  return (destination) => {
    if (destination.kind !== 'saved_version_share') return fallback(destination)
    const { modelRef, versionId, revision } = destination
    if (access !== 'owner' || modelRef !== modelId || !VERSION_ID.test(versionId) || !Number.isSafeInteger(revision) || revision < 0) return null
    return `/models/${encodeURIComponent(modelRef)}/saved-versions/${versionId}/${revision}/share`
  }
}
