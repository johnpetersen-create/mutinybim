import { createBrowserIfcExport } from '@permitzip/bim-editor/host/local'
import { paintPatternsWith } from '@permitzip/bim-viewer-3d/pattern-painter'

/** Both open hosts serve the same module worker alongside their app entry. */
export function editorIfcExport(byName: string) {
  return createBrowserIfcExport({
    byName,
    createWorker: () => new Worker('/dist/file-worker.js', { type: 'module', name: 'IFC export' }),
  })
}

/** Encrypts meeting voice, beside the page (`@permitzip/bim-meetings/voice-worker`). */
export const meetingVoiceWorker = () => new Worker('/dist/voice-worker.js', { type: 'module', name: 'Meeting voice' })

/** Paints finishes' patterns beside the page (`@permitzip/bim-viewer-3d/pattern-worker`), so a building opens without waiting for them. */
export const paintPatternsBesidePage = () => paintPatternsWith(() => new Worker('/dist/pattern-worker.js', { type: 'module', name: 'Finish patterns' }))
