'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Camera from 'lucide-react/icons/camera'
import ChevronLeft from 'lucide-react/icons/chevron-left'
import ChevronRight from 'lucide-react/icons/chevron-right'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import Images from 'lucide-react/icons/images'
import { Button } from '@permitzip/bim-ui'
import type { Point3, ViewElement } from '@permitzip/bim-kernel'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../ui/dialog'
import type { WalkPhotos } from '../views-sheets/project-photos'
import { usePicturePreview, type SheetImages } from '../views-sheets/use-sheet-images'

function Picture({ view, images, full = false }: { view: ViewElement; images: SheetImages; full?: boolean }) {
  const [failed, setFailed] = useState<string>()
  const image = view.props?.walkPhoto?.image
  const preview = usePicturePreview(images, image?.fileId)
  if (!image) return null
  const src = image.fileId ? preview.url : image.uri
  const missing = (failed && failed === src) || preview.unavailable
  if (!src || missing) return (
    <span className="grid aspect-video place-items-center bg-muted p-3 text-sm">{missing ? 'Photo unavailable' : 'Loading photo…'}</span>
  )
  return <img className={full ? 'max-h-[60dvh] w-full bg-muted object-contain' : 'aspect-video w-full bg-muted object-contain'}
    loading="lazy" src={src} alt={full ? view.name : ''} onError={() => setFailed(src)} />
}

type Spot = { point: Point3; photos: ViewElement[] }

// Keep different directions at the same standing position together. Only the marker is
// rounded to a grid for grouping. Every photo retains its own precise return pose.
function cameraSpots(views: WalkPhotos['views']) {
  const spots = new Map<string, Spot>()
  for (const view of views) {
    const pose = view.props?.walkPhoto?.pose
    if (!pose) continue
    const { x, y, z } = pose.feetMm
    const key = [x, y, z].map(n => Math.round(n / 200)).join(',')
    const spot = spots.get(key)
    if (spot) spot.photos.push(view)
    else spots.set(key, { point: { x, y, z: z + pose.eyeHeightMm - 150 }, photos: [view] })
  }
  return spots
}

type MarkerViewer = Pick<ModelViewer3D, 'onWalkFrame'> & Partial<Pick<ModelViewer3D, 'walkPhotoMarker'>>

export function WalkPhotoMarkers({ album, viewer }: { album: WalkPhotos; viewer: MarkerViewer }) {
  const spots = useMemo(() => cameraSpots(album.views), [album.views])
  const icons = useRef(new Map<string, HTMLButtonElement>())
  const [preview, setPreview] = useState<string>()
  const [selection, select] = useState<{ key: string; id: ViewElement['id'] }>()
  const photos = selection && spots.get(selection.key)?.photos
  const index = photos?.findIndex(photo => photo.id === selection?.id) ?? -1
  const current = photos?.[index]
  function browse(offset: number) {
    if (!selection || !photos?.length) return
    const photo = photos[(index + offset + photos.length) % photos.length]
    if (photo) select({ key: selection.key, id: photo.id })
  }

  useEffect(() => viewer.onWalkFrame(() => {
    for (const [key, spot] of spots) {
      const icon = icons.current.get(key)
      if (!icon) continue
      const pixel = viewer.walkPhotoMarker?.(spot.point)
      if (icon.hidden !== !pixel) icon.hidden = !pixel
      if (!pixel) continue
      icon.style.transform = `translate(${pixel.x}px, ${pixel.y}px) translate(-50%, -50%)`
      icon.dataset.below = String(pixel.y < 190)
      icon.style.setProperty('--preview-left', `${pixel.x}px`)
    }
  }), [viewer, spots])

  return (
    <>
      <div className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        {Array.from(spots, ([key, { photos: group }]) => {
          const first = group[0]
          if (!first) return null
          const count = group.length
          return (
            <button key={key} type="button" hidden ref={node => { if (node) icons.current.set(key, node); else icons.current.delete(key) }}
              className="group pointer-events-auto absolute left-0 top-0 grid size-9 cursor-pointer place-items-center rounded-full border-2 border-background bg-primary text-primary-foreground shadow-lg hover:z-10 focus-visible:z-10 focus-visible:ring-2 hidden:hidden pointer-coarse:size-11"
              aria-label={count > 1 ? `View ${count} photos at ${first.name}` : `View photo ${first.name}`}
              onMouseEnter={() => setPreview(key)} onMouseLeave={() => setPreview(undefined)}
              onFocus={() => setPreview(key)} onBlur={() => setPreview(undefined)}
              onClick={() => { setPreview(undefined); select({ key, id: first.id }) }}>
              <Camera className="size-5" />
              {count > 1 && <span className="absolute -right-2 -top-2 rounded-full bg-background px-1.5 text-xs font-semibold text-foreground shadow">{count}</span>}
              {preview === key && (
                <span className="pointer-events-none absolute bottom-full mb-2 w-56 translate-x-[clamp(calc(7.25rem_-_var(--preview-left)),0px,calc(100cqw_-_var(--preview-left)_-_7.25rem))] overflow-hidden rounded-lg border bg-background text-foreground shadow-lg group-data-[below=true]:bottom-auto group-data-[below=true]:top-full group-data-[below=true]:mt-2">
                  <Picture view={first} images={album.images} />
                  <span className="block truncate p-2 text-xs font-medium">{first.name}</span>
                </span>
              )}
            </button>
          )
        })}
      </div>
      {selection && current && photos && (
        <Dialog open onOpenChange={open => { if (!open) select(undefined) }}>
          <DialogContent className="sm:max-w-4xl">
            <DialogHeader>
              <DialogTitle>{current.name}</DialogTitle>
              <DialogDescription>{photos.length > 1 && `Photo ${index + 1} of ${photos.length}. `}Go to the saved viewpoint to see this spot in the current model.</DialogDescription>
            </DialogHeader>
            <Picture view={current} images={album.images} full />
            <div className="flex items-center gap-2">
              {photos.length > 1 && <>
                <Button type="button" size="icon" variant="outline" aria-label="Previous photo" onClick={() => browse(-1)}><ChevronLeft /></Button>
                <Button type="button" size="icon" variant="outline" aria-label="Next photo" onClick={() => browse(1)}><ChevronRight /></Button>
              </>}
              <Button type="button" className="ml-auto" onClick={() => { select(undefined); album.open(current) }}>Go to viewpoint</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}

export function ProjectPhotos({ album }: { album: WalkPhotos }) {
  const [open, setOpen] = useState(false)
  if (!album.views.length && !album.save) return null
  return (
    <>
      <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-10" onClick={() => setOpen(true)}>
        <Images />Photos ({album.views.length})
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Walk photos</DialogTitle>
            <DialogDescription>{album.views.length
              ? 'Select a photo to return to that spot in the current model. Measurements and cutaways stay in the picture.'
              : 'Choose Save to project while walking to share a photo and its location with the project team.'}</DialogDescription>
          </DialogHeader>
          <div className="grid max-h-[60vh] gap-3 overflow-y-auto p-1 sm:grid-cols-2">
            {album.views.map(view => (
              <button key={view.id} type="button" className="overflow-hidden rounded-lg border text-left hover:bg-muted focus-visible:ring-2" onClick={() => { setOpen(false); album.open(view) }}>
                <Picture view={view} images={album.images} />
                <span className="block truncate p-2 text-sm font-medium">{view.name}</span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
