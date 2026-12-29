// SPDX-License-Identifier: Apache-2.0
import { PICTURE_LIMITS, REVIEW_PICTURE_LIMIT, readPictureFile, reviewPictureSchema } from '@permitzip/bim-kernel'

// Rasterize locally so EXIF metadata and unneeded pixels never leave the browser.
export async function readReviewFile(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > PICTURE_LIMITS.bytes) {
    throw new Error('Choose a PNG or JPEG up to 8 MB.')
  }
  // Check bytes and dimensions before the browser allocates the source bitmap.
  const sourceFile = readPictureFile(new Uint8Array(await file.arrayBuffer()))
  if ('problem' in sourceFile || sourceFile.mime !== file.type) {
    throw new Error('Choose a valid PNG or JPEG up to 4096 pixels per side.')
  }
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Cannot scale this picture.')
    const source = Math.max(bitmap.width, bitmap.height)
    for (const edge of [1600, 1200, 900, 640, 480]) {
      const scale = Math.min(edge / source, 1)
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const png = canvas.toDataURL('image/png')
      const dataUrl = png.length <= REVIEW_PICTURE_LIMIT ? png : canvas.toDataURL('image/jpeg', 0.84)
      if (reviewPictureSchema.safeParse({ alt: 'Preview', dataUrl }).success) return dataUrl
    }
    throw new Error('Crop the image to the area under review.')
  } finally { bitmap.close() }
}
