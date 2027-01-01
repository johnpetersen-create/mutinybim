import type { EditorDataHost, EditorUnderlaysPort } from '@permitzip/bim-editor-host'
import { jsonAnswer } from '@permitzip/bim-editor/host/local'

export const CLEARANCE_PDF = 'g19-synthetic-drawing.pdf'
export const SAMPLE_REFERENCE_FILE = 'sample-quantity-plan'
export const SAMPLE_REFERENCE_ROOT = '/demo/quantity-reference'
export const SAMPLE_REFERENCE_WIDTH = 250
export const SAMPLE_REFERENCE_HEIGHT = 150

// A synthetic floor plan, in PDF points from the lower left. Used to produce both PDF and preview.
export const SAMPLE_REFERENCE_LINES = [
  [20, 20, 120, 20], [120, 20, 120, 80], [120, 80, 20, 80], [20, 80, 20, 20],
  [70, 20, 70, 70], [39, 39, 41, 41], [39, 41, 41, 39], [59, 39, 61, 41], [59, 41, 61, 39],
] as const

export function createDemoReferenceUnderlays(): EditorUnderlaysPort {
  const project = 'showcase-demo'
  return {
    async candidates({ projectId }) {
      return jsonAnswer({ files: projectId === project ? [{
        fileId: SAMPLE_REFERENCE_FILE, name: 'Synthetic quantity plan.pdf', format: 'pdf',
        sizeBytes: null, updatedAt: '2026-01-01T00:00:00Z', unsupportedReason: null,
      }] : [] })
    },
    async pageInfo({ projectId, fileId, page }) {
      if (projectId !== project || fileId !== SAMPLE_REFERENCE_FILE || page !== 1) return new Response(JSON.stringify({ error: 'There is no such demo PDF page.' }), { status: 404 })
      return fetch(`${SAMPLE_REFERENCE_ROOT}/page.json`, { cache: 'no-store' })
    },
    async linework({ url }) {
      return url === `${SAMPLE_REFERENCE_ROOT}/linework.json` ? jsonAnswer({ segments: SAMPLE_REFERENCE_LINES }) : new Response(null, { status: 404 })
    },
  }
}


// Use the same source bytes as quantity takeoff. The demo catalog is read-only,
// while markup edits still go through the current model session.
export function createDemoReferenceFiles(): NonNullable<EditorDataHost['drawingFiles']> {
  const rows = [
    { id: SAMPLE_REFERENCE_FILE, name: 'Synthetic quantity plan.pdf', audience: 'all' as const },
    { id: CLEARANCE_PDF, name: 'G-019 Door clearance.pdf', audience: 'all' as const },
  ]
  const source = (id: string) => SAMPLE_REFERENCE_ROOT + '/' + (id === CLEARANCE_PDF ? id : 'source.pdf')
  return {
    list: async () => rows,
    lookupPdf: async (_, id) => rows.find(row => row.id === id) ?? null,
    async read(_, id, signal) {
      if (!rows.some(row => row.id === id)) throw new Error('Unknown sample file.')
      const response = await fetch(source(id), { signal })
      if (!response.ok) throw new Error('Cannot open the sample plan.')
      return response.blob()
    },
    tree: {
      list: async () => ({
        canEdit: false, folders: [{ id: 'references', name: 'References', audience: 'all', parentId: null }],
        files: rows.map(row => ({ ...row, parentId: 'references', canOpenPdf: true })),
      }),
      download: id => { if (rows.some(row => row.id === id)) window.open(source(id), '_blank', 'noopener') },
      change: async () => { throw new Error('Sample files are read-only.') },
      upload: async () => { throw new Error('Sample files are read-only.') },
    },
  }
}
