import type { EditorDataHost } from '@permitzip/bim-editor-host'

type Pictures = NonNullable<EditorDataHost['sheetImages']>

/**
 * Pictures kept as one model's files. `filesBase` is that model's own
 * address, and only a plain file id is put after it, so a record that names
 * another model's file, or an address, finds nothing here. The server decides
 * who may read each file, every time.
 */
export function modelPictures(filesBase: string, read: (url: string, signal?: AbortSignal) => Promise<Response>): Pick<Pictures, 'link' | 'bytes'> {
  const isFileId = (id: string) => /^[0-9a-f-]{36}$/.test(id)
  return {
    async link({ fileId }) {
      return isFileId(fileId) ? Response.json({ download_url: filesBase + fileId }) : Response.json({}, { status: 404 })
    },
    async bytes({ url, signal }) {
      return url.startsWith(filesBase) && isFileId(url.slice(filesBase.length)) ? read(url, signal) : new Response(null, { status: 404 })
    },
  }
}
