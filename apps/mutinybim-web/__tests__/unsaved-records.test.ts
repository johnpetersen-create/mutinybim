import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLocalEditorHost } from '@permitzip/bim-editor/host/local'
import { withoutUnsavedRecords } from '../client/local-ports'

/** The hosted app starts from the standalone editor's host, whose change orders live only in the page. */
it('leaves out change orders and nothing else', () => {
  const local = createLocalEditorHost({ authorityUrl: 'ws://localhost:1/sync' }).data
  expect(local.changeOrders).toBeDefined()
  const hosted = withoutUnsavedRecords(local)
  expect(Object.keys(local).filter((key) => !(key in hosted))).toEqual(['changeOrders'])
})

it('the editor page builds its host from that and never adds them back', () => {
  const entry = readFileSync(join(__dirname, '../client/entry.tsx'), 'utf8')
  expect(entry).toContain('...withoutUnsavedRecords(editor.data)')
  expect(entry).not.toMatch(/\.\.\.editor\.data\b|changeOrders/)
})
