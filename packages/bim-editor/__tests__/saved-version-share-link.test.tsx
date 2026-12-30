/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react'
import type { EditorDestination, EditorLinks } from '@permitzip/bim-editor-host'
import type { SavedVersion } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { versionEntries, type VersionEntry } from '../src/contracts/building-model/branch-versions'
import { VersionRow } from '../src/editor/versions/VersionRow'

const saved: SavedVersion = { modelId: 'sample-workshop', versionId: 'tuesday', revision: 3, name: 'Tuesday review', savedBy: 'owner', savedAt: '2026-01-01T00:00:00Z' }
const issued = { issueId: 'issue-1', name: 'Issued drawing', modelRevision: 4, issuedAt: '2026-01-01T00:00:00Z' }
const href = '/models/sample-workshop/saved-versions/tuesday/3/share'

function rows(links: EditorLinks, scheme: 'light' | 'dark' = 'light', entries: readonly VersionEntry[] = versionEntries({ head: 8, saved: [saved], issued: [issued] })) {
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:9000' })
  return (
    <EditorHostProvider host={{ ...host, links }}>
      <MutinyThemeProvider colorScheme={scheme}>{entries.map((entry) => <VersionRow key={entry.key} entry={entry} />)}</MutinyThemeProvider>
    </EditorHostProvider>
  )
}

test('only a saved version row asks the host for its share page, and shows the button when the host has one', () => {
  const hrefFor = jest.fn((_destination: EditorDestination) => href)
  const { rerender } = render(rows({ hrefFor }))
  const link = screen.getByRole('link', { name: 'Share this saved version' })
  expect(link).toHaveAttribute('href', href)
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  expect(hrefFor.mock.calls).toEqual([[{ kind: 'saved_version_share', modelRef: 'sample-workshop', versionId: 'tuesday', revision: 3 }]])

  rerender(rows({ hrefFor }, 'dark'))
  expect(screen.getByRole('link', { name: 'Share this saved version' })).toBeInTheDocument()

  rerender(rows({ hrefFor: () => null }))
  expect(screen.queryByRole('link', { name: 'Share this saved version' })).toBeNull()
})

test('without a host the row has no share button', () => {
  render(<MutinyThemeProvider>{versionEntries({ head: 8, saved: [saved], issued: [] }).map((entry) => <VersionRow key={entry.key} entry={entry} />)}</MutinyThemeProvider>)
  expect(screen.queryByRole('link', { name: 'Share this saved version' })).toBeNull()
})
