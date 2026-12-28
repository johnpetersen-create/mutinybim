/** @jest-environment node */
import { fetchIssueHistoryFrom } from '../src/editor/views-sheets/drawing-set-client'

const sets = { issues: [{ issueId: 'issued-a', name: 'Bid set', modelRevision: 4, issuedAt: '2026-01-02T00:00:00Z', sheets: [], downloadUrl: '/issued-a.pdf' }], lastPrint: null }

function olderHost() {
  return {
    status: jest.fn(async () => Response.json({ history: sets })),
    print: jest.fn(),
    issue: jest.fn(),
  }
}

it('reads the active branch history without preparing printable sheets', async () => {
  const host = { ...olderHost(), history: jest.fn(async () => Response.json(sets)) }
  await expect(fetchIssueHistoryFrom(host, 'main', 'copy')).resolves.toEqual(sets)
  expect(host.history).toHaveBeenCalledWith({ projectId: 'main', modelId: 'copy' })
  expect(host.status).not.toHaveBeenCalled()
  expect(host.print).not.toHaveBeenCalled()
  expect(host.issue).not.toHaveBeenCalled()
})

it('uses status for an existing host without the history operation', async () => {
  const host = olderHost()
  await expect(fetchIssueHistoryFrom(host, 'main', 'copy')).resolves.toEqual(sets)
  expect(host.status).toHaveBeenCalledWith({ projectId: 'main', modelId: 'copy' })
})

it.each([403, 404])('keeps a history refusal (%i) instead of falling back to status', async status => {
  const host = { ...olderHost(), history: async () => Response.json({ error: 'Copy unavailable' }, { status }) }
  await expect(fetchIssueHistoryFrom(host, 'main', 'copy')).rejects.toThrow('Copy unavailable')
  expect(host.status).not.toHaveBeenCalled()
})
