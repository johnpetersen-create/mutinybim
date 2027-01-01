// @mutinybim-bare-kernel — Files are host resources, independent of model add-ons.
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { FilesTree, FILE_DRAG_TYPE, type FilesTreeProps } from '../FilesTree'

function fixture(): FilesTreeProps {
  return {
    folders: [
      { id: 'mech', name: 'Mechanical', parentId: null, audience: 'all' },
      { id: 'specs', name: 'Specs', parentId: 'mech', audience: 'all' },
      { id: 'site', name: 'Site', parentId: null, audience: 'all' },
      { id: 'limited', name: 'Quotes', parentId: null, audience: 'editors' },
    ],
    files: [
      { id: 'fan', name: 'Fan.PDF', parentId: 'specs', audience: 'all', canOpenPdf: true },
      { id: 'plan', name: 'Plan.pdf', parentId: null, audience: 'all', canOpenPdf: true },
      { id: 'csv', name: 'Data.csv', parentId: null, audience: 'all', canOpenPdf: false },
    ],
    writable: true,
    onOpen: jest.fn(), onUpload: jest.fn(), onMove: jest.fn(), onMoveFolder: jest.fn(), onCreateFolder: jest.fn(),
  }
}

function button(name: string | RegExp) {
  return screen.getByRole('button', { name })
}

function drag(name: string) {
  const values = new Map<string, string>()
  const dataTransfer = {
    setData: (type: string, value: string) => values.set(type, value),
    getData: (type: string) => values.get(type),
    get types() { return Array.from(values.keys()) },
  }
  fireEvent.dragStart(button(name), { dataTransfer })
  return { dataTransfer }
}

it('finds a file in folded subfolders, opens by ID, and restores the collapsed list', () => {
  const props = fixture()
  const { rerender } = render(<FilesTree {...props} />)
  expect(screen.queryByText('Fan.PDF')).toBeNull()
  rerender(<FilesTree {...props} query="FaN" activeId="fan" />)
  expect(button('Fan.PDF')).toHaveAttribute('title', 'Mechanical / Specs / Fan.PDF')
  expect(button('Fan.PDF')).toHaveAttribute('aria-current', 'page')
  expect(screen.queryByText('Plan.pdf')).toBeNull()
  fireEvent.click(button('Fan.PDF'))
  expect(props.onOpen).toHaveBeenCalledWith('fan')
  rerender(<FilesTree {...props} query="" />)
  expect(screen.queryByText('Fan.PDF')).toBeNull()
})

it('navigates folders with arrows and supports moving files without dragging', () => {
  const props = fixture()
  render(<FilesTree {...props} />)
  fireEvent.keyDown(button('Mechanical'), { key: 'ArrowRight' })
  fireEvent.keyDown(button('Mechanical'), { key: 'ArrowRight' })
  expect(button('Specs')).toHaveFocus()
  fireEvent.keyDown(button('Specs'), { key: 'ArrowLeft' })
  expect(button('Mechanical')).toHaveFocus()
  fireEvent.click(button('Move Plan.pdf'))
  expect(screen.queryByRole('button', { name: 'Move to Quotes' })).toBeNull()
  fireEvent.click(button('Move to Specs'))
  expect(props.onMove).toHaveBeenCalledWith('plan', 'specs')
})

it('opens PDF drags for readers and never exposes move or upload actions to them', () => {
  const props = fixture()
  render(<FilesTree {...props} writable={false} />)
  const transfer = drag('Plan.pdf')
  expect(transfer.dataTransfer.getData(FILE_DRAG_TYPE)).toBe('plan')
  expect(button('Data.csv')).toHaveAttribute('draggable', 'false')
  expect(screen.queryByRole('button', { name: /Upload|New folder|Move/ })).toBeNull()
  fireEvent.drop(button('Site'), transfer)
  fireEvent.drop(button('Site'), { dataTransfer: { types: ['Files'], files: [new File([], 'file.pdf')] } })
  expect(props.onMove).not.toHaveBeenCalled()
  expect(props.onUpload).not.toHaveBeenCalled()
})

it('moves files and folders, declining cycles, same-parent and cross-audience drops', () => {
  const props = fixture()
  render(<FilesTree {...props} />)
  fireEvent.click(button('Mechanical'))
  fireEvent.drop(button('Specs'), drag('Mechanical'))
  fireEvent.drop(button('Mechanical'), drag('Specs'))
  fireEvent.drop(button(/Quotes Editors only/), drag('Plan.pdf'))
  expect(props.onMoveFolder).not.toHaveBeenCalled()
  expect(props.onMove).not.toHaveBeenCalled()
  fireEvent.drop(button('Site'), drag('Specs'))
  expect(props.onMoveFolder).toHaveBeenCalledWith('specs', 'site')
  const transfer = drag('Data.csv')
  expect(transfer.dataTransfer.getData(FILE_DRAG_TYPE)).toBeUndefined()
  fireEvent.dragOver(button('Mechanical'), transfer)
  fireEvent.drop(button('Mechanical'), transfer)
  expect(props.onMove).toHaveBeenCalledWith('csv', 'mech')
})

it('accepts external files in a chosen folder and uses its audience for a new subfolder', () => {
  const props = fixture()
  render(<FilesTree {...props} />)
  const files = [new File([], 'detail.pdf'), new File([], 'cost.csv')]
  fireEvent.drop(button(/Quotes Editors only/), { dataTransfer: { types: ['Files'], files } })
  expect(props.onUpload).toHaveBeenCalledWith(files, 'limited')
  fireEvent.click(button('New folder in Quotes'))
  fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: '  Costs  ' } })
  fireEvent.click(button('Create'))
  expect(props.onCreateFolder).toHaveBeenCalledWith('Costs', 'limited', 'editors')
})

it('loads a lazy tree on expansion or search and honors server PDF limits', () => {
  const props = fixture()
  const onExpand = jest.fn()
  const files = props.files.map(file => ({ ...file, canOpenPdf: false }))
  const { rerender } = render(<FilesTree {...props} files={files} onExpand={onExpand} />)
  expect(onExpand).not.toHaveBeenCalled()
  const root = button('Files')
  fireEvent.click(root)
  expect(onExpand).toHaveBeenCalledTimes(1)
  expect(button('Upload to Files (shared with all model readers)')).toBeVisible()
  expect(drag('Plan.pdf').dataTransfer.getData(FILE_DRAG_TYPE)).toBeUndefined()
  fireEvent.click(root)
  rerender(<FilesTree {...props} files={files} onExpand={onExpand} query="plan" />)
  expect(onExpand).toHaveBeenCalledTimes(2)
  expect(button('Plan.pdf')).toBeVisible()
})
