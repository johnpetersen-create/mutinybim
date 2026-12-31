// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { useSheetImagesFrom } from '../src/editor/views-sheets/use-sheet-images'
import { ProjectPhotos } from '../src/editor/walk/WalkPhotos'
import { DEFAULT_SETTINGS, VIEW_SHOW_ONLY_FEATURE, asElementId, executeCommand, playCopy, withUpgradePolicy, type ModelState, type Revision, type ViewElement, type ViewProps } from '@permitzip/bim-kernel'
import { WalkInspection } from '../src/editor/walk/WalkInspection'
import { photoCommand, walkPicture, type WalkPhotos } from '../src/editor/views-sheets/project-photos'
import { startsGameWalk } from '../src/editor/views-sheets/view-camera-memory'

jest.mock('sonner', () => ({ toast: Object.assign(jest.fn(), { error: jest.fn() }) }))

const pose = {
  feetMm: { x: 1000, y: 0, z: 3100 }, eyeHeightMm: 1650, yawRad: 0, pitchRad: 0.2,
  fovDeg: 60, behind: false, flying: false, crouched: false,
}
const image = { name: 'Duct.png', fileId: 'picture', mime: 'image/png' as const }
const view = {
  id: asElementId('ceiling'), name: 'Ceiling duct', viewType: 'three_d', props: { walkPhoto: { pose, image } },
} as ViewElement
const images = { url: () => '/files/picture', errors: new Map(), source: { load: jest.fn() }, upload: jest.fn() }
const viewer = {
  walkMeasurePoint: jest.fn(), captureWalkPhoto: jest.fn(async () => new Blob()), walkPhotoPose: jest.fn(() => pose),
  onWalkFrame: jest.fn(), canvasPointOf: jest.fn(),
}

test('the capture and position are paired at shutter time, with no project write for a reader', async () => {
  const album: WalkPhotos = { images, views: [view], open: jest.fn() }
  const save = jest.fn(async () => undefined)
  const page = render(<WalkInspection viewer={viewer} units="metric" album={{ ...album, save }} />)
  const key = () => { fireEvent.keyDown(document.body, { code: 'Digit6' }) }
  const modal = render(<dialog open><button>Choose a number</button></dialog>)
  await act(async () => {
    expect(fireEvent.keyDown(modal.getByText('Choose a number'), { code: 'Digit6' })).toBe(true)
    expect(fireEvent.keyDown(document.body, { code: 'Digit6', isComposing: true })).toBe(true)
  })
  modal.unmount()
  expect(viewer.captureWalkPhoto).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  await act(async () => { key() })
  expect(save).toHaveBeenCalledWith(pose, viewer.captureWalkPhoto.mock.results[0]?.value)
  page.rerender(<WalkInspection viewer={viewer} units="metric" album={album} />)
  expect(screen.queryByText('Save to project')).toBeNull()
  key()
  expect(viewer.captureWalkPhoto).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Photos (1)' }))
  const photo = await screen.findByRole('button', { name: view.name })
  expect(photo.querySelector('img')).toHaveAttribute('src', '/files/picture')
  fireEvent.click(photo)
  expect(album.open).toHaveBeenCalledWith(view)
  expect(startsGameWalk(view)).toBe(true)
})

test('project storage uses the file id, keeps the visible groups and propagates upload denials', async () => {
  const file = new File(['picture'], image.name, { type: 'image/png' })
  expect(await walkPicture(file, async () => ({ fileId: 'picture' }))).toEqual(image)
  await expect(walkPicture(file, async () => ({ error: 'Upload denied' }))).rejects.toThrow('Upload denied')
  const command = photoCommand(view.name, { pose, image }, { groupDisplay: { ceiling: 'show' }, workingFor: 'writer' })
  expect(command).toMatchObject({ type: 'batch_documents', commands: [
    { type: 'create_3d_view', walkPhoto: { pose, image } },
    { type: 'set_view_properties', props: { groupDisplay: { ceiling: 'show' } } },
  ] })
  expect(JSON.stringify(command)).not.toContain('workingFor')
})

describe('a photo of a view that shows only some disciplines', () => {
  const start: ModelState = { modelId: 'photos', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const run = (model: ModelState, command: unknown, reads = (_feature: string) => true) =>
    withUpgradePolicy(reads, () => executeCommand(model, command as never))
  const saved = (model: ModelState, source: ViewProps) => {
    const done = run(model, photoCommand('Photo', { pose, image }, source))
    if (!done.ok) throw new Error(done.error.message)
    const photo = Object.values(done.model.elements).find((el): el is ViewElement => el.kind === 'view' && el.name === 'Photo')
    if (!photo) throw new Error('No photo was saved')
    return { model: done.model, photo }
  }
  const onlyPipes: ViewProps = { showOnlyDisciplines: ['plumbing'], showOnlyUnidentified: false }

  test('keeps Show only, and whether unclear objects show', () => {
    expect(saved(start, onlyPipes).photo.props).toMatchObject(onlyPipes)
  })

  test('says nothing of it when the view shows everything', () => {
    const { props } = saved(start, { hiddenCategories: ['walls'] }).photo
    expect(props).toMatchObject({ hiddenCategories: ['walls'] })
    expect(props).not.toHaveProperty('showOnlyDisciplines')
    expect(props).not.toHaveProperty('showOnlyUnidentified')
  })

  test('is refused in plain words while a page or server on the model is too old for it', () => {
    const old = (feature: string) => feature !== VIEW_SHOW_ONLY_FEATURE
    const { model, photo } = saved(start, {})
    const direct = run(model, { type: 'set_view_properties', viewId: photo.id, props: onlyPipes }, old)
    const refused = run(start, photoCommand('Photo', { pose, image }, onlyPipes), old)
    for (const answer of [direct, refused]) {
      expect(answer).toMatchObject({ ok: false, error: { message: expect.stringContaining("Show only can't be saved on a view yet") } })
    }
    expect(run(start, photoCommand('Photo', { pose, image }, {}), old).ok).toBe(true)
  })

  test('sends a guest who starts there nothing the view left out', () => {
    let model = start
    for (const command of [
      { type: 'create_level', levelId: 'l1', name: 'Level 1', elevationMm: 0 },
      { type: 'create_element', elementId: 'wall', kind: 'wall', levelId: 'l1', placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } },
    ]) {
      const done = run(model, command)
      if (!done.ok) throw new Error(done.error.message)
      model = done.model
    }
    const sent = (source: ViewProps) => {
      const { model: withPhoto, photo } = saved(model, source)
      return playCopy(withPhoto, photo.id).model.elements[asElementId('wall')]
    }
    expect(sent({})).toBeDefined()
    expect(sent(onlyPipes)).toBeUndefined()
  })
})

test('a reader can preview nearby photos and choose a viewpoint without moving on click', async () => {
  const next = { ...view, id: asElementId('behind'), name: 'Other direction', props: { walkPhoto: { image, pose: { ...pose, yawRad: 2 } } } }
  const album: WalkPhotos = { images, views: [view, next], open: jest.fn() }
  let frame = () => {}
  const release = jest.fn()
  const project = jest.fn((): { x: number; y: number } | null => ({ x: 312, y: 240 }))
  const walking = { ...viewer, walkPhotoMarker: project, onWalkFrame: (draw: () => void) => { frame = draw; return release } }
  const page = render(<WalkInspection viewer={walking} units="metric" album={album} />)
  frame()
  expect(project).toHaveBeenCalledTimes(1)
  const icon = screen.getByRole('button', { name: 'View 2 photos at Ceiling duct' })
  expect(icon.style.transform).toContain('312px, 240px')
  expect(icon.querySelector('img')).toBeNull()
  fireEvent.mouseEnter(icon)
  expect(icon.querySelector('img')).toHaveAttribute('src', '/files/picture')
  fireEvent.mouseLeave(icon)
  expect(icon.querySelector('img')).toBeNull()
  fireEvent.click(icon)
  expect(await screen.findByRole('img', { name: view.name })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Next photo' }))
  expect(screen.getByRole('img', { name: next.name })).toBeInTheDocument()
  expect(album.open).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Go to viewpoint' }))
  expect(album.open).toHaveBeenCalledWith(next)
  project.mockReturnValue(null)
  frame()
  expect(icon).toHaveAttribute('hidden')
  page.unmount()
  expect(release).toHaveBeenCalled()
})

test('requests a link only while previewing and never reuses one after an access or project change', async () => {
  let allowed = true
  const link = jest.fn(async ({ projectId }: { projectId: string }) => {
    const ok = projectId === 'a' && allowed
    const body = ok ? { download_url: '/private/photo' } : { error: 'No access' }
    return { ok, status: ok ? 200 : 403, json: async () => body, text: async () => JSON.stringify(body) }
  })
  const port = { link } as unknown as EditorDataHost['sheetImages']
  const model = { modelId: 'model', elements: { [view.id]: { ...view, kind: 'view' } } } as unknown as ModelState
  function Album({ project }: { project: string }) {
    const pictures = useSheetImagesFrom(port, project, model)
    return <ProjectPhotos album={{ images: pictures, views: [view], open: jest.fn() }} />
  }
  const page = render(<Album project="a" />)
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Photos (1)' }))
  expect(link).not.toHaveBeenCalled()
  open()
  const picture = await screen.findByRole('button', { name: view.name })
  await waitFor(() => expect(picture.querySelector('img')).toHaveAttribute('src', '/private/photo'))
  page.rerender(<Album project="b" />)
  expect(picture.querySelector('img')).toBeNull()
  expect(await screen.findByText('Photo unavailable')).toBeVisible()
  page.rerender(<Album project="a" />)
  await waitFor(() => expect(picture.querySelector('img')).toHaveAttribute('src', '/private/photo'))
  fireEvent.click(picture)
  allowed = false
  open()
  expect(await screen.findByText('Photo unavailable')).toBeVisible()
  expect(link).toHaveBeenCalledTimes(4)
})
