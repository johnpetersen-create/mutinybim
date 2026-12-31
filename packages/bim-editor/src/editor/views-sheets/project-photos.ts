// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command, type ViewElement, type ViewProps, type WalkPhoto, type WalkPhotoPose } from '@permitzip/bim-kernel'
import { readReviewFile } from '../pull-requests/read-review-file'
import { newId } from './types'
import type { SheetImages } from './use-sheet-images'

export interface WalkPhotos {
  views: readonly ViewElement[]
  images: SheetImages
  open: (view: ViewElement) => void
  save?: ((pose: WalkPhotoPose, frame: Promise<Blob>) => Promise<void>) | undefined
}

/** The usual project file when available. Standalone models carry Mutiny's compact review picture. */
export async function walkPicture(file: File, upload?: SheetImages['upload']): Promise<WalkPhoto['image']> {
  if (upload) {
    const result = await upload(file)
    if ('error' in result) throw new Error(result.error)
    return { fileId: result.fileId, name: file.name, mime: 'image/png' }
  }
  const uri = await readReviewFile(file)
  const jpeg = uri.startsWith('data:image/jpeg')
  return { uri, name: jpeg ? file.name.replace(/\.png$/, '.jpg') : file.name, mime: jpeg ? 'image/jpeg' : 'image/png' }
}

/** One undoable saved view. Keep what the source showed without copying a game, ownership or template. */
export function photoCommand(name: string, walkPhoto: WalkPhoto, source: ViewProps): Command {
  const viewId = newId('view')
  const props = {
    browserGroup: 'Walk photos',
    ...(source.level && { level: source.level }),
    ...(source.discipline && { discipline: source.discipline }),
    ...(source.groupDisplay && { groupDisplay: source.groupDisplay }),
    ...(source.phaseId && { phaseId: source.phaseId }),
    ...(source.phaseFilterId && { phaseFilterId: source.phaseFilterId }),
    ...(source.hiddenCategories && { hiddenCategories: [...source.hiddenCategories] }),
    ...(source.hiddenElementIds && { hiddenElementIds: [...source.hiddenElementIds] }),
    ...(source.showOnlyDisciplines && { showOnlyDisciplines: [...source.showOnlyDisciplines] }),
    ...(source.showOnlyUnidentified !== undefined && { showOnlyUnidentified: source.showOnlyUnidentified }),
    ...(source.categoryOverrides && { categoryOverrides: source.categoryOverrides }),
    ...(source.visualStyle && { visualStyle: source.visualStyle }),
    ...(source.atmosphere && { atmosphere: source.atmosphere }),
  }
  return commandSchema.parse({
    type: 'batch_documents', label: 'Save walk photo', commands: [
      {
        type: 'create_3d_view', viewId, name, walkPhoto, showCropBox: false,
        cropView: !!source.cropBox3d && source.cropView !== false,
        ...(source.cropBox3d && { cropBox: source.cropBox3d }),
        ...(source.references && { references: source.references }),
        ...(source.walkProfile && { walkProfile: source.walkProfile }),
      },
      { type: 'set_view_properties', viewId, props },
    ],
  })
}
