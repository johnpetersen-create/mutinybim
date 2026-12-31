import type { EditorGuestLinkPort } from '@permitzip/bim-editor-host'
import { readAnswer } from '@permitzip/bim-editor/contracts/read-answer'
import { linkStatus } from '../src/walk-contract'

/** The owner's guest link on each branch, for the editor's meeting panel. */
export function hostedGuestLink(modelId: string): EditorGuestLinkPort {
  const ask = async (branch: string | null, action: 'status' | 'copy' | 'keep' | 'end', body: object = {}) => {
    const session = encodeURIComponent(branch ? `${modelId}~${branch}` : modelId)
    const { active } = await readAnswer(fetch(`/api/models/${session}/walk/${action}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), linkStatus, 'manage the guest link')
    return active
  }
  return {
    bookingUrl: branch => '/meet/link?model=' + encodeURIComponent(branch ? modelId + '~' + branch : modelId),
    status: (branch) => ask(branch, 'status'),
    async copy(branch, startViewId) {
      const active = await ask(branch, 'copy', { startViewId })
      if (!active?.key) throw new Error("The guest link couldn't be made. Try again.")
      const { key, ...link } = active
      // After the #, so it never reaches a server log.
      return { ...link, url: `${location.origin}/walk#${key}` }
    },
    keep: (branch) => ask(branch, 'keep'),
    async end(branch) { await ask(branch, 'end') },
  }
}
