// SPDX-License-Identifier: Apache-2.0
// @mutinybim-bare-kernel Host files don't depend on a project pack.
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { EditorFileCatalog, EditorFileTree } from '@permitzip/bim-editor-host'
import { ModelFiles } from '../ModelFiles'

function setup(canEdit = true, writable = true) {
  const catalog: EditorFileCatalog = {
    canEdit,
    folders: [
      { id: 'plans', name: 'Plans', parentId: null, audience: 'all' },
      { id: 'issued', name: 'Issued', parentId: null, audience: 'all' },
      ...(canEdit ? [{ id: 'prices', name: 'Prices', parentId: null, audience: 'editors' as const }] : []),
    ],
    files: [
      { id: 'cut', name: 'Lamp.pdf', parentId: 'plans', audience: 'all', canOpenPdf: true },
      { id: 'big', name: 'Large.pdf', parentId: null, audience: 'all', canOpenPdf: false },
    ],
  }
  const tree = {
    list: jest.fn(async (_signal: AbortSignal): Promise<EditorFileCatalog> => catalog),
    upload: jest.fn(async () => 'new-id'),
    download: jest.fn(),
    change: jest.fn(async () => {}),
  } satisfies EditorFileTree
  const open = jest.fn()
  render(<ModelFiles tree={tree} query="" writable={writable} open={open} />)
  expect(tree.list).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Files' }))
  return { tree, open, catalog }
}

it('uses the restricted audience from the start, then moves the committed upload and refreshes', async () => {
  const { tree } = setup()
  const target = await screen.findByRole('button', { name: 'Prices Editors only' })
  const file = new File(['abc'], 'price.pdf')
  fireEvent.drop(target, { dataTransfer: { types: ['Files'], files: [file] } })
  await waitFor(() => expect(tree.list).toHaveBeenCalledTimes(2))
  expect(tree.upload).toHaveBeenCalledWith(file, expect.any(AbortSignal), 'editors')
  expect(tree.change).toHaveBeenCalledWith({ action: 'file', id: 'new-id', parentId: 'prices', expectedParentId: null })
})

it('keeps the saved upload private and reports a failed second step without uploading twice', async () => {
  const { tree } = setup()
  const target = await screen.findByRole('button', { name: 'Prices Editors only' })
  tree.change.mockRejectedValueOnce(new Error('Folder moved'))
  fireEvent.drop(target, { dataTransfer: { types: ['Files'], files: [new File([], 'private.csv')] } })
  expect(await screen.findByRole('alert')).toHaveTextContent('Upload saved.')
  expect(tree.upload).toHaveBeenCalledTimes(1)
  expect(tree.list).toHaveBeenCalledTimes(2)
})

it('checks the previous folder on move and shows the fresh catalog on conflict', async () => {
  const { tree, catalog } = setup()
  fireEvent.click(await screen.findByRole('button', { name: 'Plans' }))
  tree.change.mockRejectedValueOnce(new Error('The file has moved.'))
  tree.list.mockResolvedValueOnce({ ...catalog, files: catalog.files.map(f => ({ ...f, parentId: null })) })
  fireEvent.click(screen.getByRole('button', { name: 'Move Lamp.pdf' }))
  fireEvent.click(screen.getByRole('button', { name: 'Move to Issued' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('The file has moved.')
  expect(tree.change).toHaveBeenCalledWith({ action: 'file', id: 'cut', parentId: 'issued', expectedParentId: 'plans' })
  expect(await screen.findByTitle('Lamp.pdf')).toBeVisible()
  expect(tree.change).toHaveBeenCalledTimes(1)
})

it.each([[false, true], [true, false]])('keeps authorized reads when canEdit=%s and writable=%s', async (canEdit, writable) => {
  const { tree, open } = setup(canEdit, writable)
  fireEvent.click(await screen.findByRole('button', { name: 'Plans' }))
  fireEvent.click(screen.getByRole('button', { name: 'Lamp.pdf' }))
  fireEvent.click(screen.getByRole('button', { name: 'Large.pdf' }))
  expect(open).toHaveBeenCalledWith('cut')
  expect(tree.download).toHaveBeenCalledWith('big')
  expect(screen.queryAllByRole('button', { name: /Move |Upload |New folder/ })).toHaveLength(0)
  expect(tree.change).not.toHaveBeenCalled()
})

it('does not lose a file picked just as the browser restores focus', async () => {
  const { tree, catalog } = setup()
  fireEvent.click(await screen.findByRole('button', { name: 'Upload to Prices (editors only)' }))
  const input = screen.getByLabelText('Choose files')
  tree.list.mockImplementationOnce(signal => new Promise(resolve => {
    signal.addEventListener('abort', () => resolve(catalog))
  }))
  fireEvent.focus(window)
  expect(tree.list).toHaveBeenCalledTimes(2)
  const file = new File(['data'], 'private.csv')
  fireEvent.change(input, { target: { files: [file] } })
  await waitFor(() => expect(tree.list).toHaveBeenCalledTimes(3))
  expect(tree.upload).toHaveBeenCalledWith(file, expect.any(AbortSignal), 'editors')
  expect(tree.change).toHaveBeenCalledTimes(1)
})
